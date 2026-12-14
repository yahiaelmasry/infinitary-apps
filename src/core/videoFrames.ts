import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { hostEnv } from "./hostEnv";
import { findOnPathLater } from "./userBin";

/**
 * Frames of a video the captain attached, for a model that takes pictures
 * but not video (docs/task-capture.md, "Videos ride as frames"). The Codex
 * backend refuses OpenAI's native `video_read` tool ("Unsupported tool type:
 * video_read", measured December 2026), so no Codex model can be handed the
 * video itself; evenly spaced frames, laid out four to a sheet, ride the
 * brief as pictures instead. The decoder is the person's own FFmpeg on the
 * host search path: Infinitary ships none, as it ships no Codex CLI.
 */

/** The file endings read as a video: the containers FFmpeg opens and people send. */
export const VIDEO_EXTENSIONS: readonly string[] = [".mp4", ".m4v", ".mov", ".webm", ".mkv"];

export function isVideoName(name: string): boolean {
  return VIDEO_EXTENSIONS.includes(extname(name).toLowerCase());
}

/** Frames on one sheet, read left to right, top to bottom. */
export const FRAMES_PER_SHEET = 4;
const TILE_COLUMNS = 2;
/** A frame's longest side on its sheet, so a 2x2 sheet stays within the 2048 px a provider keeps. */
const TILE_LONG_SIDE = 960;
/** One video's sheets at most: every later request of the session sends them again. */
export const MAX_SHEETS_PER_VIDEO = 2;
const DECODE_DEADLINE_MS = 60_000;

export type FrameSheet = {
  image: { mimeType: "image/jpeg"; data: string };
  /** Where each frame on the sheet was taken, in seconds from the start. */
  seconds: number[];
};

export type VideoFrames =
  | { ok: true; durationSeconds: number; sheets: FrameSheet[] }
  | { ok: false; reason: "no-ffmpeg" | "unreadable" };

type Run = (file: string, args: readonly string[]) => Promise<{ code: number; stderr: string }>;

const run: Run = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { env: hostEnv(), timeout: DECODE_DEADLINE_MS, maxBuffer: 16 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
        resolve({ code, stderr: String(stderr) });
      },
    );
  });

function seconds(clock: string): number {
  const [h, m, s] = clock.split(":").map(Number);
  return (h ?? 0) * 3600 + (m ?? 0) * 60 + (s ?? 0);
}

/**
 * The video's length: the container's own Duration line, or, for a
 * recording that states none (a browser's WebM often does not), the last
 * time a full decode of its picture track reached.
 */
async function durationOf(ffmpeg: string, path: string): Promise<number | undefined> {
  const header = await run(ffmpeg, ["-hide_banner", "-nostdin", "-i", path]);
  if (!/Stream #\S+.*: Video:/.test(header.stderr)) return undefined;
  const stated = /Duration: (\d+:\d{2}:\d{2}(?:\.\d+)?)/.exec(header.stderr)?.[1];
  if (stated && seconds(stated) > 0) return seconds(stated);
  const decoded = await run(ffmpeg, [
    "-hide_banner",
    "-nostdin",
    "-i",
    path,
    "-map",
    "0:v:0",
    "-f",
    "null",
    "-",
  ]);
  const times = [...decoded.stderr.matchAll(/time=(\d+:\d{2}:\d{2}(?:\.\d+)?)/g)];
  const last = times.at(-1)?.[1];
  return last && seconds(last) > 0 ? seconds(last) : undefined;
}

/**
 * Up to `sheetsAllowed` sheets (at most `MAX_SHEETS_PER_VIDEO`) of frames
 * spread evenly over the video, about one a second for a short one. Never
 * throws: a missing FFmpeg or a file it cannot read is a reason.
 */
export async function videoFrameSheets(
  path: string,
  sheetsAllowed: number,
  options: { ffmpeg?: string } = {},
): Promise<VideoFrames> {
  const ffmpeg = options.ffmpeg ?? (await findOnPathLater("ffmpeg", hostEnv()));
  if (!ffmpeg) return { ok: false, reason: "no-ffmpeg" };
  const durationSeconds = await durationOf(ffmpeg, path);
  if (durationSeconds === undefined) return { ok: false, reason: "unreadable" };
  const sheetCount = Math.max(
    1,
    Math.min(
      Math.min(sheetsAllowed, MAX_SHEETS_PER_VIDEO),
      Math.ceil(durationSeconds / FRAMES_PER_SHEET),
    ),
  );
  const frames = sheetCount * FRAMES_PER_SHEET;
  const step = durationSeconds / frames;
  const dir = await mkdtemp(join(tmpdir(), "infinitary-frames-"));
  try {
    // The fps filter keeps the frame showing at each multiple of `step`,
    // starting from the first; `tile` lays each four onto one sheet.
    const filter = [
      `fps=fps=${frames}/${durationSeconds}:round=down`,
      `scale='min(${TILE_LONG_SIDE},iw)':'min(${TILE_LONG_SIDE},ih)':force_original_aspect_ratio=decrease`,
      `tile=${TILE_COLUMNS}x${FRAMES_PER_SHEET / TILE_COLUMNS}:padding=8:color=white`,
    ].join(",");
    const made = await run(ffmpeg, [
      "-hide_banner",
      "-nostdin",
      "-i",
      path,
      "-map",
      "0:v:0",
      "-vf",
      filter,
      "-frames:v",
      String(sheetCount),
      "-q:v",
      "3",
      join(dir, "sheet-%02d.jpg"),
    ]);
    const files = (await readdir(dir)).filter((file) => file.endsWith(".jpg")).sort();
    if (made.code !== 0 || files.length === 0) return { ok: false, reason: "unreadable" };
    const sheets: FrameSheet[] = [];
    for (const [index, file] of files.slice(0, sheetCount).entries()) {
      const data = (await readFile(join(dir, file))).toString("base64");
      sheets.push({
        image: { mimeType: "image/jpeg", data },
        seconds: Array.from(
          { length: FRAMES_PER_SHEET },
          (_, frame) => Math.round((index * FRAMES_PER_SHEET + frame) * step * 10) / 10,
        ),
      });
    }
    return { ok: true, durationSeconds, sheets };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
