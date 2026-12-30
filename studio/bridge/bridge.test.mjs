import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {history,commit,undo,redo} from '../editor/src/model.ts';
import {startBridge} from './server.mjs';

const fakeWorker=`#!${process.execPath}
const fs=require('node:fs');
const path=require('node:path');
const args=process.argv.slice(2);
const verb=args.shift(),get=k=>args[args.indexOf('--'+k)+1];
const die=msg=>{console.error(JSON.stringify({stage:'validating',error:msg}));process.exit(1)};
if(verb==='preview-session')die('unknown command; expected new, inspect, validate, frame, export, analyze, relink or import-lrc');
if(verb==='new'){
 const file=get('output'),root=path.dirname(file),roles=args.includes('--video')?['video']:['image','audio'];
 const assets=roles.map(role=>({id:role,kind:role,path:get(role)}));
 for(const a of assets)if(!fs.readFileSync(path.join(root,a.path)).toString().startsWith('synthetic '))die('invalid media stream');
 const p={schemaVersion:1,title:get('title'),audioAssetId:roles.includes('video')?'video':'audio',assets,canvas:{width:Number(get('width')),height:Number(get('height')),fps:Number(get('fps'))},durationUs:3000000,lyricOffsetUs:0,scenes:[]};
 fs.writeFileSync(file,JSON.stringify(p),{flag:'wx'});console.log(JSON.stringify({stage:'complete',document:p,diagnostics:[]}));process.exit(0);
}
const file=get('project'),root=path.dirname(file),p=JSON.parse(fs.readFileSync(file));
if(p.schemaVersion!==1)die('unsupported schema version');
const available={},missing={};
for(const a of p.assets){
 const target=path.join(root,a.path);let r=path.relative(root,target);
 if(r.startsWith('..')||path.isAbsolute(a.path))die('unsafe path');
 (fs.existsSync(target)?available:missing)[a.id]=target;
}
const done=extra=>console.log(JSON.stringify(extra));
if(verb==='inspect'){done({document:p,available,missing});}
else if(verb==='analyze'){if(p.title==='Fail waveform')die('Analysis failed');done({stage:'complete',peaks:p.assets.find(a=>a.id===p.audioAssetId).path==='second.wav'?[1,0]:[0,0.25,0.8,1]});}
else if(verb==='frame'){fs.writeFileSync(get('output'),'real-frame-fixture',{flag:'wx'});done({stage:'complete'});}
else if(verb==='relink'){const target=get('path'),a=p.assets.find(a=>a.id===get('asset'));if(!a||!fs.existsSync(path.join(root,target))||target.includes('..'))die('invalid relink');a.path=target;fs.writeFileSync(get('output'),JSON.stringify(p),{flag:'wx'});done({stage:'complete',document:p});}
else if(verb==='import-lrc'){const t=fs.readFileSync(get('lrc'),'utf8');if(!t.startsWith('[00:00]'))die('lrc.line[1]: timestamp missing');p.imported=t;fs.writeFileSync(get('output'),JSON.stringify(p),{flag:'wx'});done({stage:'complete',document:p,diagnostics:t.includes('invalid row')?['lrc.line[2]: missing timestamp']:[]});}
else if(verb==='export'){
 const marker=get('cancel-file');let i=0;const timer=setInterval(()=>{
 if(fs.existsSync(marker)){clearInterval(timer);process.exit(130);}
 if(++i>5){fs.writeFileSync(get('output'),'snapshot:'+p.title,{flag:'wx'});done({stage:'complete'});clearInterval(timer);}
 else console.error(JSON.stringify({stage:'rendering',completedFrames:i,totalFrames:5}));
 },60);
}
`;

