import { z } from "zod";

const id = /^[A-Za-z0-9._:@/+-]{1,128}$/;
const notice = z
  .strictObject({
    type: z.literal("teams.scheduled-notice"),
    version: z.literal(1),
    jobId: z.string().regex(/^[A-Za-z0-9._+-]{1,96}$/),
    requestId: z.string().regex(id),
    destination: z
      .string()
      .max(512)
      .refine((text) => text.trim().length > 0),
    scheduledAt: z.iso.datetime({ offset: true }),
    outcome: z.enum(["not_sent", "unknown"]),
    reason: z.enum(["renewal_paused", "post_unconfirmed"]),
  })
  .refine((value) => (value.outcome === "not_sent") === (value.reason === "renewal_paused"));

export type TeamsScheduledNotice = z.infer<typeof notice>;

/** Reserved envelopes stay out of ordinary Automation, even if they fail validation. */
export function teamsScheduledNotice(line: {
  text: string;
  source?: string;
  request_id?: string;
}): TeamsScheduledNotice | false | undefined {
  const reserved = line.source === "teams-local" && line.request_id?.startsWith("teams-local:");
  if (typeof line.text !== "string") return reserved ? false : undefined;
  const split = line.text.indexOf("\n");
  if (split < 0) return reserved ? false : undefined;
  const envelope = line.text.slice(split + 1);
  if (!line.text.slice(0, split).trim() || envelope.length > 4096 || /[\r\n]/.test(envelope))
    return reserved ? false : undefined;
  try {
    const value: unknown = JSON.parse(envelope);
    if (
      !reserved &&
      !(
        value &&
        typeof value === "object" &&
        "type" in value &&
        value.type === "teams.scheduled-notice"
      )
    )
      return undefined;
    const parsed = notice.safeParse(value);
    if (
      !parsed.success ||
      !reserved ||
      parsed.data.requestId !== line.request_id ||
      !parsed.data.requestId.startsWith(`teams-local:${parsed.data.jobId}`) ||
      !Number.isFinite(Date.parse(parsed.data.scheduledAt))
    )
      return false;
    const suffix = parsed.data.requestId.slice(`teams-local:${parsed.data.jobId}`.length);
    if (suffix && !/^:[A-Za-z0-9._+-]+$/.test(suffix)) return false;
    return parsed.data;
  } catch {
    return reserved ? false : undefined;
  }
}
