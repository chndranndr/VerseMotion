import fs from "node:fs";
import path from "node:path";

const projectRoot = process.cwd();
const removeTargets = [
  ".tmp",
  "jobs",
  path.join("public", "render-jobs"),
];
const generatedRootPatterns = [
  /^out-.*\.(png|mp4)$/u,
  /^server.*\.log$/u,
  /^.*\.lyric\.mp4$/u,
  /^.*\.video-only\.mp4$/u,
];

for (const target of removeTargets) {
  fs.rmSync(path.join(projectRoot, target), {
    force: true,
    recursive: true,
  });
}

for (const entry of fs.readdirSync(projectRoot, { withFileTypes: true })) {
  if (!entry.isFile()) {
    continue;
  }

  if (generatedRootPatterns.some((pattern) => pattern.test(entry.name))) {
    fs.rmSync(path.join(projectRoot, entry.name), { force: true });
  }
}

console.log("Removed temporary jobs, preview assets, smoke outputs, and server logs.");
