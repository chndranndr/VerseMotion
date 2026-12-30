// Real bridge+worker test, not a GUI test. Use the synthetic First cut project only.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ownWindow,startVerifiedBridge} from './launch.mjs';

const file=fileURLToPath(import.meta.url);
if(process.argv[2]==='--probe') {
  const u=await new Promise((resolve,reject)=>{
    const input=createInterface({input:process.stdin});
    input.once('line',s=>{try{resolve(new URL(s));}catch{reject(Error('Bad handoff'));}input.close();});
    input.once('error',reject);
  });
  async function rpc(method,body){
    const r=await fetch(u.origin+'/api/'+method,{method:'POST',headers:{Origin:u.origin,Authorization:'Bearer '+u.hash.slice('#session='.length),'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(r.status,200,'RPC '+method);return r.json();
  }
  const doc=await rpc('open',{});assert.equal(doc.project.title,'First cut');
  const frame=await rpc('frame',{documentId:doc.documentId,project:doc.project,frame:45,revision:0,requestId:1});
  assert.equal(frame.frame,45);const image=await fetch(u.origin+frame.imageUrl);assert.equal(image.status,200);
  const png=Buffer.from(await image.arrayBuffer());assert.equal(png.subarray(1,4).toString(),'PNG');
  assert.equal(png.readUInt32BE(16),1920);assert.equal(png.readUInt32BE(20),1080);
  process.stdin.destroy();
} else {
  const args=process.argv.slice(2);
  if(args.length!==3)throw Error('Pass: trusted staged bundle, synthetic First cut document, existing export folder');
  const [bundle,project,out]=args.map(x=>path.resolve(x));
  const bridge=await startVerifiedBridge(bundle,['--project',project,'--output-dir',out]);
  await ownWindow(bridge,process.execPath,(node,_,options)=>spawn(node,[file,'--probe'],options));
  await assert.rejects(fetch(bridge.origin));
  console.log('PASS: private pipe, real worker frame 45 (1920×1080 PNG), bridge closed; native window not exercised.');
}
