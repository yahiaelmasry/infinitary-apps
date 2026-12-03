import { X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { type DeviceView, deviceLabel, deviceNamed, parsePairingLink } from "@shared/devices";
import { resolveWorkComputer } from "@shared/workComputer";
import { afterEach, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createKeyIdentity } from "./identity";
import { DevicePairing } from "./pairing";
import { handedOver, OWN_COMPUTER, PairingNames } from "./pairingNames";
import type { NamesFile } from "./pairingRecords";

/**
 * A name the person chooses for a device (docs/devices.md, "A name the
 * person chooses"): kept beside the list, shown by every reader of a
 * device's view, answered to beside the device's own name, and never one
 * another device already shows.
 */

const HOME = "Kun's MacBook Pro";

const made: DevicePairing[] = [];
afterEach(() => {
  for (const pairing of made.splice(0)) pairing.dispose();
});

function pairingIn(dir: string) {
  const problems: string[] = [];
  const pairing = new DevicePairing({
    dir,
    onProblem: (text) => problems.push(text),
    interfaces: () => ({}),
    ownUid: 501,
  });
  made.push(pairing);
  return { pairing, problems };
}

/** Joins a computer that runs work, under `name`, as Settings → Devices' invite does. */
function joinComputer(pairing: DevicePairing, name: string): string {
  const key = createKeyIdentity("Firstmate device");
  const outcome = pairing.claim(
    {
      code: parsePairingLink(pairing.invite({ kind: "work" }).link).code,
      kind: "work",
      name,
      user: { name: "builder", uid: 502 },
    },
    {
      headers: {},
      socket: {
        remoteAddress: "192.168.1.30",
        getPeerX509Certificate: () => new X509Certificate(key.cert),
      },
    } as unknown as IncomingMessage,
  );
  if (!outcome.ok) throw new Error(outcome.reason);
  const id = pairing.list().find((device) => device.name === name)?.id;
  if (!id) throw new Error(`${name} did not join`);
  return id;
}

const viewOf = (pairing: DevicePairing, id: string) =>
  pairing.list().find((device) => device.id === id);

describe("a chosen name on the devices list", () => {
  it("shows the chosen name with the device's own beside it, and keeps it across a restart", () => {
    const dir = join(scratchDir("pairing-names-"), "devices");
    const { pairing } = pairingIn(dir);
    const id = joinComputer(pairing, "Mac mini");
    const before = viewOf(pairing, id);
    let heard = 0;
    pairing.subscribe(() => {
      heard += 1;
    });

    expect(pairing.rename(id, "  Build box ", HOME)).toEqual({ ok: true });

    expect(heard).toBe(1);
    const renamed = viewOf(pairing, id);
    expect(renamed).toEqual({ ...before, name: "Build box", ownName: "Mac mini" });
    expect(renamed && deviceLabel(renamed)).toBe("Build box");
    const again = pairingIn(dir).pairing;
    expect(viewOf(again, id)).toEqual(renamed);
  });

  it("reads a device exactly as before once its chosen name is cleared, by no name or by its own", () => {
    const { pairing } = pairingIn(join(scratchDir("pairing-names-"), "devices"));
    const id = joinComputer(pairing, "Mac mini");
    const before = viewOf(pairing, id);
    expect(before).not.toHaveProperty("ownName");

    pairing.rename(id, "Build box", HOME);
    pairing.rename(id, null, HOME);
    expect(viewOf(pairing, id)).toStrictEqual(before);

    pairing.rename(id, "Build box", HOME);
    pairing.rename(id, "   ", HOME);
    expect(viewOf(pairing, id)).toStrictEqual(before);

    pairing.rename(id, "Build box", HOME);
    pairing.rename(id, "Mac mini", HOME);
    expect(viewOf(pairing, id)).toStrictEqual(before);
  });

  it("refuses a name another device or this computer shows, in any case, and changes nothing", () => {
    const dir = join(scratchDir("pairing-names-"), "devices");
    const { pairing } = pairingIn(dir);
    const mini = joinComputer(pairing, "Mac mini");
    const studio = joinComputer(pairing, "Studio Mac");
    pairing.rename(studio, "Render box", HOME);
    const saved = readFileSync(join(dir, "names.json"), "utf8");

    expect(() => pairing.rename(mini, "studio mac", HOME)).toThrow(
      "Another device is already called studio mac.",
    );
    expect(() => pairing.rename(mini, "RENDER BOX", HOME)).toThrow(/already called/);
    expect(() => pairing.rename(mini, "kun's macbook pro", HOME)).toThrow(/already called/);
    pairing.rename(OWN_COMPUTER, "Desk", HOME);
    expect(() => pairing.rename(mini, "desk", HOME)).toThrow(/already called/);
    expect(() => pairing.rename(OWN_COMPUTER, "mac mini", HOME)).toThrow(/already called/);
    expect(() => pairing.rename("no-such-device", "Anything", HOME)).toThrow(/No device/);
    expect(() => pairing.rename(mini, "a\u0007bell", HOME)).toThrow(/1 to 64 characters/);

    expect(viewOf(pairing, mini)?.name).toBe("Mac mini");
    expect(JSON.parse(readFileSync(join(dir, "names.json"), "utf8"))).toEqual({
      ...JSON.parse(saved),
      own: "Desk",
    });
  });

  it("names this computer for its welcome, and goes back to its own name on no name", () => {
    const dir = join(scratchDir("pairing-names-"), "devices");
    const { pairing } = pairingIn(dir);
    expect(pairing.names.own()).toBeUndefined();
    pairing.rename(OWN_COMPUTER, "Desk", HOME);
    expect(pairingIn(dir).pairing.names.own()).toBe("Desk");
    pairing.rename(OWN_COMPUTER, null, HOME);
    expect(pairing.names.own()).toBeUndefined();
  });

  // INF-8443's approved plan, part 2: This computer's row asks "What to call" its own name.
  it("tells a window's Rename this computer's own name and the one chosen for it", () => {
    const { pairing } = pairingIn(join(scratchDir("pairing-names-"), "devices"));
    expect(pairing.names.ownNames(HOME)).toEqual({ name: HOME });
    pairing.rename(OWN_COMPUTER, "Desk", HOME);
    expect(pairing.names.ownNames(HOME)).toEqual({ name: HOME, chosen: "Desk" });
  });

  it("takes a removed device's chosen name with it", () => {
    const dir = join(scratchDir("pairing-names-"), "devices");
    const { pairing } = pairingIn(dir);
    const mini = joinComputer(pairing, "Mac mini");
    const studio = joinComputer(pairing, "Studio Mac");
    pairing.rename(mini, "Build box", HOME);
    pairing.rename(studio, "Render box", HOME);

    pairing.remove(mini);

    expect(JSON.parse(readFileSync(join(dir, "names.json"), "utf8"))).toEqual({
      version: 1,
      devices: { [studio]: "Render box" },
    });
  });

  it("shows every device by its own name and refuses a rename while the names cannot be read, never writing over them", () => {
    const dir = join(scratchDir("pairing-names-"), "devices");
    const first = pairingIn(dir).pairing;
    const mini = joinComputer(first, "Mac mini");
    first.rename(mini, "Build box", HOME);
    writeFileSync(join(dir, "names.json"), "{ not json");

    const { pairing, problems } = pairingIn(dir);

    expect(viewOf(pairing, mini)?.name).toBe("Mac mini");
    expect(viewOf(pairing, mini)?.ownName).toBeUndefined();
    expect(problems.some((text) => text.includes("names chosen for your devices"))).toBe(true);
    expect(() => pairing.rename(mini, "Other", HOME)).toThrow(/cannot be read/);
    pairing.remove(mini);
    expect(readFileSync(join(dir, "names.json"), "utf8")).toBe("{ not json");
  });

  it("hands this computer's chosen name to the new home in a move, and takes it back when the move does not finish", () => {
    const dir = join(scratchDir("pairing-names-"), "devices");
    const { pairing } = pairingIn(dir);
    const studio = joinComputer(pairing, "Studio Mac");
    pairing.rename(studio, "New home", HOME);
    pairing.rename(OWN_COMPUTER, "Desk", HOME);
    const moved = pairing.addMovedHome(HOME, studio);

    expect(JSON.parse(readFileSync(join(dir, "names.json"), "utf8"))).toEqual({
      version: 1,
      devices: { [studio]: "New home", [moved.deviceId]: "Desk" },
      own: "New home",
    });
    pairing.removeMovedHome(moved.deviceId);
    expect(pairing.names.own()).toBe("Desk");
    expect(JSON.parse(readFileSync(join(dir, "names.json"), "utf8"))).toEqual({
      version: 1,
      devices: { [studio]: "New home" },
      own: "Desk",
    });
  });
});

describe("handing the names over", () => {
  it("makes the new home's chosen name its own and gives the old home's to the entry it keeps", () => {
    expect(
      handedOver(
        { version: 1, devices: { studio: "New home", mini: "Build box" }, own: "Desk" },
        "studio",
        "old-home",
      ),
    ).toEqual({
      version: 1,
      devices: { studio: "New home", mini: "Build box", "old-home": "Desk" },
      own: "New home",
    });
    expect(handedOver({ version: 1, devices: { mini: "Build box" } }, "studio", undefined)).toEqual(
      {
        version: 1,
        devices: { mini: "Build box" },
      },
    );
  });
});

/**
 * The three rules, checked across generated sequences of renames with a
 * fixed seed (the project adds no property-test package, so this is a
 * seeded loop): a device with no chosen name reads as it does today; its
 * chosen name and its own both select it; and no rename makes two devices -
 * this computer among them - show or answer to one name.
 */
describe("the rules every sequence of renames keeps", () => {
  // A small linear congruential generator: the same seed gives the same cases.
  function random(seed: number) {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
  }

  // Names as computers and people give them: system names, a person's words,
  // and the same words in another case or with spaces around them.
  const OWN_NAMES = [
    "Mac mini",
    "Studio Mac",
    "Kun’s Mac mini",
    "build-01.local",
    "MacBook Air",
    "Ubuntu box",
    "Mac Pro",
  ];
  const CHOSEN = ["Build box", "Desk", "Render", "Office", "Travel", "Home Mac", "Lab"];
  const SEED = 20261202;
  const CASES = 400;
  const STEPS = 12;

  function words(next: () => number, entries: { name: string }[], home: string): string[] {
    const base = [...CHOSEN, ...entries.map((entry) => entry.name), home];
    const one = base[Math.floor(next() * base.length)] ?? "Desk";
    const variants = [one, one.toUpperCase(), one.toLowerCase(), ` ${one} `, "", "  "];
    return [variants[Math.floor(next() * variants.length)] ?? one];
  }

  function views(names: PairingNames, entries: { id: string; name: string }[]): DeviceView[] {
    return entries.map((entry) => names.shown(entry as DeviceView));
  }

  /** Every word that selects something, with what it selects: each device's id, or this computer. */
  function selectors(shown: DeviceView[], home: { name: string; own: string }) {
    const pairs: [string, string][] = [
      [home.name, OWN_COMPUTER],
      [home.own, OWN_COMPUTER],
    ];
    for (const view of shown) {
      pairs.push([view.name, view.id]);
      if (view.ownName) pairs.push([view.ownName, view.id]);
    }
    return pairs;
  }

  it(`holds across ${CASES} generated sequences of ${STEPS} renames (seed ${SEED})`, () => {
    const next = random(SEED);
    // Nothing is ever written there: each round's writes are kept in memory.
    const empty = join(scratchDir("pairing-names-rules-"), "devices");
    let accepted = 0;
    let refused = 0;
    for (let round = 0; round < CASES; round += 1) {
      const count = 1 + Math.floor(next() * 4);
      const pool = [...OWN_NAMES].sort(() => next() - 0.5);
      const home = pool.pop() ?? HOME;
      const entries = pool.slice(0, count).map((name, index) => ({ id: `device-${index}`, name }));
      const written: unknown[] = [];
      const names = new PairingNames(
        empty,
        (_file, value) => written.push(value),
        () => {},
      );
      const today = entries.map((entry) => ({ ...entry }) as DeviceView);
      for (let step = 0; step < STEPS; step += 1) {
        const targets = [...entries.map((entry) => entry.id), OWN_COMPUTER];
        const target = targets[Math.floor(next() * targets.length)] ?? OWN_COMPUTER;
        const [asked] = words(next, entries, home);
        const before = written.length;
        try {
          names.rename(target, asked ?? null, entries, home);
          accepted += 1;
        } catch {
          refused += 1;
          expect(written.length).toBe(before);
        }
        const shown = views(names, entries);
        const homeShown = { name: names.own() ?? home, own: home };

        // Rule 1: a device with no chosen name in the file reads exactly as today.
        const file = written.at(-1) as NamesFile | undefined;
        shown.forEach((view, index) => {
          const chosen = file?.devices[view.id];
          expect(view).toStrictEqual(
            chosen === undefined
              ? today[index]
              : { ...today[index], name: chosen, ownName: entries[index]?.name },
          );
        });
        if (file?.own === undefined) expect(homeShown.name).toBe(home);

        // Rule 2: the chosen name and the device's own both select the same device.
        for (const view of shown) {
          const own = view.ownName ?? view.name;
          for (const word of [view.name, own, view.name.toUpperCase(), ` ${own.toLowerCase()} `]) {
            expect(shown.filter((one) => deviceNamed(one, word)).map((one) => one.id)).toEqual([
              view.id,
            ]);
            expect(resolveWorkComputer(word, shown)).toBe(view.id);
          }
        }

        // Rule 3: no two devices, this computer among them, show or answer to one name.
        const owner = new Map<string, string>();
        for (const [word, id] of selectors(shown, homeShown)) {
          const key = word.toLowerCase();
          expect(owner.get(key) ?? id, `"${word}" selects two devices`).toBe(id);
          owner.set(key, id);
        }
      }
    }
    // Both kinds of step were tried, so the rules were read after renames that stuck and ones refused.
    expect(accepted).toBeGreaterThan(CASES);
    expect(refused).toBeGreaterThan(CASES);
  });
});
