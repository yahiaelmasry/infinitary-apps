import {
  type ComputerResourcesView,
  FSEVENTSD_AUTO_OFF_ORDER,
  FSEVENTSD_RESTART_ORDER,
  fseventsdAutoOffResultSchema,
  fseventsdRestartResultSchema,
} from "@shared/resources";
import { askedFromAView, askingView } from "../askedFromAView";
import { askedFromTheCommand } from "../askedFromTheCommand";
import { FSEVENTSD_AUTO_RESTART } from "../connection/cardCompatibility";
import { listsChange } from "../connection/contractChanges";
import type { HomeDevices } from "../devices/homeDevices";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { StandIns } from "../standIns";
import type { SettingsStore } from "../storage/settingsStore";
import { fseventsdHelperPath } from "./fseventsdAutoRestart";
import { FseventsdCards } from "./fseventsdCards";
import { FseventsdOffCards } from "./fseventsdOffCards";
import { requestAutoRestartOff, requestFseventsdRestart } from "./fseventsdRestart";

/**
 * The home's file change service cards: the restart card and, when Computer
 * cleanup goes off, the card that offers to remove each opted-in Mac's automatic
 * restart (docs/fseventsd.md). Answers the observer each resource view goes to.
 */
export function startHomeFseventsd({
  sourceComputer,
  app,
  watched,
  supervisor,
  settings,
  standIns,
  homeDevices,
}: {
  sourceComputer: string;
  app: Parameters<typeof fseventsdHelperPath>[0];
  watched: () => boolean;
  supervisor: Pick<CrewSupervisor, "cards" | "hostOps">;
  settings: Pick<
    SettingsStore,
    | "fseventsdRestartPending"
    | "setFseventsdRestartPending"
    | "fseventsdAutoNoted"
    | "setFseventsdAutoNoted"
    | "fseventsdOptedIn"
    | "setFseventsdOptedIn"
  >;
  standIns: Pick<StandIns, "isolatedResources" | "fseventsdFixture" | "fseventsdFixturePrompt">;
  homeDevices: Pick<HomeDevices, "pairing" | "work">;
}): (view: ComputerResourcesView) => void {
  const { work: workDevices } = homeDevices;
  const raise: ConstructorParameters<typeof FseventsdCards>[0]["raise"] = (card, options) =>
    supervisor.cards.hostCards.raiseHostCard(card, options);
  const chosen = (id: string) => supervisor.cards.chosenAction(id);
  const withdraw = (id: string) =>
    supervisor.cards.hostCards.withdrawHostCard(id, "fseventsd-reading-ended");
  // An administrator prompt opens only where it was pressed (docs/fseventsd.md).
  const inFrontOf = (computerId: string | null): boolean => {
    if (
      askedFromTheCommand() ||
      (computerId === null && standIns.isolatedResources && !standIns.fseventsdFixture)
    )
      return false;
    const view = askingView();
    const device = view ? homeDevices.pairing.list().find((entry) => entry.id === view) : undefined;
    if (computerId === null)
      return !askedFromAView() || (device?.system === "macos" && device.onThisMac === true);
    return device?.system === "macos" && view === computerId;
  };
  const fileEvents = new FseventsdCards({
    homeName: sourceComputer,
    raise,
    chosen,
    pending: (id) => settings.fseventsdRestartPending(id),
    keepPending: (id, incident) => settings.setFseventsdRestartPending(id, incident),
    autoNoted: (id) => settings.fseventsdAutoNoted(id),
    keepAutoNoted: (id, at) => settings.setFseventsdAutoNoted(id, at),
    withdraw,
    watched,
    inFrontOf,
    restart: async (computerId, { pid, started }, automatic) => {
      if (computerId === null) {
        if (standIns.isolatedResources && !standIns.fseventsdFixture) return "failed";
        return requestFseventsdRestart(
          { pid, started },
          standIns.fseventsdFixture,
          standIns.fseventsdFixturePrompt,
          automatic ? fseventsdHelperPath(app) : undefined,
        );
      }
      const raw = await workDevices.ask(
        computerId,
        FSEVENTSD_RESTART_ORDER,
        automatic ? [{ pid, started }, { automatic: true }] : [{ pid, started }],
      );
      return fseventsdRestartResultSchema.parse(raw);
    },
  });
  const automaticOff = new FseventsdOffCards({
    homeName: sourceComputer,
    raise,
    chosen,
    withdraw,
    watched,
    optedIn: () => settings.fseventsdOptedIn(),
    keepOptedIn: (id, name) => settings.setFseventsdOptedIn(id, name),
    canTurnOff: (id) =>
      id === null || listsChange(workDevices.version(id)?.changes, FSEVENTSD_AUTO_RESTART),
    inFrontOf,
    turnOff: async (computerId) => {
      if (computerId !== null)
        return fseventsdAutoOffResultSchema.parse(
          await workDevices.ask(computerId, FSEVENTSD_AUTO_OFF_ORDER, []),
        );
      if (standIns.isolatedResources && !standIns.fseventsdFixture) return "failed";
      return requestAutoRestartOff(
        fseventsdHelperPath(app),
        standIns.fseventsdFixture,
        standIns.fseventsdFixturePrompt,
      );
    },
  });
  const existing = [...supervisor.cards.values()];
  fileEvents.restore(existing);
  automaticOff.restore(existing);
  supervisor.hostOps.setFseventsd(fileEvents);
  supervisor.hostOps.setFseventsdOff(automaticOff);
  return (view) => {
    fileEvents.observe(view);
    automaticOff.observe(view);
  };
}
