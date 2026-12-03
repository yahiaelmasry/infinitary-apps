import { PROTOCOL_VERSION } from "@shared/ipc";
import type { FseventsdReading, ResourceObservation } from "@shared/resources";
import { RESOURCE_ORDER } from "@shared/resources";
import { describe, expect, it } from "vitest";
import { ComputerResources } from "./computerResources";
import type { WorkDevices } from "./workDevices";

/**
 * The captain's ruling on the automatic file change service restart: while the
 * Computer cleanup runbook is off, Infinitary does not check fseventsd at all,
 * on this Mac or any computer that runs work. The reading is the 75 GB one the
 * restart card was built from.
 */
const daemon: FseventsdReading = {
  pid: 4487,
  started: Date.parse("2026-11-23T20:00:00Z"),
  footprintBytes: 75 * 1024 ** 3,
  compressedBytes: 63 * 1024 ** 3,
  cpuPercent: 51,
};

let sequence = 0;
function sampled(fseventsd?: FseventsdReading): ResourceObservation {
  return {
    epoch: "4f0c2a8e-6b1d-4c3e-9a57-2d8f1e0b7c64",
    sequence: ++sequence,
    status: "sampled",
    sampleMs: 250,
    cpu: { logicalCpus: 10, idleFraction: 0.4 },
    memory: { totalBytes: 25_769_803_776, freeBytes: 2 * 1024 ** 3 },
    ...(fseventsd ? { fseventsd } : {}),
  };
}

function resourcesFor(watched: boolean, changes: string[]) {
  const localAsks: unknown[] = [];
  const workAsks: unknown[][] = [];
  const resources = new ComputerResources({
    local: {
      read: async (_receipt, only) => {
        localAsks.push(only);
        return sampled(only?.fseventsd === false ? undefined : daemon);
      },
    },
    work: {
      ask: async (_id: string, channel: string, args: unknown[]) => {
        expect(channel).toBe(RESOURCE_ORDER);
        workAsks.push(args);
        // A computer built before the skip reads the service whatever it is asked.
        return sampled(args[1] === undefined || !changes.length ? daemon : undefined);
      },
      inReach: () => true,
      version: () => ({ contract: PROTOCOL_VERSION, changes }),
      onWorkDevice: () => () => {},
    } as unknown as WorkDevices,
    now: () => 1_000,
    fseventsd: () => watched,
  });
  return { resources, localAsks, workAsks };
}

function daemonOf(reading: Awaited<ReturnType<ComputerResources["refresh"]>>) {
  return reading.status === "fresh" ? reading.observation.fseventsd : "not fresh";
}

describe("the file change service reading follows Computer cleanup", () => {
  it("reads it on every computer while the watch is offered", async () => {
    const { resources, localAsks, workAsks } = resourcesFor(true, [
      "resource-read-without-fseventsd",
    ]);
    expect(daemonOf(await resources.refresh(null))).toEqual(daemon);
    expect(daemonOf(await resources.refresh("work-mac"))).toEqual(daemon);
    expect(localAsks).toEqual([undefined]);
    expect(workAsks).toEqual([[]]);
    resources.dispose();
  });

  it("asks no computer to read it while the watch is off", async () => {
    const { resources, localAsks, workAsks } = resourcesFor(false, [
      "resource-read-without-fseventsd",
    ]);
    expect(daemonOf(await resources.refresh(null))).toBeUndefined();
    expect(daemonOf(await resources.refresh("work-mac"))).toBeUndefined();
    expect(localAsks).toEqual([{ fseventsd: false }]);
    expect(workAsks).toEqual([[null, { fseventsd: false }]]);
    resources.dispose();
  });

  it("drops an older computer's reading while the watch is off", async () => {
    const { resources, workAsks } = resourcesFor(false, []);
    expect(daemonOf(await resources.refresh("older-mac"))).toBeUndefined();
    expect(workAsks).toEqual([[]]);
    resources.dispose();
  });
});