async function fixture(t,{openAI,document}={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vm-bridge-test-'));
 let bridge;
 t.after(async()=>{await bridge?.close();await fs.rm(dir,{recursive:true,force:true});});
 for(const name of ['project','dist','output'])await fs.mkdir(path.join(dir,name));
 const project=path.join(dir,'project','first.versemotion.json'),worker=path.join(dir,'worker.cjs'),editorDir=path.join(dir,'dist'),outputDir=path.join(dir,'output');
 const p=document??{schemaVersion:1,title:'First',audioAssetId:'track',assets:[{id:'track',path:'track.wav',kind:'audio'},{id:'cover',path:'missing.png',kind:'image'}]};
 await fs.writeFile(project,JSON.stringify(p));
 await fs.writeFile(path.join(dir,'project','track.wav'),'0123456789');
 await fs.writeFile(path.join(dir,'project','cover.png'),'synthetic cover');
 await fs.writeFile(path.join(editorDir,'index.html'),'<html><head></head><body>STUDIO<div id="root"></div></body></html>');
 await fs.writeFile(worker,fakeWorker,{mode:0o700});
 bridge=await startBridge({project,worker,editorDir,outputDir,openAI});
 async function rpc(name,b={},headers={}) {
   const r=await fetch(bridge.origin+'/api/'+name,{method:'POST',headers:{Origin:bridge.origin,Authorization:'Bearer '+bridge.token,'Content-Type':'application/json',...headers},body:JSON.stringify(b)});
   return {status:r.status,data:await r.json()};
 }
 const open=(await rpc('open')).data;
 const snap={documentId:open.documentId,revision:7,project:open.project};
 async function restart(){await bridge.close();bridge=await startBridge({project,worker,editorDir,outputDir,openAI});return (await rpc('open')).data;}
 return {dir,project,outputDir,bridge,rpc,snap,restart};
}
async function finish(rpc,id){for(let i=0;i<100;i++){const j=(await rpc('exportStatus',{jobId:id})).data;if(j.state!=='running')return j;await new Promise(r=>setTimeout(r,20));}throw Error('job timeout');}
test('loopback authorization, origin isolation, static separation and Range streaming',async t=>{
 const {bridge,rpc,snap}=await fixture(t);
 assert.equal((await rpc('open',{}, {Authorization:'Bearer fake'})).status,401);
 assert.equal((await rpc('open',{}, {Origin:'http://evil.test'})).status,403);
 assert.equal((await rpc('open',{}, {Origin:''})).status,403);
 await new Promise((resolve,reject)=>{const req=http.get(bridge.origin,{headers:{Host:'localhost:123'}},res=>{try{assert.equal(res.statusCode,403);res.resume();res.on('end',resolve);}catch(e){reject(e);}});req.on('error',reject);});
 assert.equal((await rpc('toString')).status,404);
 const index=await fetch(bridge.origin);const html=await index.text();
 assert.match(html,/bridge.js/);assert.ok(!html.includes(bridge.token));
 assert.equal((await fetch(bridge.origin+'/first.versemotion.json')).status,404);
 const analyzed=(await rpc('audio',{documentId:snap.documentId,assetId:'track'})).data;
 assert.deepEqual(analyzed.peaks,[0,0.25,0.8,1]);
 const rel=analyzed.url;
 const r=await fetch(bridge.origin+rel,{headers:{Range:'bytes=2-5'}});
 assert.equal(r.status,206);assert.equal(await r.text(),'2345');assert.equal(r.headers.get('content-range'),'bytes 2-5/10');
 assert.equal((await fetch(bridge.origin+rel,{headers:{Origin:'http://evil.test'}})).status,403);
 assert.equal((await rpc('audio',{documentId:snap.documentId,assetId:'cover'})).status,404);
 assert.equal((await fetch(bridge.origin+'/resource/not-real')).status,404);
});
test('validated snapshot preview, import/relink, atomic save and conflict; no original writes on error',async t=>{
 const {project,rpc,snap,bridge,dir}=await fixture(t);
 const {status,data:frame}=await rpc('frame',{...snap,frame:45,requestId:17});
 assert.equal(status,200,frame.error);
 assert.deepEqual({revision:frame.revision,frame:frame.frame,requestId:frame.requestId},{revision:7,frame:45,requestId:17});
 assert.equal(frame.previewMode,'one-shot');
 assert.equal(await (await fetch(bridge.origin+frame.imageUrl)).text(),'real-frame-fixture');
 const old=await fs.readFile(project,'utf8');
 assert.equal((await rpc('save',{...snap,project:{...snap.project,schemaVersion:2}})).status,422);
 assert.equal(await fs.readFile(project,'utf8'),old);
 const denied=await rpc('importLrc',{...snap,layerId:'lyrics',text:'garbage'});assert.equal(denied.status,422);assert.match(denied.data.error,/line/);
 const edited=await rpc('importLrc',{...snap,layerId:'lyrics',text:'[00:00]Original test text'});
 assert.equal(edited.data.project.imported,'[00:00]Original test text');
 const partial=await rpc('importLrc',{...snap,layerId:'lyrics',text:'[00:00]Original test text\ninvalid row'});
 assert.deepEqual(partial.data.diagnostics,['lrc.line[2]: missing timestamp']);
 const rel=await rpc('relink',{...snap,assetId:'cover',relativePath:'cover.png'});
 assert.equal(rel.data.project.assets[1].path,'cover.png');assert.equal(await fs.readFile(project,'utf8'),old);
 assert.deepEqual(rel.data.missingAssetIds,[]);
 assert.equal((await rpc('save',{...snap,project:rel.data.project})).data.revision,7);
 const onDisk=JSON.parse(await fs.readFile(project));
 assert.equal(onDisk.assets[1].path,'cover.png');
 await fs.writeFile(project,JSON.stringify({...onDisk,title:'External edit'}));
 assert.equal((await rpc('save',snap)).status,409);assert.equal(JSON.parse(await fs.readFile(project)).title,'External edit');
 assert.ok(!(await fs.readdir(path.join(dir,'project'))).some(x=>x.startsWith('.versemotion-bridge-')));
});
test('async export is snapshot-frozen, cancellable and retryable; previous output preserved',async t=>{
 const {outputDir,rpc,snap,bridge}=await fixture(t);
 await fs.writeFile(path.join(outputDir,'previous.mp4'),'existing');
 const first=await rpc('export',{...snap,startFrame:30,endFrame:60});assert.equal(first.status,200);
 assert.equal((await rpc('export',{...snap,startFrame:1,endFrame:2})).status,409);
 await rpc('cancelExport',{jobId:first.data.jobId});
 assert.equal((await finish(rpc,first.data.jobId)).state,'cancelled');
 assert.deepEqual(await fs.readdir(outputDir),['previous.mp4']);
 const retry=await rpc('export',{...snap,startFrame:30,endFrame:60});
 await rpc('save',{...snap,project:{...snap.project,title:'New edit'}});
 const result=await finish(rpc,retry.data.jobId);assert.equal(result.state,'done');assert.equal(result.progress,1);
 assert.equal(await (await fetch(bridge.origin+result.downloadUrl)).text(),'snapshot:First');
 assert.equal(await fs.readFile(path.join(outputDir,'previous.mp4'),'utf8'),'existing');
 assert.equal((await fs.readdir(outputDir)).length,2);
});

test('audio playback capability survives native analysis failure without synthetic peaks',async t=>{
 const {rpc,snap,bridge}=await fixture(t);
 assert.equal((await rpc('save',{...snap,project:{...snap.project,title:'Fail waveform'}})).status,200);
 const audio=(await rpc('audio',{documentId:snap.documentId,assetId:'track'})).data;
 assert.equal(audio.peaks,undefined);assert.ok(audio.peaksJobId);
 const peaks=(await rpc('audioPeaks',{documentId:snap.documentId,jobId:audio.peaksJobId})).data;
 assert.equal(peaks.state,'failed');assert.match(peaks.detail,/Analysis failed/);
 assert.equal(await (await fetch(bridge.origin+audio.url)).text(),'0123456789');
});

async function sendUpload(bridge,id,role,bytes,auth=bridge.token){
  return fetch(bridge.origin+'/api/newUpload/'+id+'/'+role,{method:'POST',headers:{Origin:bridge.origin,Authorization:'Bearer '+auth,'Content-Type':'application/octet-stream'},body:bytes});
}
test('new project uploads local still+audio and embedded-video, isolates old document and never overwrites',async t=>{
 const {rpc,snap,bridge,dir,project}=await fixture(t);
 const old=await fs.readFile(project,'utf8'), root=path.dirname(project), canvas={width:720,height:1280,fps:30};
 const img=Buffer.from('synthetic image'),aud=Buffer.from('synthetic audio'),video=Buffer.from('synthetic video');
 const files={image:{name:'日本.jpg',size:img.length},audio:{name:'audio.wav',size:aud.length}};
 const request={documentId:snap.documentId,title:'New portrait',canvas,files};
 const {data:{draftId}}=await rpc('newBegin',request);assert.ok(draftId);
 assert.equal((await rpc('save',snap)).status,409);
 assert.equal((await sendUpload(bridge,draftId,'image',img,'bad')).status,401);
 assert.equal((await sendUpload(bridge,draftId,'image',img)).status,200);
 assert.equal((await sendUpload(bridge,draftId,'image',img)).status,409);
 assert.equal((await rpc('newCommit',{draftId})).status,409);
 assert.equal((await sendUpload(bridge,draftId,'audio',Buffer.from('wrong size'))).status,400);
 assert.equal((await sendUpload(bridge,draftId,'audio',aud)).status,200);
 const result=await rpc('newCommit',{draftId});assert.equal(result.status,200,JSON.stringify(result.data));
 assert.notEqual(result.data.documentId,snap.documentId);assert.equal(result.data.project.title,'New portrait');assert.deepEqual(result.data.missingAssetIds,[]);
 assert.equal(await fs.readFile(project,'utf8'),old);assert.equal((await rpc('save',snap)).status,404);
 const firstFolders=(await fs.readdir(root)).filter(x=>x.startsWith('VerseMotion-'));assert.equal(firstFolders.length,1);
 const staged=path.join(root,firstFolders[0]);assert.equal(await fs.readFile(path.join(staged,'media/image.jpg'),'utf8'),'synthetic image');
 assert.equal(await fs.readFile(path.join(staged,'media/audio.wav'),'utf8'),'synthetic audio');
 const second=await rpc('newBegin',{documentId:result.data.documentId,title:'Video project',canvas,files:{video:{name:'source.mp4',size:video.length}}});
 assert.equal((await sendUpload(bridge,second.data.draftId,'video',video)).status,200);
 const next=await rpc('newCommit',{draftId:second.data.draftId});assert.equal(next.status,200);
 assert.notEqual(next.data.documentId,result.data.documentId);assert.equal(next.data.project.audioAssetId,'video');
 assert.equal((await rpc('open')).data.project.title,'Video project');
 assert.equal((await fs.readdir(root)).filter(x=>x.startsWith('VerseMotion-')).length,2);
 assert.ok(!(await fs.readdir(root)).some(x=>x.startsWith('.versemotion-new-')));
});
test('new project rejects oversize/malformed selections and failed media, cleans draft, keeps old project',async t=>{
 const {rpc,snap,bridge,project}=await fixture(t);const root=path.dirname(project);
 const canvas={width:720,height:1280,fps:30}, request={documentId:snap.documentId,title:'Bad source',canvas};
 for(const [files,status] of [
  [{image:{name:'cover.png',size:1}},400],
  [{video:{name:'../evil.mp4',size:1}},400],
  [{video:{name:'huge.mp4',size:129*1024*1024}},413],
  [{video:{name:'not-a-video.html',size:1}},415],
  [{video:{name:'v.mp4',size:1},lrc:{name:'a.lrc',size:2*1024*1024}},413]
 ])assert.equal((await rpc('newBegin',{...request,files})).status,status);
 const before=await fs.readFile(project,'utf8'),bytes=Buffer.from('invalid media');
 const d=await rpc('newBegin',{...request,files:{video:{name:'source.mp4',size:bytes.length}}});
 assert.equal((await sendUpload(bridge,d.data.draftId,'video',bytes)).status,200);
 assert.equal((await rpc('newCommit',{draftId:d.data.draftId})).status,422);
 assert.equal((await rpc('open')).data.documentId,snap.documentId);
 assert.equal(await fs.readFile(project,'utf8'),before);
 assert.ok(!(await fs.readdir(root)).some(x=>x.startsWith('VerseMotion-')||x.startsWith('.versemotion-new-')));
 const retry=await rpc('newBegin',{...request,files:{video:{name:'source.mp4',size:bytes.length}}});
 assert.equal((await rpc('newCancel',{draftId:retry.data.draftId})).status,200);
 assert.ok(!(await fs.readdir(root)).some(x=>x.startsWith('.versemotion-new-')));
});

test('durable validated recovery across distinct launcher sessions, fresh edit epoch, explicit save',async t=>{
 const {project,rpc,snap,restart}=await fixture(t), original=await fs.readFile(project);
 const edit={...snap,project:{...snap.project,title:'Unsaved edits'}};
 assert.equal((await rpc('saveRecovery',{...edit,documentId:'other'})).status,404);
 assert.equal((await rpc('saveRecovery',edit,{Origin:'http://other.invalid'})).status,403);
 assert.deepEqual((await rpc('recoveryStatus',snap)).data,{state:'none'});
 assert.deepEqual((await rpc('saveRecovery',edit)).data,{revision:7});
 assert.equal((await rpc('discardRecovery',{documentId:snap.documentId,ownedRevision:6})).status,409);
 assert.equal((await rpc('saveRecovery',{...edit,revision:6})).status,409);
 assert.equal((await rpc('saveRecovery',{...edit,project:{...edit.project,title:'Different payload, same rev'}})).status,409);
 assert.equal((await rpc('saveRecovery',{...edit,revision:8,project:{...edit.project,schemaVersion:23}})).status,422);
 assert.deepEqual(await fs.readFile(project),original);
 const next=await restart();assert.notEqual(next.documentId,snap.documentId);assert.equal(next.project.title,'First');
 assert.equal((await rpc('recover',snap)).status,404);
 const d={documentId:next.documentId},status=(await rpc('recoveryStatus',d)).data;
 assert.equal(status.state,'available');assert.equal(status.revision,7);assert.equal(status.title,'Unsaved edits');assert.ok(Date.parse(status.updatedAt));
 assert.equal((await rpc('saveRecovery',{...edit,...d})).status,409);
 assert.equal((await rpc('discardRecovery',{...d,ownedRevision:7})).status,409);
 assert.equal((await rpc('save',{...edit,...d})).status,409);
 const r=(await rpc('recover',d)).data;assert.deepEqual(r.project,edit.project);assert.equal(r.revision,7);assert.deepEqual(r.missingAssetIds,['cover']);
 assert.deepEqual(await fs.readFile(project),original);
 const last={...d,revision:1,project:{...r.project,title:'Recovered and edited'}};
 assert.equal((await rpc('saveRecovery',last)).status,200);
 assert.equal((await rpc('discardRecovery',{...d,ownedRevision:1})).status,200);
 assert.equal((await rpc('saveRecovery',last)).status,200);
 assert.equal((await rpc('save',{...last,revision:0})).status,409);
 assert.equal((await rpc('save',last)).status,200);
 assert.equal((await rpc('saveRecovery',last)).status,200); // a late debounce cannot resurrect the just-saved draft
 assert.deepEqual((await rpc('recoveryStatus',d)).data,{state:'none'});
 assert.deepEqual(JSON.parse(await fs.readFile(project)),last.project);
});

test('disk-conflicted and corrupted drafts never replace either copy automatically',async t=>{
 const {project,rpc,snap,restart}=await fixture(t),root=path.dirname(project);
 const edit={...snap,project:{...snap.project,title:'Risky to lose'}};
 await rpc('saveRecovery',edit);const newer=JSON.stringify({...snap.project,title:'External change'});
 await fs.writeFile(project,newer);
 const d={documentId:(await restart()).documentId};
 assert.equal((await rpc('recoveryStatus',d)).data.state,'conflict');assert.equal((await rpc('recover',d)).status,409);
 assert.equal((await rpc('save',{...edit,...d})).status,409);assert.equal(await fs.readFile(project,'utf8'),newer);
 const slot=path.join(root,'.versemotion-recovery');const files=await fs.readdir(slot);assert.equal(files.length,1);
 const record=path.join(slot,files[0]);const intact=await fs.readFile(record);
 for(const damaged of [Buffer.from('{"truncated":'),Buffer.from(intact.toString().replace('Risky to lose','Wrong contents'))]){
  await fs.writeFile(record,damaged);assert.equal((await rpc('recoveryStatus',d)).data.state,'corrupt');
  assert.equal((await rpc('recover',d)).status,422);assert.equal((await rpc('saveRecovery',{...edit,...d})).status,409);
  assert.deepEqual(await fs.readFile(record),damaged);assert.equal(await fs.readFile(project,'utf8'),newer);
 }
 assert.equal((await rpc('discardRecovery',d)).status,200);assert.deepEqual(await fs.readdir(slot),[]);
 assert.equal((await rpc('recoveryStatus',d)).data.state,'none');assert.equal(await fs.readFile(project,'utf8'),newer);
});

test('project selection lists scoped files only; active jobs, stale handles and prior exports are preserved',async t=>{
 const {project,dir,bridge,rpc,snap}=await fixture(t),root=path.dirname(project);
 const second=path.join(root,'Workshop');await fs.mkdir(second);
 const newer={...snap.project,title:'Workshop'};await fs.writeFile(path.join(second,'project.versemotion.json'),JSON.stringify(newer));
 await fs.writeFile(path.join(root,'bad.versemotion.json'),'not-json');
 await fs.writeFile(path.join(dir,'outside.versemotion.json'),JSON.stringify(newer));
 await fs.symlink(path.join(dir,'outside.versemotion.json'),path.join(root,'linked.versemotion.json'));
 const current=(await rpc('listProjects')).data.projects;assert.deepEqual(current.map(x=>x.label).sort(),['Workshop/project.versemotion.json','bad.versemotion.json','first.versemotion.json']);
 const other=current.find(p=>p.label.startsWith('Workshop')).id,first=current.find(p=>p.current).id;
 const choose=(id,doc=snap.documentId)=>rpc('openProject',{documentId:doc,projectId:id});
 assert.equal((await choose('../outside.versemotion.json')).status,404);
 assert.equal((await choose(current.find(x=>x.label==='bad.versemotion.json').id)).status,422);
 const j=await rpc('export',{...snap,startFrame:0,endFrame:2});assert.equal(j.status,200);
 assert.equal((await choose(other)).status,409);const exported=await finish(rpc,j.data.jobId);assert.equal(exported.state,'done');
 const edit={...snap,project:{...snap.project,title:'Not a saved overwrite'}};
 await rpc('saveRecovery',edit);const r=await choose(other);assert.equal(r.status,200);const next=r.data.documentId;assert.notEqual(next,snap.documentId);
 assert.deepEqual((await rpc('recoveryStatus',{documentId:next})).data,{state:'none'});assert.equal((await rpc('save',edit)).status,404);
 assert.equal(JSON.parse(await fs.readFile(project)).title,'First');
 assert.equal((await rpc('exportStatus',{jobId:j.data.jobId})).data.state,'done');assert.equal(await (await fetch(bridge.origin+exported.downloadUrl)).text(),'snapshot:First');
 const back=await choose(first,next);assert.equal(back.status,200);
 assert.equal((await rpc('recoveryStatus',{documentId:back.data.documentId})).data.title,'Not a saved overwrite');
 assert.equal((await rpc('openProject',{documentId:next,projectId:other})).status,404);
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(second,'project.versemotion.json'))),newer);
});

