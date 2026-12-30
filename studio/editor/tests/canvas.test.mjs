import test from "node:test";
import assert from "node:assert/strict";
import { hitText, dragTarget, validBound } from "../src/canvasMath.ts";
const b = {
  sceneId: "s",
  layerId: "l",
  cueId: "c",
  x: 40,
  y: 20,
  width: 80,
  height: 15,
  anchorX: 91,
  anchorY: 26,
};
test("hit tests visible ink back-to-front, exclusive right and bottom edges", () => {
  const front = { ...b, layerId: "front", x: 50 };
  assert.equal(hitText([b, front], { x: 49, y: 22 }), b);
  assert.equal(hitText([b, front], { x: 50, y: 22 }), front);
  assert.equal(hitText([b], { x: 120, y: 22 }), undefined);
  assert.equal(hitText([b], { x: 60, y: 35 }), undefined);
  assert.equal(validBound({ ...b, anchorX: Infinity }), false);
});
test("anchored movement, snap guides in project pixels and bypass; no recentering glyph bounds", () => {
  const start = { x: 49, y: 21 };
  assert.deepEqual(dragTarget(b, start, { x: 58, y: 23 }, 200, 60, 3, true), {
    x: 100,
    y: 30,
    guideX: 100,
    guideY: 30,
  });
  assert.deepEqual(dragTarget(b, start, { x: 58, y: 23 }, 200, 60, 3, false), {
    x: 100,
    y: 28,
    guideX: undefined,
    guideY: undefined,
  });
  assert.equal(dragTarget(b, start, { x: 10, y: 21 }, 200, 60, 3, true).x, 51);
});
