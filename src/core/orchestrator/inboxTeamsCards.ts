import { createHash } from "node:crypto";
import { escapeHtml } from "@shared/cardBodyMarkup";
import { formatDateTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { TeamsScheduledNotice } from "../integrations/providers/teamsScheduledNotice";
import type { HostCardStack } from "./hostCardStack";

export const INBOX_TEAMS_CARD_PREFIX = "card-inbox-teams-";

export function inboxTeamsCardPrefix(generation: string): string {
  return `${INBOX_TEAMS_CARD_PREFIX}${generation}-`;
}

/** Missing or unreadable key files do not prove the connection was deleted. */
export function sweepInboxTeamsCards(
  inbox: { noticeGeneration(): string | undefined; noticesDeleted(): boolean },
  erase: (prefix: string, keepPrefix?: string) => void,
  cleaned: string | null | undefined,
): string | null | undefined {
  const generation = inbox.noticeGeneration() ?? (inbox.noticesDeleted() ? null : undefined);
  if (generation === undefined || generation === cleaned) return cleaned;
  erase(
    INBOX_TEAMS_CARD_PREFIX,
    generation === null ? undefined : inboxTeamsCardPrefix(generation),
  );
  return generation;
}

export function keepInboxTeamsCard(
  cards: Pick<HostCardStack, "keepHostNote">,
  generation: string,
  seq: number,
  notice: TeamsScheduledNotice,
): string | undefined {
  const job = createHash("sha256").update(notice.jobId).digest("base64url");
  const id = `${inboxTeamsCardPrefix(generation)}${job}`;
  const held = notice.outcome === "not_sent";
  const title = held ? m.cardTeamsNotSent() : m.cardTeamsDeliveryUnknown();
  const when = formatDateTime(new Date(notice.scheduledAt), {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const reason = held ? m.cardTeamsRenewalPaused() : m.cardTeamsPostUnconfirmed();
  const body =
    `<p data-inbox-notice-seq="${seq}">${escapeHtml(reason)}</p><dl>` +
    `<dt>${escapeHtml(m.cardTeamsDestination())}</dt><dd><bdi>${escapeHtml(notice.destination)}</bdi></dd>` +
    `<dt>${escapeHtml(m.cardTeamsDue())}</dt><dd>${escapeHtml(when)}</dd></dl>`;
  const kept = cards.keepHostNote({ id, title, meta: m.cardTeamsMeta(), body }, (saved) => {
    const prefix = /^<p data-inbox-notice-seq="(\d+)"/;
    const earlier = Number(prefix.exec(saved.body)?.[1]);
    return (
      Number.isSafeInteger(earlier) &&
      seq > earlier &&
      (saved.title !== title || saved.body.replace(prefix, "") !== body.replace(prefix, ""))
    );
  });
  return kept ? id : undefined;
}
