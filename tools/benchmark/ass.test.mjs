import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { access, copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildAss, renderAss } from './ass.mjs';

const base={width:1920,height:1080,durationSeconds:30,fontFamily:'DejaVu Sans',caption:{fontSize:64,fadeMs:120,moveMs:180,movePixels:24,position:'center',color:'#FFFFFF'}};
test('script represents centered fade + lift, trims final LRC tail, preserves punctuation',()=>{
  const s=buildAss(base,[{start:29,end:37,text:'Frame, the last'}]);
  assert.match(s,/0:00:29\.00,0:00:30\.00/);
  assert.ok(s.includes('\\an5\\fad(120,120)\\move(960,564,960,540,0,180)'));
  assert.match(s,/}Frame, the last\n/);
  assert.match(s,/Style: Default,DejaVu Sans,64,/);
});
test('unsupported times, overlapping duplicate timestamps and ASS control text fail rather than change input',()=>{
  for(const cue of [{start:0.001,end:1,text:'valid'}, {start:0,end:0,text:'empty'}, {start:0,end:1,text:'{\\b1}Hi'},{start:0,end:1,text:'x\\Ny'},{start:0,end:0.15,text:'short'}]){
    assert.throws(()=>buildAss(base,[cue]));
  }
});
test('ASS never reports full-effect parity',async()=>{
  await assert.rejects(()=>renderAss({fixture:'/missing',profile:'full',output:'never.mp4'}),/only simple captions/);
});
const ff = process.env.FFMPEG_PATH || 'ffmpeg', probe=process.env.FFPROBE_PATH || 'ffprobe';
const cmd=(exe,args,extra={})=>{
  const r=spawnSync(exe,args,{maxBuffer:16*1024*1024,...extra});
  assert.equal(r.status,0,`${r.error || ''} ${r.stderr?.toString().slice(-1600)}`);
  return r.stdout;
};
test('real FFmpeg export paints only timed captions, muxes AAC, and refuses overwrite',async(t)=>{
  const font=process.env.VERSEMOTION_TEST_FONT || '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
  try { await access(font); } catch {t.skip('Set VERSEMOTION_TEST_FONT to the DejaVu Sans Regular TTF');return;}
  if(spawnSync(ff,['-version']).status!==0||spawnSync(probe,['-version']).status!==0){t.skip('FFmpeg/FFprobe required');return;}
  const dir=await mkdtemp(path.join(tmpdir(),'versemotion ASS test '));
  try {
    await copyFile(font,path.join(dir,'font.ttf'));
    const source = path.join(dir,'video.mp4');
    cmd(ff,['-hide_banner','-loglevel','error','-nostdin','-f','lavfi','-i','color=black:s=384x216:r=30','-f','lavfi','-i','anullsrc=r=48000:cl=mono','-t','2','-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-c:a','aac',source]);
    await writeFile(path.join(dir,'text.lrc'),'[00:00.00]FIRST\n[00:01.00]SECOND\n');
    const fixture=path.join(dir,'fixture.json'),output=path.join(dir,'out.mp4');
    await writeFile(fixture,JSON.stringify({...base,caption:{...base.caption,fontSize:12.8,movePixels:4.8},width:384,height:216,fps:30,frames:60,durationSeconds:2,crf:23,concurrency:2,video:'video.mp4',lrc:'text.lrc',font:'font.ttf'}));
    const result=await renderAss({fixture,profile:'simple',output});
    assert.equal(result.frames,60);
    const samples=cmd(ff,['-loglevel','error','-threads','2','-i',output,'-vf',"select='eq(n,0)+eq(n,7)+eq(n,30)+eq(n,37)'",'-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo','pipe:1']);
    const size=384*216;assert.equal(samples.byteLength,size*4);
    const ink=Array.from({length:4},(_,i)=>samples.subarray(i*size,(i+1)*size).filter(x=>x>90).length);
    assert.ok(ink[0]===0 && ink[1]>15 && ink[2]===0 && ink[3]>15, 'Expected no ink at cue boundaries and distinct ink after the fade: '+ink);
    const before=await readFile(output);
    await assert.rejects(()=>renderAss({fixture,profile:'simple',output}),/overwrite/);
    assert.deepEqual(await readFile(output),before);
  } finally {await rm(dir,{force:true,recursive:true});}
});
