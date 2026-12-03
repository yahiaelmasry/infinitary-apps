import { randomUUID } from "node:crypto";
import { type Card, FIRSTMATE_CARD_META } from "@shared/cards";
import { HOME } from "@shared/deviceNames";
import * as m from "@shared/i18n/messages.generated";
import { secretName as nameOf } from "@shared/secretNames";
import {
  type PairedCopyAnswer,
  type PairedCopyInput,
  SAVED_DECISION_WORDS,
  SECRET_APPROVAL_CARD_WORDS,
  SECRET_ASK_CARD_WORDS,
  SECRET_COPY_SECONDS,
  SECRET_COPY_WORDS,
  SECRET_DEVICE_WORDS,
  SECRET_QUESTION_WORDS,
  SECRETS_CREW_OFF_WORDS,
  SECRETS_RECOVERY_WORDS,
  SECRETS_WORDS,
  type SecretAction,
  type SecretApprovals,
  type SecretDecision,
  type SecretDecisionInput,
  type SecretEnrollInput,
  type SecretEntryInput,
  type SecretKeep,
  type SecretKeepInput,
  type SecretRehearsal,
  type SecretRehearsalInput,
  type SecretsInstall,
  type SecretsView,
  type SecretUseAnswer,
  secretProgramName,
  secretsCrewOff,
  secretsNamedWords,
} from "@shared/secrets";
import type {
  PlacedSecretAskAnswer,
  PlacedSecretAskInput,
  PlacedSecretTakeAnswer,
  PlacedSecretUseAnswer,
  PlacedSecretUseInput,
} from "@shared/workSecrets";
import { askingView, askingViewLists } from "../askedFromAView";
import type { HostSecretsRecovery } from "../host";
import { escapeCardText } from "../orchestrator/cardText";
import { hostPlatform } from "../platform";
import { answersForUse, withoutKept } from "./answersForUse";
import {
  checkedFacts,
  type SecretAsk,
  secretAllowsWhere,
  secretApprovalBody,
  secretAskOf,
} from "./approvalCard";
import { approvalCode, approvalKey, type ChallengeNonce, type RemoteDecision } from "./approvals";
import { type HiddenEntryInput, SecretAppServices } from "./appServices";
import type { SecretAskAnswer, SecretAskEnded, SecretAskInput } from "./asks";
import { SecretAsks } from "./askToKeep";
import type { ApprovalDevice, Authority, Rule } from "./authority";
import type { BrokeredUse, SecretBroker } from "./brokers";
import { copyView, type SecretClipboard } from "./clipboard";
import { SecretUsesElsewhere } from "./elsewhere";
import {
  askingWindow,
  fromAnotherWindow,
  ONLY_IN_ITS_OWN_WINDOW,
  PAIRED_SECRET_COPY,
  type SecretChangeElsewhere,
  SIGNED_SECRET_REMOVALS,
} from "./fromAWindow";
import type { HistoryItem } from "./journal";
import type { ProtectedSecrets, ProtectedSecretsOptions, RecoveryRestore } from "./protected";
import { receiptView } from "./receiptView";
import type { RecoveryFiles } from "./recoveryArchive";
import { newReference } from "./references";
import { type RemovalQuestion, removeRule, stopDevice, withoutRemoval } from "./removalQuestion";
import { cutOffTasks, intentTask, taskIntent, UseRequesters } from "./requesters";
import {
  type EndedUseReceipt,
  type Injection,
  SECRET_REQUEST_LIFETIME_MS,
  SecretRequests,
  type SecretsCommand,
  type UseCheck,
  type UseCheckInput,
  type UseComputer,
  type UseReceipt,
  type UseState,
  validInjection,
} from "./requests";
import { identitiesOf, savedIdentities, withUse } from "./settingsUseView";
import { UseCards } from "./useCards";

export type SecretsSettingsOptions = {
  /** Waited on before a secret is used, which cannot be taken back (docs/devices.md). */
  beforeUse?: () => Promise<void>;
  open?: (initialize: boolean) => Promise<ProtectedSecrets>;
  unlock?: () => Promise<boolean>;
  recovery?: HostSecretsRecovery;
  /** The host's private clipboard writer; absent, no row offers Copy value. */
  clipboard?: SecretClipboard;
  /** How this app was installed, which Settings names as the way out when it cannot confirm the person. */
  install?: SecretsInstall;
  raise: (card: Omit<Card, "author" | "priority" | "status" | "createdAt">) => void;
  openCard?: (id: string) => Pick<Card, "actions"> | undefined;
  withdraw: (id: string, reason: string) => void;
  changed: () => void;
  /**
   * A waiting requester hears the terminal receipt through the existing task
   * inbox, never values; `restarted` marks a use a restart ended, which its
   * requester hears as Secrets opens again.
   */
  settled?: (task: string, receipt: EndedUseReceipt, restarted?: boolean) => void;
  /**
   * A requester told its use waits on the captain hears once when the
   * approved program starts, so it no longer waits on the captain for it.
   */
  started?: (task: string, request: string) => void;
  /** A task's title, so the approval card says which task asks and the page which task last used a secret. */
  taskTitle?: (task: string) => string | undefined;
  /** Where the asks waiting for the captain are kept across a restart (`SecretAskBook`); none keeps them in memory. */
  asksFile?: string;
  /**
   * An ask ended (docs/secrets.md, "Asking to keep a secret"): its asker, a
   * task or the first mate (null), hears once through its inbox, never a value.
   */
  asked?: (task: string | null, ended: SecretAskEnded) => void;
  /** Whether an asking task is still open: a closed task's ask keeps nothing. */
  taskOpen?: (task: string) => boolean;
  keyBrings?: (nonce: ChallengeNonce) => SecretApprovals["brings"];
  /**
   * A change a window on another computer made, which the feed names with
   * that computer (docs/secrets.md, "From a window on another computer").
   */
  changedElsewhere?: (change: SecretChangeElsewhere) => void;
  /** This computer's name, which a refusal sent to another window names; absent, its role. */
  homeName?: () => string | undefined;
  approvingMac?: (paired: string) => boolean;
  now?: ProtectedSecretsOptions["now"];
};
type Owner = { protected: ProtectedSecrets; requests: SecretRequests };
/**
 * Where an offer's answer comes from: a host card's chrome, the question on
 * its row in Settings, or an ask card's Keep, which only `keep` spends with
 * the values the window sends (`ask` names the waiting ask).
 */
type Offer = {
  group: string;
  run: (proof?: RemoteDecision) => Promise<void>;
  place: "card" | "settings" | "keep";
  kind?: SecretUseAnswer;
  ask?: string;
  /** A Settings question's window (`askingWindow`): only that window spends its passes. */
  window?: string;
};
type Question = NonNullable<SecretsView["question"]>;

/** Kept here too: the secrets journey reads it from this module. */
export { newReference } from "./references";

/**
 * Trusted Settings/controller facade. It shares the protected owner and coordinator with
 * brokered consumers; no plaintext getter, approval proof or broker result crosses its view.
 * Agent commands receive only commandFor's metadata/receipt methods, never this controller.
 * Offers are process-local and single-use: a persisted host card after restart grants nothing.
 * Asks to keep a secret, their cards and their Keep are `SecretAsks`' (`askToKeep.ts`);
 * app services' brokers and hidden entries are `SecretAppServices`' (`appServices.ts`),
 * and uses on a computer that runs work are `SecretUsesElsewhere`' (`elsewhere.ts`).
 */
