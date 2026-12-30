import { useState, useEffect, useRef, useId } from "react";
import type { ReactNode } from "react";
export function Field({
  name,
  value,
  onCommit,
  step = 1,
  min,
  max,
  unit,
  kind = "number",
}: {
  name: string;
  value: number | string;
  onCommit: (v: string) => void;
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
  kind?: "text" | "number";
}) {
  const [draft, set] = useState(String(value)),
    reset = useRef(false);
  useEffect(() => set(String(value)), [value]);
  return (
    <label className="field">
      <span>{name}</span>
      <span className="fieldShell">
        <input
          aria-label={name}
          type={kind}
          value={draft}
          step={step}
          min={min}
          max={max}
          onChange={(e) => set(e.currentTarget.value)}
          onBlur={(e) => {
            if (reset.current) {
              reset.current = false;
              set(String(value));
              return;
            }
            if (
              draft.trim() !== "" &&
              e.currentTarget.validity.valid &&
              draft !== String(value)
            )
              onCommit(draft);
            set(String(value));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              reset.current = true;
              e.currentTarget.blur();
            }
          }}
        />
        {unit && <small>{unit}</small>}
      </span>
    </label>
  );
}
/** A native multiline control preserves authored line breaks in both editing paths. */
export function CaptionField({
  value,
  onCommit,
}: {
  value: string;
  onCommit: (v: string) => void;
}) {
  const [draft, set] = useState(value),
    cancel = useRef(false);
  useEffect(() => set(value), [value]);
  return (
    <label className="field">
      <span>Caption text</span>
      <span className="fieldShell">
        <textarea
          aria-label="Caption text"
          value={draft}
          rows={Math.min(4, Math.max(1, draft.split("\n").length))}
          onChange={(e) => set(e.target.value)}
          onBlur={() => {
            if (!cancel.current && draft.trim() && draft !== value)
              onCommit(draft);
            else set(value);
            cancel.current = false;
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.blur();
            }
            if (e.key === "Escape") {
              e.preventDefault();
              cancel.current = true;
              e.currentTarget.blur();
            }
          }}
        />
      </span>
    </label>
  );
}
export function Glyph({ name }: { name: string }) {
  const parts: Record<string, ReactNode> = {
    projects: (
      <>
        <rect x="7" y="7" width="13" height="13" rx="1.5" />
        <path d="M16 4H4v12" />
      </>
    ),
    folder: <path d="M3 7V5h6l2 2h10v12H3Zm0 2h18" />,
    save: (
      <>
        <path d="M4 4h13l3 3v13H4Z" />
        <path d="M8 4v6h8V4M8 20v-6h8v6" />
      </>
    ),
    undo: <path d="m8 4-5 5 5 5M3 9h9a7 7 0 0 1 7 7" />,
    redo: <path d="m16 4 5 5-5 5m5-5h-9a7 7 0 0 0-7 7" />,
    export: (
      <>
        <path d="M12 15V3m-5 5 5-5 5 5M4 14v6h16v-6" />
      </>
    ),
    media: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="m4 17 5-5 4 4 3-3 4 4" />
        <circle cx="15" cy="9" r="1" />
      </>
    ),
    lyrics: (
      <>
        <path d="M4 6h16M4 12h12M4 18h15" />
      </>
    ),
    scene: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="1" />
        <path d="M3 9h18m-13-4-2 4m7-4-2 4m7-4-2 4" />
      </>
    ),
    fx: (
      <>
        <path d="m7 18 7-12m-6 4h8" />
      </>
    ),
    loop: (
      <>
        <path d="M3 11V7h15l-3-3m6 9v4H6l3 3m9-13-3 3M6 17l3-3" />
      </>
    ),
    previous: (
      <>
        <path d="M5 5v14m14-14-11 7 11 7Z" />
      </>
    ),
    next: (
      <>
        <path d="M19 5v14M5 5l11 7-11 7Z" />
      </>
    ),
    play: <path d="m7 4 13 8-13 8Z" fill="currentColor" />,
    pause: (
      <>
        <path d="M7 5v14m10-14v14" strokeWidth="4" />
      </>
    ),
    guide: (
      <>
        <rect x="3" y="4" width="18" height="16" rx="1" />
        <path d="M9 4v16m6-16v16M3 10h18m-18 5h18" strokeDasharray="2 2" />
      </>
    ),
    file: (
      <>
        <path d="M6 2h8l4 4v16H6Zm8 0v5h4" />
      </>
    ),
    wave: <path d="M2 12h3l2-7 3 14 3-17 3 18 2-8h4" />,
    adjust: (
      <>
        <path d="M3 7h5m5 0h8M3 17h10m5 0h3" />
        <circle cx="10" cy="7" r="2" />
        <circle cx="15" cy="17" r="2" />
      </>
    ),
    close: <path d="m5 5 14 14M19 5 5 19" />,
    warn: (
      <>
        <path d="m12 3 10 17H2Zm0 6v5" />
        <path d="M12 17h.01" />
      </>
    ),
    relink: (
      <>
        <path d="m9 15 6-6m-4-3 2-2a4 4 0 0 1 6 6l-3 3m-3 5-2 2a4 4 0 0 1-6-6l3-3" />
      </>
    ),
    diamond: <path d="m12 3 9 9-9 9-9-9Z" />,
  };
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.65"
      aria-hidden="true"
    >
      {parts[name] ?? parts.file}
    </svg>
  );
}
export function IconButton({
  name,
  label,
  onClick,
  disabled,
  pressed,
  children,
}: {
  name: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
  children?: ReactNode;
}) {
  return (
    <button
      className={"iconBtn" + (pressed ? " active" : "")}
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      disabled={disabled}
    >
      <Glyph name={name} />
      {children}
    </button>
  );
}
export function Modal({
  title,
  children,
  close,
  locked = false,
  returnFocus,
}: {
  title: string;
  locked?: boolean;
  returnFocus?: HTMLElement | null;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef(returnFocus ?? document.activeElement);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => {
      d?.close();
      const el = opener.current;
      queueMicrotask(() => {
        if (el instanceof HTMLElement && el.isConnected)
          el.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) close();
      }}
    >
      <div className="dialogHead">
        <h2 id={id}>{title}</h2>
        <IconButton
          name="close"
          label="Close dialog"
          onClick={close}
          disabled={locked}
        />
      </div>
      {children}
    </dialog>
  );
}
