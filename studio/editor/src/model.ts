/** Editor commands and boundary indexing. No rendering, animation or audio evaluation here. */
export type Cue = { id: string; startUs: number; endUs: number; text: string };
export type Key = { property: "opacity"; timeUs: number; value: number };
export type Layer = {
  id: string;
  type: "image" | "video" | "lyrics" | "waveform" | "bass-pulse";
  assetId?: string;
  fit?: "cover" | "contain";
  cues?: Cue[];
  x?: number;
  y?: number;
  fontSize?: number;
  fontFamily?: string;
  color?: string;
  opacity?: number;
  keyframes?: Key[];
  binding?: { source: string; property: string; gain: number };
};
export type Scene = {
  id: string;
  startUs: number;
  endUs: number;
  layers: Layer[];
};
export type Asset = {
  id: string;
  kind: "image" | "video" | "audio";
  path: string;
};
export type Project = {
  schemaVersion: 1;
  title: string;
  canvas: { width: number; height: number; fps: number };
  durationUs: number;
  assets: Asset[];
  audioAssetId: string;
  lyricOffsetUs: number;
  scenes: Scene[];
};
export type Selection = { sceneId: string; layerId: string; cueId?: string };
type EditState = { project: Project; missingAssetIds: string[] };
const state = ({ project, missingAssetIds }: EditState): EditState => ({
  project, missingAssetIds,
});
export type EditHistory = EditState & {
  past: EditState[];
  future: EditState[];
  revision: number;
};
export const history = (project: Project, missingAssetIds: string[] = []): EditHistory => ({
  missingAssetIds,
  project,
  past: [],
  future: [],
  revision: 0,
});
export function commit(h: EditHistory, p: Project, missingAssetIds = h.missingAssetIds): EditHistory {
  return JSON.stringify(p) === JSON.stringify(h.project)
    ? (missingAssetIds === h.missingAssetIds ? h : { ...h, missingAssetIds })
    : {
        project: p,
        missingAssetIds,
        past: [...h.past.slice(-59), state(h)],
        future: [],
        revision: h.revision + 1,
      };
}
export function undo(h: EditHistory): EditHistory {
  return h.past.length
    ? {
        ...h.past.at(-1)!,
        past: h.past.slice(0, -1),
        future: [state(h), ...h.future],
        revision: h.revision + 1,
      }
    : h;
}
export function redo(h: EditHistory): EditHistory {
  return h.future.length
    ? {
        ...h.future[0],
        past: [...h.past, state(h)],
        future: h.future.slice(1),
        revision: h.revision + 1,
      }
    : h;
}
export const clamp = (v: number, lo: number, hi: number) =>
  Math.max(lo, Math.min(hi, v));
export const totalFrames = (p: Project) =>
  Math.ceil((p.durationUs * p.canvas.fps) / 1e6);
export const timeUs = (frame: number, fps: number) =>
  Math.floor((frame * 1e6) / fps);
export const firstFrame = (us: number, fps: number) =>
  Math.ceil((us * fps) / 1e6);
