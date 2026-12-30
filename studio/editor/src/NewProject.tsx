import { useRef, useState } from "react";
import { Modal } from "./controls";
import type { DocumentHandle, NewProjectRequest, StudioBridge } from "./bridge";

type Mode = "still" | "video";
type Format = "landscape" | "portrait";
const MAX_MEDIA = 128 * 1024 * 1024;
const MAX_LRC = 1024 * 1024;
function validateFile(f: File | undefined, name: string, max: number) {
  if (!f) throw new Error("Choose " + name.toLowerCase() + ".");
  if (f.size === 0) throw new Error(name + " is empty.");
  if (f.size > max)
    throw new Error(
      name + " exceeds " + Math.round(max / 1024 / 1024) + " MiB.",
    );
}
export default function NewProject({
  bridge,
  returnFocus,
  close,
  onCreated,
  onBusy,
}: {
  bridge: StudioBridge | undefined;
  returnFocus?: HTMLElement | null;
  close: () => void;
  onCreated: (d: DocumentHandle) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [title, setTitle] = useState("Untitled project");
  const [mode, setMode] = useState<Mode>("still");
  const [format, setFormat] = useState<Format>("landscape");
  const [image, setImage] = useState<File>(),
    [audio, setAudio] = useState<File>(),
    [video, setVideo] = useState<File>(),
    [lrc, setLrc] = useState<File>();
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const locked = useRef(false);
  const create = async () => {
    if (locked.current || !bridge?.newProject) return;
    setError("");
    try {
      const clean = title.trim();
      if (!clean || clean.length > 100)
        throw new Error("Enter a project title (1–100 characters).");
      if (mode === "still") {
        validateFile(image, "Image file", MAX_MEDIA);
        validateFile(audio, "Audio file", MAX_MEDIA);
      } else validateFile(video, "Video file", MAX_MEDIA);
      if (lrc) validateFile(lrc, "Timed lyrics", MAX_LRC);
      const canvas =
        format === "landscape"
          ? { width: 1920, height: 1080, fps: 30 as const }
          : { width: 1080, height: 1920, fps: 30 as const };
      const request: NewProjectRequest = {
        title: clean,
        canvas,
        ...(mode === "still" ? { image, audio } : { video }),
        ...(lrc ? { lrc } : {}),
      };
      locked.current = true;
      setPending(true);
      onBusy(true);
      const d = await bridge.newProject(request);
      if (!d) {
        setError("Project creation was cancelled. Nothing was opened.");
        return;
      }
      onCreated(d);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not create the project. Adjust the files and retry.",
      );
    } finally {
      locked.current = false;
      setPending(false);
      onBusy(false);
    }
  };
  const canCreate =
    !!title.trim() && (mode === "still" ? !!image && !!audio : !!video);
  const changeMode = (m: Mode) => {
    setMode(m);
    setImage(undefined);
    setAudio(undefined);
    setVideo(undefined);
    setError("");
  };
  return (
    <Modal
      title="New project"
      returnFocus={returnFocus}
      close={() => {
        if (!locked.current) close();
      }}
      locked={pending}
    >
      {!bridge?.newProject ? (
        <>
          <p role="status">
            Creating a project from media needs the local VerseMotion worker.
            This browser-only layout guide cannot import or save media to a
            project folder.
          </p>
          <div className="dialogActions">
            <button onClick={close}>Close</button>
          </div>
        </>
      ) : (
        <form
          className="newProjectForm"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <p>
            Build a local composition from your files. Media is copied into a
            new project folder on this computer. Your original files are not
            modified.
          </p>
          <fieldset disabled={pending}>
            <legend className="srOnly">Project setup</legend>
            <label className="field">
              <span>Project title</span>
              <span className="fieldShell">
                <input
                  aria-label="Project title"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  maxLength={100}
                />
              </span>
            </label>
            <div className="newOptionGroup" role="group" aria-label="Source">
              <label className="newOption">
                <input
                  type="radio"
                  name="mode"
                  checked={mode === "still"}
                  onChange={() => changeMode("still")}
                />
                Still image + audio
              </label>
              <label className="newOption">
                <input
                  type="radio"
                  name="mode"
                  checked={mode === "video"}
                  onChange={() => changeMode("video")}
                />
                Video with audio
              </label>
            </div>
            {mode === "still" ? (
              <>
                <FileField
                  key="image"
                  label="Image file"
                  accept="image/*,.png,.jpg,.jpeg,.webp"
                  onFile={setImage}
                />
                <FileField
                  key="audio"
                  label="Audio file"
                  accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg"
                  onFile={setAudio}
                />
              </>
            ) : (
              <>
                <FileField
                  key="video"
                  label="Video file"
                  accept="video/*,.mp4,.mov,.mkv,.webm"
                  onFile={setVideo}
                />
                <small className="fileHelp">
                  Video must contain a usable audio stream. For a silent clip,
                  choose a still and separate audio instead.
                </small>
              </>
            )}
            <FileField
              key="lrc"
              label="Timed lyrics (LRC)"
              accept=".lrc,text/plain"
              optional
              onFile={setLrc}
            />
            <div
              className="newOptionGroup"
              role="group"
              aria-label="Canvas orientation"
            >
              <label className="newOption">
                <input
                  type="radio"
                  name="format"
                  checked={format === "landscape"}
                  onChange={() => setFormat("landscape")}
                />
                Landscape 16:9
              </label>
              <label className="newOption">
                <input
                  type="radio"
                  name="format"
                  checked={format === "portrait"}
                  onChange={() => setFormat("portrait")}
                />
                Portrait 9:16
              </label>
            </div>
            <small className="fileHelp">
              1080p · 30 fps · 128 MiB per media file · 1 MiB LRC
            </small>
          </fieldset>
          {pending && (
            <div className="createProgress" role="status">
              <progress aria-label="Creating project" />
              Copying and inspecting media…
            </div>
          )}
          {error && (
            <p className="createError" role="alert">
              {error}
            </p>
          )}
          <div className="dialogActions">
            <button type="button" disabled={pending} onClick={close}>
              Cancel
            </button>
            <button
              className="primary"
              disabled={!canCreate || pending}
              type="submit"
            >
              Create local project
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
function FileField({
  label,
  accept,
  onFile,
  optional,
}: {
  label: string;
  accept: string;
  onFile: (f: File | undefined) => void;
  optional?: boolean;
}) {
  return (
    <label className="projectFile">
      <span>
        {label}
        {optional && <small>Optional</small>}
      </span>
      <input
        type="file"
        aria-label={label}
        accept={accept}
        required={!optional}
        onChange={(e) => onFile(e.currentTarget.files?.[0])}
      />
    </label>
  );
}
