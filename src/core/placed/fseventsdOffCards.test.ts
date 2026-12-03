import type { ComputerResourcesView, FseventsdReading } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { FseventsdOffCards, type OptedIn } from "./fseventsdOffCards";

/**
 * The captain's choice on the review of the automatic restart: when Computer
 * cleanup goes off, remove each opted-in Mac's job too, behind a password
 * prompt on that Mac. The reading is the opted-in Mac the card was built for.
 */
const optedInReading: FseventsdReading = {
  pid: 3385,
  started: Date.parse("2026-12-01T18:11:29Z"),
  footprintBytes: 3_538_944,
  compressedBytes: 0,
  cpuPercent: 11,
  automatic: { on: true },
};

function view(fseventsd: FseventsdReading): ComputerResourcesView {
  return {
    computers: [
      {
        computerId: "work-mac",
        label: "Work Mac",
        reading: {
          status: "fresh",
          ageMs: 0,
          observation: {
            status: "sampled",
            epoch: "4f628ba3-c59a-4eb4-ae4a-d9149c87fd01",
            sequence: 2,
            sampleMs: 250,
            cpu: { logicalCpus: 10, idleFraction: 0.35 },
            memory: { totalBytes: 68_719_476_736, freeBytes: 1_073_741_824 },
            fseventsd,
          },
        },
      },
    ],
  };
}

type Raised = Parameters<ConstructorParameters<typeof FseventsdOffCards>[0]["raise"]>[0];

function offCardsFor({ inFront = true, canTurnOff = true } = {}) {
  let watched = true;
  let reachable = canTurnOff;
  let stored: OptedIn[] = [];
  const raised: Raised[] = [];
  const withdrawn: string[] = [];
  const chosen = new Map<string, string>();
  const turnOffs: (string | null)[] = [];
  let answer: "off" | "cancelled" | "failed" = "off";
  const cards = new FseventsdOffCards({
    raise: (card) => raised.push(card),
    withdraw: (id) => withdrawn.push(id),
    chosen: (id) => chosen.get(id),
    watched: () => watched,
    optedIn: () => stored,
    keepOptedIn: (computerId, name) => {
      stored = stored.filter((entry) => entry.computerId !== computerId);
      if (name !== undefined) stored.push({ computerId, name });
    },
    canTurnOff: () => reachable,
    inFrontOf: () => inFront,
    turnOff: async (computerId) => {
      turnOffs.push(computerId);
      return answer;
    },
    clock: () => Date.parse("2026-12-02T10:00:00Z"),
  });
  return {
    cards,
    raised,
    withdrawn,
    chosen,
    turnOffs,
    stored: () => stored,
    setReachable: (on: boolean) => {
      reachable = on;
    },
    setWatched: (on: boolean) => {
      watched = on;
    },
    answer: (next: typeof answer) => {
      answer = next;
    },
  };
}

describe("turning automatic restart off with Computer cleanup", () => {
  it("asks each opted-in Mac to remove its job once the watch goes off", async () => {
    const off = offCardsFor();
    off.cards.observe(view(optedInReading));
    expect(off.stored()).toEqual([{ computerId: "work-mac", name: "Work Mac" }]);
    expect(off.raised).toEqual([]);
    off.setWatched(false);
    off.cards.observe({ computers: [] });
    const card = off.raised.at(-1);
    expect(card?.title).toBe("Automatic restart is still on for Work Mac");
    expect(card?.actions.map((action) => action.id)).toEqual(["turn-off", "keep"]);
    await off.cards.start(card?.id);
    expect(off.turnOffs).toEqual(["work-mac"]);
    expect(off.raised.at(-1)).toMatchObject({
      id: card?.id,
      title: "Automatic restart is off for Work Mac",
      actions: [],
    });
    expect(off.stored()).toEqual([]);
    off.cards.observe({ computers: [] });
    expect(off.raised.at(-1)?.title).toBe("Automatic restart is off for Work Mac");
  });

  it("keeps asking after a cancelled prompt, and stops once the person keeps it on", async () => {
    const off = offCardsFor();
    off.cards.observe(view(optedInReading));
    off.setWatched(false);
    off.cards.observe({ computers: [] });
    const id = off.raised.at(-1)?.id;
    off.answer("cancelled");
    await off.cards.start(id);
    expect(off.raised.at(-1)?.body).toContain("You cancelled the prompt");
    expect(off.raised.at(-1)?.actions.map((action) => action.id)).toEqual(["turn-off", "keep"]);
    expect(off.stored()).toHaveLength(1);
    off.chosen.set(id ?? "", "keep");
    off.cards.observe({ computers: [] });
    expect(off.stored()).toEqual([]);
  });

  it("opens the prompt only on that Mac, and offers only the Terminal line where it cannot", () => {
    const elsewhere = offCardsFor({ inFront: false });
    elsewhere.cards.observe(view(optedInReading));
    elsewhere.setWatched(false);
    elsewhere.cards.observe({ computers: [] });
    expect(() => elsewhere.cards.check(elsewhere.raised.at(-1)?.id)).toThrow(
      "only appears on Work Mac",
    );
    const older = offCardsFor({ canTurnOff: false });
    older.cards.observe(view(optedInReading));
    older.setWatched(false);
    older.cards.observe({ computers: [] });
    expect(older.raised.at(-1)?.actions).toEqual([
      { id: "keep", label: "Keep it on", default: true },
    ]);
    expect(older.raised.at(-1)?.body).toContain("launchctl bootout");
  });

  it("offers Turn off once a work Mac that was out of reach can take the order", () => {
    const off = offCardsFor({ canTurnOff: false });
    off.cards.observe(view(optedInReading));
    off.setWatched(false);
    off.cards.observe({ computers: [] });
    const id = off.raised.at(-1)?.id;
    expect(off.raised.at(-1)?.actions.map((action) => action.id)).toEqual(["keep"]);
    off.setReachable(true);
    off.cards.observe({ computers: [] });
    expect(off.raised.at(-1)?.id).toBe(id);
    expect(off.raised.at(-1)?.actions.map((action) => action.id)).toEqual(["turn-off", "keep"]);
    expect(() => off.cards.check(id)).not.toThrow();
  });

  it("withdraws the ask when Computer cleanup is on again, and forgets a Mac read off", () => {
    const off = offCardsFor();
    off.cards.observe(view(optedInReading));
    off.setWatched(false);
    off.cards.observe({ computers: [] });
    const id = off.raised.at(-1)?.id;
    off.setWatched(true);
    expect(() => off.cards.check(id)).toThrow("Computer cleanup is on again");
    off.cards.observe(view({ ...optedInReading, automatic: { on: false } }));
    expect(off.withdrawn).toEqual([id]);
    expect(off.stored()).toEqual([]);
  });
});
