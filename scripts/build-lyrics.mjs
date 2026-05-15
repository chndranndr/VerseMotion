import fs from "node:fs";
import path from "node:path";
import { durationFromLyrics, parseLrc } from "./lrc-parser.mjs";

const projectRoot = process.cwd();
const lrcPath = path.join(projectRoot, "public", "I-wanna-Be_free.lrc");
const outPath = path.join(projectRoot, "src", "lyrics.ts");

const source = fs.readFileSync(lrcPath, "utf8");

const lyrics = parseLrc(source);
const durationSeconds = durationFromLyrics(lyrics);

const file = `export type LyricLine = {
  start: number;
  end: number;
  duration: number;
  text: string;
};

export const fps = 30;
export const videoWidth = 1920;
export const videoHeight = 1080;
export const durationSeconds = ${durationSeconds};
export const durationInFrames = durationSeconds * fps;

export const lyrics: LyricLine[] = ${JSON.stringify(lyrics, null, 2)};
`;

fs.writeFileSync(outPath, file, "utf8");
console.log(`Wrote ${lyrics.length} lyric lines to ${outPath}`);
