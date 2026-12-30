// Provider-neutral local proposal transactions. No network, credentials or generated code.
const MAX_CHANGES = 16;
const MAX_LAYERS = 8;
const MAX_PROMPT = 2048;
const MAX_TIMEOUT = 30_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HEX = /^#[0-9A-Fa-f]{6}$/;
const providerErrors = Object.freeze({
  REFUSAL: "The provider declined the request.",
  QUOTA: "The provider has no quota for this request.",
  TIMEOUT: "The proposal request timed out.",
  CANCELLED: "The proposal request was cancelled.",
});

export class ProposalError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ProposalError";
    this.code = code;
  }
}
const fail = (code, message) => { throw new ProposalError(code, message); };
const own = (object, key) => Object.hasOwn(object, key);
const isRecord = (value) => value !== null && typeof value === "object" &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function assertShape(value, expected) {
  if (!isRecord(value)) fail("INVALID", "Expected a structured JSON object.");
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.length !== expected.length || expected.some((key) => !own(descriptors, key) || !own(descriptors[key], "value") || !descriptors[key].enumerable)) {
    fail("INVALID", "Unexpected or missing structured proposal fields.");
  }
}
const goodId = (id) => typeof id === "string" && ID.test(id);
function assertRevision(revision) {
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER) {
    fail("INVALID", "Expected an incrementable, nonnegative integer revision.");
  }
}
const boundedNumber = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
function fieldSpec(layer, canvas) {
  if (!["bass-pulse", "waveform", "lyrics"].includes(layer.type)) return [];
  const specs = [];
  // Base opacity is ineffective when an animated opacity track overrides it.
  if (!Array.isArray(layer.keyframes) || !layer.keyframes.some((key) => key?.property === "opacity")) {
    specs.push({property:"opacity", current:layer.opacity, kind:"number", min:0, max:1});
  }
  specs.push({property:"color", current:layer.color, kind:"color"});
  if (layer.type === "lyrics") {
    specs.push(
      {property:"x", current:layer.x, kind:"number", min:0, max:canvas.width},
      {property:"y", current:layer.y, kind:"number", min:0, max:canvas.height},
      {property:"fontSize", current:layer.fontSize, kind:"number", min:1, max:Math.min(canvas.height, 512)},
    );
  } else if (layer.type === "waveform") {
    specs.push({property:"y", current:layer.y, kind:"number", min:0, max:canvas.height});
  } else if (layer.binding?.source === "bass" && layer.binding?.property === "scale") {
    specs.push({property:"gain", current:layer.binding.gain, kind:"number", min:0, max:1});
  }
  return specs.filter((s) => permittedValue(s, s.current));
}
function permittedValue(spec, value) {
  return spec.kind === "color" ? typeof value === "string" && HEX.test(value) :
    boundedNumber(value, spec.min, spec.max);
}

function projectScope({project, revision, sceneId, layerIds}) {
  assertRevision(revision);
  if (!isRecord(project) || project.schemaVersion !== 1 || !Array.isArray(project.scenes) ||
    !isRecord(project.canvas) || !boundedNumber(project.canvas.width, 1, 16384) ||
    !boundedNumber(project.canvas.height, 1, 16384) || !Number.isSafeInteger(project.durationUs)) {
    fail("INVALID", "Expected a validated Studio v1 project.");
  }
  if (!goodId(sceneId) || !Array.isArray(layerIds) || layerIds.length < 1 ||
      layerIds.length > MAX_LAYERS || !Array.from(layerIds).every(goodId) || new Set(layerIds).size !== layerIds.length) {
    fail("SCOPE", "Select one scene and up to eight distinct local layer IDs.");
  }
  const scenes = project.scenes.filter((scene) => scene?.id === sceneId);
  if (scenes.length !== 1 || !Array.isArray(scenes[0].layers)) fail("SCOPE", "Selected scene is missing or ambiguous.");
  const scene = scenes[0];
  if (!Number.isSafeInteger(scene.startUs) || !Number.isSafeInteger(scene.endUs) ||
      scene.startUs < 0 || scene.startUs >= scene.endUs || scene.endUs > project.durationUs) {
    fail("INVALID", "Selected scene timing is invalid.");
  }
  const layers = layerIds.map((id) => {
    const matches = scene.layers.filter((layer) => layer?.id === id);
    const globallyUnique = project.scenes.reduce((count, s) => count + (Array.isArray(s?.layers) ? s.layers.filter((l) => l?.id === id).length : 0), 0) === 1;
    if (matches.length !== 1 || !globallyUnique) fail("SCOPE", "Selected layer must belong uniquely to the selected scene.");
    const layer = matches[0];
    const properties = fieldSpec(layer, project.canvas);
    if (properties.length === 0) fail("SCOPE", "Selected layer has no supported editable properties.");
    return { id, type:layer.type, properties };
  });
  return {revision, sceneId, startUs:scene.startUs, endUs:scene.endUs, layers};
}

