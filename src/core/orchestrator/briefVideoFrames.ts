import { randomUUID } from "node:crypto";
import type { AttachmentRef } from "@shared/attachments";
import type { TurnImage } from "@shared/cards";
import { keepImages } from "../attachments";
import { FRAMES_PER_SHEET, isVideoName, videoFrameSheets } from "../videoFrames";

/**
 * The frames of each video the captain attached that ride a crewmate's
 * brief (docs/task-capture.md, "Videos ride as frames"): the sheets fill
 * only the picture places the captain's own pictures leave in the first
 * turn, each kept as the app's copy so a retried first turn carries them
 * too, and one line per video says what the crewmate sees and where the
 * video itself is. Served to a model, so its words are English.
 */
export async function briefVideoFrames(
  files: readonly { name: string; path: string }[],
  places: number,
  sheetsOf: typeof videoFrameSheets = videoFrameSheets,
): Promise<{ riding: AttachmentRef[]; images: TurnImage[]; lines: string[] }> {
  const riding: AttachmentRef[] = [];
  const images: TurnImage[] = [];
  const lines: string[] = [];
  let free = Math.max(0, places);
  for (const file of files.filter((candidate) => isVideoName(candidate.name))) {
    if (free === 0) {
      // i18n-exempt: served to a model, never shown to a person
      lines.push(
        `No frames of ${file.name} ride with this brief: the captain's pictures fill its turn. The video itself is in your hand-over folder.`,
      );
      continue;
    }
    const frames = await sheetsOf(file.path, free);
    if (!frames.ok) {
      // i18n-exempt: served to a model, never shown to a person
      lines.push(
        frames.reason === "no-ffmpeg"
          ? `No frames of ${file.name} ride with this brief: this computer has no FFmpeg to read the video. The video itself is in your hand-over folder.`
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
      `Frames of ${file.name} (${frames.durationSeconds.toFixed(1)} s long): ${pictures} with this brief, ${FRAMES_PER_SHEET} frames to a picture, read left to right then top to bottom, taken at ${taken} seconds. They sample the video; the video itself, every moment at full size, is in your hand-over folder.`,
    );
  }
  return { riding, images, lines };
}
