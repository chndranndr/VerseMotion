// Server-only, prompt-only Images API adapter. No environment reads, filesystem
// access, retries, SDK callbacks, URL downloads, project state, or default model.
import {Buffer} from 'node:buffer';
import {crc32} from 'node:zlib';
import {ProposalError} from './index.mjs';

const ENDPOINT = 'https://api.openai.com/v1/images/generations';
const SIZES = new Set(['1024x1024', '1536x1024', '1024x1536']);
const MAX_IMAGE = 8 * 1024 * 1024;
const MAX_BASE64 = 4 * Math.ceil(MAX_IMAGE / 3);
const MAX_ENVELOPE = MAX_BASE64 + 32 * 1024;
const PNG_SIGNATURE = Buffer.from([137,80,78,71,13,10,26,10]);
const pending = new WeakMap();
const messages = Object.freeze({
  INVALID:'Invalid or already used artwork review.',
  PROVIDER:'Artwork provider returned no usable image.',
  QUOTA:'Artwork provider quota unavailable.',
  REFUSAL:'Artwork request declined by the provider.',
  TIMEOUT:'Artwork request timed out. A submitted request may still incur charges.',
  CANCELLED:'Artwork request cancelled. A submitted request may still incur charges.',
});
function fail(code) { throw new ProposalError(code, messages[code]); }

// Only plain caller-entered fields. Do not stringify arbitrary input, invoke
// accessors, infer missing properties from a document, or transform the prompt
// after disclosure. Reject invisible bidi controls that could disguise a review.
export function prepareOpenAIArtwork(input) {
  if (!input || typeof input !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(input))) fail('INVALID');
  const desc = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(desc).length !== 3 ||
      !['prompt','model','size'].every(k => Object.hasOwn(desc,k) && desc[k].enumerable && Object.hasOwn(desc[k],'value'))) fail('INVALID');
  const {prompt, model, size} = input;
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2048 || !prompt.isWellFormed() ||
      /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(prompt) ||
      typeof model !== 'string' || !/^gpt-image-[a-zA-Z0-9][a-zA-Z0-9._-]{0,106}$/u.test(model) ||
      !SIZES.has(size)) fail('INVALID');
  const review = Object.freeze({
    provider:'OpenAI', endpoint:ENDPOINT, model, prompt, size, outputFormat:'png',
    quality:'low', count:1, mayCharge:true, cancellationMayStillCharge:true,
  });
  pending.set(review, JSON.stringify({model, prompt, size, output_format:'png', quality:'low', n:1}));
  return review;
}

function cancel(body) { if (body) void body.cancel().catch(()=>{}); }
async function readJSON(response, limit, signal) {
  const advertised = response.headers.get('content-length');
  if (!response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') ||
      (advertised !== null && (!/^\d+$/u.test(advertised) || Number(advertised) > limit))) {
    cancel(response.body);
    fail('PROVIDER');
  }
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel().catch(()=>{}); };
  signal.addEventListener('abort', stop, {once:true});
  let bytes = Buffer.alloc(0);
  let length = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const {done, value} = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength > limit-length) fail('PROVIDER');
      // Buffer chunks to a single bounded destination. Even an adversarial stream
      // of single-byte or zero-byte reads cannot allocate one object per byte.
      if (!value.byteLength) continue;
      if (length+value.byteLength > bytes.length) {
        const capacity = Math.min(limit,Math.max(8192,bytes.length*2,length+value.byteLength));
        const next = Buffer.allocUnsafe(capacity);
        bytes.copy(next,0,0,length);
        bytes=next;
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    if (!length) fail('PROVIDER');
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    reader.releaseLock();
  }
}