export class SecretsSettings {
  private opening: Promise<Owner> | undefined;
  private owner: Owner | undefined;
  private readonly offers = new Map<string, Offer>();
  private readonly requesters = new UseRequesters();
  /** Each card choice still running, by its card's group. */
  private readonly deciding = new Map<string, Promise<void>>();
  private readonly now: () => number;
  /** Each window's status line, by `askingWindow`: a line said to one window never shows in another. */
  private readonly said = new Map<string, string>();
  /** The value Copy value last put on the clipboard, while its clearing is still to come. */
  private copied: { ref: string; clears: number; timer: ReturnType<typeof setTimeout> } | null =
    null;
  /** Each window's one question waiting on its row in Settings, with the passes that answer it. */
  private readonly questions = new Map<string, Question & { group: string }>();
  private choosingRecovery = false;
  /** Uses whose approval card is up: a phone draws its own Allow and Deny on that card. */
  private readonly useCards = new UseCards();
  /**
   * Paired phones whose switch the captain turned on in Settings -> Devices:
   * each offers its key when it next reads its approvals. Process-local, like
   * the cards it leads to; nothing is enrolled until the code card is confirmed.
   */
  private readonly askedPhones = new Set<string>();
  /** The paired device each waiting enrollment offer came from, by its approval device. */
  private readonly offeredFrom = new Map<string, string>();
  private viewEpoch = 0;
  private readonly asks: SecretAsks;
  private readonly appServices: SecretAppServices;
  private readonly usesElsewhere: SecretUsesElsewhere;

  constructor(private readonly options: SecretsSettingsOptions) {
    this.now = options.now ?? Date.now;
    // Every published change invalidates older async snapshots, including ones
    // that kept the same owner (for example an explicit history deletion).
    this.options = {
      ...options,
      changed: () => {
        this.viewEpoch += 1;
        options.changed();
      },
    };
    this.asks = new SecretAsks({
      options: this.options,
      offers: this.offers,
      ready: (initialize) => this.ready(initialize),
      now: () => this.now(),
      owner: () => this.owner,
      letGo: () => {
        this.owner = undefined;
      },
    });
    this.appServices = new SecretAppServices({
      options: this.options,
      ready: (initialize) => this.ready(initialize),
      now: () => this.now(),
      owner: () => this.owner,
      track: (owner, receipt, task) => this.track(owner, receipt, task),
      offerUse: (owner, request) => this.offerUse(owner, request),
      deciding: this.deciding,
    });
    this.usesElsewhere = new SecretUsesElsewhere({
      ready: () => this.ready(),
      now: () => this.now(),
      owner: () => this.owner,
      track: (owner, receipt, task) => this.track(owner, receipt, task),
      offerUse: (owner, request, notice, revises) => this.offerUse(owner, request, notice, revises),
      revisable: (owner, request, task) => this.revisable(owner, request, task),
      requesters: this.requesters,
    });
  }

  /**
   * The status line of the window this request came from. Work no window
   * asked for, such as a use's card, says it to this computer's own window.
   */
  private get message(): string | null {
    return this.said.get(askingWindow()) ?? null;
  }

  private set message(line: string | null) {
    if (line === null) this.said.delete(askingWindow());
    else this.said.set(askingWindow(), line);
  }

  /**
   * A change made from a window on another computer, for its feed line; nothing from this
   * computer's own. `secret` names it, and runs only for a line: this computer's own window
   * reads no names for one.
   */
  private async changedHere(
    kind: "added" | "replaced" | "forgot" | "ended" | "cancelled" | "history",
    secret?: () => string | Promise<string>,
  ): Promise<void> {
    if (!fromAnotherWindow() || !this.options.changedElsewhere) return;
    const window = askingWindow();
    this.options.changedElsewhere(
      kind === "history" || !secret
        ? { kind: "history", window }
        : { kind, secret: await secret(), window },
    );
  }

  async ready(initialize = false): Promise<Owner | undefined> {
    if (!this.options.open) return undefined;
    if (this.opening) await this.opening;
    if (this.owner && !(initialize && this.owner.protected.availability === "uninitialized"))
      return this.owner;
    const opening = this.options.open(initialize).then((protectedOwner) => {
      const changed = (receipt: UseReceipt) => this.receiptChanged(receipt);
      const before = this.options.beforeUse;
      const began = (request: string) => {
        for (const task of this.requesters.began(request)) this.options.started?.(task, request);
      };
      const requests = new SecretRequests(protectedOwner, this.now, changed, before, began);
      return { protected: protectedOwner, requests };
    });
    this.opening = opening;
    try {
      const opened = await opening;
      for (const broker of this.appServices.brokers.values())
        opened.protected.registerBroker(broker);
      this.owner = opened;
      const open = (task: string) => this.options.taskOpen?.(task) !== false;
      for (const { task, receipt } of cutOffTasks(opened.protected.cutOff(), open))
        this.options.settled?.(task, receipt, true);
      await this.appServices.sweepUnnamed(opened);
      return this.owner;
    } finally {
      if (this.opening === opening) this.opening = undefined;
    }
  }

  private receiptChanged(receipt: UseReceipt): void {
    this.usesElsewhere.handoffs.wake(receipt.request);
    if (receipt.state !== "waiting" && receipt.state !== "executing") {
      this.withdrawUseCard(receipt);
      this.appServices.ending.get(receipt.request)?.(receipt);
      for (const task of this.requesters.ended(receipt.request)) {
        this.options.settled?.(task, { ...receipt, state: receipt.state });
      }
    }
    this.options.changed();
  }

  private withdrawUseCard(receipt: UseReceipt): void {
    const group = `use-${receipt.request}`;
    for (const [id, offer] of this.offers) if (offer.group === group) this.offers.delete(id);
    if (!this.useCards.has(receipt.request)) return;
    const card = this.useCards.ended(receipt.request);
    if (card) {
      this.options.withdraw(
        card,
        receipt.state === "invalidated"
          ? SECRET_APPROVAL_CARD_WORDS.changed
          : "This Secrets request is no longer waiting.",
      );
    }
  }

  private track(owner: Owner, receipt: UseReceipt, task: string): void {
    if (!this.requesters.heard(receipt, task)) return;
    // An allowed operation can finish between returning its initial receipt and this continuation.
    const settled = owner.requests.settled(receipt.request);
    if (settled) this.receiptChanged(settled);
  }

  /**
   * Opens Secrets once as Infinitary starts, as Settings does, which shows no
   * dialog: a use a restart ended is told to its requester now. Nobody asked
   * for this open, so a store that reads locked or unavailable is not kept:
   * its next use reads custody again, and tells the ended uses then.
   */
  async resumeUses(): Promise<void> {
    const owner = await this.ready().catch(() => undefined);
    if (owner && owner.protected.availability !== "available" && this.owner === owner)
      this.owner = undefined;
  }

  /** Whether this build keeps protected storage at all; it never opens the storage to answer. */
  shown(): boolean {
    return !!this.options.open;
  }

  /**
   * `secretsCrewOff` of the view, from only the two facts it reads. It opens
   * Secrets as `resumeUses` does, showing no dialog, and likewise keeps no
   * store that reads locked or unavailable: nobody asked for this open.
   */
  async crewOff(): Promise<boolean> {
    const owner = await this.ready().catch(() => undefined);
    if (!owner) return false;
    const availability = await owner.protected.status().catch(() => "unavailable" as const);
    const off = secretsCrewOff({ availability, allows: await secretAllowsWhere(owner.protected) });
    if (owner.protected.availability !== "available" && this.owner === owner)
      this.owner = undefined;
    return off;
  }

