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
  if (typeof line.text !== "string") return undefined;
  const split = line.text.indexOf("\n");
  if (split < 0) return undefined;
  const envelope = line.text.slice(split + 1);
  const fromSender = line.source === "teams-local";
  const reserved =
    envelope.includes('"teams.scheduled-notice"') ||
    (fromSender &&
      line.request_id?.startsWith("teams-local:") &&
      envelope.trimStart().startsWith("{"));
  if (!reserved) return undefined;
  if (!line.text.slice(0, split).trim() || envelope.length > 4096 || /[\r\n]/.test(envelope))
    return false;
  try {
    const parsed = notice.safeParse(JSON.parse(envelope));
    if (
      !parsed.success ||
      !fromSender ||
      parsed.data.requestId !== line.request_id ||
      !parsed.data.requestId.startsWith(`teams-local:${parsed.data.jobId}`) ||
      !Number.isFinite(Date.parse(parsed.data.scheduledAt))
    )
      return false;
    const suffix = parsed.data.requestId.slice(`teams-local:${parsed.data.jobId}`.length);
    if (suffix && !/^:[A-Za-z0-9._+-]+$/.test(suffix)) return false;
    return parsed.data;
  } catch {
    return false;
  }
}