function validatedPNG(encoded, size) {
  if (typeof encoded !== 'string' || encoded.length < 44 || encoded.length > MAX_BASE64 ||
      encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/u.test(encoded)) fail('PROVIDER');
  const bytes = Buffer.from(encoded,'base64');
  // Buffer.from accepts malformed padding/pad bits and ignores extra text after
  // '='; canonical re-encoding rejects those decodings.
  if (bytes.length > MAX_IMAGE || bytes.toString('base64') !== encoded ||
      !bytes.subarray(0,8).equals(PNG_SIGNATURE)) fail('PROVIDER');

  const [width,height] = size.split('x').map(Number);
  let sawData = false, dataBytes = 0;
  for (let p=8, count=0; p < bytes.length; count++) {
    if (count >= 4096 || bytes.length-p < 12) fail('PROVIDER');
    const length = bytes.readUInt32BE(p), end = p+12+length;
    if (end > bytes.length) fail('PROVIDER');
    const type = bytes.toString('latin1',p+4,p+8);
    if (!/^[A-Za-z]{4}$/u.test(type) ||
        crc32(bytes.subarray(p+4,end-4)) !== bytes.readUInt32BE(end-4)) fail('PROVIDER');
    if (count === 0) {
      if (type !== 'IHDR' || length !== 13 || bytes.readUInt32BE(p+8) !== width ||
          bytes.readUInt32BE(p+12) !== height) fail('PROVIDER');
    } else if (type === 'IHDR' || ['acTL','fcTL','fdAT'].includes(type)) fail('PROVIDER');
    if (type === 'IDAT') { sawData = true; dataBytes += length; }
    if (type === 'IEND') {
      if (!sawData || !dataBytes || length !== 0 || end !== bytes.length) fail('PROVIDER');
      // Header/framing checks, NOT a pixel decoder. The bridge must separately
      // decode to bounded pixels and sanitize before making a local asset.
      return {bytes, mimeType:'image/png', width, height};
    }
    p=end;
  }
  fail('PROVIDER');
}

async function post(json, review, apiKey, fetchImpl, signal) {
  const response = await fetchImpl(ENDPOINT, {
    method:'POST', redirect:'error', credentials:'omit', cache:'no-store',
    headers:{Authorization:'Bearer '+apiKey, 'Content-Type':'application/json', Accept:'application/json'},
    body:json, signal,
  });
  if (signal.aborted) { cancel(response.body); signal.throwIfAborted(); }
  if (!response.ok) {
    if (response.status === 429) { cancel(response.body); fail('QUOTA'); }
    if (response.status === 400 || response.status === 403) {
      // Only a fixed provider error code can affect our UI; never echo any text.
      const payload = await readJSON(response, 8192, signal);
      if (['content_policy_violation','moderation_blocked'].includes(payload?.error?.code)) fail('REFUSAL');
    } else cancel(response.body);
    fail('PROVIDER');
  }
  const data = await readJSON(response, MAX_ENVELOPE, signal);
  if (data?.error != null || !Array.isArray(data?.data) || data.data.length !== 1 ||
      data.data[0]?.url != null || (data.output_format != null && data.output_format !== 'png') ||
      (data.size != null && data.size !== review.size)) fail('PROVIDER');
  return validatedPNG(data.data[0]?.b64_json, review.size);
}

/** Consent is an object capability from prepareOpenAIArtwork on this server.
 * Deserialization, mutation, expiry (bridge), replay, and simultaneous double
 * confirm must not authorize another request. No automatic retry, even on error.
 */
export async function requestOpenAIArtwork(review,options={}) {
  const json = pending.get(review);
  if (json === undefined) fail('INVALID');
  pending.delete(review); // consume synchronously, before checking options or yielding
  const {apiKey,confirmExternalTransferAndPossibleCharges,signal,fetchImpl=globalThis.fetch} = options ?? {};
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,4096}$/u.test(apiKey) ||
      confirmExternalTransferAndPossibleCharges !== true || !(signal instanceof AbortSignal) ||
      typeof fetchImpl !== 'function') fail('INVALID');
  if (signal.aborted) fail('CANCELLED');
  const controller = new AbortController();
  let rejectAbort, stopCode;
  const stopped = new Promise((_, reject) => { rejectAbort = reject; });
  const abort = (code) => {
    if (stopCode) return;
    stopCode=code;
    controller.abort(); // don't forward arbitrary user-supplied reasons
    rejectAbort(new Error('Stopped'));
  };
  const onCancel = () => abort('CANCELLED');
  signal.addEventListener('abort', onCancel, {once:true});
  const timer = setTimeout(() => abort('TIMEOUT'), 120_000);
  timer.unref?.();
  try {
    // Promise race enforces a caller deadline even for a test transport that
    // ignores abort. The real fetch gets the signal for both headers and body.
    return await Promise.race([stopped, post(json,review,apiKey,fetchImpl,controller.signal)]);
  } catch(e) {
    if (stopCode) fail(stopCode);
    if (e instanceof ProposalError && ['QUOTA','REFUSAL'].includes(e.code)) fail(e.code);
    fail('PROVIDER'); // no prompt, credential, model output, response body, cause or request details
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onCancel);
  }
}
