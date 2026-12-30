import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PreviewSession } from './preview-session.mjs';

const legacyMsg='unknown command; expected new, inspect, validate, frame, export, analyze, relink or import-lrc';
async function fixture(t,mode='ok',timeoutMs=3000){
  const dir=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'verse-preview-test-')));
  const worker=path.join(dir,'fake.cjs'),projectRoot=path.join(dir,'project'),outputDir=path.join(dir,'scratch');
  await Promise.all([fs.mkdir(projectRoot),fs.mkdir(outputDir)]);
  const project=path.join(projectRoot,'snapshot.json');await fs.writeFile(project,'{}');
  await fs.writeFile(worker,`#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),input=require('node:readline').createInterface({input:process.stdin});
const mode=${JSON.stringify(mode)},cwd=process.cwd();
if(process.argv[2]!=='preview-session'||cwd!==process.argv[process.argv.indexOf('--output-dir')+1])process.exit(3);
if(mode==='legacy'){console.error(JSON.stringify({stage:'validating',error:${JSON.stringify(legacyMsg)}}));process.exit(1);}
fs.appendFileSync(path.join(cwd,'starts'),process.pid+'\\n');
input.on('line',line=>{
 const r=JSON.parse(line),m={...r,ok:true,wallMs:2,warnings:[],textBounds:[{sceneId:'s',layerId:'l',cueId:'c',x:-10,y:0,width:3,height:2,anchorX:0,anchorY:1}]};
 if(mode==='hang'||mode==='orphan'){
   require('node:child_process').spawn(process.execPath,['-e',"setTimeout(()=>require('node:fs').writeFileSync(process.argv[1],'late'),1500)",path.join(cwd,'late')],{stdio:mode==='orphan'?'inherit':'ignore'});
   if(mode==='orphan')process.exit(0);
   return;
 }
 if(mode==='malformed'){console.log('{');return;}
 if(mode==='wrongId')m.requestId++;
 if(mode==='wrongFrame')m.frame++;
 if(mode==='wrongRevision')m.revision++;
 if(mode==='wrongOutput')m.output=path.join(cwd,'other.png');
 if(mode==='badbounds')m.textBounds[0].height=-1;
 if(mode==='died')process.exit(0);
 if(mode==='error' && r.frame===1){console.log(JSON.stringify({...r,ok:false,error:'Asset missing'}));return;}
 fs.writeFileSync(r.output,mode==='badpng'?'not a png':mode==='truncated'?Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVF0AAAAASUVORK5CYII=','base64').subarray(0,-4):Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVF0AAAAASUVORK5CYII=','base64'),{flag:'wx'});
 const msg=JSON.stringify(m);
 console.log(mode==='duplicate'?msg+'\\n'+msg:msg);
});
`,{mode:0o700});
  const session=new PreviewSession({worker,projectRoot,outputDir,timeoutMs});
  t.after(async()=>{await session.close();await fs.rm(dir,{recursive:true,force:true});});
  const req=(i=1)=>({requestId:i,revision:7,frame:i,project,output:path.join(outputDir,i+'.png')});
  return {session,req,outputDir,dir};
}
test('one process, private cwd, one in-flight, checked bounds on two requests',async t=>{
 const {session,req,outputDir}=await fixture(t);
 const first=session.request(req());await assert.rejects(session.request(req(2)),{status:409});
 const r=await first;assert.equal(r.textBounds[0].x,-10);
 assert.equal((await session.request(req(2))).requestId,2);
 assert.equal((await fs.readFile(path.join(outputDir,'starts'),'utf8')).trim().split('\n').length,1);
 await session.close();await assert.rejects(session.request(req(3)),{status:409});
});
for(const mode of ['malformed','wrongId','wrongFrame','wrongRevision','wrongOutput','badbounds','duplicate','badpng','truncated','died'])
 test(mode+' fails closed, no compatibility fallback',async t=>{
   const {session,req}=await fixture(t,mode);
   await assert.rejects(session.request(req()),e=>e.status===502&&!e.fallbackAllowed);
 });
test('legacy command diagnosis is the only one-shot downgrade and is cached',async t=>{
 const {session,req}=await fixture(t,'legacy');
 for(let i=1;i<=2;i++)await assert.rejects(session.request(req(i)),e=>e.status===501&&e.fallbackAllowed);
});
test('render errors are correlated and do not poison the next good render',async t=>{
 const {session,req}=await fixture(t,'error');
 await assert.rejects(session.request(req()),{status:422,message:'Asset missing'});
 assert.equal((await session.request(req(2))).frame,2);
});
test('rejects foreign paths, symlink snapshots, and existing output',async t=>{
 const {session,req,dir}=await fixture(t),r=req();
 await assert.rejects(session.request({...r,output:path.join(dir,'other.png')}),{status:400});
 const alias=r.project+'link';await fs.symlink(r.project,alias);
 await assert.rejects(session.request({...r,project:alias}),{status:409});
 await fs.writeFile(r.output,'keep');await assert.rejects(session.request(r),{status:409});
 assert.equal(await fs.readFile(r.output,'utf8'),'keep');
});
for(const mode of ['hang','orphan'])test('timeout kills entire Unix '+mode+' group; no late write', {skip:process.platform==='win32'},async t=>{
 const {session,req,outputDir}=await fixture(t,mode,400);
 await assert.rejects(session.request(req()),e=>e.status===504&&!e.fallbackAllowed);
 assert.equal((await fs.readFile(path.join(outputDir,'starts'),'utf8')).trim().length>0,true);
 await new Promise(r=>setTimeout(r,1600));
 await assert.rejects(fs.stat(path.join(outputDir,'late')),{code:'ENOENT'});
});
test('closing active worker revokes pending request',async t=>{
 const {session,req,outputDir}=await fixture(t,'hang');
 const rejected=assert.rejects(session.request(req()),{status:409});
 for(let i=0;i<100;i++){try{await fs.stat(path.join(outputDir,'starts'));break;}catch{await new Promise(r=>setTimeout(r,10));}}
 await session.close();await rejected;
});
