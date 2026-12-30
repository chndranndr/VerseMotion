// Optional prompt-only artwork. One outstanding review, attempt or local draft per document.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {prepareOpenAIArtwork,requestOpenAIArtwork} from '../ai/artwork.mjs';

const id=()=>randomBytes(24).toString('hex');
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const TTL=120_000,DRAFT_TTL=300_000,MAX=8<<20;
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const stale=()=>fail(409,'Artwork review or draft is stale. Start a new review.');
const keys=(o,...allowed)=>{if(!o||Object.keys(o).some(k=>!allowed.includes(k)))fail(400,'Unexpected artwork request field.');};
const scopeKeys=['documentId','revision','project','sceneId','layerId','prompt','size'];
const providerError=e=>{
  const map={INVALID:[422,'Invalid artwork prompt, size or model.'],QUOTA:[429,'Artwork provider quota unavailable.'],REFUSAL:[422,'Artwork provider declined this request.'],CANCELLED:[409,'Artwork request cancelled; a submitted request may still incur charges.'],TIMEOUT:[504,'Artwork provider timed out; a submitted request may still incur charges.']};
  const [code,message]=Object.hasOwn(map,e?.code)?map[e.code]:[502,'Artwork provider failed; no image was applied.'];fail(code,message);
};

// No filenames, shell, external protocols, or remote references are passed to a
// decoder. Limit time, pixels, single-frame output and retained bytes. Re-encode
// pixels before preview or publication, dropping the provider's private metadata.
function pipe(exe,args,bytes,limit,signal){
  return new Promise((resolve,reject)=>{
    if(signal.aborted)return reject(new Error('aborted'));
    const child=spawn(exe,args,{stdio:['pipe','pipe','ignore'],windowsHide:true,shell:false});
    const chunks=[];let count=0,exceeded=false;
    const stop=()=>child.kill('SIGKILL'),timer=setTimeout(stop,15_000);timer.unref();
    signal.addEventListener('abort',stop,{once:true});
    function cleanup(){clearTimeout(timer);signal.removeEventListener('abort',stop);}
    child.stdout.on('data',c=>{count+=c.length;if(count>limit){exceeded=true;stop();}else chunks.push(c);});
    child.stdin.on('error',()=>{});child.once('error',e=>{cleanup();reject(e);});
    child.once('close',code=>{cleanup();if(code!==0||exceeded||signal.aborted)reject(new Error('decoder rejected image'));else resolve(Buffer.concat(chunks));});
    child.stdin.end(bytes);
  });
}
async function decode(image,size,signal){
  const [width,height]=size.split('x').map(Number),bytes=image?.bytes;
  if(!(bytes instanceof Uint8Array)||bytes.length<45||bytes.length>MAX||image.mimeType!=='image/png'||
      image.width!==width||image.height!==height)fail(422,'Artwork response did not match the reviewed PNG size.');
  const common=['-v','error','-protocol_whitelist','pipe','-max_pixels','1572864','-f','png_pipe'];
  try{
    const p=await pipe('ffprobe',[...common,'-show_entries','stream=codec_name,width,height','-of','json','pipe:0'],bytes,4096,signal);
    const streams=JSON.parse(p).streams;
    if(streams?.length!==1||streams[0].codec_name!=='png'||streams[0].width!==width||streams[0].height!==height)throw Error();
    const clean=await pipe('ffmpeg',['-nostdin','-xerror',...common,'-threads','1','-err_detect','explode','-i','pipe:0','-map','0:v:0','-frames:v','1','-map_metadata','-1','-pix_fmt','rgba','-threads','1','-c:v','png','-f','image2pipe','pipe:1'],bytes,MAX,signal);
    if(clean.length<45||clean.readUInt32BE(16)!==width||clean.readUInt32BE(20)!==height)throw Error();
    return {bytes:clean,width,height};
  }catch{if(signal.aborted)stale();fail(422,'Could not verify and decode the reviewed PNG with local FFmpeg tools.');}
}

