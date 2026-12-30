// Server-side only. The editor never imports this module or holds provider keys.
// This adapter is opt-in and not wired into a UI, bridge or default provider.
import {Buffer} from "node:buffer";
import {buildProposalContext, ProposalError} from "./index.mjs";

const ENDPOINT = "https://api.openai.com/v1/responses";
const MAX_OUTPUT_TOKENS = 2048;
const MAX_REQUEST_BYTES = 32 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_PROPOSAL_BYTES = 8192;
const TIMEOUT_MS = 30_000;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const API_KEY = /^[\x21-\x7e]{1,4096}$/;
const pendingReviews = new WeakMap();
const messages = Object.freeze({
  INVALID: "Invalid external proposal configuration.",
  PROVIDER: "Proposal provider failed.",
  REFUSAL: "The provider declined the request.",
  QUOTA: "The provider has no quota for this request.",
  CANCELLED: "The proposal request was cancelled.",
  TIMEOUT: "The proposal request timed out.",
});
function fail(code) { throw new ProposalError(code, messages[code]); }
function deepFreeze(object) {
  if (object !== null && typeof object === "object") {
    for (const value of Object.values(object)) deepFreeze(value);
    Object.freeze(object);
  }
  return object;
}
const INSTRUCTIONS = [
  "Generate a bounded scalar edit proposal for VerseMotion Studio.",
  "The user's JSON describes one selected scene, its editable layers and the requested change.",
  "Use only the supplied layer IDs, allowed properties (and their ranges), sceneId and baseRevision.",
  "Propose 1 to 16 unique property changes. Never repeat an edit or propose its current value.",
  "Return a structured proposal, not explanations, commands, URLs, code, lyrics or additional data.",
  "If the prompt cannot be addressed within the scope, return an empty changes array (the client will reject it).",
].join(" ");

function proposalSchema(context) {
  return {
    type:"object",
    additionalProperties:false,
    required:["baseRevision","sceneId","changes"],
    properties:{
      baseRevision:{type:"integer",enum:[context.baseRevision]},
      sceneId:{type:"string",enum:[context.sceneId]},
      changes:{
        type:"array",
        items:{
          type:"object",
          additionalProperties:false,
          required:["layerId","property","value"],
          properties:{
            layerId:{type:"string",enum:context.layers.map(l=>l.id)},
            property:{type:"string",enum:[...new Set(context.layers.flatMap(l=>l.properties.map(p=>p.property)))]},
            value:{anyOf:[{type:"number"},{type:"string"}]},
          },
        },
      },
    },
  };
}

/** Pure preparation. The returned immutable review contains every project-derived
 * field leaving the device, the exact recipient, model and output-token limit.
 * Caller must also disclose fixed adapter instructions/schema and possible cost.
 */
export function prepareOpenAIProposal({project,revision,sceneId,layerIds,prompt,model}) {
  if (typeof model !== "string" || !MODEL_ID.test(model)) fail("INVALID");
  const context = buildProposalContext({project,revision,sceneId,layerIds,prompt});
  const contextJson = JSON.stringify(context);
  const requestJson = JSON.stringify({
    model,
    instructions:INSTRUCTIONS,
    input:[{role:"user",content:contextJson}],
    text:{format:{type:"json_schema",name:"verse_motion_edit",strict:true,schema:proposalSchema(context)}},
    max_output_tokens:MAX_OUTPUT_TOKENS,
    store:false,
    stream:false,
  });
  if (Buffer.byteLength(requestJson) > MAX_REQUEST_BYTES) fail("INVALID");
  const review = deepFreeze({
    provider:"OpenAI",
    endpoint:ENDPOINT,
    model,
    context,
    maxOutputTokens:MAX_OUTPUT_TOKENS,
    mayCharge:true,
    cancellationMayStillCharge:true,
    requestStorage:false,
  });
  pendingReviews.set(review,{contextJson,requestJson});
  return review;
}

/** Read at most the documented cap of *decoded* response bytes before parsing.
 * Abort and cancel the underlying body on failure/oversize; never report the body.
 */