test('recovery folder must be regular and owned by this root, no writes through redirected storage',async t=>{
 const {project,dir,rpc,snap}=await fixture(t);const target=path.join(dir,'outside-recovery');await fs.mkdir(target);
 await fs.symlink(target,path.join(path.dirname(project),'.versemotion-recovery'));
 assert.equal((await rpc('saveRecovery',snap)).status,409);assert.equal((await rpc('discardRecovery',snap)).status,409);
 assert.deepEqual(await fs.readdir(target),[]);assert.equal(JSON.parse(await fs.readFile(project)).title,'First');
});

test('fresh editor epoch resets its revision, guards active exports, and preserves unreviewed recovery',async t=>{
 const {project,rpc,snap}=await fixture(t);
 const saved=await rpc('save',{...snap,revision:8});assert.equal(saved.status,200);
 const old=snap.documentId;
 assert.equal((await rpc('open')).data.documentId,old,'passive inspect is not an editor reopen');
 const job=await rpc('export',{...snap,startFrame:0,endFrame:2});
 assert.equal((await rpc('reopen',{documentId:old})).status,409);
 assert.equal((await rpc('open')).data.documentId,old);
 assert.equal((await finish(rpc,job.data.jobId)).state,'done');
 const opened=await rpc('reopen');assert.equal(opened.status,200);const fresh=opened.data.documentId;
 assert.notEqual(fresh,old);assert.equal((await rpc('reopen',{documentId:old})).status,404);
 assert.equal((await rpc('save',{...snap,revision:9})).status,404);
 const changed={...snap.project,title:'Edited after refresh'};
 assert.equal((await rpc('save',{documentId:fresh,project:changed,revision:1})).status,200);
 const savedBytes=await fs.readFile(project);
 const dirty={...changed,title:'Unsaved recovery'};
 assert.equal((await rpc('saveRecovery',{documentId:fresh,project:dirty,revision:2})).status,200);
 const next=(await rpc('reopen',{documentId:fresh})).data;
 assert.equal(next.project.title,changed.title);const d={documentId:next.documentId};
 assert.equal((await rpc('recoveryStatus',d)).data.state,'available');
 assert.equal((await rpc('save',{...d,revision:1,project:changed})).status,409,'unreviewed journal cannot be overwritten');
 assert.deepEqual(await fs.readFile(project),savedBytes);
 assert.equal((await rpc('recover',d)).data.project.title,dirty.title);
 assert.deepEqual(await fs.readFile(project),savedBytes);
});

