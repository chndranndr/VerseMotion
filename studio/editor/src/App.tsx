import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import firstCut from "../../../docs/examples/first-cut.versemotion.json";
import {
  history,
  undo,
  redo,
  commit,
  clamp,
  readProject,
  totalFrames,
  clock,
  resolve,
  firstSelection,
  cueVisibleAt,
  cueFirstFrame,
} from "./model";
import type { Layer, Project, Scene, Selection } from "./model";
import { getBridge, saveNotice } from "./bridge";
import type { DocumentHandle, JobStatus, RecoveryStatus } from "./bridge";
import { IconButton, Glyph, Field, Modal } from "./controls";
import CanvasEdit from "./CanvasEdit";
import ProjectChooser from "./ProjectChooser";
import "./canvas-edit.css";
import ProposalPanel from "./ProposalPanel";
import Inspector from "./Inspector";
import NewProject from "./NewProject";
import ArtworkDialog from "./ArtworkDialog";
import Timeline from "./Timeline";
import { usePreview } from "./usePreview";
import { analyzePeaks } from "./media";
type Tab = "Media" | "Lyrics" | "Scenes" | "Effects";
type ExportJob = {
  id: string;
  revision: number;
  from: number;
  to: number;
  status: JobStatus;
};
const tabs: Tab[] = ["Media", "Lyrics", "Scenes", "Effects"],
  icons: Record<Tab, string> = {
    Media: "media",
    Lyrics: "lyrics",
    Scenes: "scene",
    Effects: "fx",
  };
