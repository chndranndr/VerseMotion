import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {analyze,sampleRate} from './features.mjs';
import {fixtureAt,run,inspect} from './common.mjs';
import {createFixture} from './fixture.mjs';
import {syncEvidence} from './sync.mjs';
import {schedule,summarize,timeAdapter} from './run.mjs';

test('rotates one-at-a-time retaining cold and each warm trial',()=>{
 const v=['remotion:simple','ass:simple','native:full'];
 const q=schedule(v,3); assert.equal(q.length,12);
 for(let r=0;r<4;r++){assert.deepEqual(q.filter(x=>x.round===r).map(x=>x.variant),v.map((_,i)=>v[(r+i)%3]));}
 for(const bad of [['ass:full'],['other:simple'],['ass:simple','ass:simple']])assert.throws(()=>schedule(bad,3));
 assert.throws(()=>schedule(v,-1));assert.throws(()=>schedule(v,1.5));
});
test('median never includes missing, failed, or cold runs',()=>{
 const rows=[50,4,9,5].map((wallSeconds,round)=>({round,wallSeconds,status:'verified',variant:'ass:simple'}));
 const get=(r,n=3)=>summarize(r,['ass:simple'],n)['ass:simple'];
 assert.equal(get(rows).warmMedianSeconds,5);assert.equal(get(rows.slice(0,2),1).fullTrialCountMet,false);
 rows[2].status='failed';assert.equal(get(rows).warmMedianSeconds,null);assert.equal(get(rows).failures.length,1);
});
test('silent analysis finite, waveform centered and clipped; intermittent bass varies',()=>{
 const pcm=new Float32Array(sampleRate);
 for(let i=0;i<sampleRate/2;i++)pcm[i]=0.25*Math.sin(2*Math.PI*85*i/sampleRate);
 const f=analyze(pcm,30,30);assert.equal(f.frames.length,30);assert.ok(f.frames[5].bass>0.8);assert.ok(f.frames[25].bass<0.001);
 for(const x of f.frames){assert.equal(x.waveform.length,128);assert.ok(x.bass>=0&&x.bass<=1);assert.ok(x.waveform.every(v=>Number.isFinite(v)&&Math.abs(v)<=1));}
 const s=analyze(new Float32Array(sampleRate),30,30);assert.ok(s.frames.every(f=>f.bass===0&&f.waveform.every(a=>a===0)));
});
test('fixture hashes and decoded flash+PCM oracle, including shifted and stale controls',t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'vm-m0-test-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const dir=path.join(d,'fixture'), font=process.env.VERSEMOTION_BENCH_FONT||'/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
 const opts={dir,font,width:160,height:90,seconds:2,kind:'sync'};
 const f=createFixture(opts), manifest=path.join(dir,'fixture.json'), src=path.join(dir,f.video);
 assert.equal(fixtureAt(manifest).frames,60);assert.throws(()=>createFixture(opts),/exist/i);
 assert.equal(inspect(src,f).video.frames,60);const good=syncEvidence(src,f);assert.equal(good.pass,true);assert.equal(good.events.length,2);
 // A full visualizer profile may grade the white marker down well below mid-gray.
 const dim=path.join(d,'dim.mp4');run('ffmpeg',['-nostdin','-v','error','-n','-i',src,'-vf',"lutyuv=y='16+(val-16)*0.18'",'-c:v','libx264','-c:a','copy',dim]);
 const dimmed=syncEvidence(dim,f);assert.ok(dimmed.roiLuma.peak<104);assert.equal(dimmed.pass,true);
 const shifted=path.join(d,'shifted.mp4');
 run('ffmpeg',['-nostdin','-v','error','-n','-i',src,'-af','adelay=100:all=1,atrim=0:2','-c:v','copy','-c:a','aac',shifted]);
 assert.equal(inspect(shifted,f).video.frames,60);const bad=syncEvidence(shifted,f);assert.equal(bad.pass,false);assert.ok(Math.abs(bad.worstAbsoluteAVOffsetSeconds-.1)<1/30);
 fs.appendFileSync(path.join(dir,'source.lrc'),'tampered');assert.throws(()=>fixtureAt(manifest),/digest/);
});

test('cancelling a subprocess returns promptly and never reports a successful measurement',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vm-m0-cancel-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'wait.mjs');fs.writeFileSync(file,'setInterval(()=>{},1000)');
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort('test'),250);
 try{const r=await timeAdapter({file,args:[],logPath:path.join(dir,'log.txt'),timeout:15,signal:controller.signal});assert.equal(r.interrupted,true);assert.notEqual(r.exitCode,0);assert.ok(r.wallSeconds<6);}finally{clearTimeout(timer);}
});