test('external proposal routes disabled by default, local session required',async t=>{
 const {rpc,snap}=await fixture(t);
 assert.deepEqual((await rpc('aiCapabilities')).data,{enabled:false});
 assert.equal((await rpc('aiPrepare',snap)).status,403);
 assert.equal((await rpc('aiConfirm',snap)).status,403);
 assert.equal((await rpc('aiCapabilities',{}, {Origin:'http://evil.invalid'})).status,403);
 assert.equal((await rpc('aiCapabilities',{}, {Authorization:'Bearer fake'})).status,401);
});

test('authenticated external review is one-use, fresh and non-mutating; actual HTTP with mock provider only',async t=>{
 const p=JSON.parse(await fs.readFile(new URL('../../docs/examples/first-cut.versemotion.json',import.meta.url),'utf8'));
 let calls=0;
 const expected={baseRevision:8,sceneId:'opening',changes:[{layerId:'pulse',property:'opacity',value:.12}]};
 const openAI={enabled:true,model:'test-local-mock',apiKey:'fixture-only',fetchImpl:async()=>{
   calls++;return new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',status:'completed',
     content:[{type:'output_text',text:JSON.stringify(expected)}]}]}));}};
 const {rpc,project,snap}=await fixture(t,{openAI,document:p});
 const bytes=await fs.readFile(project);
 assert.deepEqual((await rpc('aiCapabilities')).data,{enabled:true,provider:'OpenAI',model:'test-local-mock'});
 const req={...snap,sceneId:'opening',layerIds:['pulse'],prompt:'softer pulse'};
 const first=await rpc('aiPrepare',req);
 assert.equal(first.status,200,JSON.stringify(first.data));
 assert.ok(!JSON.stringify(first.data).includes('fixture-only'));
 const confirm=(ticket,req)=>rpc('aiConfirm',{...req,reviewId:ticket.reviewId,confirmExternalTransferAndPossibleCharges:true});
 assert.equal((await rpc('saveRecovery',{...req,revision:8})).status,200);
 assert.equal((await confirm(first.data,req)).status,409);assert.equal(calls,0);
 const next={...req,revision:8};
 const second=await rpc('aiPrepare',next);assert.equal(second.status,200,JSON.stringify(second.data));
 assert.equal((await rpc('aiConfirm',{...next,reviewId:second.data.reviewId,confirmExternalTransferAndPossibleCharges:true},{Authorization:'Bearer bad'})).status,401);
 assert.equal(calls,0);
 assert.deepEqual((await confirm(second.data,next)).data,{proposal:expected});
 assert.equal(calls,1);
 assert.equal((await confirm(second.data,next)).status,409);
 assert.equal(calls,1);assert.deepEqual(await fs.readFile(project),bytes);
});

