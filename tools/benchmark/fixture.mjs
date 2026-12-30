import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { parseLrc } from '../../scripts/lrc-parser.mjs';
import { analyze,decode } from './features.mjs';
import { flags,fail,inspect,run,newDir,sha,writeJSON } from './common.mjs';

export function createFixture({dir,kind='noise',width=1920,height=1080,seconds=30,font='/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'}) {
  if(!['noise','bass','sync'].includes(kind)||![width,height].every(v=>Number.isSafeInteger(v)&&v>=64&&v<=3840&&v%2===0)||!Number.isSafeInteger(seconds)||seconds<1||seconds>300) fail('Invalid fixture kind, size or duration');
  if(!dir||!fs.statSync(font).isFile()) fail('Provide a fresh fixture directory and a DejaVu Sans regular TTF via --font');
  const fps=30,frames=seconds*fps;
  newDir(dir);
  const output=path.join(dir,'source.mp4'), video=kind==='sync'?`color=black:s=${width}x${height}:r=30,drawbox=color=white:t=fill:enable='eq(mod(n,30),15)'`:`testsrc2=size=${width}x${height}:rate=30`;
  // A noise reference, a nonmusical intermittent calibration tone, or one brief aligned impulse per second.
  const aud=kind==='noise'?'anoisesrc=sample_rate=48000:amplitude=0.04:seed=19':kind==='bass'?'aevalsrc=0.25*sin(2*PI*85*t)*lt(mod(t\\,1)\\,0.35):s=48000':'aevalsrc=0.8*gte(mod(n\\,48000)\\,24000)*lt(mod(n\\,48000)\\,24240):s=48000';
  run('ffmpeg',['-v','error','-nostdin','-n','-f','lavfi','-i',video,'-f','lavfi','-i',aud,'-t',String(seconds),'-threads','2','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-c:a','aac',output]);
  fs.copyFileSync(font,path.join(dir,'font.ttf'));
  const pad=i=>String(i).padStart(2,'0');
  fs.writeFileSync(path.join(dir,'source.lrc'),Array.from({length:seconds},(_,i)=>'['+pad(Math.floor(i/60))+':'+pad(i%60)+'.00]Frame test '+pad(i)).join('\n')+'\n');
  const parsed=parseLrc(fs.readFileSync(path.join(dir,'source.lrc'),'utf8'));
  if(parsed.length!==seconds||!parsed.every((l,i)=>l.start===i&&Math.min(l.end,seconds)===i+1))fail('Unexpected cue count/timing in generated LRC');
  const started=performance.now(), analysis=analyze(decode(output),fps,frames);
  fs.writeFileSync(path.join(dir,'features.json'),JSON.stringify(analysis)+'\n');
  const analysisSeconds=(performance.now()-started)/1000;
  const f={schemaVersion:1,kind,video:'source.mp4',lrc:'source.lrc',font:'font.ttf',features:'features.json',fontFamily:'DejaVu Sans',width,height,fps,frames,durationSeconds:seconds,crf:23,concurrency:2,caption:{fontSize:64*height/1080,color:'#FFFFFF',position:'center',fadeMs:120,moveMs:180,movePixels:24*height/1080},analysisSeconds,sha256:{}};
  if(kind==='sync') f.markers=Array.from({length:seconds},(_,i)=>({frame:i*fps+15,seconds:i+0.5}));
  for(const k of ['video','lrc','font','features']) f.sha256[k]=sha(path.join(dir,f[k]));
  const source=inspect(output,f);writeJSON(path.join(dir,'source-probe.json'),source);writeJSON(path.join(dir,'fixture.json'),f);return f;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
 const a=flags(process.argv.slice(2),['dir','kind','width','height','seconds','font']);
 const f=createFixture({dir:a.dir,kind:a.kind,width:a.width===undefined?undefined:Number(a.width),height:a.height===undefined?undefined:Number(a.height),seconds:a.seconds===undefined?undefined:Number(a.seconds),font:a.font});
 console.log(JSON.stringify({manifest:path.resolve(a.dir,'fixture.json'),kind:f.kind,frames:f.frames,sha256:f.sha256,analysisSeconds:f.analysisSeconds},null,2));
}
