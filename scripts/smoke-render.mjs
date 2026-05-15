import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  ensureSmokeFixtures,
  smokeDurationSeconds,
  smokeImageSrc,
  smokeLyrics,
  smokeOutDir,
} from "./smoke-fixtures.mjs";

ensureSmokeFixtures();

const props = {
  sourceType: "image",
  videoSrc: "",
  imageSrc: smokeImageSrc,
  audioSrc: "",
  lyrics: smokeLyrics,
  enabledStyles: ["word-stagger"],
  enabledVisualizers: [],
  overlayOpacity: 0.75,
  lyricGapHideSeconds: 2.5,
  renderDurationSeconds: smokeDurationSeconds,
};

const result = spawnSync(
  process.execPath,
  [
    path.resolve("node_modules", "@remotion", "cli", "remotion-cli.js"),
    "still",
    "src/index.ts",
    "VerseMotion",
    path.join(smokeOutDir, "video-mode.png"),
    "--frame=60",
    "--scale=0.25",
    "--props",
    JSON.stringify(props),
  ],
  { stdio: "inherit" },
);

if (result.error) {
  console.error(result.error);
}

process.exit(result.status ?? 1);
