import http from 'node:http';
import {PreviewSession,checkedTextBounds} from './preview-session.mjs';
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import {catalog,journal,readDocument} from './recovery.mjs';
import {createAIProvider} from './ai-provider.mjs';
import {createArtworkProvider} from './artwork-provider.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ID = () => randomBytes(24).toString('hex');
const MAX_BODY = 4 << 20;
const MAX_RESULT = 16 << 20;
const MEDIA_LIMIT = 128 * 1024 * 1024;
const LRC_LIMIT = 1024 * 1024;
const uploadExtensions = {
  image:['.png','.jpg','.jpeg','.webp','.bmp','.tiff','.tif'],
  audio:['.wav','.mp3','.m4a','.aac','.ogg','.flac','.aiff','.aif','.opus'],
  video:['.mp4','.mov','.webm','.mkv','.avi','.mpeg','.mpg','.m4v','.ts'],
  lrc:['.lrc'],
};
const digest = data => createHash('sha256').update(data).digest('hex');
class Failure extends Error { constructor(status, message) { super(message); this.status = status; } }
function requireThat(ok, msg, status=400) { if (!ok) throw new Failure(status,msg); }
function finiteIndex(n) { return Number.isSafeInteger(n) && n >= 0; }
// Rust canonical paths can be verbatim Win32 paths while Node returns DOS paths.
export function within(dir,p,api=path) {
  const rel=api.relative(api.toNamespacedPath(dir),api.toNamespacedPath(p));
  return rel!=='' && rel!=='..' && !rel.startsWith('..'+api.sep) && !api.isAbsolute(rel);
}
const mime = {
  '.html':'text/html; charset=UTF-8','.js':'text/javascript; charset=UTF-8','.css':'text/css; charset=UTF-8',
  '.png':'image/png','.svg':'image/svg+xml','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2',
  '.wav':'audio/wav','.mp3':'audio/mpeg','.ogg':'audio/ogg','.m4a':'audio/mp4','.aac':'audio/aac','.flac':'audio/flac',
  '.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.mkv':'video/x-matroska','.avi':'video/x-msvideo','.mpeg':'video/mpeg','.mpg':'video/mpeg','.m4v':'video/mp4','.ts':'video/mp2t','.aiff':'audio/aiff','.aif':'audio/aiff','.opus':'audio/ogg',
};
const headers = {
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'X-Frame-Options':'DENY','Cross-Origin-Resource-Policy':'same-origin',
  'Content-Security-Policy': "default-src 'none';script-src 'self';style-src 'self' 'unsafe-inline';img-src 'self' blob: data:;font-src 'self';media-src 'self' blob:;connect-src 'self';frame-ancestors 'none';object-src 'none';base-uri 'none';form-action 'none'",
};
function json(res,status,data) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status,{...headers,'Content-Type':'application/json; charset=UTF-8'}).end(JSON.stringify(data));
}
async function body(req) {
  requireThat((req.headers['content-type']||'').split(';')[0]==='application/json','Expected application/json',415);
  if (Number(req.headers['content-length'])>MAX_BODY) throw new Failure(413,'Request exceeds size limit');
  const chunks=[];let size=0;
  for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw new Failure(413,'Request exceeds size limit');chunks.push(chunk);}
  let b;try{b=JSON.parse(Buffer.concat(chunks));}catch{throw new Failure(400,'Invalid JSON request');}
  requireThat(b && typeof b==='object' && !Array.isArray(b),'Expected JSON object');return b;
}
async function regularFile(p) { const real=await fs.realpath(p); requireThat((await fs.stat(real)).isFile(),'Expected regular file');return real; }
async function directory(p) { const real=await fs.realpath(p); requireThat((await fs.stat(real)).isDirectory(),'Expected directory');return real; }
async function fileResponse(req,res,file,root,{type,download=false}={}) {
  const real=await regularFile(file); requireThat(within(root,real),'Resource escapes approved directory',403);
  const handle=await fs.open(real,'r');let owned=true;
  try {
    const {size}=await handle.stat();
    let start=0,end=size-1,status=200;
    const range=req.headers.range;
    if(range && size){
      const m=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(m&&(m[1]||m[2])){
        if(m[1]) {start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]));}
        else {start=Math.max(0,size-Number(m[2]));}
      } else start=size;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=size||start<0){
        res.writeHead(416,{...headers,'Content-Range':`bytes */${size}`}).end();return;
      }
      status=206;
    }
    const h={...headers,'Content-Type':type||mime[path.extname(real).toLowerCase()]||'application/octet-stream',
      'Accept-Ranges':'bytes','Content-Length':size?end-start+1:0};
    if(status===206)h['Content-Range']=`bytes ${start}-${end}/${size}`;
    if(download)h['Content-Disposition']=`attachment; filename="${path.basename(real)}"`;
    res.writeHead(status,h);
    if(req.method==='HEAD'||size===0){res.end();return;}
    const stream=handle.createReadStream({start,end});owned=false;
    stream.on('error',()=>res.destroy());res.on('close',()=>stream.destroy());stream.pipe(res);
  } finally { if(owned)await handle.close(); }
}

