import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { attachmentPath, initAttachmentsDir, keepFiles, keepImages } from "../attachments";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { LOCAL_MACHINE_ID } from "../session/session";
import { programOnSearchPath } from "../userBin";
import { briefCarriesPictures, CrewBrief } from "./crewBrief";

// The goal this covers: a video the captain attaches reaches a crewmate's
// model, which on Codex cannot take video (the backend refuses video_read),
// as frames it can see.
const ffmpeg = programOnSearchPath("ffmpeg", hostEnv(), hostPlatform());

/**
 * A QuickTime movie, the container a Mac's screen recording comes in: red
 * for `redSeconds`, then blue for `blueSeconds`, 320x240 at 10 frames a
 * second, so frame k is taken at k/10 seconds.
 */
function redThenBlueMovie(dir: string, redSeconds = 2, blueSeconds = 2): string {
  const path = join(dir, `screen-${redSeconds}-${blueSeconds}.mov`);
  execFileSync(ffmpeg as string, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=red:s=320x240:d=${redSeconds}:r=10`,
    "-f",
    "lavfi",
    "-i",
    `color=blue:s=320x240:d=${blueSeconds}:r=10`,
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0",
    "-c:v",
    "mpeg4",
    "-q:v",
    "2",
    path,
  ]);
  return path;
}

/** A 64x48 picture of one colour standing in for one the captain sent; each colour is a different picture. */
function captainPicture(
  dir: string,
  colour: string,
): { mimeType: string; data: string; name: string } {
  const name = `captain-${colour}.png`;
  const path = join(dir, name);
  execFileSync(ffmpeg as string, [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=${colour}:s=64x48:d=0.1`,
    "-frames:v",
    "1",
    path,
  ]);
  return { mimeType: "image/png", data: readFileSync(path).toString("base64"), name };
}

function keptMovie(movie: string, name = "screen.mov") {
  const [kept] = keepFiles(randomUUID(), [{ name, data: readFileSync(movie).toString("base64") }]);
  if (!kept) throw new Error("the movie was not kept");
  return kept;
}

/** The colour at the middle of each frame on a 2x2 sheet of 320x240 frames with 8 px between them. */
function tileColours(sheetJpeg: Buffer, dir: string): string[] {
  const file = join(dir, `${randomUUID()}.jpg`);
  writeFileSync(file, sheetJpeg);
  const width = 320 * 2 + 8;
  const rgb = execFileSync(ffmpeg as string, [
    "-v",
    "error",
    "-i",
    file,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-",
  ]);
  const centres = [
    [160, 120],
    [160 + 328, 120],
    [160, 120 + 248],
    [160 + 328, 120 + 248],
  ];
  return centres.map(([x = 0, y = 0]) => {
    const at = (y * width + x) * 3;
    const [r = 0, g = 0, b = 0] = [rgb[at], rgb[at + 1], rgb[at + 2]];
    if (r > 180 && g < 70 && b < 70) return "red";
    if (b > 180 && r < 70 && g < 70) return "blue";
    return `rgb(${r},${g},${b})`;
  });
}

/**
 * A video too large to keep a copy of, as a message records it: a reference
 * to where it stays, on the first mate's computer or another one.
 */
function referencedMovie(
  movie: string,
  name: string,
  computer = { computer: "home", computerId: LOCAL_MACHINE_ID },
) {
  const [kept] = keepFiles(
    randomUUID(),
    [
      {
        kind: "reference",
        name,
        path: movie,
        bytes: statSync(movie).size,
        sha256: createHash("sha256").update(readFileSync(movie)).digest("hex"),
      },
    ],
    computer,
  );
  if (!kept) throw new Error("the movie was not referenced");
  return kept;
}

function briefFor(dir: string) {
  return new CrewBrief(
    {
      tasks: {
        get: () => undefined,
        graph: { discoveredOrigins: () => [], replacedPredecessors: () => [] },
        capture: { pictures: () => [], messageFiles: () => [] },
      } as unknown as ConstructorParameters<typeof CrewBrief>[0]["tasks"],
      machines: {
        sourceFile: true,
        takesHandover: () => true,
      } as unknown as ConstructorParameters<typeof CrewBrief>[0]["machines"],
    } as ConstructorParameters<typeof CrewBrief>[0],
    {
      cards: {} as never,
      machineOf: () => "local",
      deliverHandover: async (_taskId, _path, name) => ({
        file: name,
        path: join(dir, "handover", name),
      }),
      knowledgeFor: () => undefined,
      backendOf: () => undefined,
    },
  );
}