/** Exact allowlisted payload for disclosure before a provider is invoked. Never includes raw media, path, title, lyrics, provider secrets or unselected properties. */
export function buildProposalContext({project, revision, sceneId, layerIds, prompt}) {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > MAX_PROMPT || prompt.includes("\0")) {
    fail("INVALID", "Enter a prompt of 1–2048 characters.");
  }
  // The prompt is free text authored by the user; callers must disclose it verbatim before an external request.
  const scope = projectScope({project,revision,sceneId,layerIds});
  return { prompt, baseRevision:scope.revision, sceneId:scope.sceneId, timing:{startUs:scope.startUs,endUs:scope.endUs}, layers:scope.layers };
}

function parseProposal(raw) {
  if (typeof raw !== "string") return raw;
  if (raw.length > 8192) fail("INVALID", "Provider output exceeded the proposal size limit.");
  try { return JSON.parse(raw); }
  catch { fail("INVALID", "Provider did not return valid proposal JSON."); }
}
function validateAgainstContext(raw, ctx) {
  const proposal = parseProposal(raw);
  assertShape(proposal, ["baseRevision", "sceneId", "changes"]);
  if (proposal.baseRevision !== ctx.baseRevision) fail("STALE", "Proposal was created for an older or different revision.");
  if (proposal.sceneId !== ctx.sceneId) fail("SCOPE", "Proposal must stay inside the selected scene.");
  if (!Array.isArray(proposal.changes) || !proposal.changes.length || proposal.changes.length > MAX_CHANGES) {
    fail("INVALID", "Propose between one and sixteen scalar edits.");
  }
  const seen = new Set();
  const changes = [];
  for (const change of proposal.changes) {
    assertShape(change, ["layerId", "property", "value"]);
    const layer = ctx.layers.find((l) => l.id === change.layerId);
    if (!layer) fail("SCOPE", "Proposal targets an unselected layer.");
    const spec = layer.properties.find((p) => p.property === change.property);
    if (!spec || !permittedValue(spec, change.value)) fail("INVALID", "Unsupported property or out-of-range value.");
    const key = `${layer.id}:${spec.property}`;
    if (seen.has(key)) fail("INVALID", "Proposal repeats a property edit.");
    seen.add(key);
    if (change.value === spec.current) fail("INVALID", "Proposal contains a no-op edit.");
    changes.push({layerId:layer.id, property:spec.property, value:change.value});
  }
  return { baseRevision:ctx.baseRevision, sceneId:ctx.sceneId, changes };
}
function deepFreeze(object) {
  if (object !== null && typeof object === "object") {
    for (const value of Object.values(object)) deepFreeze(value);
    Object.freeze(object);
  }
  return object;
}

/** Local deterministic demonstration, not an AI model. Only handles the documented example. */
export async function localDemoProvider(context, {signal} = {}) {
  if (signal?.aborted) fail("CANCELLED", providerErrors.CANCELLED);
  const pulses = context.layers.filter((layer) => layer.type === "bass-pulse"
    && layer.properties.some((p) => p.property === "opacity" && p.current > .12));
  if (context.prompt.trim().toLowerCase() !== "softer pulse" || pulses.length !== 1) fail("REFUSAL", providerErrors.REFUSAL);
  return {baseRevision:context.baseRevision, sceneId:context.sceneId,
    changes:[{layerId:pulses[0].id,property:"opacity",value:0.12}]};
}

/**
 * Execute one explicitly invoked provider against the same context visible in the review UI.
 * An external adapter remains a future integration; credentials and charges are not handled here.
 * Timeout or cancellation ignores late responses and signals the adapter. No automatic retry.
 */
