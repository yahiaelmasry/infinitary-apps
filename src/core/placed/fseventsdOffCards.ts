import { escapeHtml } from "@shared/cardBodyMarkup";
import type { Card } from "@shared/cards";
import { FSEVENTSD_AUTO_OFF_OP } from "@shared/hostOps";
import * as m from "@shared/i18n/messages.generated";
import type { ComputerResourcesView, FseventsdAutoOffResult } from "@shared/resources";
import { offLine } from "./fseventsdCards";

type CardInput = Omit<Card, "author" | "priority" | "status" | "createdAt" | "replies">;
type ComputerId = string | null;
export type OptedIn = { computerId: ComputerId; name: string };
type OffCard = {
  id: string;
  computerId: ComputerId;
  name: string;
  state: "ready" | "asking" | "cancelled" | "failed";
  /** Whether the last offer showed Turn off: a work Mac can take the order only once it is in reach. */
  turnOff?: boolean;
};

const PREFIX = "file-events-off:";

/**
 * Turning Computer cleanup off offers to remove each opted-in Mac's automatic
 * restart job, behind an administrator prompt on that Mac (docs/fseventsd.md,
 * opening section). With the watch off no reading arrives, so the Macs to ask
 * are the ones the last readings named on, kept across restarts.
 */
export class FseventsdOffCards {
  private readonly cards = new Map<ComputerId, OffCard>();

  constructor(
    private readonly options: {
      raise: (card: CardInput, options?: { note?: boolean }) => void;
      withdraw: (id: string) => void;
      chosen: (id: string) => string | undefined;
      watched: () => boolean;
      optedIn: () => OptedIn[];
      /** A name keeps the computer as opted in; undefined forgets it. */
      keepOptedIn: (computerId: ComputerId, name?: string) => void;
      canTurnOff: (computerId: ComputerId) => boolean;
      inFrontOf: (computerId: ComputerId) => boolean;
      turnOff: (computerId: ComputerId) => Promise<FseventsdAutoOffResult>;
      homeName?: () => string | undefined;
      /** Wall clock; each time the watch goes off asks afresh, under a new card. */
      clock?: () => number;
    },
  ) {}

  restore(cards: Iterable<Card>): void {
    for (const card of cards)
      if (card.author === "host" && card.id.startsWith(PREFIX)) this.options.withdraw(card.id);
  }

  observe({ computers }: ComputerResourcesView): void {
    if (this.options.watched()) {
      this.remember(computers);
      for (const card of [...this.cards.values()]) {
        if (card.state === "asking") continue;
        this.cards.delete(card.computerId);
        this.options.withdraw(card.id);
      }
      return;
    }
    for (const { computerId, name } of this.options.optedIn()) {
      const card = this.cards.get(computerId);
      if (!card) {
        const clock = this.options.clock ?? Date.now;
        const fresh: OffCard = {
          id: `${PREFIX}${computerId ?? "home"}:${clock()}`,
          computerId,
          name,
          state: "ready",
        };
        this.cards.set(computerId, fresh);
        this.offer(fresh);
      } else if (card.state !== "asking" && this.options.chosen(card.id) === "keep") {
        // A Mac the person chose to leave on is not asked again until a reading names it on.
        this.cards.delete(computerId);
        this.options.keepOptedIn(computerId);
      } else if (card.state !== "asking" && card.turnOff !== this.options.canTurnOff(computerId)) {
        this.offer(card);
      }
    }
  }

  private remember(computers: ComputerResourcesView["computers"]): void {
    const known = new Map(this.options.optedIn().map((entry) => [entry.computerId, entry.name]));
    for (const { computerId, label, reading } of computers) {
      if (reading.status !== "fresh") continue;
      const automatic = reading.observation.fseventsd?.automatic;
      if (!automatic) continue;
      const name =
        computerId === null ? (this.options.homeName?.() ?? m.placeThisComputer()) : label;
      if (automatic.on && known.get(computerId) !== name)
        this.options.keepOptedIn(computerId, name);
      else if (!automatic.on && known.has(computerId)) this.options.keepOptedIn(computerId);
    }
  }

  private lookup(id: string | undefined): OffCard | undefined {
    return [...this.cards.values()].find((card) => card.id === id);
  }

  /** Refuse before the card closes if its button cannot show the prompt where it was pressed. */
  check(id: string | undefined): void {
    const card = this.lookup(id);
    if (!card || card.state === "asking" || this.options.watched())
      throw new Error(m.fseventsdOffChanged());
    if (!this.options.canTurnOff(card.computerId) || !this.options.inFrontOf(card.computerId))
      throw new Error(m.fseventsdOffThere({ computer: card.name }));
  }

  async start(id: string | undefined): Promise<void> {
    const card = this.lookup(id);
    if (!card) return;
    this.check(id);
    card.state = "asking";
    this.offer(card);
    const result = await this.options
      .turnOff(card.computerId)
      .catch((): FseventsdAutoOffResult => "failed");
    if (this.cards.get(card.computerId) !== card) return;
    if (result === "off") {
      this.cards.delete(card.computerId);
      this.options.keepOptedIn(card.computerId);
      this.options.raise(
        {
          id: card.id,
          meta: "Infinitary",
          title: m.fseventsdTurnedOffTitle({ computer: card.name }),
          body: `<p class="inf-panel">${escapeHtml(m.fseventsdTurnedOff({ computer: card.name }))}</p>`,
          actions: [],
        },
        { note: true },
      );
      return;
    }
    card.state = result;
    if (this.options.watched()) {
      this.cards.delete(card.computerId);
      this.options.withdraw(card.id);
      return;
    }
    this.offer(card);
  }

  private offer(card: OffCard): void {
    const text = escapeHtml;
    const { id, name, state } = card;
    const status =
      state === "asking"
        ? m.fseventsdTurningOff()
        : state === "cancelled"
          ? m.fseventsdOffCancelled()
          : state === "failed"
            ? m.fseventsdNotOff()
            : undefined;
    const asking = state === "asking";
    if (!asking) card.turnOff = this.options.canTurnOff(card.computerId);
    this.options.raise(
      {
        id,
        meta: "Infinitary",
        title: m.fseventsdStillOnTitle({ computer: name }),
        body: `<p>${text(m.fseventsdStillOn({ computer: name }))}</p>${status ? `<p role="status">${text(status)}</p>` : ""}${asking ? "" : offLine(name)}`,
        actions: asking
          ? []
          : [
              ...(card.turnOff
                ? [
                    {
                      id: "turn-off",
                      label: m.fseventsdAutomaticOffTitle(),
                      default: true,
                      effect: { kind: "host" as const, op: FSEVENTSD_AUTO_OFF_OP, arg: id },
                    },
                  ]
                : []),
              {
                id: "keep",
                label: m.fseventsdKeepOn(),
                ...(card.turnOff ? {} : { default: true }),
              },
            ],
      },
      { note: asking },
    );
  }
}
