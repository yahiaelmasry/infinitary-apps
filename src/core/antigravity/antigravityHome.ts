import type { CutOff } from "@shared/authFailure";
import type { QuotaSnapshotView } from "@shared/quota";
import type { IntegrationsService } from "../integrations/service";
import type { ServedModels } from "../models/servedModels";
import type { AppPaths } from "../paths";
import type { AccountVault } from "../pi/accountVault";
import type { PushedQuotaStore } from "../quota/pushedQuota";
import type { QuotaService } from "../quota/quotaService";
import type { SessionFactory } from "../session/session";
import type { OfferedModel } from "./acpReading";
import { AntigravityAuthBackend } from "./antigravityAuth";
import { AntigravityOffers } from "./antigravityModels";
import type { AgyLaunch, AntigravitySessionDeps } from "./antigravitySession";
import { AntigravityAllowance, antigravityAccounts, type UsageRead } from "./antigravityUsage";
import { createAntigravitySessionFactory } from "./session";

/**
 * This Mac's Google AI plan through the installed Antigravity
 * (docs/antigravity-client.md): the program signs in and holds the sign-in
 * (`backend`), its sessions name the models it offers (`offers`, kept for
 * the served list), and its allowance is read every five minutes while
 * work runs and on the person's press (`sessions`, `press`, `opened`; "The
 * allowance"). `connect` wires the allowance once the quota service exists.
 */
export class AntigravityHome {
  readonly offers = new AntigravityOffers();
  /** A sign-in check that opened a session hands over its models, as a session does. */
  readonly backend: AntigravityAuthBackend;
  private allowance: AntigravityAllowance | undefined;
  private quota: Pick<QuotaService, "latest" | "refresh"> | undefined;
  private noteCutOff: ((accountId: string, cutOff: CutOff) => void) | undefined;
  private kept: Pick<IntegrationsService, "kept"> | undefined;

  /** Stand-ins for the program a test plays: its conversations and its usage report. */
  constructor(
    private readonly standIns: {
      launch?: AgyLaunch;
      home?: AntigravitySessionDeps["home"];
      readUsage?: () => Promise<UsageRead>;
    } = {},
    options: { clientVersion?: string } = {},
  ) {
    this.backend = new AntigravityAuthBackend({
      ...(options.clientVersion ? { clientVersion: options.clientVersion } : {}),
      onOffered: (accountId, models) => {
        this.offers.note(accountId, models);
      },
    });
  }

  connect(
    vault: AccountVault,
    pushed: Pick<PushedQuotaStore, "record">,
    quota: Pick<QuotaService, "latest" | "refresh">,
    noteCutOff: (accountId: string, cutOff: CutOff) => void,
  ): void {
    this.quota = quota;
    this.noteCutOff = noteCutOff;
    this.allowance = new AntigravityAllowance({
      accounts: antigravityAccounts(
        () => vault.list(),
        (accountId) => vault.cutOff(accountId)?.class === "signed_out",
      ),
      record: (accountId, window) => pushed.record(accountId, window),
      onWorkingRead: () => void quota.refresh("pushed"),
      ...(this.standIns.readUsage ? { read: this.standIns.readUsage } : {}),
    });
  }

  /**
   * The crewmates' and the first mate's session factory, the seat in its own
   * folder (`seatHome`): a changed offer re-reads that account's list, and
   * each turn's start and end pace the allowance's working reads.
   */
  sessions(
    clientVersion: string,
    served: Pick<ServedModels, "refresh">,
    paths: Pick<AppPaths, "firstmateAntigravityDir">,
  ): SessionFactory {
    return createAntigravitySessionFactory({
      clientVersion,
      seatHome: paths.firstmateAntigravityDir,
      ...(this.standIns.launch ? { launch: this.standIns.launch } : {}),
      ...(this.standIns.home ? { home: this.standIns.home } : {}),
      log: (line) => console.warn(`[antigravity-session] ${line}`),
      onOffered: (accountId: string, models: readonly OfferedModel[]) => {
        if (this.offers.note(accountId, models)) void served.refresh(accountId);
      },
      onTurn: (running) => this.allowance?.onTurn(running),
      onCutOff: (accountId, cutOff) => this.noteCutOff?.(accountId, cutOff),
      seatWithheld: () => this.kept?.kept().map((kind) => kind.label) ?? [],
    });
  }

  /**
   * The integrations whose kinds kept for a while the first mate's seat
   * never receives (`withoutKeptWords`), each by its fence label.
   */
  withholdFromSeat(integrations: Pick<IntegrationsService, "kept">): void {
    this.kept = integrations;
  }

  /**
   * Recheck allowance, or a finished sign-in: read the allowance once.
   * True when a new reading was kept.
   */
  press(): Promise<boolean> {
    return this.allowance?.onPress() ?? Promise.resolve(false);
  }

  /** The person opened Subscriptions: read, and answer the snapshot that shows it. */
  async opened(): Promise<QuotaSnapshotView | undefined> {
    if (!(await this.press())) return this.quota?.latest();
    return this.quota?.refresh("pushed");
  }
}
