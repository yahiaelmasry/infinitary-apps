import { appendFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setup } from "../../../tests/helpers/cardServiceHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { INBOX_EVENT, INBOX_ID, Inbox } from "../integrations/providers/inbox";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import {
  INBOX_TEAMS_CARD_PREFIX,
  keepInboxTeamsCard,
  sweepInboxTeamsCards,
} from "./inboxTeamsCards";
import { Scheduler } from "./scheduler";
import { renderWake } from "./wakes";

const notice = (
  jobId: string,
  revision = "",
  destination = "Budget planning",
  outcome: "not_sent" | "unknown" = "not_sent",
  reason: "renewal_paused" | "post_unconfirmed" = outcome === "not_sent"
    ? "renewal_paused"
    : "post_unconfirmed",
) => {
  const requestId = `teams-local:${jobId}${revision}`;
  const body = {
    type: "teams.scheduled-notice",
    version: 1,
    jobId,
    requestId,
    destination,
    scheduledAt: "2026-12-11T07:00:00.000Z",
    outcome,
    reason,
  };
  return {
    source: "teams-local",
    requestId,
    text: `Not sent to ${destination}.\n${JSON.stringify(body)}`,
  };
};

function harness() {
  const root = scratchDir("teams-inbox-");
  const dir = join(root, "inbox");
  const opts = {
    dir,
    dataDir: root,
    linkDir: root,
    defaultDataDir: root,
    command: join(root, "infinitary-axi"),
  };
  const now = () => Date.parse("2026-12-11T09:00:00.000Z");
  const { make, db, cardStore } = setup(undefined, now);
  let cards = make();
  let inbox = new Inbox({ ...opts, now });
  let connection = "first-inbox";
  let paused = false;
  let interrupted = false;
  const store = new ScheduleStore(db);
  const wakes = new InboxStore(db, { now });
  const scheduler = new Scheduler({
    store,
    inbox: wakes,
    now,
    notify: () => {
      throw new Error("A private notice must not wake a model");
    },
    broadcastEvent: () => {},
    events: {
      find: () => ({
        integration: INBOX_ID,
        event: INBOX_EVENT.name,
        connection,
        paused,
        every: 1,
        name: "Inbox",
        label: "An event arrives",
      }),
      look: async () => ({ cursor: "0", items: [] }),
    },
    handled: (_integration, ids, at) => {
      if (interrupted) throw new Error("Stopped before appending receipts");
      inbox.handled(ids, at);
    },
  });
  inbox.turnOn();
  let rule = scheduler.create(
    { kind: "event", integration: INBOX_ID, event: INBOX_EVENT.name },
    "Read new notes",
    true,
  );
  function recover(beforeCard = false) {
    const listener = scheduler.listenerForLocalDelivery(INBOX_ID, INBOX_EVENT.name);
    const generation = inbox.noticeGeneration();
    if (!listener || !generation) return;
    const completed: string[] = [];
    inbox.reconcileTeamsNotices(
      (reserved) =>
        scheduler.reconcileLocalDeliveries(
          INBOX_ID,
          INBOX_EVENT.name,
          { name: "Inbox", label: INBOX_EVENT.label },
          reserved,
        ),
      (data, seq, pending) => {
        if (beforeCard) throw new Error("Stopped before saving a card");
        const card = keepInboxTeamsCard(cards.hostCards, generation, seq, data);
        if (card) {
          scheduler.completeLocalDelivery(listener, pending, card);
          completed.push(...pending);
        }
      },
    );
    if (interrupted)
      expect(() => scheduler.acknowledgeLocalDeliveries(INBOX_ID, completed)).toThrow(
        "Stopped before appending receipts",
      );
    else scheduler.acknowledgeLocalDeliveries(INBOX_ID, completed);
  }
  const open = () => cards.snapshot().filter((card) => card.id.startsWith(INBOX_TEAMS_CARD_PREFIX));
  return {
    get inbox() {
      return inbox;
    },
    cards: open,
    cardStore,
    recover,
    setPaused: (value: boolean) => {
      paused = value;
    },
    setInterrupted: (value: boolean) => {
      interrupted = value;
    },
    restart() {
      cards.dispose();
      cards = make();
      inbox = new Inbox({ ...opts, now });
      inbox.pausedThrough(() => paused);
    },
    dismiss() {
      const card = open()[0];
      if (card) expect(cards.pressNote(card)).toBe("got-it");
    },
    waiting: () => wakes.allFor(FIRSTMATE_RECIPIENT).map((row) => renderWake(row)),
    enqueueLegacy(events: { id: string; summary: string }[], offset = 0) {
      return store.recordFire(
        {
          scheduleId: rule.id,
          revision: rule.revision,
          plannedAt: now() + offset,
          firedAt: now(),
          catchUp: false,
          missed: 0,
          prompt: "Read new notes",
          events,
        },
        { nextFire: rule.nextFire, state: rule.state },
        now(),
        () =>
          wakes.enqueue(
            FIRSTMATE_RECIPIENT,
            {
              facts: {
                kind: "scheduled",
                prompt: events.map((item) => item.summary).join("\n"),
                catchUp: false,
              },
            },
            undefined,
            "scheduled",
          ),
      );
    },
    keyUnavailable(unavailable: boolean) {
      const key = join(dir, "key");
      const displaced = join(dir, "key-displaced-for-test");
      renameSync(unavailable ? key : displaced, unavailable ? displaced : key);
    },
    sweep: () =>
      sweepInboxTeamsCards(inbox, (prefix, keep) => cards.deleteHostNotes(prefix, keep), undefined),
    replace() {
      inbox.delete();
      cards.deleteHostNotes(INBOX_TEAMS_CARD_PREFIX);
      inbox.turnOn();
      connection = "replacement-inbox";
    },
    tearLog: () => appendFileSync(join(dir, "events.jsonl"), '{"seq":'),
    pauseRule: () => scheduler.pause(rule.id),
    resumeRule: () => scheduler.resume(rule.id),
    deleteRule: () => scheduler.cancel(rule.id),
    createRule: () => {
      rule = scheduler.create(
        { kind: "event", integration: INBOX_ID, event: INBOX_EVENT.name },
        "Read new notes",
        true,
      );
    },
    history: () => scheduler.history(rule.id),
    close: () => {
      cards.dispose();
      db.close();
    },
  };
}

