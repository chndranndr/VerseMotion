import type { TextBound } from "./bridge.ts";
export type Point = { x: number; y: number };
// The native renderer emits visible ink bounds in draw order; transparent/hidden cues are absent.
export function hitText(bounds: readonly TextBound[], p: Point) {
  for (let i = bounds.length - 1; i >= 0; i--) {
    const b = bounds[i];
    if (
      b.width > 0 &&
      b.height > 0 &&
      p.x >= b.x &&
      p.y >= b.y &&
      p.x < b.x + b.width &&
      p.y < b.y + b.height
    )
      return b;
  }
}
export function validBound(b: TextBound) {
  return (
    !!b &&
    [b.sceneId, b.layerId, b.cueId].every((v) => typeof v === "string") &&
    [b.x, b.y, b.width, b.height, b.anchorX, b.anchorY].every(
      Number.isFinite,
    ) &&
    b.width > 0 &&
    b.height > 0
  );
}
export function dragTarget(
  b: TextBound,
  start: Point,
  now: Point,
  w: number,
  h: number,
  threshold: number,
  snap = true,
) {
  const dx = now.x - start.x,
    dy = now.y - start.y;
  function axis(
    a: number,
    left: number,
    length: number,
    delta: number,
    extent: number,
  ) {
    let best = threshold + 1,
      adjustment = 0,
      guide: number | undefined;
    if (snap)
      for (const [position, target] of [
        [a + delta, extent / 2],
        [left + delta, 0],
        [left + length + delta, extent],
      ]) {
        const diff = target - position;
        if (Math.abs(diff) <= threshold && Math.abs(diff) < best) {
          best = Math.abs(diff);
          adjustment = diff;
          guide = target;
        }
      }
    return { value: Math.round(a + delta + adjustment), guide };
  }
  const x = axis(b.anchorX, b.x, b.width, dx, w),
    y = axis(b.anchorY, b.y, b.height, dy, h);
  return { x: x.value, y: y.value, guideX: x.guide, guideY: y.guide };
}
