import { useEffect, useRef, useState } from "react";
import type { PointerEvent, KeyboardEvent } from "react";
import type { Project, Selection } from "./model";
import { changeCue, editLayer, resolve } from "./model";
import type { Preview, TextBound } from "./bridge";
import { dragTarget, hitText, validBound } from "./canvasMath";
import type { Point } from "./canvasMath";

type Props = {
  p: Project;
  image: Preview;
  sel: Selection;
  select: (s: Selection) => void;
  apply: (next: Project) => void;
};
type Gesture = {
  pid: number;
  bound: TextBound;
  start: Point;
  client: Point;
  scale: number;
  target: ReturnType<typeof dragTarget>;
  moved: boolean;
};
const same = (a: Selection, b: Selection) =>
  a.sceneId === b.sceneId && a.layerId === b.layerId && a.cueId === b.cueId;
export default function CanvasEdit({ p, image, sel, select, apply }: Props) {
  const svg = useRef<SVGSVGElement>(null),
    edit = useRef<HTMLTextAreaElement>(null);
  const [g, setG] = useState<Gesture | null>(null),
    gesture = useRef<Gesture | null>(null);
  const [typing, setTyping] = useState<{ b: TextBound; text: string } | null>(
    null,
  );
  const w = p.canvas.width,
    h = p.canvas.height;
  const bounds = (image.textBounds ?? []).filter(
    (b) => validBound(b) && !!resolve(p, b).cue,
  );
  const active = bounds.find((b) => same(b, sel));
  function update(next: Gesture | null) {
    gesture.current = next;
    setG(next);
  }
  useEffect(() => {
    const stop = () => update(null);
    window.addEventListener("blur", stop);
    return () => window.removeEventListener("blur", stop);
  }, []);
  useEffect(() => {
    if (typing) {
      edit.current?.focus();
      edit.current?.select();
    }
  }, [typing?.b]);
  function point(cx: number, cy: number) {
    const matrix = svg.current?.getScreenCTM();
    if (!matrix || !matrix.a || !matrix.d) return;
    return new DOMPoint(cx, cy).matrixTransform(matrix.inverse());
  }
  const draft = (e: PointerEvent<SVGSVGElement>, d: Gesture) => {
    const now = point(e.clientX, e.clientY);
    if (!now) return d;
    const moved =
      d.moved ||
      Math.hypot(e.clientX - d.client.x, e.clientY - d.client.y) >= 3;
    return {
      ...d,
      moved,
      target: dragTarget(d.bound, d.start, now, w, h, 6 / d.scale, !e.altKey),
    };
  };
  function down(e: PointerEvent<SVGSVGElement>) {
    if (e.button !== 0 || !e.isPrimary || gesture.current || typing) return;
    const xy = point(e.clientX, e.clientY),
      scale = svg.current?.getScreenCTM()?.a;
    if (!xy || !scale) return;
    const b = hitText(bounds, xy);
    if (!b) return;
    e.currentTarget.focus({ preventScroll: true });
    select(b);
    e.currentTarget.setPointerCapture(e.pointerId);
    update({
      pid: e.pointerId,
      bound: b,
      start: xy,
      client: { x: e.clientX, y: e.clientY },
      scale,
      target: {
        x: b.anchorX,
        y: b.anchorY,
        guideX: undefined,
        guideY: undefined,
      },
      moved: false,
    });
  }
  function up(e: PointerEvent<SVGSVGElement>) {
    const d = gesture.current;
    if (!d || d.pid !== e.pointerId) return;
    const r = draft(e, d);
    update(null);
    if (r.moved) move(r.bound, r.target.x, r.target.y);
  }
  function move(b: TextBound, x: number, y: number) {
    if (x !== b.anchorX || y !== b.anchorY)
      apply(editLayer(p, b, (l) => ({ ...l, x, y })));
  }
  function begin(b?: TextBound) {
    if (!b) return;
    const c = resolve(p, b).cue;
    if (!c) return;
    select(b);
    setTyping({ b, text: c.text });
  }
  function done(save: boolean) {
    if (!typing) return;
    if (save && typing.text.trim())
      apply(changeCue(p, typing.b, (c) => ({ ...c, text: typing.text })));
    setTyping(null);
    svg.current?.focus({ preventScroll: true });
  }
  function key(e: KeyboardEvent<SVGSVGElement>) {
    const b = active ?? bounds.at(-1);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      update(null);
      return;
    }
    if (!b || gesture.current) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      begin(b);
      return;
    }
    const d = (
      {
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
      } as Record<string, number[]>
    )[e.key];
    if (d) {
      e.preventDefault();
      e.stopPropagation();
      select(b);
      const n = e.shiftKey ? 10 : 1;
      move(b, b.anchorX + d[0] * n, b.anchorY + d[1] * n);
    }
  }
  if (!bounds.length) return null;
  const box = g?.bound ?? active;
  const x = box ? box.x + (g?.moved ? g.target.x - box.anchorX : 0) : 0,
    y = box ? box.y + (g?.moved ? g.target.y - box.anchorY : 0) : 0;
  const clampPct = (x: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, x));
  return (
    <>
      <svg
        ref={svg}
        className={"captionSurface" + (g?.moved ? " dragging" : "")}
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="xMidYMid meet"
        role="group"
        aria-label="Edit captions on canvas"
        tabIndex={0}
        aria-describedby="canvas-key-help"
        onPointerDown={down}
        onPointerMove={(e) => {
          const d = gesture.current;
          if (d && d.pid === e.pointerId) update(draft(e, d));
        }}
        onPointerUp={up}
        onPointerCancel={() => update(null)}
        onLostPointerCapture={() => update(null)}
        onKeyDown={key}
        onDoubleClick={(e) => {
          const xy = point(e.clientX, e.clientY);
          if (xy) begin(hitText(bounds, xy));
        }}
      >
        {bounds.map((b) => (
          <rect
            key={JSON.stringify([b.sceneId, b.layerId, b.cueId])}
            className="hitInk"
            x={b.x}
            y={b.y}
            width={b.width}
            height={b.height}
          />
        ))}
        {g?.moved && (
          <g className="snapLines" aria-hidden="true">
            {[0, w / 2, w].map((k) => (
              <line
                key={"x" + k}
                x1={k}
                x2={k}
                y1={0}
                y2={h}
                className={g.target.guideX === k ? "snapped" : ""}
              />
            ))}
            {[0, h / 2, h].map((k) => (
              <line
                key={"y" + k}
                y1={k}
                y2={k}
                x1={0}
                x2={w}
                className={g.target.guideY === k ? "snapped" : ""}
              />
            ))}
          </g>
        )}
        {box && !typing && (
          <rect
            className="selectedInk"
            aria-hidden="true"
            x={x}
            y={y}
            width={box.width}
            height={box.height}
          />
        )}
      </svg>
      <span id="canvas-key-help" className="canvasSr">
        Drag to move. Hold Alt to ignore snapping. Arrow keys nudge; Shift
        nudges ten pixels. Enter edits text. Escape cancels a drag.
      </span>
      {g?.moved && (
        <output className="canvasReadout">
          {g.target.x}, {g.target.y} px
          {box && (x < 0 || y < 0 || x + box.width > w || y + box.height > h)
            ? " · Outside canvas"
            : ""}
        </output>
      )}
      {typing && (
        <div
          className="inlineCaption"
          style={{
            left:
              "clamp(min(50%, 152px), " +
              ((typing.b.x + typing.b.width / 2) / w) * 100 +
              "%, max(50%, calc(100% - 152px)))",
            top:
              clampPct(((typing.b.y + typing.b.height / 2) / h) * 100, 26, 74) +
              "%",
          }}
        >
          <label htmlFor="inline-caption-text">Edit caption</label>
          <textarea
            id="inline-caption-text"
            ref={edit}
            aria-label="Inline caption text"
            rows={2}
            value={typing.text}
            onChange={(e) => setTyping({ ...typing, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                done(false);
              } else if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                done(true);
              }
            }}
          />
          <div>
            <button onClick={() => done(false)}>Cancel</button>
            <button
              className="primary"
              disabled={!typing.text.trim()}
              onClick={() => done(true)}
            >
              Apply text
            </button>
          </div>
        </div>
      )}
    </>
  );
}