export async function requestProposal({
  project, revision, sceneId, layerIds, prompt, provider = localDemoProvider, signal, timeoutMs = 10_000,
}) {
  if (signal?.aborted) fail("CANCELLED", providerErrors.CANCELLED);
  if (typeof provider !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT)
    fail("INVALID", "Invalid proposal timeout or provider.");
  const context = deepFreeze(buildProposalContext({project,revision,sceneId,layerIds,prompt}));
  const controller = new AbortController();
  let rejectAbort;
  const aborted = new Promise((_,reject) => { rejectAbort = reject; });
  const abortWith = (code) => {
    rejectAbort(new ProposalError(code,providerErrors[code]));
    controller.abort();
  };
  const onCancel = () => abortWith("CANCELLED");
  signal?.addEventListener("abort",onCancel,{once:true});
  let timer;
  const startedAt = performance.now();
  try {
    if (signal?.aborted) abortWith("CANCELLED");
    timer = setTimeout(()=>abortWith("TIMEOUT"),timeoutMs);
    // Race before invoking; an adversarial or failed adapter cannot bypass validation.
    const response = await Promise.race([aborted, Promise.resolve().then(() => {
      if (controller.signal.aborted) fail("CANCELLED",providerErrors.CANCELLED);
      return provider(context,{signal:controller.signal});
    }).catch((err) => {
      // Do not surface raw SDK responses or credentials in local errors or logs.
      const code = typeof err?.code === "string" && own(providerErrors,err.code) ? err.code : "PROVIDER";
      fail(code,providerErrors[code] ?? "Proposal provider failed.");
    })]);
    if (controller.signal.aborted) fail("CANCELLED",providerErrors.CANCELLED);
    if (performance.now() - startedAt >= timeoutMs) {
      controller.abort();
      fail("TIMEOUT", providerErrors.TIMEOUT);
    }
    return validateAgainstContext(response,context);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort",onCancel);
  }
}
function applyToCopy(input, changes) {
  const next = structuredClone(input);
  const scene = next.scenes.find((scene) => scene.id === changes.sceneId);
  for (const {layerId,property,value} of changes.changes) {
    const layer = scene.layers.find((layer) => layer.id === layerId);
    if (property === "gain") layer.binding.gain = value;
    else layer[property] = value; // Property was enum-checked, never an arbitrary path.
  }
  return deepFreeze(next);
}

/** Preview is read-only; the caller must independently revalidate on Apply. */
export function previewProposal({project,revision,sceneId,layerIds,proposal}) {
  const ctx = projectScope({project,revision,sceneId,layerIds});
  ctx.baseRevision = ctx.revision;
  const normalized = validateAgainstContext(proposal,ctx);
  const diff = normalized.changes.map(({layerId,property,value}) => {
    const spec = ctx.layers.find((layer) => layer.id === layerId).properties.find((p) => p.property === property);
    return {layerId,property,before:spec.current,after:value};
  });
  return {project:applyToCopy(project,normalized), revision:revision+1, diff};
}

const undoTokens = new WeakMap();
/** Atomically compute one transaction. Commit the returned project through the editor's normal command history. */
export function applyProposal(args) {
  const transaction = previewProposal(args);
  const token = Object.freeze({});
  undoTokens.set(token,{revision:transaction.revision, sceneId:args.sceneId, project:transaction.project,
    inverse:transaction.diff.map(({layerId,property,before,after})=>({layerId,property,value:before,expected:after}))});
  return {...transaction,undoToken:token};
}
/** For a standalone demo, undo only this still-current transaction. Do not overwrite subsequent edits. */
export function undoProposal({project,revision,undoToken}) {
  assertRevision(revision);
  const record=undoTokens.get(undoToken);
  if (!record || revision!==record.revision || project!==record.project) fail("STALE","Transaction is no longer the current undo target.");
  const scene=project.scenes.find((s)=>s.id===record.sceneId);
  for (const {layerId,property,expected} of record.inverse) {
    const layer=scene?.layers.find((l)=>l.id===layerId);
    if (!layer || (property==="gain"?layer.binding?.gain:layer[property])!==expected) fail("STALE","An edited property changed after this transaction.");
  }
  const previous=applyToCopy(project,{sceneId:record.sceneId,changes:record.inverse});
  undoTokens.delete(undoToken);
  return {project:previous,revision:revision+1};
}

/** A small readable label for a numeric/color difference, with no HTML markup. */
export function formatDiff(diff) {
  return diff.map(({layerId,property,before,after}) => {
    const label = property==="opacity" ? (v)=>`${Number((v*100).toFixed(2))}%` : String;
    return `${layerId} ${property}: ${label(before)} → ${label(after)}`;
  });
}
