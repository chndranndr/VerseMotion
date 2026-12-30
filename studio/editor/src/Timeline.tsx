import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { Glyph } from "./controls";
import {
  clock,
  clamp,
  firstFrame,
  cueFirstFrame,
  cueVisibleAt,
  moveCue,
  totalFrames,
} from "./model";
import type { Project, Scene, Layer, Cue, Selection, CueMove } from "./model";
type Props = {
  opening?: boolean;
  p: Project;
  sel: Selection;
  frame: number;
  start: number;
  end: number;
  setStart: (n: number) => void;
  setEnd: (n: number) => void;
  seek: (n: number) => void;
  choose: (s: Selection) => void;
  apply: (p: Project) => void;
  peaks: number[];
};
type Drag = {
  origin: number;
  px: number;
  base: Cue;
  s: Selection;
  mode: CueMove;
  candidate: Project;
  shifted: boolean;
};
export default function Timeline({
  opening,
  p,
  sel,
  frame,
  start,
  end,
  setStart,
  setEnd,
  seek,
  choose,
  apply,
  peaks,
}: Props) {
  const total = totalFrames(p),
    fps = p.canvas.fps;
  const ref = useRef<HTMLDivElement>(null),
    drag = useRef<Drag | null>(null);
  const [draft, setDraft] = useState<Project | null>(null);
  const scene = p.scenes.find((z) => z.id === sel.sceneId) ?? p.scenes[0],
    shown = draft?.scenes.find((s) => s.id === scene?.id) ?? scene;
  const [rulerWidth, setRulerWidth] = useState(800);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver((entries) =>
      setRulerWidth(entries[0].contentRect.width),
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  const maxSteps = clamp(Math.floor(rulerWidth / 88), 1, 6);
  const labels = [
    ...new Set(
      Array.from({ length: maxSteps + 1 }, (_, i) =>
        Math.round((total * i) / maxSteps),
      ),
    ),
  ];
  const left = (n: number) => String((100 * n) / total) + "%";
  const scrub = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    seek(
      clamp(Math.floor(((e.clientX - r.left) / r.width) * total), 0, total - 1),
    );
  };
  const selection = (s: Scene, l: Layer, c?: Cue) => ({
    sceneId: s.id,
    layerId: l.id,
    cueId: c?.id,
  });
  const begin = (e: PointerEvent<HTMLButtonElement>, l: Layer, c: Cue) => {
    if (!scene || e.button !== 0) return;
    const target = e.currentTarget,
      r = target.getBoundingClientRect();
    const mode =
      e.clientX - r.left < 7
        ? "start"
        : r.right - e.clientX < 7
          ? "end"
          : "body";
    target.setPointerCapture(e.pointerId);
    const s = selection(scene, l, c);
    choose(s);
    drag.current = {
      origin: e.clientX,
      px: ref.current?.getBoundingClientRect().width ?? 1,
      base: c,
      s,
      mode,
      candidate: p,
      shifted: false,
    };
  };
  const moving = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const px = e.clientX - d.origin;
    if (Math.abs(px) < 2 && !d.shifted) return;
    d.shifted = true;
    const shift =
      (Math.round(((px / d.px) * p.durationUs * fps) / 1e6) * 1e6) / fps;
    d.candidate = moveCue(
      p,
      d.s,
      d.mode,
      (d.mode === "end" ? d.base.endUs : d.base.startUs) + shift,
    );
    setDraft(d.candidate);
  };
  const finish = (cancel = false) => {
    const d = drag.current;
    drag.current = null;
    setDraft(null);
    if (d?.shifted && !cancel) apply(d.candidate);
  };
  return (
    <section className="timeline" aria-label="Timeline" inert={opening}>
      <header className="panelHead">
        <h2>Timeline</h2>
        <span className="mark">Sequence 01</span>
        <div className="fill" />
        <label className="rangeLabel">
          In{" "}
          <input
            disabled={opening}
            aria-label="Range start frame"
            type="number"
            min="0"
            max={end - 1}
            value={start}
            onChange={(e) => setStart(clamp(+e.target.value, 0, end - 1))}
          />
        </label>
        <label className="rangeLabel">
          Out{" "}
          <input
            disabled={opening}
            aria-label="Range end frame, exclusive"
            type="number"
            min={start + 1}
            max={total}
            value={end}
            onChange={(e) => setEnd(clamp(+e.target.value, start + 1, total))}
          />
        </label>
      </header>
      <div className="timelineScroll">
        <div className="timelineInner">
          <div className="trackLabel rulerLabel">
            TRACKS <span>↓</span>
          </div>
          <div
            ref={ref}
            className="ruler"
            title="Drag to seek"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              scrub(e);
            }}
            onPointerMove={(e) => {
              if (e.buttons === 1) scrub(e);
            }}
          >
            <span
              className="rangeTint"
              style={{ left: left(start), width: left(end - start) }}
            />
            {labels.map((v, i) => (
              <span key={i} className="tick" style={{ left: left(v) }}>
                {clock(v, fps)}
              </span>
            ))}
            <i className="headCap" style={{ left: left(frame) }} />
          </div>
          {shown &&
            [...shown.layers].reverse().map((l) => (
              <Track
                key={l.id}
                layer={l}
                selected={sel.layerId === l.id}
                select={() => choose(selection(shown, l))}
              >
                <div
                  className="sceneArea"
                  style={{
                    left: left(firstFrame(shown.startUs, fps)),
                    width: left(
                      firstFrame(shown.endUs, fps) -
                        firstFrame(shown.startUs, fps),
                    ),
                  }}
                />
                {l.type === "lyrics" ? (
                  l.cues?.map((c, i) => {
                    const s = clamp(
                        firstFrame(
                          shown.startUs + c.startUs + p.lyricOffsetUs,
                          fps,
                        ),
                        firstFrame(shown.startUs, fps),
                        firstFrame(shown.endUs, fps),
                      ),
                      end = clamp(
                        firstFrame(
                          shown.startUs + c.endUs + p.lyricOffsetUs,
                          fps,
                        ),
                        s,
                        firstFrame(shown.endUs, fps),
                      );
                    return end <= s ? null : (
                      <button
                        key={c.id}
                        aria-label={"Cue " + (i + 1) + ": " + c.text}
                        aria-pressed={
                          sel.layerId === l.id && sel.cueId === c.id
                        }
                        aria-current={
                          cueVisibleAt(p, shown, c, frame) ? "time" : undefined
                        }
                        className="cueBlock"
                        style={{ left: left(s), width: left(end - s) }}
                        onPointerDown={(e) => begin(e, l, c)}
                        onPointerMove={moving}
                        onPointerUp={() => finish()}
                        onPointerCancel={() => finish(true)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") finish(true);
                        }}
                        onClick={(e) => {
                          if (e.detail === 0) {
                            choose(selection(shown, l, c));
                            seek(cueFirstFrame(p, shown, c));
                          }
                        }}
                      >
                        <i /> {c.text}
                        <i />
                      </button>
                    );
                  })
                ) : (
                  <button
                    className={"continuous " + l.type}
                    style={{
                      left: left(firstFrame(shown.startUs, fps)),
                      width: left(
                        firstFrame(shown.endUs, fps) -
                          firstFrame(shown.startUs, fps),
                      ),
                    }}
                    onClick={() => choose(selection(shown, l))}
                  >
                    {l.assetId
                      ? p.assets
                          .find((a) => a.id === l.assetId)
                          ?.path.split("/")
                          .pop()
                      : l.type === "bass-pulse"
                        ? "Bass → Scale"
                        : l.id}
                  </button>
                )}
                <b className="lineHead" style={{ left: left(frame) }} />
              </Track>
            ))}
          <div className="trackLabel">
            <Glyph name="wave" />
            Audio
          </div>
          <div className="waveTrack" onPointerDown={scrub}>
            {peaks.length ? (
              <svg
                viewBox="0 0 1000 40"
                preserveAspectRatio="none"
                aria-label="Waveform"
              >
                <path
                  d={peaks
                    .map(
                      (v, i) =>
                        "M" +
                        ((i + 0.5) * 1000) / peaks.length +
                        " " +
                        (20 - v * 19) +
                        "v" +
                        Math.max(1, v * 38),
                    )
                    .join(" ")}
                  stroke="currentColor"
                  strokeWidth={Math.max(0.5, 670 / peaks.length)}
                />
              </svg>
            ) : (
              <span>No waveform loaded</span>
            )}
            <b className="lineHead" style={{ left: left(frame) }} />
          </div>
        </div>
      </div>
      <input
        className="srOnly"
        type="range"
        aria-label="Timeline playhead"
        max={total - 1}
        min="0"
        value={frame}
        onChange={(e) => seek(+e.target.value)}
      />
    </section>
  );
}
function Track({
  layer,
  selected,
  select,
  children,
}: {
  layer: Layer;
  selected: boolean;
  select: () => void;
  children: React.ReactNode;
}) {
  return (
    <>
      <button
        className={"trackLabel " + (selected ? "chosen" : "")}
        onClick={select}
      >
        <Glyph
          name={
            layer.type === "lyrics"
              ? "lyrics"
              : layer.type === "image" || layer.type === "video"
                ? "media"
                : "fx"
          }
        />
        {layer.id}
      </button>
      <div className="track">{children}</div>
    </>
  );
}