function orders<T>(xs: readonly T[]): T[][] {
  if (xs.length === 0) return [[]];
  return xs.flatMap((x, i) => orders(xs.filter((_, j) => i !== j)).map((rest) => [x, ...rest]));
}

describe("retained Teams notice recovery", () => {
  it("runs all 24 orderings of recover, dismiss, retry and restart without duplicating or reopening a job", () => {
    for (const order of orders(["recover", "dismiss", "retry", "restart"] as const)) {
      const h = harness();
      try {
        const drop = notice("sch_25aba937");
        const receipt = h.inbox.door.note(drop);
        let visible = false;
        let dismissed = false;
        for (const op of order) {
          if (op === "recover") {
            h.recover();
            visible = !dismissed;
          } else if (op === "dismiss") {
            h.dismiss();
            dismissed = visible;
            visible = false;
          } else if (op === "retry") {
            expect(h.inbox.door.note(drop)).toMatchObject({
              event: receipt.event,
              duplicate: true,
            });
          } else h.restart();
          expect(h.cards(), order.join(", ")).toHaveLength(visible ? 1 : 0);
        }
        h.recover();
        expect(h.cards()).toHaveLength(dismissed ? 0 : 1);
        expect(h.history()).toHaveLength(1);
      } finally {
        h.close();
      }
    }
  });

  it("recovers across both card writes and receipt writes, without clearing the wrong pair", () => {
    const h = harness();
    try {
      const first = notice("sch_c1fee052");
      const firstDrop = h.inbox.door.note(first);
      h.recover(true);
      expect(h.cards()).toHaveLength(0);
      expect(h.inbox.door.receipts(0).receipts.map((row) => row.state)).toEqual(["recorded"]);
      for (let i = 1; i <= 100; i++)
        h.inbox.door.note({ text: `Deployment audit ${i} completed`, requestId: `ci-audit-${i}` });
      h.setInterrupted(true);
      h.restart();
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(h.history()).toHaveLength(1);
      const firstPage = h.inbox.door.receipts(0);
      expect(firstPage).toMatchObject({ cursor: 100, more: true });
      expect(firstPage.receipts.some((row) => row.state === "handled")).toBe(false);
      expect(
        h.inbox.door.receipts(firstPage.cursor).receipts.some((row) => row.state === "handled"),
      ).toBe(false);
      h.tearLog();
      h.restart();
      h.setInterrupted(false);
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(h.history()).toHaveLength(1);
      expect(
        h.inbox.door.receipts(firstPage.cursor).receipts.filter((row) => row.state === "handled"),
      ).toMatchObject([{ event: firstDrop.event, request_id: first.requestId, state: "handled" }]);
    } finally {
      h.close();
    }
  });

  it("recovers a card when retained processing already has a handled receipt", () => {
    const h = harness();
    try {
      const drop = notice("sch_6afa15ad");
      const receipt = h.inbox.door.note(drop);
      h.inbox.handled([receipt.event], Date.parse("2026-12-11T08:30:00.000Z"));
      h.restart();
      expect(h.cards()).toHaveLength(0);
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(h.history()).toHaveLength(0);
      expect(h.inbox.door.receipts(0).receipts.map(({ state }) => state)).toEqual([
        "recorded",
        "handled",
      ]);
    } finally {
      h.close();
    }
  });

  it("removes a reserved notice from a folded wake without losing ordinary work or sharing ordinary run keys", () => {
    const h = harness();
    try {
      const scheduled = notice("sch_ca409b1e");
      const kept = h.inbox.door.note(scheduled);
      const ordinary = h.inbox.door.note({ text: "The billing export is ready." });
      expect(
        h.enqueueLegacy(
          [
            { id: kept.event, summary: "Legacy Teams alert" },
            { id: ordinary.event, summary: "The billing export is ready." },
          ],
          -1,
        ),
      ).toBe(true);
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(h.waiting()).toHaveLength(1);
      expect(JSON.stringify(h.waiting())).toContain("The billing export is ready.");
      expect(JSON.stringify(h.waiting())).not.toContain("Legacy Teams alert");
      const arrival = h.inbox.door.note({ text: "The expense export is ready." });
      expect(
        h.enqueueLegacy([{ id: arrival.event, summary: "The expense export is ready." }]),
      ).toBe(true);
      expect(h.waiting()).toHaveLength(2);
      expect(h.history()).toHaveLength(3);
    } finally {
      h.close();
    }
  });

  it("leaves a truncated sender envelope pending without swallowing an ordinary quoted type name", async () => {
    const h = harness();
    try {
      const malformed = h.inbox.door.note({
        source: "teams-local",
        requestId: "teams-local:sch_aa2cbfb4",
        text: "Not sent, truncated",
      });
      const ordinary = h.inbox.door.note({
        text: 'Deployment notes:\nThe documentation quotes "teams.scheduled-notice".',
      });
      const events = await h.inbox.binding().look?.(INBOX_ID, INBOX_EVENT.name, "0");
      expect(events?.items.map((item) => item.id)).toEqual([ordinary.event]);
      h.recover();
      expect(
        h.inbox.door
          .receipts(0)
          .receipts.filter((row) => row.event === malformed.event)
          .map((row) => row.state),
      ).toEqual(["recorded"]);
      expect(h.cards()).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it("retains a dismissal when startup cannot read the Inbox key", () => {
    const h = harness();
    try {
      h.inbox.door.note(notice("sch_9c833fe1"));
      h.recover();
      const [card] = h.cards();
      if (!card) throw new Error("The notice did not appear");
      h.dismiss();
      h.keyUnavailable(true);
      h.restart();
      expect(h.sweep()).toBeUndefined();
      expect(h.cardStore.past(card.id)).toBeDefined();
      h.keyUnavailable(false);
      h.recover();
      expect(h.cards()).toHaveLength(0);
    } finally {
      h.close();
    }
  });

  it("revises an open job only for later details, escapes its destination, and isolates a replacement inbox", () => {
    const h = harness();
    try {
      const first = notice("sch_2d9ad678");
      h.inbox.door.note(first);
      h.setPaused(true);
      h.recover();
      expect(h.cards()).toHaveLength(0);
      h.setPaused(false);
      h.recover();
      const [before] = h.cards();
      if (!before) throw new Error("The first notice did not appear");
      expect(before.id.length).toBeLessThanOrEqual(128);
      const updated = notice("sch_2d9ad678", ":due-update", "Project <Review> & budget");
      h.inbox.door.note(updated);
      h.inbox.door.note(first);
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(h.cards()[0]).toMatchObject({ id: before.id, createdAt: before.createdAt });
      expect(h.cards()[0]?.body).toContain("Project &lt;Review&gt; &amp; budget");
      const mismatch = notice("sch_663f2557");
      h.inbox.door.note({ ...mismatch, requestId: "teams-local:sch_5b027938" });
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(
        h.inbox.door.receipts(0).receipts.filter((row) => row.state === "handled"),
      ).toHaveLength(2);
      h.replace();
      h.restart();
      h.inbox.door.note(first);
      h.recover();
      expect(h.cards()).toHaveLength(0);
      expect(h.cardStore.get(before.id)).toBeUndefined();
    } finally {
      h.close();
    }
  });

  it("renders unknown delivery copy and rejects mismatched outcome and reason pairs", async () => {
    const h = harness();
    try {
      const unknown = h.inbox.door.note(
        notice("sch_7e44a101", "", "Quarterly review", "unknown", "post_unconfirmed"),
      );
      const mismatchedHeld = h.inbox.door.note(
        notice("sch_7e44a102", "", "Quarterly review", "not_sent", "post_unconfirmed"),
      );
      const mismatchedUnknown = h.inbox.door.note(
        notice("sch_7e44a103", "", "Quarterly review", "unknown", "renewal_paused"),
      );
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(h.cards()[0]).toMatchObject({ title: "Teams delivery unknown" });
      expect(h.cards()[0]?.body).toContain(
        "Teams did not confirm whether the message was sent. It was not retried.",
      );
      expect(h.cards()[0]?.body).toContain("Quarterly review");
      const receipts = h.inbox.door.receipts(0).receipts;
      expect(receipts.filter((row) => row.event === unknown.event).map((row) => row.state)).toEqual(
        ["recorded", "handled"],
      );
      expect(
        receipts.filter((row) => row.event === mismatchedHeld.event).map((row) => row.state),
      ).toEqual(["recorded"]);
      expect(
        receipts.filter((row) => row.event === mismatchedUnknown.event).map((row) => row.state),
      ).toEqual(["recorded"]);
      const ordinary = await h.inbox.binding().look?.(INBOX_ID, INBOX_EVENT.name, "0");
      expect(ordinary?.items).toEqual([]);
    } finally {
      h.close();
    }
  });

  it("gates recovery on Automation listener rule pause, deletion and replacement", () => {
    const h = harness();
    try {
      h.pauseRule();
      const whilePaused = h.inbox.door.note(notice("sch_8b21c401", "", "Paused channel"));
      h.recover();
      expect(h.cards()).toHaveLength(0);
      expect(
        h.inbox.door
          .receipts(0)
          .receipts.filter((row) => row.event === whilePaused.event)
          .map((row) => row.state),
      ).toEqual(["recorded"]);

      h.resumeRule();
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(h.cards()[0]).toMatchObject({ title: "Teams message not sent" });
      expect(
        h.inbox.door
          .receipts(0)
          .receipts.filter((row) => row.event === whilePaused.event)
          .map((row) => row.state),
      ).toEqual(["recorded", "handled"]);

      h.deleteRule();
      const whileDeleted = h.inbox.door.note(
        notice("sch_8b21c402", "", "Restored channel", "unknown", "post_unconfirmed"),
      );
      h.recover();
      expect(h.cards()).toHaveLength(1);
      expect(
        h.inbox.door
          .receipts(0)
          .receipts.filter((row) => row.event === whileDeleted.event)
          .map((row) => row.state),
      ).toEqual(["recorded"]);

      h.createRule();
      h.recover();
      expect(h.cards()).toHaveLength(2);
      const restored = h.cards().find((card) => card.title === "Teams delivery unknown");
      expect(restored?.body).toContain(
        "Teams did not confirm whether the message was sent. It was not retried.",
      );
      expect(restored?.body).toContain("Restored channel");
      expect(
        h.inbox.door
          .receipts(0)
          .receipts.filter((row) => row.event === whileDeleted.event)
          .map((row) => row.state),
      ).toEqual(["recorded", "handled"]);
    } finally {
      h.close();
    }
  });
});