describe.skipIf(!ffmpeg)("a video attached to a crewmate's brief", () => {
  it("rides as a sheet of frames in time order, named with when each was taken, beside the video's own path", async () => {
    const dir = scratchDir("infinitary-brief-video-");
    initAttachmentsDir(join(dir, "attachments"));
    const kept = keptMovie(redThenBlueMovie(dir));

    const result = await briefFor(dir).briefPictures("t1", [], [kept]);

    expect(result.section).toContain("Attached file screen.mov (");
    expect(result.section).toContain("handover/screen.mov (copy in your hand-over folder).");
    expect(result.section).toContain(
      "Frames of screen.mov (4.0 s long): 1 picture rides with this brief, 4 frames to a picture, read left to right then top to bottom, taken at 0.5, 1.5, 2.5, 3.5 seconds.",
    );
    expect(result.images).toHaveLength(1);
    const sheet = result.images?.[0];
    expect(sheet?.mimeType).toBe("image/jpeg");
    expect(tileColours(Buffer.from(sheet?.data ?? "", "base64"), dir)).toEqual([
      "red",
      "red",
      "blue",
      "blue",
    ]);
    // The app keeps its own copy, so a retried first turn carries the sheet too.
    expect(result.riding).toHaveLength(1);
    const [ref] = result.riding;
    expect(ref && existsSync(attachmentPath(ref))).toBe(true);
  });

  it("samples a video whose length is not a whole number of sheets up to its last stretch, naming each frame's real time", async () => {
    const dir = scratchDir("infinitary-brief-video-odd-");
    initAttachmentsDir(join(dir, "attachments"));
    // 4.5 s: two sheets of four, so each frame stands for 0.5625 s and is
    // the first frame at or past the middle of its share: 0.28 s is taken
    // at 0.3, ... 4.22 s at 4.3, inside the video's last half second.
    const kept = keptMovie(redThenBlueMovie(dir, 2.5, 2));

    const result = await briefFor(dir).briefPictures("t1", [], [kept]);

    expect(result.section).toContain(
      "Frames of screen.mov (4.5 s long): 2 pictures ride with this brief, 4 frames to a picture, read left to right then top to bottom, taken at 0.3, 0.9, 1.5, 2, 2.6, 3.1, 3.7, 4.3 seconds.",
    );
    const sheets = (result.images ?? []).map((image) =>
      tileColours(Buffer.from(image.data, "base64"), dir),
    );
    expect(sheets).toEqual([
      ["red", "red", "red", "red"],
      ["blue", "blue", "blue", "blue"],
    ]);
  });

  it("takes only the picture places the captain's pictures leave, theirs first", async () => {
    const dir = scratchDir("infinitary-brief-video-full-");
    initAttachmentsDir(join(dir, "attachments"));
    const kept = keptMovie(redThenBlueMovie(dir));
    const pictures = keepImages(
      randomUUID(),
      ["green", "yellow", "purple", "orange"].map((colour) => captainPicture(dir, colour)),
    );

    const full = await briefFor(dir).briefPictures("t1", pictures, [kept]);
    const oneLeft = await briefFor(dir).briefPictures("t1", pictures.slice(0, 3), [kept]);

    expect(full.images?.map((image) => image.mimeType)).toEqual(Array(4).fill("image/png"));
    expect(full.section).toContain(
      "No frames of screen.mov ride with this brief: earlier pictures fill its turn. The video itself is in your hand-over folder.",
    );
    expect(oneLeft.images?.map((image) => image.mimeType)).toEqual([
      "image/png",
      "image/png",
      "image/png",
      "image/jpeg",
    ]);
    expect(oneLeft.riding.slice(0, 3)).toEqual(pictures.slice(0, 3));
  });

  it("frames a video too large to keep where it stays on the first mate's computer, and says one elsewhere gets none", async () => {
    const dir = scratchDir("infinitary-brief-video-big-");
    initAttachmentsDir(join(dir, "attachments"));
    const here = referencedMovie(redThenBlueMovie(dir), "big.mov");
    const far = referencedMovie(redThenBlueMovie(dir, 1, 1), "far.mov", {
      computer: "studio-pc",
      computerId: "device-studio",
    });
    const changedMovie = redThenBlueMovie(dir, 3, 1);
    const changed = referencedMovie(changedMovie, "changed.mov");
    appendFileSync(changedMovie, Buffer.alloc(16));

    const result = await briefFor(dir).briefPictures("t1", [], [here, far, changed]);

    expect(result.section).toContain(
      "Frames of big.mov (4.0 s long): 1 picture rides with this brief, 4 frames to a picture, read left to right then top to bottom, taken at 0.5, 1.5, 2.5, 3.5 seconds. They sample the video; the video itself, every moment at full size, stays on the first mate's computer, as its own line here says.",
    );
    expect(result.section).toContain("Attached file big.mov (");
    expect(result.section).toContain(
      "No frames of far.mov ride with this brief: it stays on studio-pc, and frames are made only from a video on the first mate's computer.",
    );
    expect(result.section).not.toContain("Frames of changed.mov");
    expect(result.images).toHaveLength(1);
    expect(tileColours(Buffer.from(result.images?.[0]?.data ?? "", "base64"), dir)).toEqual([
      "red",
      "red",
      "blue",
      "blue",
    ]);
  });

  it("asks routing for a model that takes pictures when only a video is attached", () => {
    const dir = scratchDir("infinitary-brief-video-route-");
    const movie = redThenBlueMovie(dir);
    const tasks = {
      get: () => undefined,
      graph: { discoveredOrigins: () => [], replacedPredecessors: () => [] },
      capture: { pictures: () => [], messageFiles: () => [] },
    } as unknown as Parameters<typeof briefCarriesPictures>[0];
    const file = {
      kind: "file" as const,
      name: "screen.mov",
      path: movie,
      bytes: 1,
      sha256: "0".repeat(64),
    };

    expect(briefCarriesPictures(tasks, "t1", undefined, [], [])).toBe(false);
    expect(briefCarriesPictures(tasks, "t1", undefined, [], [file])).toBe(true);
    initAttachmentsDir(join(dir, "attachments"));
    const here = referencedMovie(movie, "big.mov");
    const far = referencedMovie(movie, "far.mov", {
      computer: "studio-pc",
      computerId: "device-studio",
    });
    expect(briefCarriesPictures(tasks, "t1", undefined, [], [far])).toBe(false);
    expect(briefCarriesPictures(tasks, "t1", undefined, [], [here])).toBe(true);
  });
});