  async view(): Promise<SecretsView> {
    const owner = await this.ready().catch(() => undefined);
    // An entry a sweep is forgetting is not shown as left over.
    await this.appServices.sweeping;
    const epoch = this.viewEpoch;
    const empty: SecretsView = {
      availability: this.options.open ? "unavailable" : "not-enabled",
      home: null,
      // Only the reply to the Review request that brought a card forward names it (`action`).
      offeredCard: null,
      question: this.questionView(),
      entries: [],
      uses: [],
      rules: [],
      history: [],
      historyBytes: 0,
      recoveryAvailable: !!this.options.open && !!this.options.recovery,
      reads: [],
      devices: [],
      message: this.message,
    };
    if (!owner) return empty;
    const authority = owner.protected.authority();
    const metadata = await owner.protected.metadata();
    const availability = await owner.protected.status();
    // What the store lacks before Secrets can keep anything (`ProtectedSecrets.setup`).
    const setup = await owner.protected.setup(availability);
    const allows = await secretAllowsWhere(owner.protected);
    const removalMac =
      allows === "elsewhere" && (!fromAnotherWindow() || askingViewLists(SIGNED_SECRET_REMOVALS))
        ? this.removalMac(authority?.devices)?.label
        : undefined;
    const history = owner.protected.history();
    const historyByRequest = new Map(history.map((item) => [item.request, item]));
    const snapshot: SecretsView = {
      ...empty,
      availability,
      home: authority?.home ?? null,
      entries: metadata.map(
        ({
          ref,
          label,
          version,
          revision,
          updatedAt,
          environment,
          discoverable,
          forProgram,
          consumer,
        }) => ({
          ref,
          label,
          version,
          revision,
          updatedAt,
          environment: environment ?? "",
          ...this.lastUse(history.filter((item) => item.secrets.includes(ref)).at(-1)),
          ...(discoverable
            ? {}
            : {
                kept: true as const,
                ...(forProgram ? { forProgram: true as const } : {}),
                ...(consumer ? { consumer } : {}),
                ...(consumer && this.appServices.namedFor(consumer)?.includes(ref) === false
                  ? { unnamed: true as const }
                  : {}),
              }),
        }),
      ),
      uses: owner.requests
        .receipts()
        .map((receipt) => receiptView(owner, receipt, historyByRequest)),
      rules: withoutKept(authority?.rules ?? [], metadata),
      history,
      historyBytes: await owner.protected.storageUse(),
      reads: owner.protected.readPermissions(),
      allowances: owner.protected.taskAllowances().map((kept) => ({
        id: kept.id,
        program: secretProgramName(kept.program.path),
        secrets: kept.secrets.map((secret) => secret.ref),
        task: this.options.taskTitle?.(kept.task) ?? kept.task,
      })),
      devices: (authority?.devices ?? []).map(
        ({ device, label, generation, publicKey, paired }) => ({
          device,
          label,
          generation,
          code: approvalCode(publicKey),
          ...(paired ? { paired } : {}),
          ...(this.offering(`forget-device-${device}`) ? { stopping: true } : {}),
        }),
      ),
      phones: this.phoneSetups(),
      ...copyView(
        this.options.clipboard,
        allows === "here",
        fromAnotherWindow() ? null : this.copied,
      ),
      allows,
      ...(removalMac ? { removalMac } : {}),
      ...(this.options.install ? { install: this.options.install } : {}),
      ...(setup ? { setup } : {}),
    };
    // Recovery can replace the owner; other changes can invalidate its snapshot
    // while native status or metadata is being read.
    return this.owner === owner && this.viewEpoch === epoch ? snapshot : this.view();
  }

  /**
   * Copy value on a secret's row (docs/secrets.md, "Copying a value"): the
   * owner confirms and journals, the host writes, and the clipboard is
   * cleared after `SECRET_COPY_SECONDS` while it still holds the value. A
   * second copy replaces the first and starts the time again.
   */
  private async copy(owner: Owner, action: Extract<SecretAction, { kind: "copy" }>): Promise<void> {
    const clipboard = this.options.clipboard;
    if (!clipboard) {
      this.message = SECRET_COPY_WORDS.unavailable;
      return;
    }
    const entries = await owner.protected.metadata();
    const result = await owner.protected.copyValue(
      action.ref,
      { version: action.version, revision: action.revision },
      () => SECRET_COPY_WORDS.reason(nameOf(identitiesOf(entries), action.ref)),
      (value) => clipboard.write(value),
    );
    if (result === "copied") {
      this.forgetCopy();
      const timer = setTimeout(() => void this.clearCopy(), SECRET_COPY_SECONDS * 1000);
      // A pending clear never keeps a quitting process alive; the host clears on quit.
      timer.unref?.();
      this.copied = { ref: action.ref, clears: this.now() + SECRET_COPY_SECONDS * 1000, timer };
      return;
    }
    if (result === "unknown") await this.clearCopy();
    this.message = SECRET_COPY_WORDS[result];
  }

  async pairedCopy(input: PairedCopyInput): Promise<PairedCopyAnswer> {
    const paired = askingView();
    if (!paired || !askingViewLists(PAIRED_SECRET_COPY)) return { state: "refused" };
    const owner = await this.ready();
    if (!owner) return { state: "unavailable" };
    const answer = await owner.protected.pairedCopy(paired, input);
    if (input.proof) this.options.changed();
    return answer;
  }

  private forgetCopy(): void {
    if (this.copied) clearTimeout(this.copied.timer);
    this.copied = null;
  }

  private async clearCopy(): Promise<void> {
    this.forgetCopy();
    await this.options.clipboard?.clear().catch(() => undefined);
    this.options.changed();
  }

  private questionView(): SecretsView["question"] {
    const open = this.liveQuestion();
    if (!open || (open.removal && !askingViewLists(SIGNED_SECRET_REMOVALS))) return null;
    const { group: _group, ...question } = open;
    return structuredClone(question);
  }

  private liveQuestion(window = askingWindow()) {
    const question = this.questions.get(window);
    if (question?.removal && question.removal.expires <= this.now()) {
      this.dropQuestion(window);
      if (window === askingWindow()) {
        const expired = m.settingsSecretsRemovalExpired();
        this.said.set(window, expired);
        if (question.handedOff) this.said.set("", expired);
      }
      return undefined;
    }
    return question;
  }

  private offering(group: string): boolean {
    return [...this.offers.values()].some((offer) => offer.group === group);
  }

  /** Paired phones on their way to approving: a key's card is up, or the home waits for the key. */
  private phoneSetups(): NonNullable<SecretsView["phones"]> {
    const comparing = new Map(
      [...this.offeredFrom]
        .filter(([device]) => this.offering(`enroll-${device}`))
        .map(([device, paired]) => [paired, `card-secrets-enroll-${device}`]),
    );
    return [
      ...[...comparing].map(([paired, card]) => ({ paired, state: "comparing" as const, card })),
      ...[...this.askedPhones]
        .filter((paired) => !comparing.has(paired))
        .map((paired) => ({ paired, state: "waiting" as const })),
    ];
  }

  /** The switch on a paired phone turned off before its key enrolled: stop asking, and take down its card. */
  private cancelPhone(paired: string): void {
    this.askedPhones.delete(paired);
    for (const [device, from] of this.offeredFrom) {
      if (from !== paired) continue;
      this.offeredFrom.delete(device);
      const group = `enroll-${device}`;
      for (const [id, offer] of this.offers) if (offer.group === group) this.offers.delete(id);
      this.options.withdraw(`card-secrets-${group}`, SECRET_DEVICE_WORDS.cancelled);
    }
  }

  private lastUse(item: HistoryItem | undefined): {
    lastRequest: number | null;
    lastTask?: string;
  } {
    if (!item) return { lastRequest: null };
    const task = this.requesters.first(item.request) ?? intentTask(item.intent);
    const title = task ? this.options.taskTitle?.(task) : undefined;
    return {
      lastRequest: item.requestedAt,
      ...(title ? { lastTask: title } : {}),
      ...(item.copied ? { lastCopied: true as const } : {}),
    };
  }