async function boundedResponse(response, signal) {
  const advertised = response.headers.get("content-length");
  if (advertised !== null && Number(advertised) > MAX_RESPONSE_BYTES) {
    void response.body?.cancel().catch(()=>{});
    fail("PROVIDER");
  }
  if (!response.body) fail("PROVIDER");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MAX_RESPONSE_BYTES);
  let length = 0;
  const cancel = () => { void reader.cancel().catch(()=>{}); };
  signal.addEventListener("abort",cancel,{once:true});
  try {
    let done = false;
    while (!done) {
      if (signal.aborted) fail("CANCELLED");
      const chunk = await reader.read();
      if (signal.aborted) fail("CANCELLED");
      done = chunk.done;
      if (!done) {
        if (!(chunk.value instanceof Uint8Array) ||
            chunk.value.byteLength > MAX_RESPONSE_BYTES - length) fail("PROVIDER");
        bytes.set(chunk.value,length);
        length += chunk.value.byteLength;
      }
    }
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,length)));
  } finally {
    signal.removeEventListener("abort",cancel);
    cancel();
    reader.releaseLock();
  }
}

function extractProposal(response) {
  if (response?.status === "incomplete" && response.incomplete_details?.reason === "content_filter") fail("REFUSAL");
  if (response?.status !== "completed" || response.error != null || !Array.isArray(response.output)) fail("PROVIDER");
  // Reasoning items are possible for Responses models. Ignore them; no tools or
  // extra assistant messages may create an edit or cause follow-up requests.
  const items = response.output.filter(item=>item?.type !== "reasoning");
  if (items.length !== 1 || items[0]?.type !== "message" || items[0]?.role !== "assistant" ||
      items[0]?.status !== "completed" || !Array.isArray(items[0].content)) fail("PROVIDER");
  const content = items[0].content;
  if (content.some(item=>item?.type === "refusal")) fail("REFUSAL");
  if (content.length !== 1 || content[0]?.type !== "output_text" ||
      typeof content[0].text !== "string" || Buffer.byteLength(content[0].text) > MAX_PROPOSAL_BYTES) fail("PROVIDER");
  // Existing requestProposal performs independent JSON/allowlist/range validation.
  return content[0].text;
}

/** Only trusted server code calls this after a human reviews the exact context,
 * provider, model and charge warning. A review authorizes one provider invocation.
 * No model/key lookup, endpoint override, browser transport, retry or continuation.
 * fetchImpl exists to inject a mock in tests; production uses built-in Node fetch.
 */
export function approveOpenAIProvider(review,{
  apiKey, confirmExternalTransferAndPossibleCharges, fetchImpl=globalThis.fetch,
}={}) {
  const planned = pendingReviews.get(review);
  if (!planned || confirmExternalTransferAndPossibleCharges !== true ||
      typeof apiKey !== "string" || !API_KEY.test(apiKey) || typeof fetchImpl !== "function") fail("INVALID");
  pendingReviews.delete(review);
  let key = apiKey;
  return async (context,{signal}={}) => {
    const credential = key;
    key = undefined; // Consume authorization even on failure.
    if (credential === undefined || !(signal instanceof AbortSignal)) fail("INVALID");
    if (signal.aborted) fail("CANCELLED");
    if (JSON.stringify(context) !== planned.contextJson) fail("INVALID");
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const transportSignal = AbortSignal.any([signal,timeout]);
    try {
      const response = await fetchImpl(ENDPOINT,{
        method:"POST",
        headers:{Authorization:`Bearer ${credential}`,"Content-Type":"application/json"},
        body:planned.requestJson,
        redirect:"error",
        signal:transportSignal,
      });
      if (transportSignal.aborted) fail("CANCELLED");
      // Empty/raw provider error bodies can contain secrets; never parse them.
      if (!response.ok) {
        void response.body?.cancel().catch(()=>{});
        fail(response.status === 429 ? "QUOTA" : "PROVIDER");
      }
      const body = await boundedResponse(response,transportSignal);
      if (transportSignal.aborted) fail("CANCELLED");
      return extractProposal(body);
    } catch (err) {
      if (signal.aborted) fail("CANCELLED");
      if (timeout.aborted) fail("TIMEOUT");
      // Sanitize all provider, fetch, parse and abort errors, even direct calls.
      const code = err instanceof ProposalError && ["QUOTA","REFUSAL","CANCELLED"].includes(err.code) ? err.code : "PROVIDER";
      fail(code);
    }
  };
}