export async function startBridge(options) {
  let projectPath=await regularFile(options.project);
  const authorizedRoot=path.dirname(projectPath);let projectRoot=authorizedRoot;
  const outputDir=await directory(options.outputDir);
  const editorDir=await directory(options.editorDir||path.join(here,'../editor/dist'));
  const worker=await regularFile(options.worker);
  const font=options.font?await regularFile(options.font):null;
  const index=await fs.readFile(path.join(editorDir,'index.html'),'utf8');
  requireThat(index.includes('</head>'),'Built editor must contain a head');
  const page=index.replace('</head>','<script src="/bridge.js"></script></head>');
  const script=await fs.readFile(path.join(here,'bridge.js'),'utf8');
  const ai=createAIProvider({config:options.openAI,state:()=>({documentId,baseHash:storedHash}),
    assertDisk:async()=>{try{await ensureSavedUnchanged();}catch{throw new Failure(409,'Saved project changed; review again after reopening.');}},
    validate:async b=>{let temp;try{temp=await snapshot(b);await inspect(temp);}catch{throw new Failure(422,'Local worker rejected the project snapshot.');}finally{await cleanup(temp);}}});
  // Windows TEMP can use an 8.3 alias. PreviewSession checks canonical paths.
  const scratch=await fs.mkdtemp(path.join(await directory(os.tmpdir()),'versemotion-bridge-'));
  const cache=path.join(scratch,'cache');await fs.mkdir(cache);
  const token=ID(),capabilities=new Map(),jobs=new Map();let documentId=ID();
  const projects=catalog(authorizedRoot,projectPath,token);
  let drafts=journal(authorizedRoot,projectPath),owned=null,lastDraftRevision=-1,lastSavedRevision=-1;
  const siblings=new Set(),active=new Set(),audioTasks=new Set(),creationOps=new Set();let analysisJob;let closing=false,saveBusy=false,previewBusy=false,busyImports=0,latestPreview=null;
  let origin,host,current,storedHash,newDraft,creating=false,regularRequests=0;
  const compare=(value,want)=>typeof value==='string'&&Buffer.byteLength(value)===Buffer.byteLength(want)&&timingSafeEqual(Buffer.from(value),Buffer.from(want));

  const art=createArtworkProvider({config:options.openAIArtwork,scratch,
    state:()=>({documentId,baseHash:storedHash,projectRoot}),assertDisk:ensureSavedUnchanged,
    inspectProject:async project=>{let file;try{file=await sibling(JSON.stringify(project));return await inspect(file);}
      catch{throw new Failure(422,'Local worker rejected the artwork project snapshot.');}finally{await cleanup(file);}},
    publishPreview:file=>'/resource/'+cap(file,scratch,{type:'image/png'}),
    revokePreview:url=>capabilities.delete(url.slice('/resource/'.length))});

  async function sibling(payload,extension='versemotion.json',onlyName=false) {
    const p=path.join(projectRoot,`.versemotion-bridge-${ID()}.${extension}`);siblings.add(p);
    if(!onlyName)await fs.writeFile(p,payload,{flag:'wx',mode:0o600});return p;
  }
  async function cleanup(p) { if(p&&siblings.has(p)){await fs.unlink(p).catch(e=>{if(e.code!=='ENOENT')throw e;});siblings.delete(p);} }
  function invoke(args,{progress,marker,timeout=120_000}={}){
    requireThat(!closing,'Studio stopping',503);
    requireThat(active.size<4,'Local worker busy; retry shortly',409);
    const child=spawn(worker,args,{stdio:['ignore','pipe','pipe'],shell:false,windowsHide:true});let out=[],size=0,errLine='',detail='',ended=false;
    let resolve;const promise=new Promise(r=>resolve=r);
    const cancel=async()=>{if(marker){await fs.writeFile(marker,'cancel requested',{flag:'a',mode:0o600});}else child.kill('SIGTERM');};
    const process={cancel,promise,child};active.add(process);
    const timer=setTimeout(()=>{void cancel().catch(()=>child.kill('SIGTERM'));},timeout);timer.unref();
    child.stdout.on('data',chunk=>{size+=chunk.length;if(size>MAX_RESULT){detail='Worker response too large';void cancel().catch(()=>child.kill('SIGTERM'));}else out.push(chunk);});
    function readLine(line){try{const p=JSON.parse(line);if(typeof p.error==='string')detail=p.error.slice(0,4000);progress?.(p);}catch{if(line.trim())detail=line.slice(-1000);}}
    child.stderr.on('data',chunk=>{errLine+=chunk.toString();while(errLine.includes('\n')){const i=errLine.indexOf('\n');readLine(errLine.slice(0,i));errLine=errLine.slice(i+1);}if(errLine.length>16_384)errLine=errLine.slice(-4096);});
    function finish(code,error){if(ended)return;ended=true;clearTimeout(timer);active.delete(process);
      if(errLine)readLine(errLine);resolve({code,detail:error?.message||detail,out:Buffer.concat(out).toString()});}
    child.once('error',e=>finish(-1,e));child.once('close',code=>finish(code));
    return process;
  }
  async function call(args,opts) {
    const r=await invoke(args,opts).promise;
    if(r.code!==0){const error=new Failure(r.code===130?409:422,r.detail||(r.code===130?'Cancelled':'Worker failed'));error.cancelled=r.code===130;throw error;}
    try{return JSON.parse(r.out);}catch{throw new Failure(502,'Worker returned invalid JSON');}
  }
  async function inspect(file) {
    const r=await call(['inspect','--project',file]);
    requireThat(r?.document?.schemaVersion===1&&r.available&&r.missing&&typeof r.available==='object'&&typeof r.missing==='object','Invalid worker inspect result',502);
    return r;
  }
  // Undo can select a previously inspected track without changing its asset ID.
  // The request path is only a lookup key, never a path to open directly.
  const audioSources=new Map();
  let audioRequest=0;
  function makeHandle(r){
    const id=r.document.audioAssetId;
    const asset=r.document.assets.find(a=>a.id===id);
    if(asset && typeof r.available[id]==='string')
      audioSources.set(asset.path,{asset,file:r.available[id]});
    return {documentId,project:r.document,missingAssetIds:Object.keys(r.missing)};
  }
  function docRequest(b){requireThat(b.documentId===documentId,'Unknown document',404);}
  async function snapshot(b){docRequest(b);requireThat(finiteIndex(b.revision)&&b.project&&typeof b.project==='object'&&!Array.isArray(b.project),'Invalid project snapshot');ai.observe(b);art.observe(b);return sibling(JSON.stringify(b.project));}
  function newMarker(){return path.join(scratch,'cancel-'+ID());}
  function flags(marker) {
    return ['--cancel-file',marker,'--cache-dir',cache,...(font?['--font',font]:[])];
  }
  function cap(file,root,opts={}) {const key=ID();capabilities.set(key,{file,root,...opts});return key;}
  async function discardPreview(key){
    if(!key)return;const item=capabilities.get(key);capabilities.delete(key);if(item)await fs.unlink(item.file).catch(()=>{});
  }
  let previewSlot=null;
  async function resetPreview() {
    const slot=previewSlot;previewSlot=null;
    if(slot) {try{await slot.session.close();}finally{await fs.rm(slot.dir,{recursive:true,force:true});}}
  }
  async function renderPreview(b,snap,out,marker) {
    if(!previewSlot) {
      const dir=await fs.mkdtemp(path.join(scratch,'preview-'));
      if(closing){await fs.rm(dir,{recursive:true,force:true});throw new Failure(503,'Studio stopping');}
      previewSlot={dir,session:new PreviewSession({worker,projectRoot,outputDir:dir,font})};
    }
    const slot=previewSlot,staged=path.join(slot.dir,path.basename(out));
    try{
      const r=await slot.session.request({requestId:b.requestId,revision:b.revision,frame:b.frame,project:snap,output:staged});
      requireThat(!closing && slot===previewSlot && b.documentId===documentId,'Stale preview',409);
      // Promote only the verified fresh product, never a worker-supplied path.
      await fs.rename(staged,out);
      return {previewMode:'session',textBounds:r.textBounds,wallMs:r.wallMs,warnings:r.warnings};
    }catch(e){
      if(!e.fallbackAllowed){
        if(e.status>=500 && slot===previewSlot)await resetPreview();
        throw e;
      }
      // Only an identified legacy CLI may use one-shot mode: bad replies,
      // changed inputs, timeouts and failed renders must not silently downgrade.
      requireThat(!closing && slot===previewSlot && b.documentId===documentId,'Stale preview',409);
      const r=await call(['frame','--project',snap,'--frame',String(b.frame),'--output',out,...flags(marker)],{marker});
      requireThat(r.stage==='complete'&&await regularFile(out)===out,'Missing rendered image',502);
      return {previewMode:'one-shot',...(r.textBounds!==undefined?{textBounds:checkedTextBounds(r.textBounds)}:{})};
    }finally{await fs.unlink(staged).catch(()=>{});}
  }
  function exportName(){return 'VerseMotion-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+ID().slice(0,12)+'.mp4';}
  async function ensureSavedUnchanged() {
    requireThat(await regularFile(projectPath)===projectPath,'Project location changed on disk',409);
    requireThat(digest(await readDocument(projectPath))===storedHash,'Project changed on disk. Reload before saving; nothing was overwritten.',409);
  }

  async function inspectStable(file) {
    const hash=digest(await readDocument(file));
    const next=await inspect(file);
    requireThat(hash===digest(await readDocument(file)),'Project changed while opening. Retry.',409);
    return {next,hash};
  }
  async function reload(){const {next,hash}=await inspectStable(projectPath);current=next;storedHash=hash;}
  async function activate(file,next,hash) {
    ai.reset();art.reset();
    await resetPreview();
    await discardPreview(latestPreview?.key);await discardPreview(latestPreview?.previous);latestPreview=null;
    for(const [key,item] of capabilities)if(!item.download)capabilities.delete(key);
    // Finished jobs and their export capabilities still refer to their original files.
    audioSources.clear();
    projectPath=file;projectRoot=path.dirname(file);documentId=ID();current=next;storedHash=hash;analysisJob=undefined;
    drafts=journal(authorizedRoot,file);owned=null;lastDraftRevision=-1;lastSavedRevision=-1;
  }
  function canSwitch() {
    requireThat(!creating&&!newDraft&&!regularRequests&&!previewBusy&&!saveBusy&&!busyImports&&
      ![...jobs.values()].some(j=>j.state==='running'),'Wait for current project operations before switching documents',409);
  }
  async function switchProject(b,reopen=false){
    // A new editor page has no document id yet. It can reopen only the
    // host-selected current file, never name a path or arbitrary project.
    if(!reopen || b.documentId!==undefined)docRequest(b);
    if(reopen)requireThat(![...jobs.values()].some(j=>j.state==='running'),'Finish or cancel the running export before reopening',409);
    canSwitch();creating=true;
    try{
      const file=reopen ? projectPath : await projects.resolve(b.projectId);
      const {next,hash}=await inspectStable(file);
      if(analysisJob?.state==='running')await fs.writeFile(analysisJob.marker,'switch project',{flag:'a',mode:0o600});
      await Promise.allSettled([...audioTasks]);
      await activate(file,next,hash);return makeHandle(current);
    }finally{creating=false;}
  }
  async function withWrite(fn){
    requireThat(!saveBusy,'Another save or recovery operation is in progress; retry',409);
    saveBusy=true;try{return await fn();}finally{saveBusy=false;}
  }
  function requireOwned(rec){
    requireThat(!rec||(!rec.corrupt&&rec.integrity===owned),'An existing recovery needs review. Recover or discard it first.',409);
  }
  async function drift(baseHash){
    try{return baseHash!==digest(await readDocument(projectPath));}
    catch(e){if(e.code==='ENOENT'||e.status===409||e.status===413)return true;throw e;}
  }
  async function recoveryStatus(b){
    docRequest(b);const rec=await drafts.read();
    if(!rec)return {state:'none'};
    if(rec.corrupt)return {state:'corrupt'};
    return {state:await drift(rec.baseHash)?'conflict':'available',revision:rec.revision,updatedAt:rec.updatedAt,title:rec.project.title};
  }
  async function saveRecovery(b){return withWrite(async()=>{
    let temp;try{
      temp=await snapshot(b);const rec=await drafts.read();requireOwned(rec);
      requireThat(b.revision>=lastDraftRevision&&b.revision>=lastSavedRevision,'Out-of-date recovery revision',409);
      const nextHash=digest(JSON.stringify(b.project));
      if(b.revision===lastDraftRevision&&rec){
        requireThat(digest(JSON.stringify(rec.project))===nextHash,'Conflicting recovery revision',409);
        return {revision:b.revision};
      }
      if(b.revision===lastSavedRevision){
        requireThat(nextHash===storedHash,'Conflicting saved revision',409);
        return {revision:b.revision};
      }
      await inspect(temp);
      owned=await drafts.write(b.project,b.revision,storedHash);lastDraftRevision=b.revision;
      return {revision:b.revision};
    }finally{await cleanup(temp);}
  });}
  async function recover(b){return withWrite(async()=>{
    docRequest(b);const rec=await drafts.read();
    requireThat(rec,'No recovery snapshot',404);requireThat(!rec.corrupt,'Recovery snapshot is damaged',422);
    requireThat(rec.baseHash===storedHash&&!await drift(rec.baseHash),'Saved project changed; recovery cannot replace the newer file',409);
    let temp;try{
      temp=await sibling(JSON.stringify(rec.project));const inspected=await inspect(temp);
      ai.reset();current=inspected;owned=rec.integrity;lastDraftRevision=-1;lastSavedRevision=-1;
      return {...makeHandle(inspected),revision:rec.revision};
    }finally{await cleanup(temp);}
  });}
  // New project creation is a separate, authenticated transaction. The original
  // host-selected directory is the only publication scope. File names are derived
  // from roles, not request paths, and a completed folder becomes the new document.
  async function discardDraft(d){
    if(!d)return;
    if(d.timer)clearTimeout(d.timer);
    if(d.stage)await fs.rm(d.stage,{recursive:true,force:true});
    if(newDraft===d)newDraft=undefined;
  }
  function draftFor(id){
    requireThat(newDraft&&id===newDraft.id,'Unknown new-project transaction',404);
    return newDraft;
  }
  function touchDraft(d){
    if(d.timer)clearTimeout(d.timer);
    d.timer=setTimeout(()=>{
      if(d.pending.size||creating)touchDraft(d);
      else{creating=true;void discardDraft(d).catch(()=>{}).finally(()=>{creating=false;});}
    },15*60*1000);
    d.timer.unref();
  }
  function roleFiles(files){
    requireThat(files&&typeof files==='object'&&!Array.isArray(files),'Select local source files');
    const roles=Object.keys(files);
    requireThat(roles.every(r=>Object.hasOwn(uploadExtensions,r)),'Unknown media role');
    const still=roles.includes('image')&&roles.includes('audio')&&!roles.includes('video');
    const video=roles.includes('video')&&!roles.includes('image')&&!roles.includes('audio');
    requireThat(still||video,'Select image and audio, or a single video with audio');
    const entries=new Map();
    for(const role of roles){
      const f=files[role],limit=role==='lrc'?LRC_LIMIT:MEDIA_LIMIT;
      requireThat(f&&typeof f.name==='string'&&f.name.length<=255&&!/[\\/\x00-\x1f]/.test(f.name),'Select a valid local filename');
      requireThat(finiteIndex(f.size)&&f.size>0,'Select a nonempty local file');
      requireThat(f.size<=limit,`File too large: ${role} limit is ${limit/(1024*1024)} MiB`,413);
      const ext=path.extname(f.name).toLowerCase();
      requireThat(uploadExtensions[role].includes(ext),'Unsupported '+role+' file extension',415);
      entries.set(role,{size:f.size,relative:'media/'+role+ext});
    }
    return entries;
  }
  async function trackedCreation(p){creationOps.add(p);try{return await p;}finally{creationOps.delete(p);}}
  async function beginNew(b){
    docRequest(b);requireThat(!newDraft&&!creating&&!regularRequests&&!previewBusy&&!saveBusy&&!busyImports&&! [...jobs.values()].some(j=>j.state==='running'),'Wait for current project operations before creating a new project',409);
    requireThat(typeof b.title==='string'&&b.title.trim().length>=1&&b.title.length<=160&&!/[\x00-\x1f]/.test(b.title),'Enter a nonempty project title (up to 160 characters)');
    const c=b.canvas;
    requireThat(c&&[c.width,c.height].every(n=>finiteIndex(n)&&n>=2&&n<=4096&&n%2===0)&&c.fps===30&&c.width*c.height<=16_777_216,'Use an even canvas up to 4096 × 4096 at 30 fps');
    const files=roleFiles(b.files),d={id:ID(),title:b.title.trim(),canvas:c,files,pending:new Set(),received:new Set(),stage:null};
    // Reserve synchronously before awaits; old document operations stop until
    // transaction completion/cancel. Cancel outstanding analysis, not exports.
    newDraft=d;creating=true;
    try{
      requireThat(!closing,'Studio stopping',503);
      if(analysisJob?.state==='running')await fs.writeFile(analysisJob.marker,'new project requested',{flag:'a',mode:0o600});
      await Promise.allSettled([...audioTasks]);
      requireThat(await fs.realpath(authorizedRoot)===authorizedRoot,'Project parent changed on disk',409);
      d.stage=await fs.mkdtemp(path.join(authorizedRoot,'.versemotion-new-'));
      await fs.mkdir(path.join(d.stage,'media'),{mode:0o700});
      touchDraft(d);return {draftId:d.id};
    }catch(e){await discardDraft(d);throw e;}
    finally{creating=false;}
  }
  async function uploadNew(req,draftId,role){
    const d=draftFor(draftId),f=d.files.get(role);
    requireThat(!creating&&d.stage&&f&&!d.pending.has(role)&&!d.received.has(role),'Upload role unavailable or already received',409);
    requireThat(req.headers['content-type']==='application/octet-stream','Expected raw file bytes',415);
    if(req.headers['content-length']!==undefined)requireThat(Number(req.headers['content-length'])===f.size,'Upload size differs from declared file size',400);
    d.pending.add(role);touchDraft(d);
    const dest=path.join(d.stage,f.relative);let handle,size=0,success=false;
    try{
      handle=await fs.open(dest,'wx',0o600);
      for await(const chunk of req){
        size+=chunk.length;
        requireThat(size<=f.size,'Upload exceeds declared file size',413);
        await handle.writeFile(chunk);
      }
      requireThat(size===f.size,'Incomplete upload',400);
      await handle.sync();await handle.close();handle=null;
      success=true;d.received.add(role);return {received:role,bytes:size};
    }finally{
      if(handle)await handle.close();
      if(!success)await fs.unlink(dest).catch(()=>{});
      d.pending.delete(role);touchDraft(d);
    }
  }
  async function commitNew(b){
    const d=draftFor(b.draftId);
    requireThat(!creating&&!d.pending.size&&d.received.size===d.files.size,'Upload all selected source files before creating the project',409);
    creating=true;const marker=newMarker();let published;
    try{
      const out=path.join(d.stage,'project.versemotion.json'),c=d.canvas;
      const sourceArgs=d.files.has('video')
        ?['--video',d.files.get('video').relative]
        :['--image',d.files.get('image').relative,'--audio',d.files.get('audio').relative];
      const args=['new','--output',out,'--title',d.title,...sourceArgs,...(d.files.has('lrc')?['--lrc',d.files.get('lrc').relative]:[]),
        '--width',String(c.width),'--height',String(c.height),'--fps',String(c.fps),'--cancel-file',marker];
      const r=await call(args,{marker});
      requireThat(r.stage==='complete'&&r.document&&Array.isArray(r.diagnostics)&&r.diagnostics.every(x=>typeof x==='string'),'Worker did not create a valid project',502);
      const verified=await inspect(out);
      requireThat(Object.keys(verified.missing).length===0,'New project has missing assets',422);
      const dest=path.join(authorizedRoot,'VerseMotion-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+ID().slice(0,20));
      // Random, checked destination under the startup-authorized directory;
      // directory rename publishes the complete staged media/document together.
      try{await fs.lstat(dest);throw new Failure(409,'New project folder already exists');}catch(e){if(e.code!=='ENOENT')throw e;}
      await fs.rename(d.stage,dest);d.stage=null;published=dest;
      const nextPath=path.join(dest,'project.versemotion.json');
      const {next,hash}=await inspectStable(nextPath);
      requireThat(Object.keys(next.missing).length===0,'Published project is incomplete',422);
      // No old-document worker can still be running. Rotate authority only after
      // successful validation; previous document/media/exports are never removed.
      await activate(nextPath,next,hash);
      published=undefined;
      return {...makeHandle(current),diagnostics:r.diagnostics};
    }catch(e){if(published)await fs.rm(published,{recursive:true,force:true});throw e;}
    finally{await fs.unlink(marker).catch(()=>{});await discardDraft(d);creating=false;}
  }
  async function cancelNew(b){
    const d=draftFor(b.draftId);requireThat(!creating&&!d.pending.size,'Wait for the current file upload/project creation',409);
    creating=true;try{await discardDraft(d);return {};}finally{creating=false;}
  }
  const handlers={
    artCapabilities:art.capabilities,artPrepare:art.prepare,artConfirm:art.confirm,artAccept:art.accept,artCancel:art.cancel,artDiscard:art.discard,
    aiCapabilities:ai.capabilities,aiPrepare:ai.prepare,aiConfirm:ai.confirm,aiCancel:ai.cancel,
    async open(){
      // Normal refresh preserves the handle; a changed base must invalidate stale writers.
      const {next,hash}=await inspectStable(projectPath);
      if(hash!==storedHash){
        requireThat(regularRequests===1&&!saveBusy&&!previewBusy&&!busyImports&&!audioTasks.size&&
          ![...jobs.values()].some(j=>j.state==='running'),'Another project operation is in progress; retry Open',409);
        creating=true;try{await activate(projectPath,next,hash);}finally{creating=false;}
      }else current=next;
      return makeHandle(current);
    },
    async listProjects(){return {projects:await projects.list(projectPath)};},
    recoveryStatus,saveRecovery,recover,
    async discardRecovery(b){return withWrite(async()=>{
      docRequest(b);
      if(Object.hasOwn(b,'ownedRevision')){
        const rec=await drafts.read();
        requireThat(finiteIndex(b.ownedRevision)&&rec&&!rec.corrupt&&rec.integrity===owned&&
          rec.revision===b.ownedRevision,'Recovery changed; nothing was discarded',409);
      }
      await drafts.discard();owned=null;lastDraftRevision=-1;return {};
    });},
    async frame(b){
      requireThat(finiteIndex(b.frame)&&finiteIndex(b.requestId),'Invalid frame request');
      requireThat(!previewBusy,'Preview already rendering; retry latest request',409);
      previewBusy=true;let snap;const marker=newMarker(),out=path.join(scratch,ID()+'.png');
      try{
        snap=await snapshot(b);
        const result=await renderPreview(b,snap,out,marker);
        requireThat(!closing && b.documentId===documentId,'Stale preview',409);
        // Retain only a current and previous resource to bound disk use and allow image decoding.
        await discardPreview(latestPreview?.previous);
        const key=cap(out,scratch,{type:'image/png'});latestPreview={key,previous:latestPreview?.key};
        return {requestId:b.requestId,revision:b.revision,frame:b.frame,imageUrl:'/resource/'+key,...result};
      }catch(e){await fs.unlink(out).catch(()=>{});throw e;}
      finally{previewBusy=false;await cleanup(snap);await fs.unlink(marker).catch(()=>{});}
    },
    async save(b){
      requireThat(!saveBusy,'Save already in progress',409);saveBusy=true;let snap;
      try{
        snap=await snapshot(b);const validated=await inspect(snap);
        const rec=await drafts.read();requireOwned(rec);
        requireThat(b.revision>=lastDraftRevision&&b.revision>=lastSavedRevision,'Out-of-date save revision',409);
        if(b.revision===lastSavedRevision)
          requireThat(digest(JSON.stringify(b.project))===storedHash,'Conflicting saved revision',409);
        if(rec&&b.revision===lastDraftRevision)
          requireThat(digest(JSON.stringify(rec.project))===digest(JSON.stringify(b.project)),'Conflicting recovery revision',409);
        // Keep the original original on validation failure and refuse external changes.
        await ensureSavedUnchanged();
        const handle=await fs.open(snap,'r+');try{await handle.sync();}finally{await handle.close();}
        await fs.rename(snap,projectPath);siblings.delete(snap);
        storedHash=digest(await readDocument(projectPath));current=validated;lastSavedRevision=b.revision;
        // If journal cleanup fails *after* publishing, report that Save succeeded.
        // A leftover draft cannot overwrite the new base (base hash mismatch).
        let warning;
        if(rec){try{await drafts.discard();}catch{warning='Saved project; its recovery could not be cleared.';}}
        owned=null;lastDraftRevision=-1;
        return {revision:b.revision,...(warning?{warning}:{})};
      }finally{saveBusy=false;await cleanup(snap);}
    },
    async relink(b){
      requireThat(typeof b.assetId==='string'&&typeof b.relativePath==='string'&&b.relativePath.length<=4096,'Specify an existing local relative file path');
      return edit(b,'relink',['--asset',b.assetId,'--path',b.relativePath],true);
    },
    async importLrc(b){
      requireThat(typeof b.layerId==='string'&&typeof b.text==='string','Invalid LRC import request');
      return edit(b,'import-lrc',null,false);
    },
    async export(b){
      docRequest(b);requireThat(finiteIndex(b.startFrame)&&finiteIndex(b.endFrame)&&b.endFrame>b.startFrame,'Invalid frame range');
      requireThat(![...jobs.values()].some(j=>j.state==='running'),'Only one export may run at once',409);
      requireThat(jobs.size<1000,'Session export limit reached; restart after jobs complete',409);
      const jobId=ID(),name=exportName(),out=path.join(outputDir,name),marker=newMarker();
      const j={state:'running',progress:0,detail:'Validating snapshot',name,marker};jobs.set(jobId,j);
      // Own the asynchronous process and all cleanup, even when requester disconnects.
      j.task=(async()=>{let snap;try{
        snap=await snapshot(b);
        const r=await call(['export','--project',snap,'--start-frame',String(b.startFrame),'--end-frame',String(b.endFrame),'--output',out,...flags(marker)],{
          marker,timeout:24*60*60*1000,progress:p=>{if(p.stage){j.detail=p.stage;if(p.totalFrames>0&&Number.isFinite(p.completedFrames))j.progress=Math.min(.99,Math.max(j.progress,p.completedFrames/p.totalFrames));}}
        });
        requireThat(r.stage==='complete'&&await regularFile(out)===out,'Export not published',502);
        j.state='done';j.progress=1;j.detail='Saved '+name+' in export directory';j.url='/resource/'+cap(out,outputDir,{download:true,type:'video/mp4'});
      }catch(e){j.state=e.cancelled?'cancelled':'failed';j.detail=e.message;}
      finally{await cleanup(snap);await fs.unlink(marker).catch(()=>{});}})().catch(e=>{j.state='failed';j.detail=e.message;});
      return {jobId};
    },
    async exportStatus(b){const j=jobs.get(b.jobId);requireThat(j,'Unknown export',404);return {state:j.state,progress:j.progress,detail:j.detail,downloadUrl:j.url};},
    async cancelExport(b){const j=jobs.get(b.jobId);requireThat(j,'Unknown export',404);if(j.state==='running'){await fs.writeFile(j.marker,'cancel requested',{flag:'a',mode:0o600});j.detail='Cancellation requested';}return {};},
    async audio(b){
      docRequest(b);requireThat(typeof b.assetId==='string'&&b.assetId===current.document.audioAssetId,'Only selected project audio can stream',404);
      const source=b.assetPath===undefined ? null : audioSources.get(b.assetPath);
      if(b.assetPath!==undefined)requireThat(source?.asset.id===b.assetId,'Unknown audio source',404);
      const selected=source ? source.file : current.available[b.assetId];
      requireThat(typeof selected==='string','Audio needs relink',404);
      const project=source ? {...current.document,assets:current.document.assets.map(
        a=>a.id===b.assetId ? source.asset : a)} : current.document;
      const request=++audioRequest;
      const real=await regularFile(selected);
      requireThat(within(projectRoot,real),'Audio escapes project root',403);
      requireThat(request===audioRequest,'Audio request superseded',409);
      // Browser can refresh one audio capability; never arbitrary URL/path.
      for(const [k,v] of capabilities)if(v.isAudio)capabilities.delete(k);
      const type=mime[path.extname(real).toLowerCase()];
      requireThat(type&&(type.startsWith('audio/')||type.startsWith('video/')),'Audio format cannot stream in this browser',415);
      const url='/resource/'+cap(real,projectRoot,{isAudio:true,type});
      // Give playback its own capability; a slow/failed analysis must not make
      // the media unavailable. The worker validates and caches actual peaks.
      if(analysisJob?.state==='running'){
        await fs.writeFile(analysisJob.marker,'superseded',{flag:'a',mode:0o600});
        requireThat(request===audioRequest,'Audio request superseded',409);
      }
      const j={id:ID(),marker:newMarker(),state:'running'};analysisJob=j;
      const task=(async()=>{let input;try{
        input=await sibling(JSON.stringify(project));
        const result=await call(['analyze','--project',input,'--cache-dir',cache,'--cancel-file',j.marker],{marker:j.marker,timeout:120_000});
        requireThat(result.stage==='complete'&&Array.isArray(result.peaks)&&result.peaks.length>0&&result.peaks.length<=512&&result.peaks.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1),'Invalid waveform analysis result',502);
        j.peaks=result.peaks;j.state='done';
      }catch(e){j.state='failed';j.detail=e.message;}
      finally{await cleanup(input);await fs.unlink(j.marker).catch(()=>{});}})().catch(e=>{j.state='failed';j.detail=e.message;});
      audioTasks.add(task);void task.finally(()=>audioTasks.delete(task));
      // Small/cached tracks usually finish in this window. Long tracks continue
      // asynchronously, with a pollable receipt and immediately usable audio.
      await Promise.race([task,new Promise(resolve=>setTimeout(resolve,500))]);
      return j.state==='done'?{url,peaks:j.peaks}:{url,peaksJobId:j.id};
    },
    async audioPeaks(b){
      docRequest(b);const j=analysisJob;
      requireThat(j&&j.id===b.jobId,'Waveform analysis unavailable or superseded',404);
      return {state:j.state,peaks:j.peaks,detail:j.detail};
    },
  };
  async function edit(b,verb,extra,handle) {
    requireThat(busyImports<2,'Another edit is in progress',409);busyImports++;
    let input,out,lrc;
    try {
      input=await snapshot(b);out=await sibling(null,'versemotion.json',true);
      if(verb==='import-lrc'){lrc=await sibling(b.text,'lrc');extra=['--layer',b.layerId,'--lrc',lrc];}
      const r=await call([verb,'--project',input,...extra,'--output',out]);
      requireThat(r.stage==='complete'&&r.document,'Worker did not return edited project',502);
      if(handle){const info=await inspect(out);current=info;return makeHandle(info);}
      const diagnostics=r.diagnostics??[];
      requireThat(Array.isArray(diagnostics)&&diagnostics.every(d=>typeof d==='string'),'Invalid import diagnostics',502);
      return {project:r.document,diagnostics};
    }finally{busyImports--;await cleanup(input);await cleanup(out);await cleanup(lrc);}
  }

  const server=http.createServer(async(req,res)=>{
    try {
      requireThat(compare(req.headers.host,host),'Unexpected Host',403);
      requireThat(!req.headers.origin||req.headers.origin===origin,'Cross-origin requests forbidden',403);
      requireThat(req.headers['sec-fetch-site']!=='cross-site','Cross-site requests forbidden',403);
      requireThat(!closing,'Studio stopping',503);
      const u=new URL(req.url,origin);requireThat(u.origin===origin,'Unexpected request URL',403);
      if(u.pathname.startsWith('/api/')){
        requireThat(req.method==='POST','Use POST',405);
        requireThat(req.headers.origin===origin,'Same-origin request required',403);
        requireThat(compare(req.headers.authorization,'Bearer '+token),'Missing or invalid session',401);
        const method=u.pathname.slice(5);
        const upload=/^newUpload\/([0-9a-f]{48})\/(image|audio|video|lrc)$/.exec(method);
        if(upload){json(res,200,await trackedCreation(uploadNew(req,upload[1],upload[2])));return;}
        const creationMethod={newBegin:beginNew,newCommit:commitNew,newCancel:cancelNew,openProject:switchProject,reopen:b=>switchProject(b,true)};
        if(Object.hasOwn(creationMethod,method)){
          const data=await body(req);json(res,200,await trackedCreation(creationMethod[method](data)));return;
        }
        requireThat(Object.hasOwn(handlers,method),'Unknown method',404);
        requireThat(!newDraft&&!creating,'Finish or cancel the new project first',409);
        regularRequests++;
        try{
          const data=await body(req);
          // Disconnecting the approved request's HTTP connection cancels its
          // provider attempt. Already-submitted requests may still be billed.
          const disconnect=()=>{if(res.writableEnded)return;if(method==='aiConfirm')ai.cancel(data);if(method==='artConfirm')art.cancel({reviewId:data.reviewId});};
          res.once('close',disconnect);
          try{json(res,200,await handlers[method](data));}finally{res.off('close',disconnect);}
        }
        finally{regularRequests--;}
        return;
      }
      requireThat(['GET','HEAD'].includes(req.method),'Use GET',405);
      if(u.pathname==='/'){res.writeHead(200,{...headers,'Content-Type':'text/html; charset=UTF-8'}).end(req.method==='HEAD'?'':page);return;}
      if(u.pathname==='/bridge.js'){res.writeHead(200,{...headers,'Content-Type':'text/javascript; charset=UTF-8'}).end(req.method==='HEAD'?'':script);return;}
      if(u.pathname.startsWith('/resource/')){
        const k=u.pathname.slice(10),capability=capabilities.get(k);
        requireThat(capability,'Resource unavailable',404);await fileResponse(req,res,capability.file,capability.root,capability);return;
      }
      // Only build outputs, not arbitrary project files or source code.
      requireThat(u.pathname.startsWith('/assets/'),'Not found',404);
      const file=path.join(editorDir,decodeURIComponent(u.pathname));await fileResponse(req,res,file,editorDir);
    }catch(e){json(res,e.status||((e.code==='ENOENT')?404:500),e.status?{error:e.message}:{error:'Local operation failed'});}
  });
  server.requestTimeout=120_000;server.headersTimeout=15_000;server.maxConnections=32;
  try{
    await reload();
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(options.port??0,'127.0.0.1',resolve);});
    host='127.0.0.1:'+server.address().port;origin='http://'+host;
  }catch(e){await fs.rm(scratch,{recursive:true,force:true});throw e;}
  return {origin,token,url:origin+'/#session='+token,async close(){
    if(closing)return;closing=true;ai.close();await art.close();
    const closed=new Promise(resolve=>server.close(resolve));server.closeIdleConnections();
    await resetPreview();
    await Promise.allSettled([...active].map(p=>p.cancel()));
    await Promise.allSettled([...active].map(p=>p.promise));
    await Promise.allSettled([...jobs.values()].map(j=>j.task));
    await Promise.allSettled([...audioTasks]);
    server.closeAllConnections();await closed;
    await Promise.allSettled([...creationOps]);
    await discardDraft(newDraft);
    await Promise.allSettled([...siblings].map(cleanup));await fs.rm(scratch,{recursive:true,force:true});
  }};
}
export function parseArgs(args){
  const names={'--project':'project','--worker':'worker','--editor-dir':'editorDir','--output-dir':'outputDir','--port':'port','--font':'font','--model':'model','--image-model':'imageModel'};
  const o={};let enableOpenAI=false;
  for(let i=0;i<args.length;){
    const flag=args[i++];
    if(flag==='--enable-openai'){requireThat(!enableOpenAI,'Duplicate provider flag');enableOpenAI=true;continue;}
    const k=names[flag];requireThat(k&&!Object.hasOwn(o,k)&&args[i]&&!args[i].startsWith('--'),'Invalid or duplicate option');o[k]=args[i++];
  }
  requireThat(o.project&&o.worker&&o.outputDir,'Required: --project FILE --worker FILE --output-dir DIR [--editor-dir DIR] [--port 0] [--font FILE]');
  if(o.port!==undefined){o.port=Number(o.port);requireThat(finiteIndex(o.port)&&o.port<=65535,'Invalid port');}
  requireThat(enableOpenAI?!!(o.model||o.imageModel):!o.model&&!o.imageModel,'Optional OpenAI provider requires --enable-openai and at least one explicit --model or --image-model.');
  // Read only on explicit opt-in. Protect native subprocesses (worker, FFmpeg,
  // preview session) by removing the credential from the inherited environment.
  if(enableOpenAI&&o.imageModel)o.openAIArtwork={enabled:true,model:o.imageModel,apiKey:process.env.OPENAI_API_KEY};
  if(enableOpenAI&&o.model)o.openAI={enabled:true,model:o.model,apiKey:process.env.OPENAI_API_KEY};
  delete process.env.OPENAI_API_KEY;
  return o;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const bridge=await startBridge(parseArgs(process.argv.slice(2)));console.log(JSON.stringify({url:bridge.url}));
    let stopping=false;const stop=async()=>{if(stopping)return;stopping=true;try{await bridge.close();}catch(e){console.error(e.message);process.exitCode=1;}};
    process.once('SIGINT',stop);process.once('SIGTERM',stop);
  }catch(e){console.error(e.message);process.exitCode=1;}
}
