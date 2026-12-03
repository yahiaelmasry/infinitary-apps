import { afterEach, describe, expect, it } from "vitest";
import { formOf, specOf } from "../../renderer/src/settings/automationWords";
import type { AutomationSpec } from "../../shared/automation";
import { automationRuleOf } from "../automationViews";
import { openInMemoryDatabase } from "../storage/db";
import { ScheduleStore } from "../storage/scheduleStore";
import { Scheduler } from "./scheduler";

// Outside report (issue #224, reproduced by INF-8509): an hourly rule turned
// on at 12:00 and opened in Settings at 12:45 with When untouched showed
// 13:00 as its next run in the header but 13:45, 14:45, 15:45 in Setup's
// When caption and Preview. Setup asks the preview with the untouched
// form's spec (formOf, specOf) and the rule's id, as here.
const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const iso = (at: number) => new Date(at).toISOString();

function hourlyAt(start: string) {
  process.env.TZ = "UTC";
  const clock = { now: Date.parse(start) };
  const store = new ScheduleStore(openInMemoryDatabase());
  const scheduler = new Scheduler({
    store,
    notify: () => {},
    broadcastEvent: () => {},
    now: () => clock.now,
  });
  const created = scheduler.create(
    { kind: "every", minutes: 60 },
    "check the inbox",
    true,
    "Hourly",
  );
  return { clock, store, scheduler, id: created.id };
}

/** The untouched form's spec, as Setup builds it from the rule Settings lists. */
function untouchedSpec(scheduler: Scheduler, store: ScheduleStore, id: string) {
  const record = store.get(id);
  if (!record) throw new Error("the rule was not saved");
  const rule = automationRuleOf({ scheduler }, record);
  if (!rule) throw new Error("the rule did not reach Settings");
  const spec = specOf(formOf(rule));
  if (typeof spec === "string") throw new Error(spec);
  return { rule, spec: spec as AutomationSpec };
}

describe("an interval rule's preview with When untouched", () => {
  it("lists a running rule's runs from its saved next run, the header's time", () => {
    const { clock, store, scheduler, id } = hourlyAt("2026-10-01T12:00:00Z");
    clock.now = Date.parse("2026-10-01T12:45:00Z");
    const { rule, spec } = untouchedSpec(scheduler, store, id);
    expect(iso(rule.nextFire ?? 0)).toBe("2026-10-01T13:00:00.000Z");
    expect(scheduler.preview(spec, { rule: id }).map(iso)).toEqual([
      "2026-10-01T13:00:00.000Z",
      "2026-10-01T14:00:00.000Z",
      "2026-10-01T15:00:00.000Z",
    ]);
  });

  it("lists a paused rule's runs from where resuming puts it, on its anchor", () => {
    const { clock, store, scheduler, id } = hourlyAt("2026-10-01T12:00:00Z");
    scheduler.pause(id);
    clock.now = Date.parse("2026-10-01T14:20:00Z");
    const { spec } = untouchedSpec(scheduler, store, id);
    const preview = scheduler.preview(spec, { rule: id }).map(iso);
    expect(preview).toEqual([
      "2026-10-01T15:00:00.000Z",
      "2026-10-01T16:00:00.000Z",
      "2026-10-01T17:00:00.000Z",
    ]);
    expect(iso(scheduler.resume(id).nextFire)).toBe(preview[0]);
  });

  it("counts an edited interval from now, as its save does", () => {
    const { clock, scheduler, id } = hourlyAt("2026-10-01T12:00:00Z");
    clock.now = Date.parse("2026-10-01T12:45:00Z");
    const edited = { kind: "every", minutes: 30 } as const;
    expect(scheduler.preview(edited, { rule: id }).map(iso)).toEqual([
      "2026-10-01T13:15:00.000Z",
      "2026-10-01T13:45:00.000Z",
      "2026-10-01T14:15:00.000Z",
    ]);
  });
});
