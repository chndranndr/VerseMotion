// Actual loopback HTTP, worker binary, and (by default) built browser UI. Node 24 stdlib.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import {setTimeout as sleep} from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const opts={};
for(let i=2;i<process.argv.length;i++){
 const key=process.argv[i];
 if(key==='--api-only')opts.apiOnly=true;
 else if(key==='--new-project')opts.newProject=true;
 else if(key.startsWith('--')&&process.argv[i+1])opts[key.slice(2)]=path.resolve(process.argv[++i]);
 else throw Error('Unrecognized option: '+key);
}
for(const k of ['worker','bridge','editor-dir'])assert.ok(opts[k],'Required --'+k+' PATH');
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'VerseMotion M2 日本語 '));
const projectRoot=path.join(tmp,'project');await fs.mkdir(projectRoot);
const media=path.join(projectRoot,'media');await fs.mkdir(media);
const output=path.join(tmp,'exports');await fs.mkdir(output);
const projectPath=path.join(projectRoot,'First cut.versemotion.json');
const marker=Buffer.from('synthetic sentinel, not an allowed media file');
const sentinel=path.join(tmp,'outside.txt');
await fs.writeFile(sentinel,marker);
const failures=[];
async function visibleProjectFiles(dir){
 const found=[];
 for(const ent of await fs.readdir(dir,{withFileTypes:true})){
  if(ent.name.startsWith('.'))continue;
  const f=path.join(dir,ent.name);
  if(ent.isDirectory())found.push(...await visibleProjectFiles(f));
  else if(ent.name.endsWith('.versemotion.json'))found.push(f);
 }
 return found.sort();
}
const sha=b=>createHash('sha256').update(b).digest('hex');
function cmd(program,args){
 const r=spawnSync(program,args,{encoding:null,maxBuffer:64<<20,timeout:60_000});
 assert.equal(r.status,0,program+' '+String(r.stderr));return r.stdout;
}
function probe(p){
 const {streams}=JSON.parse(cmd('ffprobe',['-v','error','-count_frames','-show_streams','-of','json',p]));
 return [streams.find(s=>s.codec_type==='video'),streams.find(s=>s.codec_type==='audio')];
}
function verifyMp4(p,n,dim=[640,360]){
 const [v,a]=probe(p);
 assert.deepEqual([v.codec_name,v.width,v.height,v.pix_fmt,v.avg_frame_rate,Number(v.nb_read_frames)],['h264',...dim,'yuv420p','30/1',n]);
 assert.equal(a.codec_name,'aac');
 assert.ok(Math.abs(Number(a.duration)-n/30)<1/30);
 assert.equal(Number(a.start_time),0);assert.equal(Number(v.start_time),0);
 return {width:v.width,height:v.height,frames:n,audioSeconds:Number(a.duration)};
}
const doc=JSON.parse(await fs.readFile(path.join(root,'docs/examples/first-cut.versemotion.json')));
doc.canvas={width:640,height:360,fps:30};
const captions=p=>p.scenes[0].layers.find(l=>l.id==='captions');
Object.assign(captions(doc),{x:320,y:180,fontSize:40});
const modified=structuredClone(doc);captions(modified).cues[1].startUs=1700000;
cmd('ffmpeg',['-nostdin','-v','error','-filter_threads','1','-f','lavfi','-i','color=navy:size=160x90','-frames:v','1','-threads','1',path.join(media,'cover.png')]);
// A single non-musical bipolar click in otherwise silent PCM verifies measured
// timeline peaks (not a synthetic flat placeholder); M1 separately measures A/V sync.
const sampleCount=3*48000;
const wav=Buffer.alloc(44+2*sampleCount);
wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
wav.writeUInt32LE(48000,24);wav.writeUInt32LE(96000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
wav.write('data',36);wav.writeUInt32LE(sampleCount*2,40);wav.writeInt16LE(30000,44+36000*2);wav.writeInt16LE(-30000,46+36000*2);
await fs.writeFile(path.join(media,'track.wav'),wav);
await fs.writeFile(projectPath,JSON.stringify(doc,null,2));
const selected=path.join(tmp,'user selected originals');
let originalFiles={},newInputs={};
if(opts.newProject){
 await fs.mkdir(selected);
 await fs.copyFile(path.join(media,'cover.png'),path.join(selected,'blue image.png'));
 await fs.copyFile(path.join(media,'track.wav'),path.join(selected,'timing.wav'));
 await fs.writeFile(path.join(selected,'captions.lrc'),'[00:00.00]Fresh first\n[00:01.50]Fresh second\n');
 newInputs={image:path.join(selected,'blue image.png'),audio:path.join(selected,'timing.wav'),lrc:path.join(selected,'captions.lrc'),
            video:path.join(selected,'movie.mp4'),silent:path.join(selected,'no audio.mp4')};
 cmd('ffmpeg',['-nostdin','-v','error','-filter_threads','1','-f','lavfi','-i','color=darkgreen:s=160x90:r=30:d=3',
               '-i',newInputs.audio,'-map','0:v','-map','1:a','-c:v','libx264','-threads','1','-c:a','aac','-t','3',newInputs.video]);
 cmd('ffmpeg',['-nostdin','-v','error','-i',newInputs.video,'-map','0:v:0','-c','copy','-an',newInputs.silent]);
 for(const f of Object.values(newInputs))originalFiles[f]=sha(await fs.readFile(f));
}
const bridge=spawn(process.execPath,[opts.bridge,'--project',projectPath,'--worker',opts.worker,'--editor-dir',opts['editor-dir'],'--output-dir',output],{stdio:['ignore','pipe','pipe']});
let bridgeLog='';bridge.stderr.on('data',d=>bridgeLog+=d.toString().slice(-4096));
const onExit=child=>Promise.race([new Promise(r=>child.once('exit',r)),sleep(5000)]);
async function eventually(fn,label,timeout=15_000,interval=70){
 const end=Date.now()+timeout;
 let last;
 do {last=await fn();if(last)return last;await sleep(interval);}while(Date.now()<end);
 throw Error('Timed out '+label);
}
async function caseOf(label,fn){
 const start=Date.now();
 try{await fn();console.log('PASS',label,Date.now()-start+'ms');}catch(e){failures.push(label);console.error('FAIL',label,e.stack||e);}
}
let url,origin,token;
try{
 const lines=readline.createInterface({input:bridge.stdout});
 const startup=await Promise.race([new Promise((resolve,reject)=>{
   lines.once('line',resolve);bridge.once('error',reject);bridge.once('exit',c=>reject(Error('Bridge exited '+c+' '+bridgeLog)));
 }),sleep(15000).then(()=>{throw Error('Bridge startup timed out')})]);
 url=JSON.parse(startup).url; const u=new URL(url);origin=u.origin;token=new URLSearchParams(u.hash.slice(1)).get('session');
 assert.equal(u.hostname,'127.0.0.1');assert.match(token,/^[0-9a-f]{48}$/);
 async function response(method,data={},headers={}){
  const r=await fetch(origin+'/api/'+method,{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  return {status:r.status,result:await r.json()};
 }
 async function rpc(method,data={},headers={}){
  const {status,result}=await response(method,data,headers);assert.equal(status,200,JSON.stringify(result));return result;
 }
 async function deny(method,data,status,headers={}){
  const r=await response(method,data,headers);
  assert.equal(r.status,status,method+' '+JSON.stringify(r.result));assert.ok(r.result.error);
 }
 async function resource(uri){
  assert.match(uri,/^\/resource\/[0-9a-f]{48}$/);
  const r=await fetch(origin+uri);assert.equal(r.status,200);return Buffer.from(await r.arrayBuffer());
 }
 async function statusUntil(id,fn,label){
  return eventually(async()=>{const result=await rpc('exportStatus',{jobId:id});return fn(result)?result:null;},label,60_000,65);
 }
 let handle=await rpc('open');assert.ok(handle.documentId);assert.equal(handle.project.title,'First cut');assert.deepEqual(handle.missingAssetIds,[]);
 const snapshot=(project=doc,revision=0)=>({documentId:handle.documentId,project,revision});
 let req=0;
 async function render(frame,project=doc,revision=0){
  const requestId=++req;const r=await rpc('frame',{...snapshot(project,revision),requestId,frame});
  assert.deepEqual([r.requestId,r.revision,r.frame],[requestId,revision,frame]);
  const b=await resource(r.imageUrl);assert.equal(b.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.deepEqual([b.readUInt32BE(16),b.readUInt32BE(20)],[project.canvas.width,project.canvas.height]);return b;
 }
 const baseline={};
 await caseOf('session, host, origin, allowed resources and paths',async()=>{
  await deny('open',{},401,{Authorization:'Bearer '+'0'.repeat(48)});
  await deny('open',{},401,{Authorization:''});
  await deny('open',{},403,{Origin:'https://example.invalid'});
  await deny('open',{},403,{'Sec-Fetch-Site':'cross-site'});
  const wrongHost=await new Promise((resolve,reject)=>{const r=http.request(origin+'/api/open',{method:'POST',headers:{Host:'localhost.invalid',Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json'}},res=>{res.resume();resolve(res.statusCode)});r.on('error',reject);r.end('{}')});assert.equal(wrongHost,403);
  await deny('frame',{documentId:'other',project:doc,revision:0,frame:0,requestId:1},404);
  const bad=structuredClone(doc);bad.assets[0].path=sentinel;
  const r=await response('frame',{...snapshot(bad),requestId:1,frame:0});
  assert.equal(r.status,422);assert.ok(r.result.error);
  assert.equal((await fetch(origin+'/resource/'+'0'.repeat(48))).status,404);
  assert.equal((await fetch(origin+'/assets/..%2f..%2foutside.txt')).status,404);
  const rel=await response('relink',{...snapshot(),assetId:'cover',relativePath:'../outside.txt'});assert.equal(rel.status,422);
  assert.deepEqual(await fs.readFile(sentinel),marker);
  const a=await rpc('audio',{documentId:handle.documentId,assetId:'track'});
  const range=await fetch(origin+a.url,{headers:{Range:'bytes=0-43'}});
  assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,44);assert.match(range.headers.get('Content-Range'),/^bytes 0-43\//);
  await deny('audio',{documentId:handle.documentId,assetId:'cover'},404);
  let peaks=a.peaks;
  if(!peaks){
   assert.ok(a.peaksJobId,'Expected native waveform peak data or a real background analysis job');
   const result=await eventually(async()=>{const p=await rpc('audioPeaks',{documentId:handle.documentId,jobId:a.peaksJobId});return p.state==='running'?null:p},'audio peak analysis');
   assert.equal(result.state,'done',result.detail);peaks=result.peaks;
  }
  assert.ok(Array.isArray(peaks)&&peaks.length>0&&peaks.length<=512&&peaks.every(n=>Number.isFinite(n)&&n>=0&&n<=1));
  assert.ok(Math.max(...peaks)>.45&&Math.min(...peaks)<.001,'Expected actual non-silent click among silent samples');
  const largest=peaks.indexOf(Math.max(...peaks));
  assert.ok(Math.abs(largest/peaks.length-.25)<.025,'Peak timestamp should correspond to click at 0.75/3 s: '+largest+'/'+peaks.length);
 });
 await caseOf('real PNG seeks, request/revision identity, edit+200ms and reopen',async()=>{
  for(const n of [89,3,45,44,0,6,50,51])baseline[n]=sha(await render(n));
  assert.notEqual(baseline[44],baseline[45]);assert.notEqual(baseline[0],baseline[6]);assert.notEqual(baseline[0],baseline[3]);assert.notEqual(baseline[3],baseline[6]);
  assert.equal(baseline[45],baseline[50]);assert.equal(baseline[89],baseline[51]);
  assert.equal(sha(await render(3)),baseline[3]);
  assert.equal(sha(await render(45,modified,1)),baseline[0]);assert.equal(sha(await render(50,modified,1)),baseline[0]);
  assert.equal(sha(await render(51,modified,1)),baseline[45]);
  await rpc('save',snapshot(modified,1));
  assert.equal(captions(JSON.parse(await fs.readFile(projectPath))).cues[1].startUs,1700000);
  assert.equal(captions((await rpc('open')).project).cues[1].startUs,1700000);
  await rpc('save',snapshot(doc,2)); // Undo equivalent at bridge snapshot boundary; actual editor undo later.
  assert.equal(captions((await rpc('open')).project).cues[1].startUs,1500000);
  assert.equal(sha(await render(45)),baseline[45]);
 });
 await caseOf('concurrent disk edit refuses overwrite and invalid snapshot preserves original',async()=>{
  const external=structuredClone(doc);external.title='external edit';
  await fs.writeFile(projectPath,JSON.stringify(external));const original=sha(await fs.readFile(projectPath));
  const result=await response('save',snapshot(modified,3));assert.equal(result.status,409);
  assert.equal(sha(await fs.readFile(projectPath)),original);
  const stale=snapshot(modified,3);
  handle=await rpc('open');assert.notEqual(handle.documentId,stale.documentId,'A changed saved base must rotate document authority');
  await deny('save',stale,404);
  await deny('frame',{...stale,requestId:++req,frame:0},404);
  assert.equal(sha(await fs.readFile(projectPath)),original);
  const invalid=structuredClone(doc);invalid.schemaVersion=99;
  assert.equal((await response('save',snapshot(invalid,4))).status,422);assert.equal(sha(await fs.readFile(projectPath)),original);
  await rpc('save',snapshot(doc,5));await rpc('open');
 });
 await caseOf('missing asset relink and lyric import via real worker, save and restore',async()=>{
  const source=path.join(media,'cover.png'),moved=path.join(media,'replacement.png');
  await fs.rename(source,moved);
  try {
   const missing=await rpc('open');
   assert.deepEqual(missing.missingAssetIds,['cover']);
   const linked=await rpc('relink',{...snapshot(),assetId:'cover',relativePath:'media/replacement.png'});
   assert.equal(linked.project.assets[0].path,'media/replacement.png');
   assert.deepEqual(linked.missingAssetIds,[]);
   await rpc('save',snapshot(linked.project,6));
   assert.deepEqual((await rpc('open')).missingAssetIds,[]);
   const importResult=await rpc('importLrc',{...snapshot(linked.project,7),layerId:'captions',text:'[00:00.00]First\n[00:01.50]Second\nNontimed row\n'});
   assert.ok(importResult.diagnostics?.length,'Expected visible diagnostic for ignored malformed line');
   assert.deepEqual(captions(importResult.project).cues.map(c=>[c.text,c.startUs,c.endUs]),[['First',0,1500000],['Second',1500000,3000000]]);
   assert.equal(captions((await rpc('open')).project).cues[0].text,'First frame','Import may not change disk before save');
   const rejected=await response('importLrc',{...snapshot(linked.project,8),layerId:'captions',text:'Not a timed lyric at all'});assert.equal(rejected.status,422);
   assert.equal(captions((await rpc('open')).project).cues[0].text,'First frame');
  }finally{
   await fs.rename(moved,source);await rpc('open');await rpc('save',snapshot(doc,8));await rpc('open');
  }
 });
 await caseOf('real selected-range export, download, job cancellation and worker failure',async()=>{
  const job=await rpc('export',{...snapshot(),startFrame:30,endFrame:60});
  const complete=await statusUntil(job.jobId,s=>s.state!=='running','range export');
  assert.equal(complete.state,'done',complete.detail);
  assert.equal(complete.progress,1);assert.ok(complete.downloadUrl);
  const paths=await fs.readdir(output);assert.equal(paths.length,1);
  const p=path.join(output,paths[0]);console.log('  ',verifyMp4(p,30));
  const hash=sha(await fs.readFile(p));assert.equal(sha(await resource(complete.downloadUrl)),hash);
  const bigger=structuredClone(doc);bigger.canvas={width:1920,height:1080,fps:30};Object.assign(captions(bigger),{x:960,y:540,fontSize:92});
  const cancel=await rpc('export',{...snapshot(bigger),startFrame:0,endFrame:90});
  const active=await statusUntil(cancel.jobId,s=>s.progress>0||s.state!=='running','positive in-flight progress');
  assert.equal(active.state,'running','In-flight cancellation race; no claim of cancel without progress');
  assert.equal((await response('export',{...snapshot(),startFrame:0,endFrame:30})).status,409);
  await rpc('cancelExport',{jobId:cancel.jobId});
  const cancelled=await statusUntil(cancel.jobId,s=>s.state!=='running','cancel');
  assert.equal(cancelled.state,'cancelled',cancelled.detail);
  assert.deepEqual(await fs.readdir(output),paths);assert.equal(sha(await fs.readFile(p)),hash);
  const invalid=await rpc('export',{...snapshot(),startFrame:89,endFrame:100});
  const fail=await statusUntil(invalid.jobId,s=>s.state!=='running','invalid range failure');
  assert.equal(fail.state,'failed');assert.ok(fail.detail.length);assert.deepEqual(await fs.readdir(output),paths);
 });
 if(!opts.apiOnly){
  await caseOf('actual editor browser: open, seek, latest, edit, undo, redo, save and reopen, export and play',async()=>{
   const initialOutputs=await fs.readdir(output);
   await browserSession({url,origin,tmp,opts,resource,doc,baseline,output,projectPath,initialOutputs,projectRoot,newInputs,originalFiles});
  });
 }else console.log('NOT RUN browser; explicit --api-only');
 if(opts.newProject)await caseOf('new-project RPC auth, missing media, failed upload and invalid data are not published',async()=>{
   const h=await rpc('open'),before=await visibleProjectFiles(projectRoot);
   const hashes=Object.fromEntries(await Promise.all(before.map(async f=>[f,sha(await fs.readFile(f))])));
   const img=await fs.readFile(newInputs.image);const garbage=Buffer.from('not audio, despite .wav extension');
   const canvas={width:1920,height:1080,fps:30};const files={image:{name:'cover.png',size:img.length},audio:{name:'bad.wav',size:garbage.length}};
   const req={documentId:h.documentId,title:'Invalid input '+Date.now(),canvas,files};
   await deny('newBegin',req,401,{Authorization:'Bearer '+'0'.repeat(48)});
   await deny('newBegin',req,403,{Origin:'https://example.invalid'});
   if(h.documentId!==handle.documentId)await deny('newBegin',{...req,documentId:handle.documentId},404);
   else if(!opts.apiOnly)assert.ok(failures.length,'New project browser must rotate document authority');
   // A browser may disconnect while its final preview request is finishing.
   // Respect the bridge's busy guard and retry only a transient 409. Do not
   // reinterpret a permanently stuck transaction as success.
   async function beginWhenIdle(payload){
    return eventually(async()=>{const r=await response('newBegin',payload);return r.status===409?null:r},'new-project operation becomes idle',8000,100);
   }
   const noAudio=await beginWhenIdle({...req,files:{image:files.image}});
   assert.equal(noAudio.status,400,'Missing audio must fail validation, not merely a busy guard');
   const begin=await beginWhenIdle(req);assert.equal(begin.status,200,JSON.stringify(begin.result));
   const draft=begin.result;assert.ok(draft.draftId);
   async function upload(role,data,auth=true){
    return fetch(origin+'/api/newUpload/'+draft.draftId+'/'+role,{method:'POST',
      headers:{Origin:origin,Authorization:'Bearer '+(auth?token:'0'.repeat(48)),'Content-Type':'application/octet-stream'},body:data});
   }
   try{
    assert.equal((await upload('image',img,false)).status,401);
    const miss=await response('newCommit',{draftId:draft.draftId});assert.ok(miss.status>=400,'Should not commit missing uploads');
    const mismatch=await upload('image',img.subarray(0,img.length-1));assert.ok(mismatch.status>=400,'Must reject short upload');
    // Cancel before starting the separate invalid-content draft.
    await rpc('newCancel',{draftId:draft.draftId});
    const fresh=await rpc('newBegin',req);
    async function complete(role,data){
      return fetch(origin+'/api/newUpload/'+fresh.draftId+'/'+role,{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/octet-stream'},body:data});
    }
    try{
     assert.equal((await complete('image',img)).status,200);
     assert.equal((await complete('audio',garbage)).status,200);
     const bad=await response('newCommit',{draftId:fresh.draftId});assert.ok(bad.status>=400,'Garbage audio must not publish');
    }finally{await response('newCancel',{draftId:fresh.draftId});}
   }finally{await response('newCancel',{draftId:draft.draftId});}
   assert.deepEqual(await visibleProjectFiles(projectRoot),before);
   assert.ok(!(await fs.readdir(projectRoot)).some(f=>f.startsWith('.versemotion-new-')),'Leaked staged upload folder');
   for(const [f,v] of Object.entries(hashes))assert.equal(sha(await fs.readFile(f)),v,'Existing project changed on failed upload');
   for(const [f,v] of Object.entries(originalFiles))assert.equal(sha(await fs.readFile(f)),v,'Original selected source changed');
 });
}finally{
 if(bridge.exitCode===null){bridge.kill('SIGTERM');await onExit(bridge);if(bridge.exitCode===null)bridge.kill('SIGKILL');}
 if(bridgeLog&&failures.length)console.error('Bridge log (last lines)',bridgeLog.slice(-3000));
 await fs.rm(tmp,{recursive:true,force:true});
}
if(failures.length){console.error(failures.length+' failing cases');process.exitCode=1;}
else console.log('All requested checks passed');

async function browserSession({url,origin,tmp,opts,resource,doc,baseline,output,projectPath,initialOutputs,projectRoot,newInputs,originalFiles}){
 const profile=path.join(tmp,'headless-profile');
 const executable=opts.chromium||process.env.CHROMIUM||'/usr/bin/chromium';
 // Container-local throwaway browser, restricted to local bridge + DevTools. No user's tabs/history.
 let chromeLog='';const chrome=spawn(executable,['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-background-networking','--disable-sync','--disable-extensions','--no-first-run','--no-default-browser-check','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'--window-size=1440,990','about:blank'],{stdio:['ignore','ignore','pipe']});
 chrome.stderr.on('data',d=>chromeLog=(chromeLog+d.toString()).slice(-2048));
 let ws;
 try{
  const port=await eventually(async()=>{if(chrome.exitCode!==null)throw Error('Chromium failed to start: '+chromeLog);try{return (await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]}catch{return null}},'headless Chromium DevTools');
  const targets=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const target=targets.find(t=>t.type==='page');assert.ok(target,'Missing Chromium page target');
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true})});
  let sequence=0;const pending=new Map(),network=[];const exceptions=[];
  ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){const call=pending.get(m.id);if(call){pending.delete(m.id);m.error?call.reject(Error(JSON.stringify(m.error))):call.resolve(m.result);}}else{
    if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails.text);
    if(m.method==='Network.requestWillBeSent')network.push(m.params.request.url);
    if(m.method==='Page.javascriptDialogOpening')void cdp('Page.handleJavaScriptDialog',{accept:true});
  }});
  function cdp(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));})}
  async function js(expression){const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
  await cdp('Runtime.enable');await cdp('Page.enable');await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:960,deviceScaleFactor:1,mobile:false});
  // The bridge serves a same-origin-only CSP. We also audit the page requests.
  await cdp('Page.navigate',{url});
  const wait=(expr,label,timeout=15_000)=>eventually(()=>js(expr),label,timeout,60);
  const labelSelector=(s)=>'[aria-label="'+s+'"]';
  async function click(selector){
   const box=await js('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e)return null;e.scrollIntoView({block:"center",inline:"center"});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
   assert.ok(box,'Missing visible element '+selector);await mouse(box);
  }
  async function mouse({x,y}){
   await cdp('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1});
   await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1});
  }
  async function buttonText(text){
   const selector=await js('(()=>{const e=Array.from(document.querySelectorAll("button")).find(e=>e.textContent.trim()==='+JSON.stringify(text)+'&&e.getClientRects().length);if(!e)return null;e.setAttribute("data-m2-test","click");return "[data-m2-test=click]"})()');
   assert.ok(selector,'Missing visible button text '+text);
   await click(selector);await js('document.querySelector("[data-m2-test=click]")?.removeAttribute("data-m2-test")');
  }
  async function value(label,v){
   const sel=labelSelector(label);
   await js('(()=>{const e=document.querySelector('+JSON.stringify(sel)+');e.focus()})()');
   await cdp('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});
   await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',windowsVirtualKeyCode:65,modifiers:2});
   await cdp('Input.insertText',{text:String(v)});
   await wait('document.querySelector('+JSON.stringify(sel)+').value==='+JSON.stringify(String(v)),'typed field '+label,4000);
   await sleep(80);
   await js('document.querySelector('+JSON.stringify(sel)+').blur()');
  }
  async function seek(n){
   const rect=await js('(()=>{const r=document.querySelector(".ruler").getBoundingClientRect();return {x:r.left,y:r.top+r.height/2,w:r.width}})()');
   await mouse({x:rect.x+rect.w*(n+.5)/90,y:rect.y});
  }
  const imageFor=(n,old='')=>wait('(()=>{const i=document.querySelector("img.nativeFrame");return i&&i.alt==='+JSON.stringify('Worker-rendered frame '+n)+'&&i.complete&&i.naturalWidth>0&&i.getAttribute("src")!=='+JSON.stringify(old)+'?i.getAttribute("src"):false})()','worker image for '+n);
  await wait('document.querySelector("h1")?.textContent==="First cut"','rendered editor');
  await click(labelSelector('Open project'));await imageFor(0);
  await wait('document.querySelector("[aria-label=Waveform]")?.querySelector("path")?.getAttribute("d")?.length>100','native timeline waveform from cached peaks');
  assert.ok(await js('document.querySelector(".drawerFoot").textContent.includes("Local worker")'));
  assert.equal(await js('location.hash'),'','Launch token must leave fragment after consuming');
  for(const n of [89,3,45,44]){
   await seek(n);const src=await imageFor(n);
   assert.equal(sha(await resource(src)),baseline[n],'Wrong displayed pixels at '+n);
  }
  // Rapid scrub while the worker has an in-flight seek. Latest image must not regress.
  for(const n of [5,44,6,51,45])await seek(n);
  const latest=await imageFor(45);await sleep(450);
  assert.equal(await js('document.querySelector("img.nativeFrame").getAttribute("src")'),latest);
  assert.equal(sha(await resource(latest)),baseline[45]);
  await click('ol.cues li:nth-child(2) button');
  await wait('document.querySelector('+JSON.stringify(labelSelector('Caption text'))+').value==="Second cue"','selected cue 2');
  await value('Start',1.7);
  await wait('document.querySelector("[aria-label=Start]").value==="1.7"','committed 200ms edit');
  await seek(50);assert.equal(sha(await resource(await imageFor(50))),baseline[0]);
  await seek(51);assert.equal(sha(await resource(await imageFor(51))),baseline[45]);
  await click(labelSelector('Undo'));await wait('document.querySelector("[aria-label=Start]").value==="1.5"','undo');
  await seek(45);assert.equal(sha(await resource(await imageFor(45))),baseline[45]);
  await click(labelSelector('Redo'));await wait('document.querySelector("[aria-label=Start]").value==="1.7"','redo');
  await click(labelSelector('Save project'));await wait('document.querySelector(".saveState").textContent==="Saved"','saved revision');
  assert.equal(captions(JSON.parse(await fs.readFile(projectPath))).cues[1].startUs,1700000);
  await click(labelSelector('Open project'));await imageFor(0);await seek(45);assert.equal(sha(await resource(await imageFor(45))),baseline[0]);
  await seek(51);assert.equal(sha(await resource(await imageFor(51))),baseline[45]);
  if(opts.screenshot){
   await fs.mkdir(path.dirname(opts.screenshot),{recursive:true});
   await fs.writeFile(opts.screenshot,Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
  }
  // Change range with the same number controls a human would use.
  await value('Range start frame',30);await value('Range end frame, exclusive',60);
  await buttonText('Export');await buttonText('Export range');
  await wait('document.querySelector(".job b")?.textContent.startsWith("done")','real range export UI',60_000);
  const newFiles=(await fs.readdir(output)).filter(n=>!initialOutputs.includes(n));assert.equal(newFiles.length,1);
  const published=path.join(output,newFiles[0]);
  console.log('  Browser published',verifyMp4(published,30));
  function bright(n){
   const b=cmd('ffmpeg',['-nostdin','-v','error','-threads','1','-filter_threads','1','-i',published,
                         '-vf','select=eq(n\\,'+n+'),crop=320:100:160:130','-frames:v','1','-pix_fmt','gray','-f','rawvideo','-']);
   assert.equal(b.length,32000);return b.reduce((n,v)=>n+(v>210),0);
  }
  const off=bright(20),on=bright(21);
  assert.ok(off<20&&on>100,'Published export did not carry edited timing at project frame 51: '+[off,on]);
  await buttonText('Close');
  await seek(30);await click(labelSelector('Loop selected range'));await click(labelSelector('Play'));
  await wait('document.querySelector("[aria-label=Pause]")&&document.querySelector("footer").textContent.includes("Frame ")','playing');
  await wait("Number(document.querySelector('[aria-label=\"Timeline playhead\"]').value)>32",'actual playback advancement',3000);
  await click(labelSelector('Pause'));
  assert.ok(await js('document.querySelector(".transport small").textContent.includes("Audio clock")'),'Expected local selected audio playback clock');
  // M4 local deterministic proposal only; no real AI service is invoked.
  await buttonText('Effects');await click('.rowAction');await click('.proposal summary');
  await seek(51);const beforeProposal=await imageFor(51);
  const proposalBaseline=sha(await resource(beforeProposal));
  assert.equal(proposalBaseline,baseline[45]);
  assert.equal(await js('document.querySelector("[aria-label=Opacity]").value'),'20');
  await buttonText('Preview proposal');
  await wait('document.querySelector(".proposal .diff")?.textContent.includes("12%")','previewed 20% to 12% opacity diff');
  assert.equal(await js('document.querySelector("[aria-label=Opacity]").value'),'20','Proposal preview may not mutate editor');
  await buttonText('Apply edit');
  await wait('document.querySelector("[aria-label=Opacity]").value==="12"','explicit proposal apply');
  const applied=await imageFor(51,beforeProposal);assert.notEqual(sha(await resource(applied)),proposalBaseline);
  await click(labelSelector('Undo'));
  await wait('document.querySelector("[aria-label=Opacity]").value==="20"','undo proposal');
  assert.equal(sha(await resource(await imageFor(51,applied))),proposalBaseline);
  const stored=JSON.parse(await fs.readFile(projectPath));
  assert.equal(stored.scenes[0].layers.find(l=>l.id==='pulse').opacity,.2,'Local proposal must not silently mutate disk');
  console.log('  Offline deterministic proposal: preview only, explicit apply, changed actual rendered pixels, undo restored');
  if(opts.newProject){
   await cdp('DOM.enable');
   async function setFile(label,file){
    const {root}=await cdp('DOM.getDocument',{depth:0});
    const {nodeId}=await cdp('DOM.querySelector',{nodeId:root.nodeId,selector:labelSelector(label)});
    assert.ok(nodeId,'Missing file field '+label);
    await cdp('DOM.setFileInputFiles',{nodeId,files:[file]});
    await wait('document.querySelector('+JSON.stringify(labelSelector(label))+')?.files?.length===1','file selected '+label);
   }
   async function chooseRadio(group,index){
    const sel=await js('(()=>{const r=document.querySelectorAll("input[name='+group+']")['+index+'];if(!r)return null;r.setAttribute("data-m2-choice","active");return "[data-m2-choice=active]"})()');
    assert.ok(sel,'Missing radio '+group+'/'+index);await click(sel);
    await js('document.querySelector("[data-m2-choice=active]")?.removeAttribute("data-m2-choice")');
   }
   const originalProjectHash=sha(await fs.readFile(projectPath));const created=[];
   for(const setting of [
    {title:'Image + audio acceptance',mode:'still',size:[1920,1080],kinds:['image','audio']},
    {title:'Video with audio acceptance',mode:'video',size:[1080,1920],kinds:['video']}
   ]){
    const previousImage=await js('document.querySelector("img.nativeFrame")?.getAttribute("src")||""');
    await click(labelSelector('New project'));
    await wait('!!document.querySelector('+JSON.stringify(labelSelector('Project title'))+')','new project modal');
    await value('Project title',setting.title);
    if(setting.mode==='video'){await chooseRadio('mode',1);await chooseRadio('format',1);await setFile('Video file',newInputs.video)}
    else{
     await setFile('Image file',newInputs.image);await setFile('Audio file',newInputs.audio);
     await chooseRadio('mode',1);await setFile('Video file',newInputs.video);
     await chooseRadio('mode',0);
     const cleared=await js('document.querySelector('+JSON.stringify(labelSelector('Image file'))+').files.length===0&&document.querySelector('+JSON.stringify(labelSelector('Audio file'))+').files.length===0');
     assert.ok(cleared,'Switching source modes must clear stale file picker selections');
     await setFile('Image file',newInputs.image);await setFile('Audio file',newInputs.audio);
    }
    await setFile('Timed lyrics (LRC)',newInputs.lrc);
    await buttonText('Create local project');
    await wait('document.querySelector("h1")?.textContent==='+JSON.stringify(setting.title),'created/opened '+setting.title,45_000);
    await imageFor(0,previousImage);
    const paths=await visibleProjectFiles(projectRoot);
    const docs=await Promise.all(paths.map(async f=>[f,JSON.parse(await fs.readFile(f))]));
    const found=docs.find(([f,p])=>p.title===setting.title);assert.ok(found,'No published generated project');
    const [file,p]=found;created.push(file);
    assert.equal(p.schemaVersion,1);assert.deepEqual([p.canvas.width,p.canvas.height,p.canvas.fps],[...setting.size,30]);
    assert.deepEqual(p.assets.map(a=>a.kind).sort(),setting.kinds.sort());assert.ok(p.durationUs>=2_900_000&&p.durationUs<=3_100_000);
    assert.ok(p.assets.some(a=>a.id===p.audioAssetId&&a.kind===(setting.mode==='video'?'video':'audio')));
    const lyrics=p.scenes[0].layers.find(l=>l.type==='lyrics');
    assert.deepEqual(lyrics.cues.map(c=>c.text),['Fresh first','Fresh second']);
    for(const a of p.assets){
     assert.ok(!path.isAbsolute(a.path)&&!a.path.split('/').includes('..'),'Unsafe stored asset path');
     const copied=path.join(path.dirname(file),a.path);
     assert.equal(sha(await fs.readFile(copied)),originalFiles[newInputs[a.kind]],'Media copy differs '+a.kind);
    }
    const beforeReopen=await js('document.querySelector("img.nativeFrame").getAttribute("src")');
    await click(labelSelector('Open project'));await imageFor(0,beforeReopen);
    assert.equal(await js('document.querySelector("h1").textContent'),setting.title);
    const before=await fs.readdir(output);
    if(opts.screenshot)await fs.writeFile(opts.screenshot.replace(/\.png$/,'-'+setting.mode+'.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png'})).data,'base64'));
    await value('Range end frame, exclusive',6);await buttonText('Export');
    await wait('document.querySelector(".exportRange")?.textContent.includes("6 frames")','explicit six-frame proof range');
    await buttonText('Export range');
    await wait('document.querySelector(".job b")?.textContent.startsWith("done")','new project selected range published',60_000);
    const files=(await fs.readdir(output)).filter(f=>!before.includes(f));assert.equal(files.length,1);
    console.log('  Created, reopened and rendered '+setting.mode,verifyMp4(path.join(output,files[0]),6,setting.size));
    await buttonText('Close');
   }
   const before=await visibleProjectFiles(projectRoot);
   await click(labelSelector('New project'));await chooseRadio('mode',1);
   await value('Project title','Invalid video missing audio');
   await setFile('Video file',newInputs.silent);await buttonText('Create local project');
   await wait('document.querySelector(".createError")?.textContent','silent video rejected in UI',45_000);
   assert.equal(await js('document.querySelector("h1").textContent'),'Video with audio acceptance');
   assert.deepEqual(await visibleProjectFiles(projectRoot),before);await buttonText('Cancel');
   assert.equal(sha(await fs.readFile(projectPath)),originalProjectHash);
   for(const [f,v] of Object.entries(originalFiles))assert.equal(sha(await fs.readFile(f)),v);
   console.log('  Both copied source modes preserve original hashes; missing audio leaves prior project open and publishes nothing');
  }
  assert.equal(exceptions.length,0,exceptions.join('\n'));
  const unexpected=network.filter(u=>!u.startsWith(origin+'/')&&!u.startsWith('blob:')&&!u.startsWith('data:'));
  assert.deepEqual(unexpected,[],'Unexpected page-initiated network requests');
 }finally{
  if(ws)ws.close();if(chrome.exitCode===null){chrome.kill('SIGTERM');await onExit(chrome);if(chrome.exitCode===null)chrome.kill('SIGKILL');}
 }
}