export function createArtworkProvider({config,state,assertDisk,inspectProject,scratch,publishPreview,revokePreview,now=Date.now}){
  if(config!==undefined&&(!config||config.enabled!==true||typeof config.apiKey!=='string'||!/^\S{1,4096}$/.test(config.apiKey)||
    typeof config.model!=='string'||!/^gpt-image-[a-zA-Z0-9][a-zA-Z0-9._-]{0,106}$/.test(config.model)||
    (config.fetchImpl!==undefined&&typeof config.fetchImpl!=='function')))fail(400,'Artwork requires explicit enablement, an image model and a server credential.');
  let latest=null,pending=null,flight=null,candidate=null,busy=false,epoch=0,closed=false;
  const cleanups=new Set();
  function unlink(file){if(!file)return;const p=fs.unlink(file).catch(()=>{});cleanups.add(p);p.finally(()=>cleanups.delete(p));}
  function removeCandidate(){
    if(!candidate)return;
    const c=candidate;candidate=null;clearTimeout(c.timer);revokePreview(c.imageUrl);unlink(c.file);
  }
  function invalidate(){epoch++;pending=null;flight?.controller.abort();removeCandidate();}
  function reset(){invalidate();latest=null;}
  async function close(){closed=true;reset();await Promise.allSettled([...cleanups]);}
  function enabled(){if(!config||closed)fail(403,'External artwork generation is not enabled for this launcher.');}
  function stamp(b){
    const s=state();
    if(s.documentId!==b.documentId||!Number.isSafeInteger(b.revision)||b.revision<0||!b.project||typeof b.project!=='object'||Array.isArray(b.project))stale();
    return {documentId:s.documentId,hash:s.baseHash,revision:b.revision,projectHash:digest(b.project)};
  }
  const same=(a,b)=>a&&b&&a.documentId===b.documentId&&a.hash===b.hash&&a.revision===b.revision&&a.projectHash===b.projectHash;
  function observe(b){
    if(!config||closed||state().documentId!==b?.documentId||!Number.isSafeInteger(b.revision)||b.revision<0||!b.project||typeof b.project!=='object'||Array.isArray(b.project))return;
    const s=stamp(b);
    if(!latest||s.revision>latest.revision||(s.revision===latest.revision&&!same(latest,s))){latest=s;invalidate();}
  }
  function target(b){
    const layer=b.project.scenes?.find(s=>s.id===b.sceneId)?.layers?.find(l=>l.id===b.layerId);
    if(layer?.type!=='image'||!b.project.assets?.some(a=>a?.id===layer.assetId&&a.kind==='image'))fail(422,'Select an image layer in the selected scene.');
    return layer;
  }
  const scope=b=>digest([b.sceneId,b.layerId,b.prompt,b.size]);
  function current(r,b){if(closed||r.epoch!==epoch||now()>=r.expiresAt||!same(r.state,stamp(b))||!same(latest,r.state)||r.scope!==scope(b))stale();target(b);}
  async function prepare(b){
    enabled();keys(b,...scopeKeys);
    if(busy||flight)fail(409,'Wait for the current artwork operation.');
    const s=stamp(b);
    if(latest&&(s.revision<latest.revision||(s.revision===latest.revision&&!same(latest,s))))stale();
    target(b);observe(b);invalidate();busy=true;
    try{
      let review;
      try{review=prepareOpenAIArtwork({model:config.model,prompt:b.prompt,size:b.size});}catch(e){providerError(e);}
      const r={state:s,scope:scope(b),epoch,review,reviewId:id(),expiresAt:now()+TTL};
      await inspectProject(b.project);await assertDisk();current(r,b);
      pending=r;return {reviewId:r.reviewId,expiresAt:r.expiresAt,review};
    }finally{busy=false;}
  }
  async function confirm(b){
    enabled();keys(b,...scopeKeys,'reviewId','confirmExternalTransferAndPossibleCharges');
    if(busy||flight||!pending||pending.reviewId!==b.reviewId)stale();
    const r=pending;pending=null;
    if(b.confirmExternalTransferAndPossibleCharges!==true)fail(400,'Explicit agreement to external transfer and possible charges required.');
    current(r,b);const controller=new AbortController();flight={reviewId:r.reviewId,controller};let file=null;
    try{
      await assertDisk();current(r,b);
      // Expiry limits when a user may authorize a transfer, not the lifetime
      // of an already authorized paid transfer. The transport has its own deadline.
      r.expiresAt=Infinity;
      let response;
      try{response=await requestOpenAIArtwork(r.review,{apiKey:config.apiKey,signal:controller.signal,confirmExternalTransferAndPossibleCharges:true,fetchImpl:config.fetchImpl});}
      catch(e){providerError(e);}
      current(r,b);const image=await decode(response,b.size,controller.signal);
      file=path.join(scratch,'artwork-'+id()+'.png');await fs.writeFile(file,image.bytes,{flag:'wx',mode:0o600});
      await assertDisk();current(r,b);
      const candidateId=id(),imageUrl=publishPreview(file),expiresAt=now()+DRAFT_TTL;
      const timer=setTimeout(()=>{if(candidate?.candidateId===candidateId)removeCandidate();},DRAFT_TTL);timer.unref();
      candidate={...r,candidateId,imageUrl,expiresAt,timer,file,bytes:image.bytes};file=null;
      return {candidateId,imageUrl,width:image.width,height:image.height,expiresAt};
    }finally{unlink(file);if(flight?.controller===controller)flight=null;}
  }
  async function accept(b){
    enabled();keys(b,...scopeKeys,'candidateId');
    if(busy||!candidate||candidate.candidateId!==b.candidateId)stale();
    const c=candidate;current(c,b);busy=true;
    let dest,staged,created=false;
    try{
      await assertDisk();current(c,b);
      const root=state().projectRoot;
      if(await fs.realpath(root)!==root)stale();
      // A random direct child of the verified project root: no caller-owned
      // media directory, predictable target, overwrite or symlink traversal.
      const name='artwork-'+id()+'.png';dest=path.join(root,name);
      staged=path.join(root,'.versemotion-artwork-'+id()+'.tmp');
      const h=await fs.open(staged,'wx',0o600);
      try{await h.writeFile(c.bytes);await h.sync();}finally{await h.close();}
      // Same-filesystem no-replace link publishes only the complete, synced bytes.
      await fs.link(staged,dest);created=true;
      const project=structuredClone(b.project),assetId='art-'+id();
      project.assets.push({id:assetId,kind:'image',path:name});target({...b,project}).assetId=assetId;
      const verified=await inspectProject(project);
      if(!Object.hasOwn(verified.available,assetId))fail(422,'Local worker could not open the new artwork asset.');
      await assertDisk();current(c,b);created=false;removeCandidate();
      return {project,assetId};
    }finally{if(staged)await fs.unlink(staged).catch(()=>{});if(created)await fs.unlink(dest).catch(()=>{});busy=false;}
  }
  function cancel(b){keys(b,'reviewId');if(typeof b.reviewId!=='string')fail(400,'Missing artwork review ID.');if(pending?.reviewId===b.reviewId||flight?.reviewId===b.reviewId||candidate?.reviewId===b.reviewId)invalidate();return {};}
  function discard(b){keys(b,'candidateId');if(typeof b.candidateId!=='string')fail(400,'Missing artwork candidate ID.');if(candidate?.candidateId===b.candidateId)invalidate();return {};}
  return {capabilities:()=>config&&!closed?{enabled:true,provider:'OpenAI',model:config.model}:{enabled:false},prepare,confirm,accept,cancel,discard,observe,reset,close};
}
