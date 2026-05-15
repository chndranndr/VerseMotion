import fs from "node:fs";
import path from "node:path";
import { parseLrc } from "./lrc-parser.mjs";

export const smokeAssetDir = path.join("public", "render-jobs", "smoke");
export const smokeOutDir = path.join(".tmp", "smoke");
export const smokeImageSrc = "render-jobs/smoke/source.svg";
export const smokeDurationSeconds = 5;

const smokeLrc = `[00:00.30]VerseMotion smoke check
[00:02.20]Motion typography stays readable`;

export const ensureSmokeFixtures = () => {
  fs.mkdirSync(smokeAssetDir, { recursive: true });
  fs.mkdirSync(smokeOutDir, { recursive: true });

  const smokeImagePath = path.join(smokeAssetDir, "source.svg");
  if (!fs.existsSync(smokeImagePath)) {
    fs.writeFileSync(
      smokeImagePath,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="bg" x1="0" x2="1" y1="0" y2="1">
      <stop offset="0" stop-color="#16181f"/>
      <stop offset="0.52" stop-color="#514043"/>
      <stop offset="1" stop-color="#0c0d10"/>
    </linearGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#bg)"/>
  <circle cx="1330" cy="330" r="310" fill="#f4d48a" opacity="0.18"/>
  <circle cx="520" cy="760" r="360" fill="#5c93b8" opacity="0.16"/>
</svg>`,
      "utf8",
    );
  }

};

export const smokeLyrics = parseLrc(smokeLrc);
