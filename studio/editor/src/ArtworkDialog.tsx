import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Glyph, Modal } from "./controls";
import type { ArtCandidate, ArtScope, ArtSize, ArtTicket, Snapshot, StudioBridge } from "./bridge";
import type { Project, Scene } from "./model";
import "./artwork.css";

const sizes: { value: ArtSize; name: string; ratio: string }[] = [
  { value: "1536x1024", name: "Landscape", ratio: "3:2" },
  { value: "1024x1024", name: "Square", ratio: "1:1" },
  { value: "1024x1536", name: "Portrait", ratio: "2:3" },
];
type Stage = "compose" | "preparing" | "review" | "generating" | "preview" | "applying";
const initialSize = ({ width, height }: Project["canvas"]): ArtSize =>
  width === height ? "1024x1024" : width > height ? "1536x1024" : "1024x1536";

// A candidate is a validated *local* publication. Never embed provider URLs,
// arbitrary protocols, credentials, or project/media paths as previews.
function localImage(value: string): string {
  const url = new URL(value, location.href);
  if (url.origin !== location.origin || !["https:", "http:"].includes(url.protocol) ||
      url.username || url.password) throw Error("This preview is not a local image. Nothing was applied.");
  return url.href;
}
function reason(e: unknown, fallback: string) { return e instanceof Error ? e.message : fallback; }

