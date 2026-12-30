import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const fail = message => { throw new Error(message); };
export const readJSON = file => JSON.parse(fs.readFileSync(file, 'utf8'));
export const writeJSON = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
export function sha(file) {
  const hash=createHash('sha256'),fd=fs.openSync(file,'r'),buf=Buffer.allocUnsafe(1<<20);
  try{let n;while((n=fs.readSync(fd,buf,0,buf.length,null))>0)hash.update(buf.subarray(0,n));}finally{fs.closeSync(fd);}
  return hash.digest('hex');
}
export function flags(argv, allowed) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.slice(2), val = argv[i + 1];
    if (!argv[i]?.startsWith('--') || !allowed.includes(key) || val == null || val.startsWith('--') || key in out) fail('Invalid or repeated option ' + argv[i]);
    out[key] = val;
  }
  return out;
}
export function run(cmd, args, {binary=false, maxBuffer=64*1024*1024}={}) {
  const p=spawnSync(cmd, args, {encoding:binary?null:'utf8',maxBuffer});
  if(p.error || p.status !== 0) fail(cmd + ' failed: ' + (p.error?.message || String(p.stderr).slice(-1800)));
  return p.stdout;
}
export function probe(file) {
  return JSON.parse(run('ffprobe',['-v','error','-count_frames','-show_streams','-show_format','-of','json',file]));
}
export function inspect(file, f) {
  const p = probe(file), v = p.streams.filter(s=>s.codec_type==='video'), a=p.streams.filter(s=>s.codec_type==='audio');
  if(v.length!==1 || a.length!==1 || p.streams.length!==2) fail('Expected exactly one video and one audio stream');
  const [n,d]=v[0].avg_frame_rate.split('/').map(Number);
  if(v[0].codec_name!=='h264'||v[0].width!==f.width||v[0].height!==f.height|| n/d!==f.fps || Number(v[0].nb_read_frames)!==f.frames) fail('Unexpected video codec, dimensions, fps, or decoded frame count');
  const ad=Number(a[0].duration);
  if(a[0].codec_name!=='aac'||!(Math.abs(ad-f.durationSeconds)<=1/f.fps+0.001)) fail('Unexpected audio codec or duration: '+ad);
  return {video:{codec:v[0].codec_name,width:v[0].width,height:v[0].height,fps:n/d,frames:Number(v[0].nb_read_frames),pixelFormat:v[0].pix_fmt,startTime:Number(v[0].start_time),colorSpace:v[0].color_space ?? null}, audio:{codec:a[0].codec_name,duration:ad,startTime:Number(a[0].start_time),sampleRate:Number(a[0].sample_rate)}, sizeBytes:fs.statSync(file).size};
}
export function fixtureAt(manifest) {
  const root=fs.realpathSync(path.dirname(manifest)), f=readJSON(manifest);
  if (f.schemaVersion!==1||!['width','height','fps','frames','durationSeconds'].every(k=>Number.isSafeInteger(f[k])&&f[k]>0)||f.fps*f.durationSeconds!==f.frames) fail('Invalid fixture metadata');
  for (const key of ['video','lrc','font','features']) {
    if (!f[key] || path.isAbsolute(f[key])) fail('Invalid fixture file for '+key);
    const file=fs.realpathSync(path.join(root,f[key]));
    const rel=path.relative(root,file);
    if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||sha(file)!==f.sha256[key]) fail('Invalid fixture digest/path for '+key);
  }
  return f;
}
export function newDir(dir) {
  fs.mkdirSync(path.dirname(dir), {recursive:true}); fs.mkdirSync(dir); // must be fresh, never overwrite
}