const sample = () => readProject(structuredClone(firstCut));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const localDoc = (p: Project): DocumentHandle => ({
  documentId: "browser:" + crypto.randomUUID(),
  project: p,
  missingAssetIds: p.assets.map((a) => a.id),
});
function localDownload(url?: string) {
  if (!url) return;
  try {
    const result = new URL(url, location.href);
    return result.origin === location.origin &&
      /^https?:$/.test(result.protocol)
      ? result.href
      : undefined;
  } catch {
    return undefined;
  }
}
const recoverKey = "versemotion.studio.recovery.v1";
function cached() {
  try {
    const v = localStorage.getItem(recoverKey);
    return v ? readProject(JSON.parse(v)) : null;
  } catch {
    return null;
  }
}
function download(name: string, json: Project) {
  const u = URL.createObjectURL(
    new Blob([JSON.stringify(json, null, 2) + "\n"], {
      type: "application/json",
    }),
  );
  const a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 3000);
}
// Unlike the timeline, the cue sheet follows selection, not the playhead.
const CueSheet = memo(function CueSheet({ p, scene, lyrics, sel, choose }: {
  p: Project; scene: Scene; lyrics: Layer; sel: Selection; choose: (s: Selection) => void;
}) {
  return (
    <ol className="cues">
      {lyrics.cues?.map((c, i) => (
        <li key={c.id}>
          <button
            className={
              sel.cueId === c.id && sel.layerId === lyrics.id
                ? "selected"
                : ""
            }
            onClick={() =>
              choose({
                sceneId: scene.id,
                layerId: lyrics.id,
                cueId: c.id,
              })
            }
          >
            <small>{String(i + 1).padStart(2, "0")}</small>
            <div>
              <strong>{c.text}</strong>
              <time>{clock(cueFirstFrame(p, scene, c), p.canvas.fps)}</time>
            </div>
          </button>
        </li>
      ))}
    </ol>
  );
});
export default function App() {
  const bridge = useMemo(getBridge, []),
    [h, setH] = useState(() => history(sample())),
    p = h.project,
    fps = p.canvas.fps,
    total = totalFrames(p);
  const [doc, setDoc] = useState(() => localDoc(p)),
    native = !!bridge && !doc.documentId.startsWith("browser:");
  const [saved, setSaved] = useState(() => JSON.stringify(p)),
    dirty = useMemo(() => JSON.stringify(p) !== saved, [p, saved]),
    [recovery, setRecovery] = useState<Project | null>(cached);
  const [tab, setTab] = useState<Tab>("Lyrics"),
    [sel, setSel] = useState<Selection>(() => firstSelection(p)),
    [frame, setFrame] = useState(0),
    [playing, setPlaying] = useState(false),
    [loop, setLoop] = useState(false),
    [start, setStart] = useState(0),
    [end, setEnd] = useState(total);
  const [compact, setCompact] = useState<"" | "project" | "inspector">("");
  const [guides, setGuides] = useState(false),
    [notice, setNotice] = useState(""),
    [failure, setFailure] = useState(""),
    [dialog, setDialog] = useState<
      "" | "export" | "replace" | "new" | "projects" | "artwork"
    >(""),
    [job, setJob] = useState<ExportJob | null>(null),
    [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState(false);
  const [loadedFrame, setLoadedFrame] = useState("");
  const [epoch, setEpoch] = useState(0);
  const [draftState, setDraftState] = useState<{
    id: string;
    epoch: number;
    state: RecoveryStatus["state"] | "error";
    message?: string;
    updatedAt?: string;
    revision?: number;
  }>();
  const canRecover = !!(
    native &&
    bridge?.recoveryStatus &&
    bridge?.saveRecovery &&
    bridge?.recover &&
    bridge?.discardRecovery
  );
  const draft =
    canRecover &&
    draftState?.id === doc.documentId &&
    draftState.epoch === epoch
      ? draftState
      : null;
  // A native draft belongs to a document, not a tab or a localStorage key.
  const lockedDraft = canRecover && draft?.state !== "none";
  const locked = opening || lockedDraft;
  const ownDraft = useRef<{ id: string; revision: number } | undefined>(
    undefined,
  );
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = writes.current.then(fn, fn);
    writes.current = next.catch(() => {});
    return next;
  }
  const [audioUrl, setAudioUrl] = useState(""),
    [peaks, setPeaks] = useState<number[]>([]),
    [assetEdits, setAssetEdits] = useState<Record<string, string>>({}),
    [audioWarn, setAudioWarn] = useState("");
  const newButton = useRef<HTMLButtonElement>(null);
  const player = useRef<HTMLAudioElement>(null),
    file = useRef<HTMLInputElement>(null),
    lrcFile = useRef<HTMLInputElement>(null),
    relinkFile = useRef<HTMLInputElement>(null),
    assetId = useRef(""),
    openAction = useRef<() => void>(() => {}),
    urls = useRef<string[]>([]),
    current = useRef({ doc: doc.documentId, rev: h.revision });
  current.current = { doc: doc.documentId, rev: h.revision };
  const missingIds = native ? h.missingAssetIds : doc.missingAssetIds;
  const audioPath = p.assets.find((a) => a.id === p.audioAssetId)?.path;
  const audioMissing = missingIds.includes(p.audioAssetId);
  const missing = missingIds.filter((id) => !assetEdits[id]);
  const snap = useMemo(
    () => ({ documentId: doc.documentId, project: p, revision: h.revision }),
    [doc.documentId, p, h.revision],
  );
  const preview = usePreview(
    native ? bridge : undefined,
    snap,
    frame,
    native &&
      !missing.length &&
      dialog !== "new" &&
      dialog !== "projects" &&
      !opening,
  );
  const scene = p.scenes.find((s) => s.id === sel.sceneId) ?? p.scenes[0],
    lyrics = scene?.layers.find((l) => l.type === "lyrics"),
    { layer, cue } = resolve(p, sel);
  const activeLabels = p.scenes
    .filter(
      (s) =>
        s.startUs <= Math.floor((frame * 1e6) / fps) &&
        s.endUs > Math.floor((frame * 1e6) / fps),
    )
    .flatMap((s) =>
      s.layers.flatMap((l) =>
        l.type === "lyrics"
          ? (l.cues ?? [])
              .filter((c) => cueVisibleAt(p, s, c, frame))
              .map((c) => ({ s, l, c }))
          : [],
      ),
    );
  const apply = useCallback((next: Project) => {
    try {
      readProject(next);
      setH((prev) => commit(prev, next));
      setFailure("");
    } catch (e) {
      setFailure(msg(e));
    }
  }, []);
  const seek = useCallback(
    (n: number) => {
      setPlaying(false);
      const f = clamp(n, 0, total - 1);
      setFrame(f);
      if (player.current && audioUrl) player.current.currentTime = f / fps;
    },
    [total, fps, audioUrl],
  );
  const choose = useCallback((s: Selection) => {
    setSel(s);
    const { scene, cue } = resolve(p, s);
    if (scene && cue) seek(cueFirstFrame(p, scene, cue));
  }, [p, seek]);
  function releaseUrls() {
    urls.current.forEach((u) => URL.revokeObjectURL(u));
    urls.current = [];
  }
  useEffect(() => () => releaseUrls(), []);
  function replace(d: DocumentHandle, isRecovery = false) {
    const next = readProject(d.project);
    ownDraft.current = undefined;
    setEpoch((n) => n + 1);
    setLoadedFrame("");
    setPlaying(false);
    releaseUrls();
    setAssetEdits({});
    setDoc(d);
    setH(history(next, d.missingAssetIds));
    setSaved(isRecovery ? "" : JSON.stringify(next));
    setSel(firstSelection(next));
    setTab("Lyrics");
    setLoop(false);
    setGuides(false);
    setCompact("");
    setAudioUrl("");
    setPeaks([]);
    setAudioWarn("");
    setStart(0);
    setEnd(totalFrames(next));
    setFrame(0);
    setFailure("");
    setNotice(
      isRecovery
        ? "Recovered locally. Save a copy to keep your edits."
        : (d.diagnostics ?? []).join("; "),
    );
    setDialog("");
    setJob(null);
  }
  function guard(fn: () => void) {
    if (busy || job?.status.state === "running") {
      setFailure("Wait for the current operation or cancel the export first.");
      return;
    }
    if (dirty) {
      openAction.current = fn;
      setDialog("replace");
    } else fn();
  }
  function newProject() {
    if (!bridge?.newProject) {
      setPlaying(false);
      setDialog("new");
      return;
    }
    guard(() => {
      setPlaying(false);
      setDialog("new");
    });
  }
  function installNew(d: DocumentHandle) {
    replace(d);
    // Only clear discarded edits once the native document was actually created.
    if (dirty) {
      try {
        localStorage.removeItem(recoverKey);
      } catch {}
      setRecovery(null);
    }
    setNotice(
      "Project created locally · " +
        (d.project.durationUs / 1e6).toFixed(2) +
        " s · " +
        d.project.canvas.width +
        " × " +
        d.project.canvas.height +
        (d.missingAssetIds.includes(d.project.audioAssetId)
          ? " · audio missing"
          : " · audio linked") +
        (d.diagnostics?.length ? " · " + d.diagnostics.join("; ") : ""),
    );
  }
  async function openChosen(projectId: string) {
    if (!native || !bridge?.openProject || busy) return;
    setBusy(true);
    setOpening(true);
    setPlaying(false);
    try {
      // A just-started native thumbnail/waveform may still hold the prior
      // document. Only retry this explicit non-mutating busy refusal.
      const d = await serial(async () => {
        const end = performance.now() + 7000;
        for (;;) {
          try {
            return await bridge.openProject!({
              documentId: snap.documentId,
              projectId,
            });
          } catch (e) {
            if (
              !msg(e).includes(
                "Wait for current project operations before switching documents",
              ) ||
              performance.now() >= end ||
              current.current.doc !== snap.documentId
            )
              throw e;
            await new Promise((r) => setTimeout(r, 180));
          }
        }
      });
      replace(d);
    } finally {
      setOpening(false);
      setBusy(false);
    }
  }
  function browse() {
    guard(() => file.current?.click());
  }
  const openNative = async () => {
    if (!bridge) {
      browse();
      return;
    }
    setBusy(true);
    setOpening(true);
    setPlaying(false);
    try {
      const d = await bridge.open();
      if (
        d &&
        current.current.doc === snap.documentId &&
        current.current.rev === snap.revision
      )
        replace(d);
      else if (d) setFailure("Project changed while opening. Try Open again.");
    } catch (e) {
      setFailure(msg(e));
    } finally {
      setOpening(false);
      setBusy(false);
    }
  };
  async function save() {
    if (busy || lockedDraft) return;
    setBusy(true);
    setFailure("");
    try {
      readProject(p);
      if (native && bridge) {
        const r = await serial(() => bridge.save(snap));
        const message = saveNotice(r, snap.revision);
        if (current.current.doc !== snap.documentId) return;
        ownDraft.current = undefined;
        setNotice(message);
        // The project was published, but a leftover draft may block later saves.
        if (r.warning && canRecover) setEpoch((n) => n + 1);
      } else {
        download(
          p.title.replace(/[\\/:*?"<>|]/g, "-") + ".versemotion.json",
          p,
        );
        setNotice("Project JSON downloaded. Keep media beside your project.");
      }
      setSaved(JSON.stringify(p));
      if (!canRecover && current.current.rev === snap.revision) {
        localStorage.removeItem(recoverKey);
        setRecovery(null);
      }
    } catch (e) {
      setFailure(msg(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!canRecover || !bridge?.recoveryStatus) return;
    let alive = true;
    const id = doc.documentId;
    bridge.recoveryStatus({ documentId: id }).then(
      (r) => {
        if (alive) setDraftState({ id, epoch, ...r });
      },
      (e) => {
        if (alive)
          setDraftState({ id, epoch, state: "error", message: msg(e) });
      },
    );
    return () => {
      alive = false;
    };
  }, [bridge, canRecover, doc.documentId, epoch]);
  async function reviewDraft(action: "restore" | "discard") {
    if (
      !canRecover ||
      !bridge ||
      !draft ||
      busy ||
      (action === "restore" && draft.state !== "available")
    )
      return;
    setBusy(true);
    setFailure("");
    setPlaying(false);
    try {
      const id = doc.documentId;
      if (action === "restore") {
        const r = await serial(() => bridge.recover!({ documentId: id }));
        const restored = readProject(r.project);
        if (current.current.doc !== id) return;
        ownDraft.current = { id, revision: r.revision };
        setH({
          ...history(restored, r.missingAssetIds),
          revision: Math.max(h.revision + 1, r.revision),
        });
        setSel(firstSelection(restored));
        setStart(0);
        setEnd(totalFrames(restored));
        setFrame(0);
        setNotice("Draft restored. Save project to replace the saved version.");
      } else {
        await serial(() => bridge.discardRecovery!({ documentId: id }));
        if (current.current.doc !== id) return;
        ownDraft.current = undefined;
        setNotice("Draft discarded. The saved project is unchanged.");
      }
      setDraftState({ id, epoch, state: "none" });
    } catch (e) {
      setFailure(msg(e));
      setEpoch((n) => n + 1);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (
      !canRecover ||
      !draft ||
      draft.state !== "none" ||
      busy ||
      opening ||
      (!dirty && h.revision === 0)
    )
      return;
    let enabled = true;
    const timer = setTimeout(() => {
      void serial(async () => {
        if (
          !enabled ||
          current.current.doc !== snap.documentId ||
          current.current.rev !== snap.revision
        )
          return;
        if (dirty) {
          const r = await bridge!.saveRecovery!(snap);
          if (r.revision !== snap.revision)
            throw Error("Draft revision was not acknowledged.");
          ownDraft.current = { id: snap.documentId, revision: r.revision };
        } else if (ownDraft.current?.id === snap.documentId) {
          await bridge!.discardRecovery!({
            documentId: snap.documentId,
            ownedRevision: ownDraft.current.revision,
          });
          ownDraft.current = undefined;
        }
      }).catch((e) => {
        if (enabled)
          setNotice(
            "Could not update the recovery draft. Save the project: " + msg(e),
          );
      });
    }, 400);
    return () => {
      enabled = false;
      clearTimeout(timer);
    };
  }, [bridge, canRecover, draft, dirty, snap, h.revision, busy, opening]);
  useEffect(() => {
    if (!dirty || canRecover) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(recoverKey, JSON.stringify(p));
      } catch {
        setNotice("Recovery storage unavailable. Save a project copy.");
      }
    }, 400);
    return () => clearTimeout(t);
  }, [p, dirty, canRecover]);
  useEffect(() => {
    if (!dirty) return;
    const cb = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", cb);
    return () => window.removeEventListener("beforeunload", cb);
  }, [dirty]);
  useEffect(() => {
    let live = true,
      t: number | undefined;
    setAudioUrl("");
    setAudioWarn("");
    setPeaks([]);
    const local = assetEdits[p.audioAssetId];
    if (local) {
      setAudioUrl(local);
      fetch(local)
        .then((r) => r.blob())
        .then((b) => analyzePeaks(b))
        .then((v) => {
          if (live) setPeaks(v);
        })
        .catch((e) => {
          if (live) setAudioWarn(msg(e));
        });
    } else if (
      native &&
      bridge?.audio &&
      audioPath && !audioMissing
    )
      bridge
        .audio({ documentId: doc.documentId, assetId: p.audioAssetId, assetPath: audioPath })
        .then((obj) => {
          if (!live) return;
          setAudioUrl(obj.url);
          if (obj.peaks?.length) setPeaks(obj.peaks);
          else if (obj.peaksJobId && bridge.audioPeaks) {
            const jobId = obj.peaksJobId,
              fetchPeaks = bridge.audioPeaks.bind(bridge);
            const poll = async () => {
              try {
                const s = await fetchPeaks({
                  documentId: doc.documentId,
                  jobId,
                });
                if (!live) return;
                if (s.state === "done") setPeaks(s.peaks ?? []);
                else if (s.state === "running")
                  t = window.setTimeout(poll, 500);
                else
                  setAudioWarn(
                    s.detail ||
                      "Waveform unavailable. Playback is still available.",
                  );
              } catch (e) {
                if (live) setAudioWarn("Waveform analysis: " + msg(e));
              }
            };
            void poll();
          }
        })
        .catch((e) => {
          if (live) setAudioWarn(msg(e));
        });
    return () => {
      live = false;
      if (t !== undefined) clearTimeout(t);
    };
  }, [assetEdits, doc.documentId, native, bridge, p.audioAssetId, audioPath, audioMissing]);
  const toggle = useCallback(() => {
    if (playing) {
      setPlaying(false);
      return;
    }
    if (loop && (frame < start || frame >= end)) setFrame(start);
    else if (frame === total - 1) setFrame(loop ? start : 0);
    setPlaying(true);
  }, [playing, loop, frame, start, end, total]);
  const frameRef = useRef(frame);
  frameRef.current = frame;
  useEffect(() => {
    const a = player.current;
    if (!playing) {
      a?.pause();
      return;
    }
    let alive = true,
      raf = 0,
      origin = frameRef.current,
      begin = performance.now();
    const initial = origin / fps;
    if (audioUrl && a) {
      a.currentTime = initial;
      a.play().catch((e) => {
        if (alive) {
          setPlaying(false);
          setFailure("Audio playback: " + msg(e));
        }
      });
    }
    function tick() {
      if (!alive) return;
      const n =
        audioUrl && a
          ? Math.floor(a.currentTime * fps + 1e-6)
          : origin + Math.floor(((performance.now() - begin) * fps) / 1000);
      if (n >= (loop ? end : total) || (audioUrl && a?.ended)) {
        if (loop) {
          if (a && audioUrl) {
            a.currentTime = start / fps;
            void a.play().catch(() => setPlaying(false));
          }
          origin = start;
          begin = performance.now();
          setFrame(start);
        } else {
          setFrame(total - 1);
          setPlaying(false);
          return;
        }
      } else setFrame(clamp(n, 0, total - 1));
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      a?.pause();
    };
  }, [playing, audioUrl, loop, start, end, total, fps]);
  useEffect(() => {
    const cb = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (
        t?.closest("input,textarea,select,[contenteditable=true],dialog") ||
        dialog ||
        locked
      )
        return;
      const cmd = e.metaKey || e.ctrlKey;
      if (bridge && cmd && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        if (!e.repeat) guard(() => void openNative());
      } else if (cmd && e.key.toLowerCase() === "z") {
        e.preventDefault();
        setH(e.shiftKey ? redo : undo);
      } else if (e.key === " " && !t?.closest("button")) {
        e.preventDefault();
        toggle();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        seek(frame + (e.key === "ArrowRight" ? 1 : -1));
      }
    };
    window.addEventListener("keydown", cb);
    return () => window.removeEventListener("keydown", cb);
  }, [dialog, locked, frame, seek, toggle, bridge, guard, openNative]);
  const relink = async (id: string) => {
    if (!native || !bridge) {
      assetId.current = id;
      relinkFile.current?.click();
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      const d = await bridge.relink({ ...snap, assetId: id });
      if (
        d &&
        current.current.doc === snap.documentId &&
        current.current.rev === snap.revision
      ) {
        readProject(d.project);
        setH((prev) => commit(prev, d.project, d.missingAssetIds));
        setFailure("");
        setNotice("Asset relinked. Save to keep the new reference.");
      }
    } catch (e) {
      setFailure(msg(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!job || job.status.state !== "running" || !bridge) return;
    let live = true,
      t: number;
    const poll = async () => {
      try {
        const status = await bridge.exportStatus({ jobId: job.id });
        if (live) {
          setJob((j) => (j?.id === job.id ? { ...j, status } : j));
          if (status.state === "running") t = window.setTimeout(poll, 500);
        }
      } catch (e) {
        if (live)
          setJob((j) =>
            j?.id === job.id
              ? {
                  ...j,
                  status: {
                    state: "failed",
                    progress: 0,
                    detail: "Status unavailable: " + msg(e),
                  },
                }
              : j,
          );
      }
    };
    t = window.setTimeout(poll, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [job?.id, job?.status.state, bridge]);
  const runExport = async () => {
    if (!native || !bridge || missing.length || busy) return;
    setBusy(true);
    try {
      const r = await bridge.export({
        ...snap,
        startFrame: start,
        endFrame: end,
      });
      if (r)
        setJob({
          id: r.jobId,
          revision: h.revision,
          from: start,
          to: end,
          status: { state: "running", progress: 0 },
        });
    } catch (e) {
      setFailure(msg(e));
    } finally {
      setBusy(false);
    }
  };
  const addFx = (type: "waveform" | "bass-pulse") => {
    if (!scene) return;
    const exists = scene.layers.find((l) => l.type === type);
    if (exists) {
      choose({ sceneId: scene.id, layerId: exists.id });
      return;
    }
    const id = type + "-" + crypto.randomUUID().slice(0, 6);
    const fx =
      type === "waveform"
        ? {
            id,
            type,
            color: "#8BD8C1",
            opacity: 0.65,
            y: p.canvas.height * 0.75,
          }
        : {
            id,
            type,
            color: "#F4D48A",
            opacity: 0.2,
            binding: { source: "bass", property: "scale", gain: 0.22 },
          };
    apply({
      ...p,
      scenes: p.scenes.map((s) =>
        s !== scene ? s : { ...s, layers: [...s.layers, fx] },
      ),
    });
    setSel({ sceneId: scene.id, layerId: id });
  };
  const handleFile = async (f?: File) => {
    if (!f) return;
    try {
      if (f.size > 8 * 1024 * 1024)
        throw Error("This editor opens JSON documents up to 8 MiB.");
      const next = readProject(JSON.parse(await f.text()));
      replace(localDoc(next));
    } catch (e) {
      setFailure(msg(e));
    }
  };
  const importLrc = async (f?: File) => {
    if (!f || !native || !lyrics || !bridge || busy) return;
    setBusy(true);
    try {
      if (f.size > 2 * 1024 * 1024) throw Error("LRC file is too large.");
      const r = await bridge.importLrc({
        ...snap,
        layerId: lyrics.id,
        text: await f.text(),
      });
      if (
        current.current.doc !== snap.documentId ||
        current.current.rev !== snap.revision
      )
        throw Error("The project changed. Import the lyrics again.");
      readProject(r.project);
      apply(r.project);
      setSel(firstSelection(r.project));
      setNotice(r.diagnostics.join("; ") || "Lyrics imported.");
    } catch (e) {
      setFailure(msg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main>
      <header className="topbar">
        <div className="brand">
          <span className="logo">
            <i />
            <i />
            <i />
          </span>
          <b>VerseMotion</b>
          <span>Studio</span>
        </div>
        <span className="divider" />
        <h1>{p.title}</h1>
        <span
          className={"saveState " + (dirty ? "dirty" : "")}
          title={dirty ? "Unsaved changes" : "No unsaved changes"}
        >
          {opening ? "Opening…" : dirty ? "Edited" : native ? "Saved" : "Local"}
        </span>
        <div className="fill" />
        <IconButton
          name="undo"
          label="Undo"
          disabled={locked || !h.past.length}
          onClick={() => setH(undo)}
        />
        <IconButton
          name="redo"
          label="Redo"
          disabled={locked || !h.future.length}
          onClick={() => setH(redo)}
        />
        <span className="divider" />
        <button
          type="button"
          className="newBtn"
          title="New project"
          aria-label="New project"
          ref={newButton}
          disabled={busy}
          onClick={newProject}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          <span>New</span>
        </button>
        <IconButton
          name="folder"
          label="Open project"
          disabled={busy}
          onClick={() => (bridge ? guard(() => void openNative()) : browse())}
        />
        {native && bridge?.listProjects && bridge?.openProject && (
          <button
            className="newBtn projectsBtn"
            aria-label="Browse projects"
            title="Browse projects in this workspace"
            disabled={busy}
            onClick={() =>
              guard(() => {
                setPlaying(false);
                setDialog("projects");
              })
            }
          >
            <Glyph name="projects" />
            <span>Projects</span>
          </button>
        )}
        <IconButton
          name="save"
          label="Save project"
          disabled={busy || lockedDraft}
          onClick={() => void save()}
        />
        <button
          className="primary"
          disabled={busy || lockedDraft}
          onClick={() => setDialog("export")}
        >
          <Glyph name="export" />
          Export
        </button>
      </header>
      <div className="notify" aria-live="polite">
        {failure ? (
          <div className="alert">
            <Glyph name="warn" />
            {failure}
            <button onClick={() => setFailure("")}>Dismiss</button>
          </div>
        ) : notice ? (
          <div>
            {notice}
            <button onClick={() => setNotice("")}>Dismiss</button>
          </div>
        ) : null}
        {canRecover && (!draft || draft.state !== "none") && (
          <div className="recoverNotice">
            <span>
              {!draft
                ? "Checking for a recovery draft…"
                : draft.state === "available"
                  ? "Unsaved draft found" +
                    (Number.isSafeInteger(draft.revision)
                      ? " · revision " + draft.revision
                      : "") +
                    ". Your saved project is unchanged."
                  : draft.state === "conflict"
                    ? "The saved project changed after this draft. Restore is disabled to protect the newer file."
                    : draft.state === "corrupt"
                      ? "This recovery draft cannot be read. The saved project is still intact."
                      : "Could not check recovery: " + draft.message}
            </span>
            {draft && (
              <span className="recoveryActions">
                {draft.state === "available" && (
                  <button
                    disabled={busy}
                    onClick={() => void reviewDraft("restore")}
                  >
                    Restore draft
                  </button>
                )}
                {draft.state === "error" ? (
                  <button
                    disabled={busy}
                    onClick={() => setEpoch((n) => n + 1)}
                  >
                    Retry check
                  </button>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() => void reviewDraft("discard")}
                  >
                    Discard draft
                  </button>
                )}
              </span>
            )}
          </div>
        )}
        {!canRecover && recovery && !dirty && (
          <div>
            Unsaved local recovery: {recovery.title}
            <button
              disabled={busy}
              onClick={() => replace(localDoc(recovery), true)}
            >
              Recover copy
            </button>
            <button
              onClick={() => {
                localStorage.removeItem(recoverKey);
                setRecovery(null);
              }}
            >
              Discard recovery
            </button>
          </div>
        )}
      </div>
      <div className="compactNav" inert={locked}>
        <button
          aria-pressed={compact === "project"}
          onClick={() => setCompact(compact === "project" ? "" : "project")}
        >
          Project
        </button>
        <button
          aria-pressed={compact === "inspector"}
          onClick={() => setCompact(compact === "inspector" ? "" : "inspector")}
        >
          Inspector
        </button>
      </div>
      <div className="desk" data-drawer={compact} inert={locked}>
        <aside className="drawer">
          <header className="panelHead">
            <h2>Project</h2>
            <span className="counter">01</span>
          </header>
          <nav className="tabs" aria-label="Project panels">
            {tabs.map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => setTab(t)}
              >
                <Glyph name={icons[t]} />
                {t}
              </button>
            ))}
          </nav>
          <div className="drawerBody">
            <div className="sectionTitle">
              <h3>{tab === "Lyrics" ? "Cue sheet" : tab}</h3>
              <span>
                {tab === "Lyrics"
                  ? String(lyrics?.cues?.length ?? 0).padStart(2, "0")
                  : ""}
              </span>
            </div>
            {tab === "Lyrics" && (
              <>
                {scene && lyrics ? (
                  <CueSheet p={p} scene={scene} lyrics={lyrics} sel={sel} choose={choose} />
                ) : <ol className="cues" />}
                <button
                  className="textAction"
                  disabled={busy || !native || !lyrics}
                  title={!native ? "LRC import requires the local worker" : ""}
                  onClick={() => lrcFile.current?.click()}
                >
                  ＋ Import LRC
                </button>
                <Field
                  name="Global lyric offset"
                  unit="ms"
                  step={0.001}
                  value={p.lyricOffsetUs / 1000}
                  onCommit={(v) =>
                    apply({ ...p, lyricOffsetUs: Math.round(+v * 1000) })
                  }
                />
              </>
            )}
            {tab === "Media" && (
              <div className="assetList">
                <button className="artLaunch" disabled={busy || !scene}
                  onClick={() => { setPlaying(false); setDialog("artwork"); }}>
                  <Glyph name="media" /> Generate artwork
                </button>
                {p.assets.map((a) => (
                  <article key={a.id}>
                    <div>
                      <Glyph name={a.kind === "audio" ? "wave" : "media"} />
                      <strong>{a.path.split("/").pop()}</strong>
                    </div>
                    <small>
                      {a.kind} ·{" "}
                      {missing.includes(a.id)
                        ? "Missing"
                        : native
                          ? "Linked"
                          : "Browser preview"}
                    </small>
                    <button disabled={busy} onClick={() => void relink(a.id)}>
                      <Glyph name="relink" />
                      {native ? "Relink" : "Link for preview"}
                    </button>
                  </article>
                ))}
              </div>
            )}
            {tab === "Scenes" &&
              p.scenes.map((s) => (
                <button
                  key={s.id}
                  className="rowAction"
                  onClick={() => {
                    setSel({
                      sceneId: s.id,
                      layerId: s.layers.at(-1)?.id ?? "",
                    });
                    seek(Math.ceil((s.startUs * fps) / 1e6));
                  }}
                >
                  <Glyph name="scene" />
                  {s.id}
                </button>
              ))}
            {tab === "Effects" && (
              <>
                {(["bass-pulse", "waveform"] as const).map((t) => (
                  <button
                    className="rowAction"
                    key={t}
                    onClick={() => addFx(t)}
                  >
                    <Glyph name="fx" />
                    {t === "bass-pulse" ? "Bass pulse" : "Waveform"}
                    <small>
                      {scene?.layers.some((l) => l.type === t) ? "Edit" : "Add"}
                    </small>
                  </button>
                ))}
                <ProposalPanel
                  key={doc.documentId}
                  documentId={doc.documentId}
                  project={p}
                  revision={h.revision}
                  sel={sel}
                  apply={apply}
                />
              </>
            )}
          </div>
          <div className="drawerFoot">
            <i className={native ? "connected" : ""} />
            {native ? "Local worker" : "Browser workspace"}
          </div>
        </aside>
        <section className="monitor">
          <header className="monitorBar">
            <h2>Composition</h2>
            <span className="sceneName">{scene?.id ?? "No scene"}</span>
            <div className="fill" />
            <span>
              {p.canvas.width} × {p.canvas.height}
            </span>
            <IconButton
              name="guide"
              label="Show canvas guides"
              pressed={guides}
              onClick={() => setGuides(!guides)}
            />
          </header>
          <div className="stage">
            <div
              className={
                "surface " + (!native || missing.length ? "guideOnly" : "")
              }
              style={
                {
                  aspectRatio: p.canvas.width + "/" + p.canvas.height,
                  "--ratio": p.canvas.width / p.canvas.height,
                } as React.CSSProperties
              }
            >
              {opening ? (
                <span className="canvasMsg">Opening project…</span>
              ) : !native || missing.length ? (
                <>
                  <div className="calibration" />
                  <small className="slateTag">LAYOUT GUIDE</small>
                  {activeLabels.map(({ c, l }) => (
                    <span
                      className="layoutCaption"
                      key={l.id}
                      style={{
                        left:
                          ((l.x ?? p.canvas.width / 2) / p.canvas.width) * 100 +
                          "%",
                        top:
                          ((l.y ?? p.canvas.height / 2) / p.canvas.height) *
                            100 +
                          "%",
                        fontSize:
                          ((l.fontSize ?? 70) / p.canvas.width) * 100 + "cqw",
                        color: l.color,
                      }}
                    >
                      {c.text}
                    </span>
                  ))}
                </>
              ) : preview.image ? (
                <img
                  className="nativeFrame"
                  src={preview.image.imageUrl}
                  draggable={false}
                  onLoad={(e) => {
                    const u = preview.image?.imageUrl;
                    if (
                      u &&
                      e.currentTarget.currentSrc ===
                        new URL(u, location.href).href
                    )
                      setLoadedFrame(
                        doc.documentId + ":" + preview.image?.requestId,
                      );
                  }}
                  alt={"Worker-rendered frame " + preview.image.frame}
                />
              ) : (
                <span className="canvasMsg">
                  {preview.error ? "Preview unavailable" : "Rendering frame…"}
                </span>
              )}
              {guides && <div className="guides" />}
              {native &&
                !locked &&
                !busy &&
                !playing &&
                !dialog &&
                !missing.length &&
                preview.image?.documentId === doc.documentId &&
                preview.image.revision === h.revision &&
                preview.image.frame === frame &&
                loadedFrame ===
                  doc.documentId + ":" + preview.image.requestId && (
                  <CanvasEdit
                    key={doc.documentId + ":" + preview.image.requestId}
                    p={p}
                    image={preview.image}
                    sel={sel}
                    select={setSel}
                    apply={apply}
                  />
                )}
            </div>
          </div>
          <div className="monitorInfo">
            <span>
              {!native
                ? "Layout guide · not a rendered frame"
                : missing.length
                  ? "Layout guide · missing media"
                  : preview.error
                    ? "Render failed"
                    : preview.image
                      ? "Worker preview · frame " + preview.image.frame
                      : "Waiting for worker"}
            </span>
            <span>{fps} fps</span>
          </div>
          {preview.error && (
            <p className="frameError" role="alert">
              {preview.error}
            </p>
          )}
          <div className="transport">
            <time aria-label="Current timecode">{clock(frame, fps)}</time>
            <div className="transportMid">
              <IconButton
                name="loop"
                label="Loop selected range"
                pressed={loop}
                onClick={() => setLoop(!loop)}
              />
              <IconButton
                name="previous"
                label="Previous frame"
                onClick={() => seek(frame - 1)}
              />
              <button
                className="play"
                aria-label={playing ? "Pause" : "Play"}
                onClick={toggle}
              >
                <Glyph name={playing ? "pause" : "play"} />
              </button>
              <IconButton
                name="next"
                label="Next frame"
                onClick={() => seek(frame + 1)}
              />
            </div>
            <small>{audioUrl ? "Audio clock" : "Silent transport"}</small>
          </div>
        </section>
        <Inspector p={p} sel={sel} frame={frame} apply={apply} />
      </div>
      <Timeline
        opening={locked}
        p={p}
        sel={sel}
        frame={frame}
        start={start}
        end={end}
        setStart={setStart}
        setEnd={setEnd}
        seek={seek}
        choose={choose}
        apply={apply}
        peaks={peaks}
      />
      <footer>
        <span className="statusDot" />
        {missing.length ? (
          <button
            onClick={() => {
              setTab("Media");
              setCompact("project");
            }}
          >
            {missing.length} missing asset{missing.length !== 1 ? "s" : ""} ·
            Relink
          </button>
        ) : native ? (
          "Media linked"
        ) : (
          "Editor only"
        )}
        <div className="fill" />
        {audioWarn && (
          <span title={audioWarn}>
            {audioUrl ? "Waveform unavailable" : "Audio unavailable"}
          </span>
        )}
        <span>{native ? "Preview skips " + preview.skips : "Offline"}</span>
        <span>
          Frame {frame} / {total - 1}
        </span>
      </footer>
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          void handleFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={lrcFile}
        type="file"
        accept=".lrc,text/plain"
        hidden
        onChange={(e) => {
          void importLrc(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <input
        ref={relinkFile}
        type="file"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            const u = URL.createObjectURL(f);
            urls.current.push(u);
            setAssetEdits((prev) => ({ ...prev, [assetId.current]: u }));
            setNotice(
              "Linked for this browser session. The saved reference is unchanged.",
            );
          }
          e.target.value = "";
        }}
      />
      <audio
        src={audioUrl || undefined}
        ref={player}
        preload="metadata"
        onError={() => {
          if (audioUrl) {
            setAudioWarn("The selected track could not play.");
            setAudioUrl("");
          }
        }}
      />
      {dialog === "artwork" && scene && (
        <ArtworkDialog key={[epoch, doc.documentId, h.revision, scene.id, sel.layerId].join(":")}
          bridge={native ? bridge : undefined} snapshot={snap}
          scene={scene} selectedLayerId={sel.layerId}
          close={() => setDialog("")}
          accept={(project, layerId) => {
            if (current.current.doc !== snap.documentId || current.current.rev !== snap.revision)
              throw Error("The project changed. Start a new artwork request.");
            apply(readProject(project));
            setSel({sceneId: scene.id, layerId});
            setDialog("");
            setNotice("Artwork applied. Undo restores the previous image.");
          }}
        />
      )}
      {dialog === "projects" && bridge && (
        <ProjectChooser
          bridge={bridge}
          locked={busy}
          open={openChosen}
          close={() => {
            if (!busy) setDialog("");
          }}
        />
      )}
      {dialog === "new" && (
        <NewProject
          bridge={bridge}
          returnFocus={newButton.current}
          close={() => setDialog("")}
          onCreated={installNew}
          onBusy={setBusy}
        />
      )}
      {dialog === "replace" && (
        <Modal title="Leave unsaved edits?" close={() => setDialog("")}>
          <p>Save a copy first if you want to keep this version.</p>
          <div className="dialogActions">
            <button onClick={() => setDialog("")}>Keep editing</button>
            <button
              onClick={() => {
                setDialog("");
                openAction.current();
              }}
            >
              Continue without saving
            </button>
          </div>
        </Modal>
      )}
      {dialog === "export" && (
        <Modal title="Export proof" close={() => setDialog("")}>
          <p>
            {p.canvas.width} × {p.canvas.height} · {fps} fps · H.264 / AAC
          </p>
          <div className="exportRange">
            <b>
              {clock(start, fps)} → {clock(end, fps)}
            </b>
            <span>{end - start} frames · end exclusive</span>
          </div>
          {!native ? (
            <p role="status">
              Export needs the local VerseMotion worker. No video has been
              rendered in this browser workspace.
            </p>
          ) : missing.length ? (
            <p role="status">
              Relink {missing.length} missing asset
              {missing.length > 1 ? "s" : ""} before exporting.
            </p>
          ) : null}
          {job && (
            <div className="job" aria-live="polite">
              <b>
                {job.status.state} · revision {job.revision}
              </b>
              <small>
                Frames [{job.from}, {job.to})
                {h.revision !== job.revision
                  ? " · later edits not included"
                  : ""}
              </small>
              <progress value={job.status.progress} max="1" />
              {job.status.detail && <small>{job.status.detail}</small>}
              {job.status.state === "done" &&
                localDownload(job.status.downloadUrl) && (
                  <a href={localDownload(job.status.downloadUrl)} download>
                    Download completed MP4
                  </a>
                )}
            </div>
          )}
          <div className="dialogActions">
            {job?.status.state === "running" ? (
              <button
                onClick={() =>
                  bridge
                    ?.cancelExport({ jobId: job.id })
                    .catch((e) => setFailure(msg(e)))
                }
              >
                Cancel export
              </button>
            ) : (
              <button
                className="primary"
                disabled={!native || !!missing.length || busy}
                onClick={() => void runExport()}
              >
                Export range
              </button>
            )}
            <button onClick={() => setDialog("")}>Close</button>
          </div>
        </Modal>
      )}
    </main>
  );
}