  /**
   * Only secure Settings entry invokes this; the value is not stored in cards, receipts or history.
   * Every entry saved here joins the one catalog every crewmate's command lists; listing grants no use.
   */
  async put(input: SecretEntryInput): Promise<SecretsView> {
    const value = Buffer.from(input.value);
    let saved: SecretsView["saved"];
    try {
      // Setting storage up asks this computer's own system, so only its own window starts it.
      const elsewhere = fromAnotherWindow();
      const owner = await this.ready(!elsewhere);
      const replacing = input.expectedVersion !== 0 || input.expectedRevision !== null;
      if (elsewhere && owner?.protected.availability === "uninitialized")
        this.message = this.onlyThere();
      else if (!owner) this.message = SECRETS_WORDS.disabled;
      // A new secret the crew could never use is not kept (docs/secrets.md,
      // "On a computer that cannot confirm you"); replacing one still is.
      else if (!replacing && (await secretAllowsWhere(owner.protected)) === "nowhere")
        this.message = SECRETS_CREW_OFF_WORDS.refused;
      else {
        const metadata = await owner.protected.metadata();
        // An app sign-in is replaced only by signing in again where it was made.
        const kept = metadata.some((entry) => entry.ref === input.ref && !entry.discoverable);
        const ref =
          input.ref ??
          (replacing
            ? undefined
            : newReference(input.label, [
                ...metadata.map((entry) => entry.ref),
                ...(owner.protected.authority()?.rules.map((rule) => rule.secret) ?? []),
                ...owner.protected.history().flatMap((item) => item.secrets),
              ]));
        const written =
          ref && !kept
            ? await owner.protected.putSecret(ref, input.label, value, {
                discoverable: true,
                expectedVersion: input.expectedVersion,
                expectedRevision: input.expectedRevision,
                environment: input.environment,
              })
            : undefined;
        if (written) {
          this.message = SECRETS_WORDS.saved;
          saved = { ref: written.ref, version: written.version };
          // Named among the list read before the write, with this write's own name and place.
          await this.changedHere(replacing ? "replaced" : "added", () =>
            nameOf(
              identitiesOf([
                ...metadata.filter((entry) => entry.ref !== written.ref),
                { ref: written.ref, label: input.label, environment: input.environment },
              ]),
              written.ref,
            ),
          );
        } else {
          const current = (await owner.protected.metadata()).find((entry) => entry.ref === ref);
          this.message =
            ref &&
            ((current?.version ?? 0) !== input.expectedVersion ||
              (current?.revision ?? null) !== input.expectedRevision)
              ? SECRETS_WORDS.stale
              : SECRETS_WORDS.unavailable;
        }
      }
    } catch {
      this.message = SECRETS_WORDS.unavailable;
    } finally {
      value.fill(0);
      this.options.changed();
    }
    const view = await this.view();
    return saved ? { ...view, saved } : view;
  }

  async action(action: SecretAction): Promise<SecretsView> {
    if (action.kind === "answer") {
      this.questionView();
      if (fromAnotherWindow() && action.proof && !askingViewLists(SIGNED_SECRET_REMOVALS))
        return this.view();
      await this.decide(action.pass, "settings", action.proof);
      return this.view();
    }
    const remote = askingView();
    const removal = action.kind === "save-rules" || action.kind === "forget-device";
    if (
      remote &&
      (ONLY_IN_ITS_OWN_WINDOW.has(action.kind) ||
        (removal && !askingViewLists(SIGNED_SECRET_REMOVALS)))
    ) {
      this.message = this.onlyThere();
      return this.view();
    }
    this.message = null;
    /** The card this action brought forward, for its own reply only: another window never follows it. */
    let offered: string | null = null;
    // Starting another Secrets action drops a question still open, and changes nothing.
    this.dropQuestion();
    const owner = await this.ready();
    if (!owner) return this.view();
    if (
      remote &&
      removal &&
      !owner.protected.authority()?.devices.some(({ paired }) => paired === remote)
    ) {
      this.message = this.onlyThere();
      return this.view();
    }
    switch (action.kind) {
      case "backup-recovery":
      case "restore-recovery":
        await this.recoveryAction(owner, action.kind);
        break;
      case "start-over":
        await this.startOver(owner);
        break;
      case "unlock": {
        // Unlock also makes a missing keyring, through the store's own prompt;
        // with no store at all, Check again only reads it again.
        const lacking = await owner.protected.setup();
        const unlocked =
          lacking === "no-store" ? false : this.options.unlock ? await this.options.unlock() : true;
        if (owner.protected.availability !== "available") this.owner = undefined;
        const setup = unlocked ? undefined : await owner.protected.setup();
        this.message = unlocked
          ? null
          : setup
            ? SECRET_ASK_CARD_WORDS.setup(setup, true).title
            : SECRET_ASK_CARD_WORDS.stillLocked(hostPlatform() === "darwin");
        break;
      }
      case "review-use": {
        const group = `use-${action.request}`;
        const id = this.useCards.card(action.request);
        const card = this.options.openCard?.(id);
        if (
          owner.requests.pending(action.request) &&
          card?.actions.length &&
          card.actions.every(({ id: pass }) => this.offers.get(pass)?.group === group)
        ) {
          offered = id;
        } else if (!this.deciding.has(group)) {
          await this.offerUse(owner, action.request);
          if (owner.requests.pending(action.request)) offered = this.useCards.card(action.request);
        }
        break;
      }
      case "cancel-use": {
        const receipt = owner.requests.status(action.request);
        // Read before cancelling: a cancelled use no longer describes what it prepared. Only a
        // feed line from another window reads it.
        const refs =
          receipt && fromAnotherWindow()
            ? receiptView(owner, receipt).secrets.map((secret) => secret.ref)
            : [];
        const cancelled = await owner.requests.cancel(action.request);
        if (receipt?.state === "waiting" && cancelled?.state === "cancelled")
          await this.changedHere("cancelled", () => this.namesOf(owner, refs));
        break;
      }
      case "end-read": {
        const read = owner.protected.readPermissions().find((one) => one.id === action.id);
        owner.protected.endReadAccess(action.id);
        if (read) await this.changedHere("ended", () => this.namesOf(owner, read.secrets));
        break;
      }
      case "end-allowance": {
        const kept = owner.protected.taskAllowances().find((one) => one.id === action.id);
        if (owner.protected.endTaskAllowance({ id: action.id }) && kept)
          await this.changedHere("ended", () =>
            this.namesOf(
              owner,
              kept.secrets.map((secret) => secret.ref),
            ),
          );
        break;
      }
      case "forget": {
        const entries = await owner.protected.metadata();
        // An app sign-in is forgotten by signing out where it was made, never here; a service's
        // entry its saved settings no longer name is left over, and nothing else can forget it.
        const entry = entries.find(
          (one) =>
            one.ref === action.ref &&
            (one.discoverable ||
              (one.consumer !== undefined &&
                this.appServices.namedFor(one.consumer)?.includes(one.ref) === false)),
        );
        // A window on another computer names the first mate's, where the secret is kept.
        const there = fromAnotherWindow() ? (this.options.homeName?.() ?? HOME.the) : undefined;
        if (entry)
          this.askInPlace(
            `forget-${entry.ref}`,
            { kind: "forget", ref: entry.ref },
            SECRET_QUESTION_WORDS.forgetTitle(nameOf(identitiesOf(entries), entry.ref)),
            SECRET_QUESTION_WORDS.forgetLines(there),
            {
              confirm: {
                label: SECRET_QUESTION_WORDS.forget,
                run: async () => {
                  const forgotten = await owner.protected.forgetSecret(
                    entry.ref,
                    entry.version,
                    entry.revision,
                  );
                  this.message = !forgotten
                    ? SECRET_QUESTION_WORDS.notForgotten
                    : there
                      ? SECRET_QUESTION_WORDS.forgottenOn(there)
                      : SECRET_QUESTION_WORDS.forgotten;
                  if (forgotten)
                    await this.changedHere("forgot", () =>
                      nameOf(identitiesOf(entries), entry.ref),
                    );
                },
              },
              keep: SECRET_QUESTION_WORDS.keepSecret,
            },
          );
        break;
      }
      case "forget-device": {
        const authority = owner.protected.authority();
        const device = authority?.devices.find((one) => one.device === action.device);
        if (!authority || !device) break;
        await this.offerRemoval(owner, authority, stopDevice(device), () =>
          this.saveDevices(
            owner,
            (devices) => devices.filter((one) => one.device !== device.device),
            `Stop Secrets approvals from ${device.label}.`,
          ),
        );
        break;
      }
      case "ask-phone":
        this.askedPhones.add(action.paired);
        break;
      case "cancel-phone":
        this.cancelPhone(action.paired);
        break;
      case "copy":
        await this.copy(owner, action);
        break;
      case "clear-copy":
        await this.clearCopy();
        this.message = SECRET_COPY_WORDS.cleared;
        break;
      case "delete-history":
        this.askInPlace(
          "delete-history",
          { kind: "history" },
          SECRET_QUESTION_WORDS.historyTitle,
          SECRET_QUESTION_WORDS.historyLines,
          {
            confirm: {
              label: SECRET_QUESTION_WORDS.deleteHistory,
              run: async () => {
                const result = await owner.protected.clearHistory();
                if (result === "cleared") await this.changedHere("history");
                this.message =
                  result === "cleared"
                    ? SECRET_QUESTION_WORDS.historyDeleted
                    : result === "busy"
                      ? SECRET_QUESTION_WORDS.historyBusy
                      : SECRETS_WORDS.unavailable;
              },
            },
            keep: SECRET_QUESTION_WORDS.keepHistory,
          },
        );
        break;
      case "save-rules": {
        const authority = owner.protected.authority();
        if (!authority) break;
        const entries = await owner.protected.metadata();
        await this.offerDecisions(
          owner,
          withoutKept(authority.rules, entries),
          structuredClone(action.rules),
          entries,
        );
        break;
      }
    }
    this.options.changed();
    const view = await this.view();
    return offered ? { ...view, offeredCard: offered } : view;
  }