export default function ArtworkDialog({ bridge, snapshot, scene, selectedLayerId, close, accept }: {
  bridge: StudioBridge | undefined; snapshot: Snapshot; scene: Scene; selectedLayerId: string;
  close: () => void; accept: (project: Project, layerId: string) => void;
}) {
  const layers = scene.layers.filter(l => l.type === "image");
  const [target, setTarget] = useState(layers.find(l => l.id === selectedLayerId)?.id ?? layers[0]?.id ?? "");
  const [size, setSize] = useState<ArtSize>(initialSize(snapshot.project.canvas));
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<string | null | undefined>(undefined);
  const [state, setState] = useState<Stage>("compose");
  const [ticket, setTicket] = useState<ArtTicket>();
  const [candidate, setCandidate] = useState<ArtCandidate>();
  const [decoded, setDecoded] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const version = useRef(0);
  const gate = useRef<Stage>("compose"); // synchronous latch, even before React paints.
  const reviewId = useRef(""), candidateId = useRef("");
  const source = useRef<ArtScope | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  function stage(value: Stage) { gate.current = value; setState(value); }
  function release() {
    version.current++;
    const rid = reviewId.current, cid = candidateId.current;
    reviewId.current = ""; candidateId.current = ""; source.current = undefined;
    if (rid) void bridge?.artCancel?.({ reviewId: rid }).catch(() => {});
    if (cid) void bridge?.artDiscard?.({ candidateId: cid }).catch(() => {});
  }
  // Host keys us on document, revision, selection and session. Late provider or
  // native-file responses can never mutate the successor document.
  useLayoutEffect(() => () => release(), [bridge]);
  useEffect(() => {
    let live = true;
    if (bridge?.artCapabilities && bridge.artPrepare && bridge.artConfirm && bridge.artAccept &&
        bridge.artCancel && bridge.artDiscard)
      bridge.artCapabilities().then(c => { if (live) setModel(c.enabled && c.model ? c.model : null); })
        .catch(() => { if (live) setModel(null); });
    else setModel(null);
    return () => { live = false; };
  }, [bridge]);
  useEffect(() => {
    if (state === "review" || state === "preview") heading.current?.focus();
  }, [state]);
  function reset(message = "") {
    release(); setTicket(undefined); setCandidate(undefined); setDecoded(false);
    setError(""); setNote(message); stage("compose");
  }
  function fail(e: unknown, message: string) {
    reset(); setError(reason(e, message));
  }
  useEffect(() => {
    const exp = state === "review" ? ticket?.expiresAt : state === "preview" ? candidate?.expiresAt : undefined;
    if (!exp) return;
    const timer = window.setTimeout(() => reset("This preview or review expired. Start a new review to continue."),
      Math.max(0, exp - Date.now()));
    return () => window.clearTimeout(timer);
  }, [state, ticket, candidate]);
  async function prepare() {
    if (!model || !bridge?.artPrepare || gate.current !== "compose" || !target || !prompt.trim()) return;
    const n = ++version.current;
    stage("preparing"); setError(""); setNote("");
    const scope = { ...snapshot, sceneId: scene.id, layerId: target, prompt, size };
    try {
      const result = await bridge.artPrepare(scope);
      if (version.current !== n) { void bridge.artCancel?.({ reviewId: result.reviewId }).catch(() => {}); return; }
      reviewId.current = result.reviewId;
      const r = result.review;
      if (!result.reviewId || !Number.isFinite(result.expiresAt) || Date.now() >= result.expiresAt ||
          r.provider !== "OpenAI" || r.model !== model || r.size !== size || r.count !== 1 ||
          r.outputFormat !== "png" || r.quality !== "low" || typeof r.prompt !== "string" ||
          r.mayCharge !== true || r.cancellationMayStillCharge !== true)
        throw Error("The provider settings changed. Review a fresh request.");
      source.current = scope; setTicket(result); stage("review");
    } catch (e) { if (version.current === n) fail(e, "Could not prepare a review. No request was sent."); }
  }
  async function generate() {
    if (gate.current !== "review" || !ticket || !source.current || !bridge?.artConfirm) return;
    if (Date.now() >= ticket.expiresAt) { reset("Review expired. Start a new review."); return; }
    const n = ++version.current, scope = source.current;
    stage("generating"); setError("");
    try {
      const result = await bridge.artConfirm({ ...scope, reviewId: ticket.reviewId, confirmExternalTransferAndPossibleCharges: true });
      if (version.current !== n) { void bridge.artDiscard?.({ candidateId: result.candidateId }).catch(() => {}); return; }
      reviewId.current = ""; candidateId.current = result.candidateId;
      if (!result.candidateId || !Number.isFinite(result.expiresAt) || Date.now() >= result.expiresAt ||
          [result.width, result.height].join("x") !== ticket.review.size)
        throw Error("The image does not match the reviewed size. Nothing was applied.");
      setCandidate({ ...result, imageUrl: localImage(result.imageUrl) }); setDecoded(false); stage("preview");
    } catch (e) { if (version.current === n) fail(e, "No image was returned. Nothing was applied."); }
  }
  async function apply() {
    if (gate.current !== "preview" || !candidate || !decoded || !bridge?.artAccept || !source.current) return;
    if (Date.now() >= candidate.expiresAt) { reset("Preview expired. Start a new review."); return; }
    const n = ++version.current, scope = source.current;
    stage("applying"); setError("");
    try {
      const result = await bridge.artAccept({ ...scope, candidateId: candidate.candidateId });
      if (n !== version.current) return;
      candidateId.current = ""; accept(result.project, scope.layerId);
    } catch (e) { if (n === version.current) fail(e, "Could not apply this image. Check the project and try again."); }
  }
  const destination = scene.id + " / " + target;
  const step = state === "compose" || state === "preparing" ? 0 : state === "review" || state === "generating" ? 1 : 2;
  return <Modal title="Generate artwork" locked={state === "applying"} close={close}>
    <div className="artwork">
      {model === undefined ? <p role="status">Checking the local launcher…</p>
      : !model ? <><p>Image generation is off. This workspace does not send prompts or media.</p>
        <p>To use it, open a local project with an explicitly enabled image provider. No image service is needed to edit a project or render with the local worker.</p></>
      : !layers.length ? <p>This scene has no image layer to replace. Choose a scene with an image background.</p>
      : <>
        <ol className="artSteps" aria-label="Artwork workflow">{["Describe", "Review", "Preview"].map((label, i) =>
          <li key={label} aria-current={step === i ? "step" : undefined}>{label}</li>)}</ol>
        {step === 0 && <>
          <p>Make a still for one image layer. You’ll review what leaves this device before generating.</p>
          <label className="artField">Image layer
            <select value={target} onChange={e => setTarget(e.target.value)} disabled={state !== "compose"}>
              {layers.map(l => <option key={l.id} value={l.id}>{scene.id} / {l.id}</option>)}
            </select>
          </label>
          <label className="artField">Describe the artwork
            <textarea value={prompt} maxLength={2048} rows={3} autoFocus disabled={state !== "compose"}
              placeholder="e.g. A quiet observatory at dusk, warm light against deep blue"
              onChange={e => setPrompt(e.target.value)} />
          </label>
          <fieldset className="artFormats" disabled={state !== "compose"}><legend>Image shape</legend>
            {sizes.map(s => <label key={s.value} data-art-shape={s.name}><input type="radio" name="art-size"
              checked={s.value === size} onChange={() => setSize(s.value)} />
              <span className="artShape" aria-hidden="true" /><span>{s.name}<small>{s.ratio}</small></span></label>)}
          </fieldset>
          <p className="artMeta">{size.replace("x", " × ")} px · PNG · Low quality</p>
          <div className="dialogActions"><button onClick={close}>Close</button>
            <button className="primary" disabled={!prompt.trim() || state !== "compose"} onClick={() => void prepare()}>
              {state === "preparing" ? "Preparing review…" : "Review request"}</button></div>
        </>}
        {state === "review" && ticket && <>
          <h3 ref={heading} tabIndex={-1}>Review before sending</h3>
          <dl className="artFacts"><dt>Recipient</dt><dd>{ticket.review.provider} · {ticket.review.model}</dd>
            <dt>Output</dt><dd>{ticket.review.count} image · {ticket.review.size.replace("x", " × ")} px · PNG · Low quality</dd></dl>
          <div className="artPrompt"><strong>Prompt to send</strong><p>{ticket.review.prompt}</p></div>
          <details className="artPayload"><summary>Exact request payload</summary><p>{ticket.review.endpoint}</p>
            <pre>{JSON.stringify({ model:ticket.review.model, prompt:ticket.review.prompt, size:ticket.review.size,
              output_format:ticket.review.outputFormat, quality:ticket.review.quality, n:ticket.review.count }, null, 2)}</pre></details>
          <p>Only the prompt and settings above go to OpenAI. No project files or lyrics are attached. Remove private information from your prompt.</p>
          <p className="artWarning"><Glyph name="warn" />API charges may apply, even if you cancel after sending. Generating does not change your project.</p>
          <div className="dialogActions"><button onClick={() => reset()}>Edit request</button>
            <button className="primary" onClick={() => void generate()}>Agree &amp; generate once</button></div>
        </>}
        {state === "generating" && <div className="artPending"><progress aria-label="Generating artwork" />
          <p role="status">Generating one image. Your current background is unchanged.</p>
          <button onClick={() => reset("Request cancelled. The provider may still charge for a submitted request.")}>Cancel generation</button></div>}
        {step === 2 && candidate && <>
          <h3 ref={heading} tabIndex={-1}>Preview artwork</h3>
          <figure className="artPreview"><img src={candidate.imageUrl} alt="Generated artwork preview" referrerPolicy="no-referrer"
            onLoad={e => {
              if (e.currentTarget.naturalWidth === candidate.width && e.currentTarget.naturalHeight === candidate.height) setDecoded(true);
              else fail(null, "The decoded image does not match the reviewed size. Nothing was applied.");
            }} onError={() => fail(null, "The preview could not be decoded. Nothing was applied.")} />
            <figcaption>{candidate.width} × {candidate.height} px · PNG</figcaption>
          </figure>
          <p>Replaces the image in <strong>{destination}</strong>. Undo restores the previous image.</p>
          <div className="dialogActions"><button disabled={state === "applying"} onClick={() => reset("Preview discarded. Your project is unchanged.")}>Discard image</button>
            <button className="primary" disabled={!decoded || state === "applying"} onClick={() => void apply()}>
              {state === "applying" ? "Applying…" : "Apply to layer"}</button></div>
        </>}
        {error && <p className="artError" role="alert">{error}</p>}
        {note && <p role="status">{note}</p>}
      </>}
    </div>
  </Modal>;
}
