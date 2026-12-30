import { useEffect, useState } from "react";
import { Glyph, Modal } from "./controls";
import type { StudioBridge, ProjectEntry } from "./bridge";
export default function ProjectChooser({
  bridge,
  open,
  close,
  locked,
}: {
  bridge: StudioBridge;
  open: (id: string) => Promise<void>;
  close: () => void;
  locked: boolean;
}) {
  const [rows, setRows] = useState<ProjectEntry[] | null>(null),
    [failure, setFailure] = useState(""),
    [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setRows(null);
    setFailure("");
    bridge.listProjects!().then(
      (r) => {
        if (active) setRows(r.projects);
      },
      (e) => {
        if (active)
          setFailure(
            e instanceof Error ? e.message : "Unable to list projects.",
          );
      },
    );
    return () => {
      active = false;
    };
  }, [bridge, attempt]);
  return (
    <Modal title="Open existing project" close={close} locked={locked}>
      <p role="status">
        {locked
          ? "Opening project. Waiting for local operations to finish…"
          : "Choose a project from your local workspace."}
      </p>
      {failure && (
        <p role="alert">
          {failure}{" "}
          {!rows && (
            <button onClick={() => setAttempt((n) => n + 1)}>Retry list</button>
          )}
        </p>
      )}
      {rows === null && !failure && <p role="status">Reading projects…</p>}
      {rows && !rows.length && <p>No projects found in this workspace.</p>}
      {rows && (
        <ul className="projectChooser">
          {rows.map((r) => (
            <li key={r.id}>
              <button
                disabled={locked}
                onClick={() => {
                  setFailure("");
                  void open(r.id).catch((e) =>
                    setFailure(e instanceof Error ? e.message : String(e)),
                  );
                }}
              >
                <Glyph name="file" />
                <strong>{r.label}</strong>
                {r.current && <small>Current</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="dialogActions">
        <button disabled={locked} onClick={close}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
