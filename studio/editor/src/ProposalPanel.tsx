import { useEffect, useRef, useState } from "react";
import {
  applyProposal,
  formatDiff,
  previewProposal,
  requestProposal,
} from "../../ai/index.mjs";
import type { Proposal } from "../../ai/index.mjs";
import type { Project, Selection } from "./model";
import { getBridge, type AIReview, type AIScope } from "./bridge";
/** Always offers an offline example. A separately configured local server may
 * offer an exact, reviewed request to one provider. Neither auto-sends nor applies. */
export default function ProposalPanel({
  documentId,
  project,
  revision,
  sel,
  apply,
}: {
  documentId: string;
  project: Project;
  revision: number;
  sel: Selection;
  apply: (p: Project) => void;
}) {
  const bridge = getBridge();
  const [prompt, setPrompt] = useState("softer pulse"),
    [pending, setPending] = useState(false),
    [provider, setProvider] = useState<string | null>(null),
    [review, setReview] = useState<AIReview | null>(null),
    [proposed, setProposed] = useState<{
      proposal: Proposal;
      diff: string[];
      source: AIScope;
    } | null>(null),
    [note, setNote] = useState("");
  const slot = useRef(0),
    controller = useRef<AbortController | null>(null),
    reviewed = useRef<{ ticket: AIReview; source: AIScope } | null>(null);
  const scope = (): AIScope => ({
    documentId, project, revision, sceneId: sel.sceneId, layerIds: [sel.layerId], prompt,
  });
  const latest = useRef(scope());
  latest.current = scope();
  const matches = (source: AIScope) => {
    const live = latest.current;
    return live.documentId === source.documentId && live.project === source.project &&
      live.revision === source.revision && live.sceneId === source.sceneId &&
      live.layerIds[0] === source.layerIds[0] && live.prompt === source.prompt;
  };
  useEffect(() => {
    let live = true;
    if (bridge?.aiPrepare && bridge.aiConfirm && bridge.aiCancel && bridge.aiCapabilities)
      bridge.aiCapabilities().then(r => {
        if (live && r.enabled && r.model) setProvider(r.model);
      }).catch(() => {}); // No external provider by default.
    return () => { live = false; };
  }, [bridge]);
  function cancelRequest() {
    slot.current++;
    controller.current?.abort();
    const id = reviewed.current?.ticket.reviewId;
    reviewed.current = null;
    if (id) void bridge?.aiCancel?.({ reviewId: id }).catch(() => {});
  }
  useEffect(() => {
    setProposed(null);
    setReview(null);
    setPending(false);
    setNote("");
    return () => {
      slot.current++;
      controller.current?.abort();
      const id = reviewed.current?.ticket.reviewId;
      reviewed.current = null;
      if (id) void bridge?.aiCancel?.({ reviewId: id }).catch(() => {});
    };
  }, [documentId, project, revision, sel.sceneId, sel.layerId, prompt, bridge]);
  const discard = () => {
    cancelRequest();
    setReview(null);
    setProposed(null);
    setPending(false);
    setNote("Discarded. Project unchanged. A submitted external request may still be billed.");
  };
  function showProposal(source: AIScope, proposal: Proposal) {
    const diff = formatDiff(previewProposal({ ...source, proposal }).diff);
    setProposed({ proposal, diff, source });
  }
  function start() {
    cancelRequest();
    setPending(true);
    setReview(null);
    setProposed(null);
    setNote("");
    return slot.current;
  }
  const request = async () => {
    const n = start(), source = scope();
    const signal = (controller.current = new AbortController()).signal;
    try {
      const result = await requestProposal({ ...source, signal });
      if (n === slot.current && matches(source)) showProposal(source, result);
    } catch (e) {
      if (n === slot.current) setNote(e instanceof Error ? e.message : "No local proposal available.");
    } finally { if (n === slot.current) setPending(false); }
  };
  const prepareExternal = async () => {
    if (!bridge?.aiPrepare) return;
    const n = start(), source = scope();
    try {
      const ticket = await bridge.aiPrepare(source);
      if (n !== slot.current || !matches(source)) {
        void bridge.aiCancel?.({ reviewId: ticket.reviewId }).catch(() => {});
        return;
      }
      reviewed.current = { ticket, source };
      setReview(ticket);
    } catch (e) { if (n === slot.current) setNote(e instanceof Error ? e.message : "Review unavailable."); }
    finally { if (n === slot.current) setPending(false); }
  };
  const sendExternal = async () => {
    const record = reviewed.current;
    if (!bridge?.aiConfirm || !record || pending || !matches(record.source)) return;
    if (Date.now() >= record.ticket.expiresAt) {
      discard(); setNote("Review expired. Prepare a fresh review."); return;
    }
    const n = ++slot.current;
    setPending(true);
    setReview(null); // A review can send exactly once. Cancel stays available.
    try {
      const result = await bridge.aiConfirm({
        ...record.source, reviewId: record.ticket.reviewId,
        confirmExternalTransferAndPossibleCharges: true,
      });
      if (n === slot.current && matches(record.source)) showProposal(record.source, result.proposal);
    } catch (e) { if (n === slot.current) setNote(e instanceof Error ? e.message : "Proposal unavailable."); }
    finally { if (n === slot.current) { reviewed.current = null; setPending(false); } }
  };
  const accept = () => {
    if (!proposed || !matches(proposed.source)) return;
    try {
      const next = applyProposal({ ...scope(), proposal: proposed.proposal });
      apply(next.project);
      setProposed(null);
    } catch (e) {
      setNote(e instanceof Error ? e.message : "This proposal is stale.");
      setProposed(null);
    }
  };
  return (
    <details className="proposal">
      <summary>{provider ? "Edit proposals" : "Local edit demo"}</summary>
      <p>
        The local demo is a fixed example, not an AI service. Select a bass pulse
        and try “softer pulse”. Nothing leaves this device for the local demo.
      </p>
      <label className="field">
        <span>Request</span>
        <span className="fieldShell">
          <input aria-label="Local demo request" value={prompt} maxLength={2048}
            onChange={(e) => { cancelRequest(); setPrompt(e.target.value); setReview(null); setProposed(null); setPending(false); }} />
        </span>
      </label>
      <button disabled={pending} onClick={() => void request()}>Preview proposal</button>
      {provider && <div className="diff">
        <p>External provider enabled by launcher: OpenAI ({provider}). Paid requests are optional.</p>
        <button disabled={pending} onClick={() => void prepareExternal()}>Review external request</button>
      </div>}
      {review && <div className="diff">
        <h4>Review data before sending</h4>
        <p>Recipient: {review.review.provider} · {review.review.model}</p>
        <p>{review.review.endpoint}</p>
        <p>Only the JSON below, fixed edit instructions and the structured output schema will be sent. The prompt is included verbatim. Check that it contains no private lyrics, paths or secrets. No project title, raw audio, video or media files are automatically included.</p>
        <pre style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"14rem",overflowY:"auto"}}>
          {JSON.stringify(review.review.context, null, 2)}
        </pre>
        <p>Up to {review.review.maxOutputTokens} output tokens. API billing is separate and cancellation after sending may still incur charges. Storage is requested off; this does not guarantee zero retention. The review expires in two minutes. Sending does not apply edits.</p>
        <button disabled={pending} onClick={() => void sendExternal()}>Agree to transfer and possible charges · Send once</button>
      </div>}
      {proposed && <div className="diff" role="status">
        {proposed.diff.map((s) => <p key={s}>{s}</p>)}
        <button onClick={accept}>Apply edit</button>
      </div>}
      {(pending || proposed || review) && <button onClick={discard}>Discard</button>}
      {note && <p role="status">{note}</p>}
    </details>
  );
}
