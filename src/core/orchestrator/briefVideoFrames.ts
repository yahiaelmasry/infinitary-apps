import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import type { AttachmentRef } from "@shared/attachments";
import type { TurnImage } from "@shared/cards";
import { keepImages } from "../attachments";
import type { MessageFile } from "../overflow";
import { LOCAL_MACHINE_ID } from "../session/session";
import { FRAMES_PER_SHEET, isVideoName, videoFrameSheets } from "../videoFrames";

/**
 * A video to frame: a kept copy handed over whole, or a larger file that
 * stays on the first mate's computer at `path`, which its own line names.
 */
export type VideoFile = { name: string; path: string; stays?: true };

/**
 * The frames of each video the captain attached that ride a crewmate's
 * brief (docs/task-capture.md, "Videos ride as frames"): the sheets fill
 * only the picture places the captain's own pictures leave in the first
 * turn, each kept as the app's copy so a retried first turn carries them
 * too, and one line per video says what the crewmate sees and where the
 * video itself is. Served to a model, so its words are English.
 */
export async function briefVideoFrames(
  files: readonly VideoFile[],
  places: number,
): Promise<{ riding: AttachmentRef[]; images: TurnImage[]; lines: string[] }> {
  const riding: AttachmentRef[] = [];
  const images: TurnImage[] = [];
  const lines: string[] = [];
  let free = Math.max(0, places);
  for (const file of files.filter((candidate) => isVideoName(candidate.name))) {
    // i18n-exempt: served to a model, never shown to a person
    const where = file.stays
      ? "stays on the first mate's computer, as its own line here says"
      : "is in your hand-over folder";
    if (free === 0) {
      // i18n-exempt: served to a model, never shown to a person
      lines.push(
        `No frames of ${file.name} ride with this brief: earlier pictures fill its turn. The video itself ${where}.`,
      );
      continue;
    }
    const frames = await videoFrameSheets(file.path, free);
    if (!frames.ok) {
      // i18n-exempt: served to a model, never shown to a person
      lines.push(
        frames.reason === "no-ffmpeg"
          ? `No frames of ${file.name} ride with this brief: the first mate's computer has no FFmpeg to read the video. The video itself ${where}.`
          : `No frames of ${file.name} ride with this brief: FFmpeg could not read it as a video.`,
      );
      continue;
    }
    const sheets = frames.sheets.map((sheet, index) => ({
      ...sheet.image,
      // i18n-exempt: a picture's file name, served to a model
      name: `${file.name.slice(0, 80)} frames ${index + 1}.jpg`,
    }));
    const kept = keepImages(randomUUID(), sheets);
    riding.push(...kept);
    images.push(...sheets);
    free -= kept.length;
    const taken = frames.sheets.flatMap((sheet) => sheet.seconds).join(", ");
    // i18n-exempt: served to a model, never shown to a person
    const pictures = kept.length === 1 ? "1 picture rides" : `${kept.length} pictures ride`;
    // i18n-exempt: served to a model, never shown to a person
    lines.push(
      `Frames of ${file.name} (${frames.durationSeconds.toFixed(1)} s long): ${pictures} with this brief, ${FRAMES_PER_SHEET} frames to a picture, read left to right then top to bottom, taken at ${taken} seconds. They sample the video; the video itself, every moment at full size, ${where}.`,
    );
  }
  return { riding, images, lines };
}

type ReferencedFile = Extract<MessageFile, { kind: "reference" }>;

/**
 * Whether a video too large to keep a copy of is framed where it stays:
 * only on the first mate's computer, which makes the frames, and only while
 * it is still the size its message recorded.
 */
export function framedInPlace(file: ReferencedFile): boolean {
  if (file.computerId !== LOCAL_MACHINE_ID || !isVideoName(file.name)) return false;
  try {
    return statSync(file.path).size === file.bytes;
  } catch {
    return false;
  }
}

/** The line for each referenced video on another computer, whose frames no brief can read. */
export function framesElsewhereLines(refs: readonly ReferencedFile[]): string[] {
  return refs
    .filter((file) => isVideoName(file.name) && file.computerId !== LOCAL_MACHINE_ID)
    .map(
      (file) =>
        // i18n-exempt: served to a model, never shown to a person
        `No frames of ${file.name} ride with this brief: it stays on ${file.computer}, and frames are made only from a video on the first mate's computer. Copy it as its own line here says, then take frames from it yourself if you need them.`,
    );
}