test('preview resolves an aliased system temp directory',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vm-temp-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const alias=path.join(root,'alias');
 const target=path.join(root,'temp');
 await fs.mkdir(target);
 await fs.symlink(target,alias,'junction');
 t.mock.method(os,'tmpdir',()=>alias);
 const {rpc,snap,bridge}=await fixture(t);
 const {status,data}=await rpc('frame',{...snap,frame:45,requestId:1});
 assert.equal(status,200,data.error);
 assert.equal((await fetch(bridge.origin+data.imageUrl)).status,200);
});

test('relink, undo and redo stream and analyze the same approved track',async t=>{
 const {project,bridge,rpc,snap}=await fixture(t);
 await fs.writeFile(path.join(path.dirname(project),'second.wav'),'replacement');
 const request={documentId:snap.documentId,assetId:'track'};
 const original=history(snap.project);
 const linked=await rpc('relink',{...snap,assetId:'track',relativePath:'second.wav'});
 assert.equal(linked.status,200);
 const edit=commit(original,linked.data.project,linked.data.missingAssetIds);
 const restored=undo(edit);
 async function check(h,bytes,peaks){
   const assetPath=h.project.assets.find(a=>a.id===h.project.audioAssetId).path;
   const {status,data}=await rpc('audio',{...request,assetPath});
   assert.equal(status,200,data.error);
   assert.equal(await (await fetch(bridge.origin+data.url)).text(),bytes);
   assert.deepEqual(data.peaks,peaks);
 }
 await check(edit,'replacement',[1,0]);
 await check(restored,'0123456789',[0,0.25,0.8,1]);
 await check(redo(restored),'replacement',[1,0]);
 await fs.writeFile(path.join(path.dirname(project),'other.wav'),'not linked');
 assert.equal((await rpc('audio',{...request,assetPath:'other.wav'})).status,404);
});

test('save reports a published project and leftover recovery when cleanup fails', {
 skip: process.platform==='win32' || process.getuid?.()===0,
},async t=>{
 const {project,rpc,snap}=await fixture(t);
 const edit={...snap,project:{...snap.project,title:'Published edit'}};
 assert.equal((await rpc('saveRecovery',edit)).status,200);
 const folder=path.join(path.dirname(project),'.versemotion-recovery');
 await fs.chmod(folder,0o500);
 try{
   const {status,data}=await rpc('save',edit);
   assert.equal(status,200);
   assert.equal(data.revision,edit.revision);
   assert.match(data.warning,/recovery could not be cleared/i);
   assert.deepEqual(JSON.parse(await fs.readFile(project)),edit.project);
   assert.equal((await rpc('recoveryStatus',snap)).data.state,'conflict');
 }finally{await fs.chmod(folder,0o700);}
 assert.equal((await rpc('discardRecovery',snap)).status,200);
 assert.deepEqual((await rpc('recoveryStatus',snap)).data,{state:'none'});
 assert.deepEqual(JSON.parse(await fs.readFile(project)),edit.project);
});
