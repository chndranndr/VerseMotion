import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sceneProps, renderRemotion } from "./remotion.mjs";
import { captionAt } from "./remotion-layout.ts";

const caption = {
  fontSize: 64,
  color: "#FFFFFF",
  position: "center",
  fadeMs: 120,
  moveMs: 180,
  movePixels: 24,
};
const f = {
  schemaVersion: 1,
  fontFamily: "DejaVu Sans",
  caption,
  width: 1920,
  height: 1080,
  fps: 30,
  frames: 90,
  concurrency: 2,
  crf: 23,
  durationSeconds: 3,
};
const lrc = "[00:00.00]One\n[00:01.00]Two\n[00:02.00]Three";
test("exact frame total, empty/out-of-range cues excluded, last cue clipped", () => {
  const p = sceneProps(f, lrc, "full");
  assert.equal(p.frames, 90);
  assert.deepEqual(
    p.lyrics.map((l) => [l.start, l.end]),
    [
      [0, 1],
      [1, 2],
      [2, 3],
    ],
  );
  assert.throws(
    () => sceneProps({ ...f, frames: 89 }, lrc, "simple"),
    /duration/,
  );
  assert.throws(
    () => sceneProps(f, "[00:05.00]Past end", "simple"),
    /No visible/,
  );
  assert.throws(
    () => sceneProps({ ...f, schemaVersion: 7 }, lrc, "simple"),
    /version/,
  );
  assert.throws(() => sceneProps(f, lrc, "unknown"), /profile/);
});
test("caption sampled out of order; half-open, linear fade and move", () => {
  const { lyrics } = sceneProps(f, lrc, "simple");
  assert.equal(captionAt(30, 30, lyrics, caption).cue.text, "Two");
  assert.equal(captionAt(29, 30, lyrics, caption).cue.text, "One");
  assert.equal(captionAt(30, 30, lyrics, caption).alpha, 0);
  assert.equal(captionAt(30, 30, lyrics, caption).dy, 24);
  assert.ok(Math.abs(captionAt(3, 30, lyrics, caption).alpha - 5 / 6) < 1e-9);
  assert.equal(captionAt(10, 30, lyrics, caption).dy, 0);
  assert.equal(captionAt(90, 30, lyrics, caption).cue, undefined);
});
test("existing export never overwritten, invalid features never publish", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "verse-remotion-test-"));
  try {
    const fixture = path.join(dir, "fixture.json"),
      output = path.join(dir, "output.mp4");
    await Promise.all(
      [
        [
          "fixture.json",
          JSON.stringify({
            ...f,
            video: "source.mp4",
            lrc: "source.lrc",
            font: "font.ttf",
            features: "features.json",
          }),
        ],
        ["source.mp4", "dummy"],
        ["font.ttf", "dummy"],
        ["source.lrc", lrc],
        ["features.json", JSON.stringify({ fps: 30, frames: [] })],
        ["output.mp4", "old"],
      ].map(([name, data]) => writeFile(path.join(dir, name), data)),
    );
    await assert.rejects(
      renderRemotion({ fixture, profile: "simple", output }),
      /overwrite/,
    );
    assert.equal(await readFile(output, "utf8"), "old");
    const fresh = path.join(dir, "fresh.mp4");
    await assert.rejects(
      renderRemotion({ fixture, profile: "full", output: fresh }),
      /Invalid fixture audio features/,
    );
    await assert.rejects(readFile(fresh), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