  private async recoveryAction(
    owner: Owner,
    kind: "backup-recovery" | "restore-recovery",
  ): Promise<void> {
    const files = this.options.recovery;
    if (!files) {
      this.message = SECRETS_RECOVERY_WORDS.unavailable;
      return;
    }
    if (this.choosingRecovery) {
      this.message = SECRETS_RECOVERY_WORDS.choosing;
      return;
    }
    this.choosingRecovery = true;
    let selected: RecoveryFiles | undefined;
    let restoring = false;
    try {
      if (kind === "backup-recovery") {
        const writer = await files.chooseSave();
        this.message = writer
          ? SECRETS_RECOVERY_WORDS.save[await owner.protected.backupRecovery(writer)]
          : SECRETS_RECOVERY_WORDS.cancelled;
      } else {
        selected = await files.chooseRestore();
        if (!selected) {
          this.message = SECRETS_RECOVERY_WORDS.cancelled;
          return;
        }
        restoring = true;
        const result = await owner.protected.restoreRecovery(selected, () =>
          owner.requests.pauseForRecovery(),
        );
        this.message = SECRETS_RECOVERY_WORDS.restore[result];
        if (result === "restored" || result === "unknown") this.homeReplaced();
      }
    } catch {
      this.message =
        kind === "restore-recovery"
          ? restoring
            ? SECRETS_RECOVERY_WORDS.restore.unknown
            : SECRETS_RECOVERY_WORDS.unreadable
          : SECRETS_RECOVERY_WORDS.save.unknown;
    } finally {
      selected?.archive.fill(0);
      selected?.key.fill(0);
      this.choosingRecovery = false;
    }
  }

  /**
   * Start over where storage needs recovery (docs/secrets.md, "Starting over").
   * It stays on the home, and the owner asks the system to confirm, so no card,
   * crewmate or phone can start over by itself.
   */
  private async startOver(owner: Owner): Promise<void> {
    if (this.choosingRecovery) {
      this.message = SECRETS_RECOVERY_WORDS.choosing;
      return;
    }
    this.choosingRecovery = true;
    try {
      // An owner that opened without its records keeps the reading it opened
      // with. Open again first, as Unlock does, so a data folder or root item
      // that came back is read now, and used rather than replaced.
      const opened = owner.protected.availability === "available";
      if (!opened && this.owner === owner) this.owner = undefined;
      const current = opened ? owner : await this.ready();
      if (!current) {
        this.message = SECRETS_RECOVERY_WORDS.startOver.unavailable;
        return;
      }
      const result = await current.protected.startOver(() => current.requests.pauseForRecovery());
      this.message = SECRETS_RECOVERY_WORDS.startOver[result];
      if (result === "started" || result === "unknown") this.homeReplaced();
    } catch {
      this.message = SECRETS_RECOVERY_WORDS.startOver.unknown;
    } finally {
      this.choosingRecovery = false;
    }
  }

  private async openOwner(initialize = false): Promise<Owner | undefined> {
    const owner = await this.ready(initialize).catch(() => undefined);
    return owner?.protected.availability === "available" ? owner : undefined;
  }

  async sealedState(): Promise<{ home: string; revisions: string[] } | undefined> {
    return (await this.openOwner())?.protected.sealedState();
  }

  /** The values sealed for the copies (`ProtectedSecrets.sealForStandbys`); no card asks. */
  async sealForStandbys<T>(seal: (files: RecoveryFiles, home: string) => T) {
    return (await this.openOwner())?.protected.sealForStandbys(seal) ?? "unavailable";
  }

  /** The owner's side of a move's Secrets (`ProtectedSecrets.confirmMove`, `sealForMove`). */
  async moveOwner(): Promise<import("./protected").MoveOwner | undefined> {
    return (await this.openOwner())?.protected;
  }

  /** Takes a copy's or a move's sealed values as a restore would, where none are kept here or by choice. */
  async adoptStandby(
    files: import("./carriedApprovers").StandbyFiles,
    replaceOwn = false,
  ): Promise<RecoveryRestore | "kept-own"> {
    const owner = this.choosingRecovery ? undefined : await this.openOwner(true);
    const state = await owner?.protected.sealedState();
    if (!owner || !state) return "unavailable";
    if (state.revisions.length > 0 && !replaceOwn) return "kept-own";
    this.choosingRecovery = true;
    try {
      const result = await owner.protected.adoptStandby(
        files,
        () => owner.requests.pauseForRecovery(),
        replaceOwn,
      );
      if (result === "restored" || result === "unknown") this.homeReplaced();
      this.options.changed();
      return result;
    } finally {
      this.choosingRecovery = false;
    }
  }

  /** What another window hears of an act only this computer's own window does. */
  private onlyThere(): string {
    return m.settingsSecretsOnlyThere({ mac: this.options.homeName?.() ?? HOME.the });
  }

  /** The names Settings shows for these secrets, as one list for a feed line. */
  private async namesOf(owner: Owner, refs: readonly string[]): Promise<string> {
    const identities = await savedIdentities(owner);
    return refs.map((ref) => nameOf(identities, ref)).join(", ");
  }

  /** A restore or start-over replaced the home: earlier offers no longer apply, and the next read reopens. */
  private homeReplaced(): void {
    const groups = new Set(
      [...this.offers.values()].filter((offer) => offer.place === "card").map((o) => o.group),
    );
    this.offers.clear();
    this.questions.clear();
    this.owner = undefined;
    for (const group of groups) {
      if (group.startsWith("ask-")) continue;
      try {
        this.options.withdraw(
          `card-secrets-${group}`,
          "Recovery changed protected storage. This earlier choice no longer applies.",
        );
      } catch {
        /* A failed presentation update cannot restore the retired authority. */
      }
    }
    // An ask still waits, but what it replaces is read again from the new home.
    this.asks.homeReplaced();
  }

