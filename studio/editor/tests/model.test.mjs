import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  readProject,
  moveCue,
  commit,
  history,
  undo,
  redo,
  firstFrame,
  timeUs,
  cueVisibleAt,
  cueFirstFrame,
  clock,
  totalFrames,
  relativeAssetPath,
  editLayer,
} from "../src/model.ts";
import { frameMatches, saveNotice } from "../src/bridge.ts";
const fixture = () =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../../docs/examples/first-cut.versemotion.json",
        import.meta.url,
      ),
    ),
  );
const selection = { sceneId: "opening", layerId: "captions", cueId: "b" };
const cues = (p) => p.scenes[0].layers.at(-1).cues;
const active = (p, f) =>
  cues(p)
    .filter((c) => cueVisibleAt(p, p.scenes[0], c, f))
    .map((c) => c.id);
test("a 200 ms edge edit retains the first cue and audio, changing exactly frames 45..50", () => {
  const p = readProject(fixture()),
    edited = moveCue(p, selection, "start", 1700000);
  assert.equal(edited.audioAssetId, p.audioAssetId);
  assert.deepEqual(cues(edited)[0], cues(p)[0]);
  assert.equal(cues(edited)[1].startUs, 1700000);
  assert.equal(cues(p)[1].startUs, 1500000);
  assert.equal(cueFirstFrame(edited, edited.scenes[0], cues(edited)[1]), 51);
  for (let f = 0; f < 90; f++)
    assert.deepEqual(active(edited, f), f >= 45 && f <= 50 ? [] : active(p, f));
});
test("undo and redo are single edit commands; no-op and selection do not create revisions", () => {
  const p = fixture(),
    h = history(p),
    edit = commit(h, moveCue(p, selection, "start", 1700000)),
    restored = undo(edit);
  assert.equal(h.revision, 0);
  assert.equal(edit.past.length, 1);
  assert.equal(restored.revision, 2);
  assert.deepEqual(active(restored.project, 45), ["b"]);
  assert.equal(redo(restored).revision, 3);
  assert.deepEqual(redo(restored).project, edit.project);
  assert.equal(commit(edit, structuredClone(edit.project)), edit);
});
test("cue collision, scene boundary, width-preserving move, minimum visible duration", () => {
  let p = fixture();
  p = moveCue(p, selection, "start", 0);
  assert.equal(cues(p)[1].startUs, 1500000);
  p = moveCue(p, selection, "end", 4000000);
  assert.equal(cues(p)[1].endUs, 3000000);
  p = moveCue(p, selection, "start", 4000000);
  assert.equal(cues(p)[1].endUs - cues(p)[1].startUs, 33334);
  p = moveCue(p, selection, "body", 1400000);
  assert.equal(cues(p)[1].startUs, 1500000);
  assert.equal(cues(p)[1].endUs, 1533334);
});
test("offset is applied once to scene-relative subframe cue starts", () => {
  const p = fixture();
  p.durationUs = 5000000;
  p.scenes[0].startUs = 1000000;
  p.scenes[0].endUs = 4000000;
  p.lyricOffsetUs = 33334;
  cues(p)[1].startUs = 1500001;
  const f = cueFirstFrame(p, p.scenes[0], cues(p)[1]);
  assert.equal(f, 77);
  assert.deepEqual(active(p, 76), ["a"]);
  assert.deepEqual(active(p, 77), ["b"]);
  assert.equal(firstFrame(1700000, 30), 51);
  assert.equal(timeUs(51, 30), 1700000);
  assert.equal(totalFrames(p), 150);
  assert.equal(clock(1801, 30), "01:00:01");
});
test("keeps unknown project metadata, valid subframe storage; rejects broken refs, wrong schema, unsafe paths", () => {
  let p = fixture();
  p.metadata = { custom: "keep" };
  cues(p)[0].endUs = 1499999;
  p = readProject(p);
  const q = editLayer(p, selection, (l) => ({ ...l, fontSize: 100 }));
  assert.deepEqual(q.metadata, p.metadata);
  assert.equal(cues(q)[0].endUs, 1499999);
  for (const path of [
    "../secret",
    "/a",
    "C:/a",
    "https://a.test/a",
    "a\\b",
    "a//b",
    "./x",
    "a\x00b",
  ])
    assert.equal(relativeAssetPath(path), false, path);
  assert.equal(relativeAssetPath("media/日本 art.png"), true);
  assert.throws(() => readProject({ ...p, schemaVersion: 2 }), /schemaVersion/);
  assert.throws(
    () => readProject({ ...p, audioAssetId: "nope" }),
    /audioAssetId/,
  );
});
test("stale preview responses cannot paint after seek or edit", () => {
  const request = { requestId: 4, revision: 5, frame: 11 };
  for (const delta of [{ requestId: 3 }, { revision: 4 }, { frame: 10 }])
    assert.equal(
      frameMatches(request, { ...request, ...delta, imageUrl: "/proxy" }),
      false,
    );
  assert.equal(frameMatches(request, { ...request, imageUrl: "/proxy" }), true);
});

test("undo restores missing audio and redo restores the relinked track", () => {
  const p = fixture();
  const id = p.audioAssetId;
  const initial = history(p, [id]);
  const linked = commit(initial, {
    ...p,
    assets: p.assets.map(a => a.id === id ? {...a, path: "replacement.wav"} : a),
  }, []);
  const restored = undo(linked);
  assert.deepEqual(restored.missingAssetIds, [id]);
  assert.deepEqual(restored.project, p);
  assert.deepEqual(redo(restored).missingAssetIds, []);
  assert.deepEqual(redo(restored).project, linked.project);
});

test("Save preserves recovery warnings only for the acknowledged revision", () => {
  const warning = "Saved project; its recovery could not be cleared.";
  assert.equal(saveNotice({ revision: 7 }, 7), "Project saved.");
  assert.equal(saveNotice({ revision: 7, warning }, 7), warning);
  assert.throws(() => saveNotice({ revision: 6, warning }, 7), /did not acknowledge/);
});
