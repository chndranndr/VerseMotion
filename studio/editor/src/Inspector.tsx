import { CaptionField, Field, Glyph } from "./controls";
import { clamp, editLayer, resolve, timeUs, changeCue, moveCue } from "./model";
import type { Project, Selection, Layer } from "./model";
type Props = {
  p: Project;
  sel: Selection;
  frame: number;
  apply: (p: Project) => void;
};
export default function Inspector({ p, sel, frame, apply }: Props) {
  const { layer: l, scene, cue } = resolve(p, sel);
  if (!l || !scene)
    return (
      <aside className="inspector">
        <h2>Inspector</h2>
        <p>Select a layer to edit.</p>
      </aside>
    );
  const prop = (k: keyof Layer, v: unknown) =>
    apply(editLayer(p, sel, (x) => ({ ...x, [k]: v })));
  const sceneUs = timeUs(frame, p.canvas.fps) - scene.startUs,
    hasKey = !!l.keyframes?.some(
      (k) => k.timeUs === sceneUs && k.property === "opacity",
    );
  const shift = (n: number) => {
    const i = scene.layers.findIndex((a) => a.id === l.id),
      j = i + n;
    if (j < 0 || j >= scene.layers.length) return;
    const next = [...scene.layers];
    [next[i], next[j]] = [next[j], next[i]];
    apply({
      ...p,
      scenes: p.scenes.map((s) => (s !== scene ? s : { ...s, layers: next })),
    });
  };
  return (
    <aside className="inspector" aria-label="Inspector">
      <header className="panelHead">
        <h2>Inspector</h2>
        <Glyph name="adjust" />
      </header>
      <div className="inspectBody">
        <div className="objectName">
          <span className="objectIcon">
            <Glyph
              name={
                l.type === "lyrics"
                  ? "lyrics"
                  : l.type === "image"
                    ? "media"
                    : "fx"
              }
            />
          </span>
          <div>
            <small>{l.type === "lyrics" ? "Caption layer" : l.type}</small>
            <strong>{l.id}</strong>
          </div>
        </div>
        {cue && (
          <section>
            <h3>Selected cue</h3>
            <CaptionField
              value={cue.text}
              onCommit={(v) =>
                apply(changeCue(p, sel, (c) => ({ ...c, text: v })))
              }
            />
            <div className="cols">
              <Field
                name="Start"
                value={cue.startUs / 1e6}
                min={0}
                unit="s"
                step={0.000001}
                onCommit={(v) => apply(moveCue(p, sel, "start", +v * 1e6))}
              />
              <Field
                name="End"
                value={cue.endUs / 1e6}
                min={0}
                step={0.000001}
                unit="s"
                onCommit={(v) => apply(moveCue(p, sel, "end", +v * 1e6))}
              />
            </div>
          </section>
        )}
        {l.type === "lyrics" && (
          <section>
            <h3>Typography</h3>
            <Field
              name="Font family"
              kind="text"
              value={l.fontFamily ?? ""}
              onCommit={(v) => prop("fontFamily", v)}
            />
            <div className="cols">
              <Field
                name="Size"
                unit="px"
                value={l.fontSize ?? 60}
                min={1}
                max={8192}
                onCommit={(v) => prop("fontSize", +v)}
              />
              <label className="field">
                <span>Color</span>
                <input
                  type="color"
                  aria-label="Text color"
                  value={l.color ?? "#ffffff"}
                  onChange={(e) => prop("color", e.target.value.toUpperCase())}
                />
              </label>
            </div>
            <div className="cols">
              <Field
                name="Position X"
                value={l.x ?? 0}
                unit="px"
                onCommit={(v) => prop("x", +v)}
              />
              <Field
                name="Position Y"
                unit="px"
                value={l.y ?? 0}
                onCommit={(v) => prop("y", +v)}
              />
            </div>
          </section>
        )}
        {(l.opacity !== undefined || l.type === "lyrics") && (
          <section>
            <h3>Appearance</h3>
            <div className="keyfield">
              <Field
                name="Opacity"
                value={Math.round((l.opacity ?? 1) * 100)}
                unit="%"
                min={0}
                max={100}
                onCommit={(v) => prop("opacity", clamp(+v / 100, 0, 1))}
              />
              {l.type === "lyrics" && (
                <button
                  title={
                    hasKey
                      ? "Remove opacity key at playhead"
                      : "Key the inspector opacity at playhead"
                  }
                  aria-label={hasKey ? "Remove opacity key" : "Add opacity key"}
                  disabled={
                    sceneUs < 0 || timeUs(frame, p.canvas.fps) >= scene.endUs
                  }
                  aria-pressed={hasKey}
                  onClick={() => {
                    const keys = (l.keyframes ?? []).filter(
                      (k) =>
                        !(k.timeUs === sceneUs && k.property === "opacity"),
                    );
                    if (!hasKey)
                      keys.push({
                        timeUs: sceneUs,
                        property: "opacity",
                        value: l.opacity ?? 1,
                      });
                    prop(
                      "keyframes",
                      keys.sort((a, b) => a.timeUs - b.timeUs),
                    );
                  }}
                >
                  <Glyph name="diamond" />
                </button>
              )}
            </div>
          </section>
        )}
        {l.type === "bass-pulse" && l.binding && (
          <section>
            <h3>Audio binding</h3>
            <Field
              name="Bass gain"
              min={0}
              max={10}
              step={0.01}
              value={l.binding.gain}
              onCommit={(v) => prop("binding", { ...l.binding, gain: +v })}
            />
          </section>
        )}
        <section>
          <h3>Layer order</h3>
          <div className="cols">
            <button
              onClick={() => shift(1)}
              disabled={scene.layers.at(-1) === l}
            >
              Forward
            </button>
            <button onClick={() => shift(-1)} disabled={scene.layers[0] === l}>
              Backward
            </button>
          </div>
        </section>
      </div>
    </aside>
  );
}
