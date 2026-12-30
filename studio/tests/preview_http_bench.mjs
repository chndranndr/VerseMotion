// Compare the exact same synthetic 3s+ project through current and legacy workers.
// Example: node studio/tests/preview_http_bench.mjs PROJECT CURRENT LEGACY EDITOR_DIST
// Use a disposable project folder: the bridge creates/removes snapshot siblings.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {startBridge} from '../bridge/server.mjs';

assert.equal(process.argv.length,6,'Expected project file, current worker, legacy worker, built editor dir');
const [project,current,legacy,editorDir]=process.argv.slice(2).map(x=>path.resolve(x));
const frames=[30,79,3,63,15,6,65,13,41,66,85,18,88,89,80,68,16];
const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'verse-http-bench-'));
const ms=n=>Math.round(n*10)/10;
function percentiles(ns){
  const a=[...ns].sort((x,y)=>x-y),n=a.length;
  return {p50:ms((a[Math.floor((n-1)/2)]+a[Math.ceil((n-1)/2)])/2),
    p95:ms(a[Math.ceil(.95*n)-1])};
}
async function run(worker,mode){
  const b=await startBridge({project,worker,editorDir,outputDir:tmp}),times=[],buffers=[];
  const rpc=async(n,body)=>{
    const r=await fetch(b.origin+'/api/'+n,{method:'POST',headers:{origin:b.origin,authorization:'Bearer '+b.token,
      'content-type':'application/json'},body:JSON.stringify(body)});
    const d=await r.json();assert.equal(r.status,200,d.error);return d;
  };
  let canvas,activeBounds=0;
  try{
    const doc=await rpc('open',{});canvas=doc.project.canvas;
    assert.ok(canvas.width*canvas.height<=1920*1080,'Use a modest synthetic fixture for this microbenchmark');
    for(const [i,frame] of frames.entries()){
      const began=performance.now();
      const d=await rpc('frame',{documentId:doc.documentId,project:doc.project,requestId:i,revision:0,frame});
      assert.equal(d.previewMode,mode);assert.deepEqual([d.requestId,d.revision,d.frame],[i,0,frame]);
      const image=await fetch(b.origin+d.imageUrl);assert.equal(image.status,200);
      assert.equal(image.headers.get('content-type'),'image/png');buffers.push(Buffer.from(await image.arrayBuffer()));
      times.push(performance.now()-began);
      if(d.textBounds?.length)activeBounds++;
    }
  } finally{await b.close();}
  // Decode outside the timed region. Compressed PNGs need not be byte-equal.
  const hashes=buffers.map(input=>{
    const r=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-threads','1','-i','pipe:0',
      '-frames:v','1','-pix_fmt','rgba','-threads','1','-f','hash','-hash','sha256','pipe:1'],{input,timeout:30000});
    assert.equal(r.status,0,r.stderr.toString());return r.stdout.toString().trim();
  });
  return {mode,canvas,coldMs:ms(times[0]),warmMs:percentiles(times.slice(1)),samplesMs:times.map(ms),activeBounds,hashes};
}
try {
  const a=await run(legacy,'one-shot'),b=await run(current,'session');
  assert.deepEqual(b.hashes,a.hashes,'Decoded RGBA must match on every sampled frame');
  delete a.hashes;delete b.hashes;
  console.log(JSON.stringify({metric:'loopback frame POST through complete PNG GET; excludes browser decode/paint',
    sample:'fixed nonsequential seeks, one cold + 16 warm per worker, shared-host microbenchmark',frames,legacy:a,persistent:b,matchedRgba:frames.length},null,2));
}finally{await fs.rm(tmp,{recursive:true,force:true});}