  /**
   * What a phone reads (docs/secrets.md, "Remote decisions"): its enrollment, and the uses
   * and kept-key brings (`SecretBrings.keyBrings`) waiting now as their cards describe them.
   * Only an enrolled device gets the challenge it signs; no value, rule or other device crosses.
   */
  async approvals(device: string): Promise<SecretApprovals> {
    const view = askingView();
    const owner = await this.ready().catch(() => undefined);
    const authority = owner?.protected.authority();
    const enrolled = authority?.devices.find((one) => one.device === device);
    const saved = owner ? await savedIdentities(owner) : [];
    const nonceFor: ChallengeNonce = (request, digest, expires) =>
      (enrolled && owner?.protected.challenge(request, digest, expires)?.nonce) || null;
    const waiting = owner
      ? owner.requests.receipts().flatMap((receipt) => {
          const pending = owner.requests.pending(receipt.request);
          if (!pending) return [];
          const use = receiptView(owner, receipt);
          const identities = withUse(saved, use.secrets);
          const challenge = enrolled
            ? owner.protected.challenge(receipt.request, pending.digest, pending.expires)
            : undefined;
          return [
            {
              request: receipt.request,
              card: this.useCards.has(receipt.request) ? this.useCards.card(receipt.request) : null,
              digest: pending.digest,
              // The expiry the device signs is its challenge's own.
              expires: challenge?.expires ?? pending.expires,
              nonce: challenge?.nonce ?? null,
              reason: use.reason,
              recipient: use.recipient,
              task: this.ask(owner, receipt.request).task,
              secrets: use.secrets.map(({ ref, label, version, environment }) => ({
                ref,
                label,
                version,
                environment,
                name: nameOf(identities, ref),
              })),
              facts: use.facts,
            },
          ];
        })
      : [];
    return {
      availability: owner
        ? await owner.protected.status()
        : this.options.open
          ? "unavailable"
          : "not-enabled",
      home: authority?.home ?? null,
      device: enrolled
        ? { label: enrolled.label, generation: enrolled.generation, key: enrolled.publicKey }
        : null,
      offered: this.offering(`enroll-${device}`),
      asked: !!view && this.askedPhones.has(view),
      waiting,
      brings: owner ? (this.options.keyBrings?.(nonceFor) ?? []) : [],
    };
  }

  /**
   * A phone offers its approval key. Nothing changes until the captain compares
   * the code on both screens and confirms on this computer; a new key for the
   * same device enrolls it at the next generation.
   */
  async enroll(input: SecretEnrollInput): Promise<SecretApprovals> {
    // The paired device that asks, so its row in Settings -> Devices carries the switch.
    const paired = askingView();
    const owner = await this.ready().catch(() => undefined);
    const current = owner?.protected
      .authority()
      ?.devices.find((one) => one.device === input.device);
    // Only Secrets that are set up and open can take an approval device. The same
    // key offered again from a paired device the home has not linked it to links
    // it, through the same comparison and confirmation as a new key.
    // Enrolling saves under this computer's own confirmation, so one that
    // cannot confirm the person raises no code card it could not carry out.
    if (
      owner &&
      (await owner.protected.status()) === "available" &&
      (await owner.protected.canConfirm()) &&
      approvalKey(input.key) &&
      (current?.publicKey !== input.key || (!!paired && current.paired !== paired))
    ) {
      if (paired) this.offeredFrom.set(input.device, paired);
      else this.offeredFrom.delete(input.device);
      const settled = () => {
        if (paired) this.askedPhones.delete(paired);
        this.offeredFrom.delete(input.device);
      };
      const label = escapeCardText(input.label);
      this.offer(
        `enroll-${input.device}`,
        SECRET_DEVICE_WORDS.enrollTitle(input.label),
        `<p>${label} asks to approve Secrets uses from where it is.</p>
        <p>Check that this code matches the one Infinitary shows on ${label}:</p>
        <p><code class="inf-mono" style="font-size:14px">${approvalCode(input.key)}</code></p>
        <p>If the codes differ, choose Not now.</p>
        <p>Each Allow from ${label} needs its own Face ID, Touch ID, passcode or password, for that one use. It never receives a secret, and your saved decisions still apply.</p>
        ${current && current.publicKey !== input.key ? `<p>This replaces the approvals ${escapeCardText(current.label)} could give before.</p>` : ""}
        <p>The system will ask you to confirm.</p>`,
        [
          {
            label: SECRET_DEVICE_WORDS.confirm,
            run: async () => {
              const saved = await this.saveDevices(
                owner,
                (devices) => {
                  const previous = devices.find((one) => one.device === input.device);
                  return [
                    ...devices.filter((one) => one.device !== input.device),
                    {
                      device: input.device,
                      label: input.label,
                      generation: (previous?.generation ?? 0) + 1,
                      publicKey: input.key,
                      ...(paired ? { paired } : {}),
                    },
                  ];
                },
                `Let ${input.label} approve Secrets uses.`,
              );
              settled();
              this.message = saved
                ? SECRET_DEVICE_WORDS.enrolled(input.label)
                : SECRET_DEVICE_WORDS.unchanged;
            },
          },
          { label: SECRET_DEVICE_WORDS.notNow, run: async () => settled() },
        ],
      );
      this.options.changed();
    }
    return this.approvals(input.device);
  }

  /** A phone's decision on one use: Allow passes only with its enrolled signature; a refusal needs none. */
  async decideRemotely(input: SecretDecisionInput): Promise<SecretDecision> {
    const owner = await this.ready().catch(() => undefined);
    if (!owner) return { state: "unavailable" };
    if (input.kind === "deny") {
      return { state: (await owner.requests.deny(input.request))?.state ?? "unavailable" };
    }
    const decision: RemoteDecision = {
      kind: "remote",
      device: input.device,
      generation: input.generation,
      nonce: input.nonce,
      signature: input.signature,
    };
    // The remote approval does not go through the window's card action.
    const receipt = await owner.requests.approve(input.request, decision, "started", (started) =>
      this.withdrawUseCard(started),
    );
    return { state: receipt?.state ?? "unavailable" };
  }

  /** Rules stay as saved; only the approval devices change, under fresh local confirmation. */
  private async saveDevices(
    owner: Owner,
    change: (devices: ApprovalDevice[]) => ApprovalDevice[],
    reason: string,
  ): Promise<boolean> {
    const authority = owner.protected.authority();
    if (!authority) return false;
    return this.saveAuthority(
      owner,
      authority.rules,
      change(structuredClone(authority.devices)),
      reason,
    );
  }

  /**
   * The next saved decisions and approval devices, under fresh local
   * confirmation. A card shown against an older revision saves nothing.
   */
  private async saveAuthority(
    owner: Owner,
    rules: Rule[],
    devices: ApprovalDevice[],
    reason: string,
    revision?: number,
  ): Promise<boolean> {
    const current = owner.protected.authority();
    if (!current || (revision !== undefined && current.revision !== revision)) return false;
    const proposal = owner.protected.proposeAuthority({
      rules: withoutKept(rules, await owner.protected.metadata()),
      devices,
    });
    if (!proposal) return false;
    const proof = await owner.protected.confirmAuthority(
      proposal.digest,
      this.now() + SECRET_REQUEST_LIFETIME_MS,
      reason,
    );
    return !!proof && (await owner.protected.saveAuthority(proposal.authority, proof)) === "stored";
  }

  async rehearse(input: SecretRehearsalInput): Promise<SecretRehearsal> {
    const owner = await this.ready();
    const result = await owner?.protected.rehearse(input);
    return result
      ? { ...result.evaluation, operation: result.operation, facts: checkedFacts(result.facts, []) }
      : null;
  }

  async exportHistory(): Promise<string | undefined> {
    return (await this.ready())?.protected.exportHistory();
  }

  /** Who asks and what runs, for the card: from the use's checked facts, never the requester's words. */
  private ask(
    owner: Owner,
    request: string,
  ): SecretAsk & { operation: string; operations?: readonly string[] } {
    const task = this.requesters.first(request);
    return secretAskOf(
      owner.protected,
      request,
      task ? (this.options.taskTitle?.(task) ?? null) : null,
    );
  }

