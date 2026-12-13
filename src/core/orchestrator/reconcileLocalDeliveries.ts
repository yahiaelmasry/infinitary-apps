import { eventsWords, fillScheduleDetails } from "@shared/automation";
import type { RecordedRun, ScheduleRecord, ScheduleStore } from "../storage/scheduleStore";
import { localTimeZone } from "./calendar";
import type { SchedulerInbox } from "./scheduler";
import type { TypedWake } from "./wakes";

/** Take reserved events out of legacy wakes before a turn can read them. */
export function reconcileLocalDeliveries(
  store: ScheduleStore,
  inbox: SchedulerInbox | undefined,
  now: () => number,
  integration: string,
  event: string,
  reserved: ReadonlySet<string>,
  makeWake: (rule: ScheduleRecord, run: RecordedRun, prompt: string, count: number) => TypedWake,
): ReadonlySet<string> {
  const blocked = new Set<string>();
  if (!inbox || reserved.size === 0) return blocked;
  store.transaction(() => {
    for (const run of store.waiting()) {
      const rule = store.get(run.scheduleId);
      if (
        rule?.spec.kind !== "event" ||
        rule.spec.integration !== integration ||
        rule.spec.event !== event ||
        run.inboxId === null
      )
        continue;
      const id = run.inboxId;
      const removed = (run.events ?? []).filter((item) => reserved.has(item.id));
      if (removed.length === 0) continue;
      const delivery = inbox.get(id);
      if (!delivery) {
        store.settle(run.id, {
          delivery: "cancelled",
          at: now(),
          reason: "cleared",
        });
        continue;
      }
      if (delivery.deliveredAt !== null) {
        for (const item of removed) blocked.add(item.id);
        continue;
      }
      const events = (run.events ?? []).filter((item) => !reserved.has(item.id));
      const remaining = events.filter((item) => !item.screened);
      if (remaining.length === 0) {
        if (inbox.withdraw([id]).includes(id))
          store.settle(run.id, {
            delivery: "cancelled",
            at: now(),
            reason: "edited",
          });
        else for (const item of removed) blocked.add(item.id);
        continue;
      }
      const prompt = fillScheduleDetails(rule.prompt, {
        plannedAt: run.plannedAt,
        timeZone: localTimeZone(),
        missed: 0,
        events: eventsWords(remaining),
      });
      const wake = makeWake(rule, run, prompt, remaining.length);
      if (
        !store.foldFire(
          run.id,
          { scheduleId: rule.id, missed: 0, prompt, events },
          { nextFire: rule.nextFire, state: rule.state },
          () => inbox.revise(id, wake),
        )
      )
        for (const item of removed) blocked.add(item.id);
    }
  });
  return blocked;
}