export function clock(f: number, fps: number) {
  const sec = Math.floor(f / fps);
  return [Math.floor(sec / 60), sec % 60, f % fps]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export function resolve(p: Project, s: Selection) {
  const scene = p.scenes.find((x) => x.id === s.sceneId);
  const layer = scene?.layers.find((x) => x.id === s.layerId);
  return { scene, layer, cue: layer?.cues?.find((x) => x.id === s.cueId) };
}
export function firstSelection(p: Project): Selection {
  const s = p.scenes[0];
  const l = s?.layers.find((l) => l.type === "lyrics") ?? s?.layers[0];
  return {
    sceneId: s?.id ?? "",
    layerId: l?.id ?? "",
    cueId: l?.cues?.[0]?.id,
  };
}
export function editLayer(
  p: Project,
  s: Selection,
  f: (layer: Layer) => Layer,
): Project {
  return {
    ...p,
    scenes: p.scenes.map((z) =>
      z.id !== s.sceneId
        ? z
        : {
            ...z,
            layers: z.layers.map((l) => (l.id === s.layerId ? f(l) : l)),
          },
    ),
  };
}
export function changeCue(p: Project, s: Selection, f: (cue: Cue) => Cue) {
  return editLayer(p, s, (l) => ({
    ...l,
    cues: l.cues?.map((c) => (c.id === s.cueId ? f(c) : c)),
  }));
}
export type CueMove = "start" | "end" | "body";
export function moveCue(
  p: Project,
  s: Selection,
  mode: CueMove,
  us: number,
): Project {
  const { scene, layer, cue } = resolve(p, s);
  if (!scene || !layer?.cues || !cue || !Number.isFinite(us)) return p;
  const cues = layer.cues,
    i = cues.indexOf(cue),
    lo = cues[i - 1]?.endUs ?? 0,
    hi = cues[i + 1]?.startUs ?? scene.endUs - scene.startUs;
  const min = Math.ceil(1e6 / p.canvas.fps);
  const value = Math.round(us);
  if (mode === "body") {
    const width = cue.endUs - cue.startUs,
      start = clamp(value, lo, hi - width);
    return changeCue(p, s, (c) => ({
      ...c,
      startUs: start,
      endUs: start + width,
    }));
  }
  if (mode === "start") {
    if (cue.endUs - min < lo) return p;
    return changeCue(p, s, (c) => ({
      ...c,
      startUs: clamp(value, lo, c.endUs - min),
    }));
  }
  if (cue.startUs + min > hi) return p;
  return changeCue(p, s, (c) => ({
    ...c,
    endUs: clamp(value, c.startUs + min, hi),
  }));
}
export function cueVisibleAt(
  p: Project,
  scene: Scene,
  cue: Cue,
  frame: number,
) {
  const t = timeUs(frame, p.canvas.fps);
  return (
    t >= scene.startUs &&
    t < scene.endUs &&
    t - scene.startUs >= cue.startUs + p.lyricOffsetUs &&
    t - scene.startUs < cue.endUs + p.lyricOffsetUs
  );
}
export function cueFirstFrame(p: Project, s: Scene, c: Cue) {
  return clamp(
    firstFrame(
      Math.max(s.startUs, s.startUs + c.startUs + p.lyricOffsetUs),
      p.canvas.fps,
    ),
    0,
    totalFrames(p) - 1,
  );
}
export function relativeAssetPath(raw: unknown) {
  return (
    typeof raw === "string" &&
    raw.length > 0 &&
    !/[\\:\x00-\x1f]/.test(raw) &&
    !raw.startsWith("/") &&
    raw.split("/").every((seg) => Boolean(seg) && seg !== "." && seg !== "..")
  );
}
const int = (v: unknown): v is number => Number.isSafeInteger(v);
const id = (v: unknown): v is string =>
  typeof v === "string" && v.trim().length > 0;
function check(ok: unknown, where: string): asserts ok {
  if (!ok) throw new Error("Invalid project: " + where);
}
/** Defensive shape checks before showing a browser-opened document. Worker validation remains authoritative. */
export function readProject(input: unknown): Project {
  check(input && typeof input === "object", "expected a JSON object");
  const p = input as Project;
  check(
    p.schemaVersion === 1,
    "schemaVersion (only version 1 opens; original unchanged)",
  );
  check(
    id(p.title) &&
      p.canvas &&
      [p.canvas.width, p.canvas.height, p.canvas.fps, p.durationUs].every(
        (n) => int(n) && n > 0,
      ) &&
      int(p.lyricOffsetUs),
    "title, canvas or duration",
  );
  check(
    Number.isSafeInteger(p.durationUs * p.canvas.fps),
    "duration exceeds editor time range",
  );
  check(Array.isArray(p.assets) && Array.isArray(p.scenes), "assets/scenes");
  const assets = new Set<string>(),
    scenes = new Set<string>(),
    layers = new Set<string>();
  for (const a of p.assets) {
    check(
      a &&
        id(a.id) &&
        !assets.has(a.id) &&
        ["audio", "image", "video"].includes(a.kind) &&
        relativeAssetPath(a.path),
      "asset ID, kind or relative path",
    );
    assets.add(a.id);
  }
  check(
    p.assets.some((a) => a.id === p.audioAssetId && a.kind !== "image"),
    "audioAssetId",
  );
  let sceneEnd = 0;
  for (const scene of p.scenes) {
    check(
      scene &&
        id(scene.id) &&
        !scenes.has(scene.id) &&
        int(scene.startUs) &&
        int(scene.endUs) &&
        scene.startUs >= sceneEnd &&
        scene.endUs > scene.startUs &&
        scene.endUs <= p.durationUs &&
        Array.isArray(scene.layers),
      "scene boundaries or layers",
    );
    sceneEnd = scene.endUs;
    scenes.add(scene.id);
    for (const l of scene.layers) {
      check(
        l &&
          id(l.id) &&
          !layers.has(l.id) &&
          ["image", "video", "lyrics", "bass-pulse", "waveform"].includes(
            l.type,
          ),
        "layer type or ID",
      );
      layers.add(l.id);
      if (l.type === "image" || l.type === "video")
        check(
          p.assets.some((a) => a.id === l.assetId && a.kind === l.type),
          "media reference",
        );
      if (l.type === "lyrics") {
        check(
          Array.isArray(l.cues) &&
            typeof l.fontSize === "number" &&
            Number.isFinite(l.fontSize) &&
            l.fontSize > 0 &&
            Number.isFinite(l.x) &&
            Number.isFinite(l.y),
          "lyric layout",
        );
        const seen = new Set();
        let last = 0;
        for (const c of l.cues) {
          check(
            c &&
              id(c.id) &&
              !seen.has(c.id) &&
              typeof c.text === "string" &&
              int(c.startUs) &&
              int(c.endUs) &&
              c.startUs >= last &&
              c.endUs > c.startUs,
            "cue ID, text or interval",
          );
          seen.add(c.id);
          last = c.endUs;
        }
      }
      if (l.opacity !== undefined)
        check(
          Number.isFinite(l.opacity) && l.opacity >= 0 && l.opacity <= 1,
          "layer opacity",
        );
      if (l.keyframes !== undefined) {
        check(Array.isArray(l.keyframes), "keyframes");
        let last = -1;
        for (const k of l.keyframes) {
          check(
            k &&
              k.property === "opacity" &&
              int(k.timeUs) &&
              k.timeUs > last &&
              Number.isFinite(k.value) &&
              k.value >= 0 &&
              k.value <= 1,
            "opacity keyframe",
          );
          last = k.timeUs;
        }
      }
    }
  }
  return p;
}
