/** Sample directly from the frame clock so random seeks and sequential renders agree. */
export type CaptionStyle = {
  fontSize: number;
  color: string;
  position: "center";
  fadeMs: number;
  moveMs: number;
  movePixels: number;
};
const clamp = (x: number) => Math.max(0, Math.min(1, x));
export function captionAt<T extends { start: number; end: number }>(
  frame: number,
  fps: number,
  cues: T[],
  style: CaptionStyle,
) {
  const time = frame / fps;
  const cue = cues.find((c) => time >= c.start && time < c.end);
  if (!cue) return { cue: undefined, alpha: 0, dy: 0 };
  return {
    cue,
    alpha: clamp(
      Math.min(
        ((time - cue.start) * 1000) / style.fadeMs,
        ((cue.end - time) * 1000) / style.fadeMs,
      ),
    ),
    dy:
      style.movePixels *
      (1 - clamp(((time - cue.start) * 1000) / style.moveMs)),
  };
}