  /**
   * The approval card (INF-1690's plan, piece 2; INF-7339's plan, piece 4). Its
   * title names the secrets and the program, or who asks for a service's use;
   * its answers are in `answersForUse`. `revises` names an earlier ask whose card
   * this one replaces in place.
   */
  private async offerUse(
    owner: Owner,
    request: string,
    notice?: string,
    revises?: string,
  ): Promise<void> {
    const saved = await savedIdentities(owner);
    const pending = owner.requests.pending(request);
    if (!pending) return;
    const use = receiptView(owner, { request, state: "waiting" });
    const ask = this.ask(owner, request);
    const words = SECRET_APPROVAL_CARD_WORDS;
    const identities = withUse(saved, use.secrets);
    const names = use.secrets.map((secret) => nameOf(identities, secret.ref));
    const named = secretsNamedWords(names);
    // Allow for this task is offered only where the protected owner marked the
    // use as eligible: a task's ask, on this computer, under no saved rule.
    const forTask = owner.protected.describe(request)?.forTask !== undefined;
    const where = await secretAllowsWhere(owner.protected);
    const actions = answersForUse({
      owner,
      request,
      pending,
      refs: use.secrets.map((secret) => secret.ref),
      ask,
      now: this.now,
      say: (message) => {
        this.message = message;
      },
      reoffer: (message) => this.offerUse(owner, request, message),
      offers: { where, short: use.shortReadEligible, forTask },
    });
    const card = this.useCards.shown(request, revises);
    this.offer(
      `use-${request}`,
      ask.run.kind === "program"
        ? words.titleProgram(names, secretProgramName(ask.run.program))
        : words.title(named, ask.task),
      secretApprovalBody(use, ask, identities, notice, forTask, where),
      actions,
      this.requesters.first(request),
      card,
    );
    // The earlier ask ends once its card shows this one; its crewmate hears it cancelled.
    if (revises) await owner.requests.cancel(revises);
    // A phone reads which card is this use's once the card is up.
    this.options.changed();
  }

  /** The waiting use whose card a new ask of this task revises in place (`UseCards.revisable`). */
  private revisable(owner: Owner, request: string, task: string): string | undefined {
    return this.useCards.revisable(request, task, {
      requester: (one) => this.requesters.first(one),
      waiting: (one) => owner.requests.status(one)?.state === "waiting",
      secrets: (one) =>
        (
          owner.protected.describe(one)?.secrets ??
          owner.protected.describeBrokered(one)?.secrets ??
          []
        ).map((secret) => secret.ref),
    });
  }

  /**
   * A task closed (INF-7339's plan, piece 4): each use still waiting that only
   * closed tasks asked for ends, and every allowance the task held ends.
   * Every task's close reaches here, and each change signal means something
   * in Secrets changed, which its readers act on; a close that ended nothing
   * sends none.
   */
  async taskClosed(task: string): Promise<void> {
    const owner = this.owner;
    if (!owner) return;
    let ended = owner.protected.endTaskAllowance({ task });
    for (const receipt of owner.requests.receipts()) {
      if (receipt.state !== "waiting" || !this.requesters.names(receipt.request, task)) continue;
      const open = this.requesters
        .tasks(receipt.request)
        .some((other) => other !== task && this.options.taskOpen?.(other) !== false);
      if (!open) {
        await owner.requests.cancel(receipt.request);
        ended = true;
      }
    }
    if (ended) this.options.changed();
  }

  private async offerDecisions(
    owner: Owner,
    current: readonly Rule[],
    next: Rule[],
    entries: readonly { ref: string; label: string; environment?: string }[],
  ): Promise<void> {
    const words = SAVED_DECISION_WORDS;
    const named = identitiesOf(entries);
    const same = (a: Rule, b: Rule) =>
      a.id === b.id &&
      a.effect === b.effect &&
      a.secret === b.secret &&
      a.operation === b.operation &&
      a.note === b.note;
    const removed = current.filter((rule) => !next.some((one) => same(one, rule)));
    const kept = next.every((rule) => current.some((one) => same(one, rule)));
    const authority = owner.protected.authority();
    const [rule] = removed;
    if (!kept || removed.length !== 1 || !rule || !authority) {
      this.message = words.onlyRemove;
      return;
    }
    await this.offerRemoval(owner, authority, removeRule(rule, nameOf(named, rule.secret)), () =>
      this.saveAuthority(
        owner,
        next,
        authority.devices,
        "Confirm the exact change to your saved Secrets decisions shown in Infinitary.",
        authority.revision,
      ),
    );
  }

  private async offerRemoval(
    owner: Owner,
    authority: Authority,
    spec: RemovalQuestion,
    local: () => Promise<boolean>,
  ) {
    const { group, about, title, lines, confirm, keep, saved, unchanged } = spec;
    const remote = askingView();
    const target = remote
      ? undefined
      : (await owner.protected.canConfirm())
        ? undefined
        : this.removalMac(authority.devices);
    const next = withoutRemoval(authority, about);
    const signed = remote ? this.signedRemoval(owner, next.rules, next.devices, remote) : undefined;
    if (remote && !signed) return;
    this.askInPlace(
      group,
      about,
      title,
      target
        ? [...lines.slice(0, -1), m.settingsSecretsRemovalOnMac({ mac: target.label })]
        : lines,
      {
        confirm: {
          label: confirm,
          run: async (proof) => {
            if (target) return this.handOffRemoval(owner, target, authority, spec);
            this.message = (signed ? await signed.save(proof) : await local()) ? saved : unchanged;
          },
        },
        keep,
        removal: signed?.challenge,
      },
    );
  }

  private removalMac(devices: ApprovalDevice[] = []) {
    return devices.find(
      (device): device is ApprovalDevice & { paired: string } =>
        !!device.paired && this.options.approvingMac?.(device.paired) === true,
    );
  }

  private handOffRemoval(
    owner: Owner,
    target: ApprovalDevice & { paired: string },
    authority: Authority,
    spec: RemovalQuestion,
  ): void {
    const { about, title, lines, confirm, keep, saved, unchanged } = spec;
    const reachable = this.options.approvingMac?.(target.paired);
    if (reachable && this.liveQuestion(target.paired)) {
      this.message = m.settingsSecretsRemovalMacBusy({ mac: target.label });
      return;
    }
    const next = withoutRemoval(authority, about);
    const signed =
      reachable &&
      owner.protected.authority()?.revision === authority.revision &&
      this.signedRemoval(owner, next.rules, next.devices, target.paired);
    if (!signed) {
      this.message = unchanged;
      return;
    }
    const status = (message: string) => {
      this.said.set("", message);
      this.message = message;
    };
    this.message = m.settingsSecretsRemovalOnMac({ mac: target.label });
    this.askInPlace(
      "handed-off-removal",
      about,
      title,
      lines,
      {
        confirm: {
          label: confirm,
          run: async (proof) => status((await signed.save(proof)) ? saved : unchanged),
        },
        keep,
        onKeep: async () => status(unchanged),
        removal: signed.challenge,
        handedOff: true,
      },
      target.paired,
    );
  }

  private signedRemoval(owner: Owner, rules: Rule[], devices: ApprovalDevice[], paired: string) {
    return owner.protected.proposeAuthorityRemoval(
      { rules, devices },
      paired,
      this.now() + SECRET_REQUEST_LIFETIME_MS,
    );
  }

  offer(
    group: string,
    title: string,
    body: string,
    actions: { label: string; run: () => Promise<void>; kind?: SecretUseAnswer }[],
    taskId?: string,
    card?: string,
  ): void {
    for (const [id, offer] of this.offers) if (offer.group === group) this.offers.delete(id);
    // A use card's pass names its answer, so a window on another computer
    // answers it with that computer's own key (docs/secrets.md, "Remote decisions").
    const offered = actions.map((action) => ({
      ...action,
      id: action.kind ? `${action.kind}:${randomUUID()}` : randomUUID(),
    }));
    for (const action of offered)
      this.offers.set(action.id, {
        group,
        run: action.run,
        place: "card",
        ...(action.kind ? { kind: action.kind } : {}),
      });
    const id = card ?? `card-secrets-${group}`;
    // A use a task asked for is its crewmate's to talk over: a reply under
    // the card reaches it, and the head names its task.
    const asker = taskId ? this.options.taskTitle?.(taskId) : undefined;
    this.options.raise({
      id,
      title,
      body,
      meta: asker ?? FIRSTMATE_CARD_META,
      ...(taskId ? { answeredBy: "crewmate" as const } : {}),
      ...(taskId ? { taskId } : {}),
      actions: offered.map((action, i) => ({
        id: action.id,
        label: action.label,
        ...(i === 0
          ? { default: true, variant: "primary" as const }
          : { variant: "ghost" as const }),
        effect: { kind: "host" as const, op: "secrets-decision" as const, arg: action.id },
      })),
    });
  }

