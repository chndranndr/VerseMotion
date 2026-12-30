// Optional trusted loopback integration. No secret, persisted request or network
// activity unless the launcher explicitly configures a supported adapter and the
// editor confirms the exact one-shot review. The default remains offline.
import {createHash,randomBytes} from 'node:crypto';
import {prepareOpenAIProposal,approveOpenAIProvider} from '../ai/openai.mjs';
import {requestProposal,previewProposal,ProposalError} from '../ai/index.mjs';

const TTL=120_000;
const fingerprint=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const modelId=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const keyShape=/^[\x21-\x7e]{1,4096}$/;
const messages={
  CANCELLED:[409,'Proposal cancelled. A submitted request may still incur charges.'],
  TIMEOUT:[504,'Proposal provider timed out. The request may still incur charges.'],
  QUOTA:[429,'Proposal provider quota unavailable.'],
  REFUSAL:[422,'Proposal provider declined this request.'],
  PROVIDER:[502,'Proposal provider failed; no edit was applied.'],
  STALE:[409,'Review is stale. Prepare a new review.'],
  SCOPE:[422,'Choose a supported editable layer in the selected scene.'],
  INVALID:[422,'Invalid scoped proposal or review.'],
};
function fail(status,message){throw Object.assign(new Error(message),{status});}
function safe(error){
  if(error instanceof ProposalError){
    const [status,message]=messages[Object.hasOwn(messages,error.code)?error.code:'PROVIDER'];
    fail(status,message);
  }
  throw error;
}

export function createAIProvider({config,state,validate,assertDisk,now=Date.now}){
  // Configuration is a launcher decision, never accepted from the browser.
  if(config!==undefined&&(!config||config.enabled!==true||typeof config.model!=='string'||!modelId.test(config.model)||
      typeof config.apiKey!=='string'||!keyShape.test(config.apiKey)||
      (config.fetchImpl!==undefined&&typeof config.fetchImpl!=='function')))
    fail(400,'Optional OpenAI provider requires explicit enablement, a model ID and server credential.');
  const enabled=!!config;
  let pending=null,flight=null,generation=0,latest=null,busy=false,stopped=false;
  function requireEnabled(){if(!enabled||stopped)fail(403,'External proposals are not enabled for this launcher.');}
  function invalidate(){generation++;pending=null;flight?.controller.abort();}
  function reset(){invalidate();latest=null;}
  function close(){reset();stopped=true;}
  function qualified(b){
    const s=state();
    if(typeof b?.documentId!=='string'||b.documentId!==s.documentId||!Number.isSafeInteger(b.revision)||
        b.revision<0||!b.project||typeof b.project!=='object'||Array.isArray(b.project))fail(409,messages.STALE[1]);
    return {documentId:s.documentId,baseHash:s.baseHash,revision:b.revision,hash:fingerprint(b.project)};
  }
  const sameSnapshot=(a,b)=>a&&b&&a.documentId===b.documentId&&a.revision===b.revision&&a.hash===b.hash;
  const compatible=(a,b)=>sameSnapshot(a,b)&&a.baseHash===b.baseHash;
  // The editor owns unsaved state; ordinary authenticated snapshot receipts supply
  // an additional freshness boundary. Do not let delayed older previews lower it.
  function observe(b){
    if(!enabled||!b||b.documentId!==state().documentId||!Number.isSafeInteger(b.revision)||b.revision<0||!b.project||typeof b.project!=='object'||Array.isArray(b.project))return;
    const value=qualified(b);
    if(!latest||latest.documentId!==value.documentId||value.revision>latest.revision){latest=value;invalidate();}
    else if(value.revision===latest.revision&&!compatible(value,latest)){latest=value;invalidate();}
  }
  function fresh(b){
    const v=qualified(b);
    if(latest&&(v.revision<latest.revision||(v.revision===latest.revision&&!sameSnapshot(v,latest))))fail(409,messages.STALE[1]);
    return v;
  }
  const scope=b=>({project:b.project,revision:b.revision,sceneId:b.sceneId,layerIds:b.layerIds,prompt:b.prompt});
  const scopedReview=b=>fingerprint({sceneId:b.sceneId,layerIds:b.layerIds,prompt:b.prompt});
  async function prepare(b){
    requireEnabled();
    if(busy||flight)fail(409,'Wait for the current proposal operation.');
    busy=true;pending=null;
    try{
      const value=fresh(b);
      observe(b);const epoch=generation;
      let review;
      try {review=prepareOpenAIProposal({...scope(b),model:config.model});}catch(e){safe(e);}
      await validate(b);
      await assertDisk();
      if(stopped||generation!==epoch||!compatible(value,fresh(b)))fail(409,messages.STALE[1]);
      const reviewId=randomBytes(24).toString('hex'),expiresAt=now()+TTL;
      pending={reviewId,expiresAt,value,scopeHash:scopedReview(b),review,epoch};
      return {reviewId,expiresAt,review};
    }finally{busy=false;}
  }
  async function confirm(b){
    requireEnabled();
    if(busy||flight)fail(409,'Wait for the current proposal operation.');
    if(!pending||b?.reviewId!==pending.reviewId)fail(409,'Review unavailable or already used. Prepare again.');
    // Consume the authorized review whether consent is malformed, the document
    // changed, the provider refuses, or the network fails. Never retry.
    const record=pending;pending=null;
    if(b.confirmExternalTransferAndPossibleCharges!==true)fail(400,'Explicit agreement to external transfer and possible charges required.');
    if(now()>=record.expiresAt||record.epoch!==generation||!compatible(record.value,fresh(b))||
      record.scopeHash!==scopedReview(b))fail(409,messages.STALE[1]);
    const controller=new AbortController();
    flight={reviewId:record.reviewId,controller};
    try{
      await assertDisk();
      if(stopped||controller.signal.aborted||record.epoch!==generation||now()>=record.expiresAt||
        !compatible(record.value,fresh(b)))fail(409,messages.STALE[1]);
      let proposal;
      try{
        const provider=approveOpenAIProvider(record.review,{apiKey:config.apiKey,confirmExternalTransferAndPossibleCharges:true,fetchImpl:config.fetchImpl});
        proposal=await requestProposal({...scope(b),provider,signal:controller.signal,timeoutMs:30_000});
        // Independently resolve the exact scope and validated value constraints.
        previewProposal({...scope(b),proposal});
      }catch(e){safe(e);}
      await assertDisk();
      if(stopped||controller.signal.aborted||record.epoch!==generation||!compatible(record.value,fresh(b)))fail(409,messages.STALE[1]);
      return {proposal};
    } finally {if(flight?.controller===controller)flight=null;}
  }
  function cancel(b){
    // Idempotent cancellation is scoped to its opaque review, never a newer call.
    if(pending?.reviewId===b.reviewId){pending=null;generation++;}
    if(flight?.reviewId===b.reviewId){generation++;flight.controller.abort();}
    return {};
  }
  return {capabilities:()=>enabled&&!stopped?{enabled:true,provider:'OpenAI',model:config.model}:{enabled:false},
    prepare,confirm,cancel,observe,reset,close};
}
