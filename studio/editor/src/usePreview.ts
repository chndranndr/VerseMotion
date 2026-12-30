import { useEffect, useRef, useState } from "react";
import type { Snapshot, Preview, RequestFrame, StudioBridge } from "./bridge";
import { frameMatches } from "./bridge";
/** One worker call in flight, one coalesced latest request. Responses cannot switch projects or rewind seeks. */
export function usePreview(
  bridge: StudioBridge | undefined,
  snap: Snapshot | undefined,
  frame: number,
  enabled: boolean,
) {
  const [image, setImage] = useState<Preview & { documentId: string }>();
  const [error, setError] = useState("");
  const [skips, setSkips] = useState(0);
  const latest = useRef<RequestFrame | null>(null),
    queued = useRef<RequestFrame | null>(null),
    busy = useRef(false),
    seq = useRef(0),
    mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setImage(undefined);
    setError("");
    setSkips(0);
  }, [snap?.documentId, enabled]);
  useEffect(() => {
    if (!bridge || !snap || !enabled) {
      latest.current = null;
      queued.current = null;
      return;
    }
    const req = { ...snap, frame, requestId: ++seq.current };
    latest.current = req;
    if (queued.current) setSkips((n) => n + 1);
    queued.current = req;
    if (busy.current) return;
    async function pump() {
      busy.current = true;
      try {
        while (queued.current && mounted.current) {
          const now = queued.current;
          queued.current = null;
          try {
            const result = await bridge!.frame(now);
            if (
              mounted.current &&
              latest.current &&
              frameMatches(latest.current, result)
            ) {
              setImage({ ...result, documentId: now.documentId });
              setError("");
            }
          } catch (e) {
            if (
              mounted.current &&
              latest.current?.requestId === now.requestId
            ) {
              setError(e instanceof Error ? e.message : "Preview failed");
              setImage(undefined);
            }
          }
        }
      } finally {
        busy.current = false;
      }
    }
    void pump();
  }, [bridge, snap, frame, enabled]);
  return { image, error, skips };
}