  private askInPlace(
    group: string,
    about: Question["about"],
    title: string,
    lines: readonly string[],
    answers: {
      confirm: { label: string; run: Offer["run"] };
      keep: string;
      removal?: Question["removal"];
      handedOff?: true;
      onKeep?: Offer["run"];
    },
    window = askingWindow(),
  ): void {
    if (!answers.handedOff) this.dropQuestion(window);
    const scoped = window ? `${group}@${window}` : group;
    for (const [id, offer] of this.offers) if (offer.group === scoped) this.offers.delete(id);
    const confirm = randomUUID();
    const keep = randomUUID();
    this.offers.set(confirm, {
      group: scoped,
      run: answers.confirm.run,
      place: "settings",
      window,
    });
    this.offers.set(keep, {
      group: scoped,
      run: answers.onKeep ?? (async () => {}),
      place: "settings",
      window,
    });
    this.questions.set(window, {
      group: scoped,
      about,
      title,
      lines: [...lines],
      confirm: { label: answers.confirm.label, pass: confirm },
      keep: { label: answers.keep, pass: keep },
      ...(answers.removal ? { removal: answers.removal } : {}),
      ...(answers.handedOff ? { handedOff: true } : {}),
    });
  }

  private dropQuestion(window = askingWindow()): void {
    const question = this.questions.get(window);
    if (!question) return;
    for (const [id, offer] of this.offers)
      if (offer.group === question.group) this.offers.delete(id);
    this.questions.delete(window);
  }

  /**
   * Spends one pass, once: a host card's chrome answers a card, and the
   * Settings page answers its own question (`place`). A stale pass after
   * restart, one already spent, or one from the other place is inert.
   */
  async decide(id: string, place: Offer["place"] = "card", proof?: RemoteDecision): Promise<void> {
    const offer = this.offers.get(id);
    if (!offer || offer.place !== place) return;
    // A question asked in one window never answers from another.
    if (offer.window !== undefined && offer.window !== askingWindow()) return;
    // An Allow pressed in a window on another computer needs that computer's
    // own key and confirmation (`inf:secrets:decide`), never this computer's:
    // the pass stays unspent and the use keeps waiting.
    if (offer.kind && offer.kind !== "deny" && askingView()) return;
    for (const [key, sibling] of this.offers)
      if (sibling.group === offer.group) this.offers.delete(key);
    if (this.questions.get(askingWindow())?.group === offer.group)
      this.questions.delete(askingWindow());
    this.message = null;
    const running = offer.run(proof).catch(() => {
      this.message = SECRETS_WORDS.unavailable;
    });
    this.deciding.set(offer.group, running);
    try {
      await running;
    } finally {
      if (this.deciding.get(offer.group) === running) this.deciding.delete(offer.group);
    }
    this.options.changed();
  }

  /**
   * One task's command. Discovery is global: every crewmate lists the same
   * catalog of secrets the captain added, metadata only, and listing grants
   * no use. The task names its own receipts and inbox, never authority.
   */
  commandFor(context: { task: string }): SecretsCommand {
    return {
      receipts: () =>
        (this.owner?.requests.receipts() ?? []).filter((receipt) =>
          this.requesters.names(receipt.request, context.task),
        ),
      list: async () => (await this.ready())?.protected.list() ?? [],
      // The crew's pre-check: the same checks a request meets, with no card or record.
      check: async (input: UseCheckInput): Promise<UseCheck> => {
        const owner = await this.ready();
        if (!owner) return { problem: "unavailable" };
        return owner.requests.check(structuredClone(input), { task: context.task });
      },
      inject: async (input: Injection) => {
        const copied = structuredClone(input);
        if (!validInjection(copied)) throw new Error("Invalid injection request.");
        const owner = await this.ready();
        if (!owner) return { request: copied.id, state: "unavailable" as const };
        const receipt = await owner.requests.inject(
          { ...copied, id: taskIntent(context.task, copied.id) },
          { task: context.task },
        );
        this.track(owner, receipt, context.task);
        if (receipt.state === "waiting")
          await this.offerUse(
            owner,
            receipt.request,
            undefined,
            this.revisable(owner, receipt.request, context.task),
          );
        return receipt;
      },
      status: async (request: string) => (await this.ready())?.requests.status(request),
      ask: (input: SecretAskInput) => this.askToKeep(context.task, input),
      cancelAsk: (id: string) => this.cancelAsk(context.task, id),
      cancel: async (request: string) => {
        const owner = await this.ready();
        // The caller receives its cancellation directly; other requesters still need the result.
        this.requesters.left(request, context.task);
        return owner?.requests.cancel(request);
      },
    };
  }

  elsewhere(
    context: { task: string; computer: UseComputer },
    input: PlacedSecretUseInput,
  ): Promise<PlacedSecretUseAnswer> {
    return this.usesElsewhere.elsewhere(context, input);
  }

  take(
    context: { task: string; computer: UseComputer },
    request: string,
    call: string,
  ): Promise<PlacedSecretTakeAnswer> {
    return this.usesElsewhere.take(context, request, call);
  }

  elsewhereGone(context: { task: string; computer: string }): void {
    this.usesElsewhere.elsewhereGone(context);
  }

  askToKeep(task: string | null, input: SecretAskInput): Promise<SecretAskAnswer> {
    return this.asks.askToKeep(task, input);
  }

  /**
   * A task's ask to keep a secret from a computer that runs work, or its
   * withdrawal (docs/secrets.md, "Asking to keep a secret"): the same ask as
   * one from here, keyed by the task, raised on this computer's own card. The
   * task is the work route's own, never the request's words, and whether the
   * captain kept it reaches that task's inbox once.
   */
  async askElsewhere(task: string, input: PlacedSecretAskInput): Promise<PlacedSecretAskAnswer> {
    if (input.op === "cancel") return { withdrawn: this.cancelAsk(task, input.id) };
    const { op: _op, ...ask } = input;
    return { ask: await this.askToKeep(task, ask) };
  }

  firstMateAsks() {
    return {
      ask: (input: SecretAskInput) => this.askToKeep(null, input),
      cancel: (id: string) => this.cancelAsk(null, id),
    };
  }

  cancelAsk(task: string | null, id: string): boolean {
    return this.asks.cancelAsk(task, id);
  }

  resumeAsks(): Promise<void> {
    return this.asks.resumeAsks();
  }

  /** Keep on an ask card, with the values typed on it (`SecretAsks.keep`). */
  keep(input: SecretKeepInput): Promise<SecretKeep> {
    return this.asks.keep(input);
  }

  registerBroker(broker: SecretBroker): void {
    this.appServices.registerBroker(broker);
  }

  broker(input: BrokeredUse, task?: string): Promise<UseReceipt> {
    return this.appServices.broker(input, task);
  }

  takeBrokerResult(request: string): Promise<unknown> {
    return this.appServices.takeBrokerResult(request);
  }

  use(input: BrokeredUse): Promise<{ state: UseState; result?: unknown }> {
    return this.appServices.use(input);
  }

  keepHidden(input: HiddenEntryInput): Promise<string | undefined> {
    return this.appServices.keepHidden(input);
  }

  reference(label: string): Promise<string | undefined> {
    return this.appServices.reference(label);
  }

  programKeys(): Promise<string[] | undefined> {
    return this.appServices.programKeys();
  }

  forgetHidden(ref: string): Promise<boolean> {
    return this.appServices.forgetHidden(ref);
  }
}
