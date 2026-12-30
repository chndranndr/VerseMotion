// M0 only: invoke the prebuilt, CPU Skia worker. No Cargo build or dependency
// download is hidden in the measured export. Publish by hard link (never overwrite).
import { parseArgs } from 'node:util';
import { constants } from 'node:fs';
import { access, link, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseLrc } from '../../scripts/lrc-parser.mjs';

function invoke(command, args, input, capture = false) {
  return new Promise((resolve, reject) => {
    const p = spawn(command, args, {stdio: ['pipe', capture ? 'pipe' : 'inherit', 'inherit'], shell: false});
    let stdout = '';
    if (capture) p.stdout.setEncoding('utf8').on('data', s => { stdout += s; if (stdout.length > 1024 * 1024) p.kill(); });
    p.once('error', reject);
    p.once('close', (code, sig) => code === 0 ? resolve(stdout) : reject(new Error(command + ' exited ' + (sig ?? code))));
    p.stdin.on('error', e => { if (e.code !== 'EPIPE') reject(e); });
    p.stdin.end(input);
  });
}

// The native prototype implements only the frozen M0 design. Reject differing
// settings instead of quietly benchmarking a simpler or different picture.
export function checkScene(f) {
  const cap = f.caption, scale = f.height / 1080;
  const near = (a,b) => Number.isFinite(a) && Math.abs(a-b) <= 1e-6;
  if (!cap || f.fontFamily !== 'DejaVu Sans' || cap.position !== 'center' ||
      cap.color?.toUpperCase() !== '#FFFFFF' || !near(cap.fontSize,64*scale) ||
      !near(cap.movePixels,24*scale) || cap.fadeMs !== 120 || cap.moveMs !== 180 ||
      (f.preset ?? 'medium') !== 'medium') {
    throw new Error('Unsupported M0 native caption, font or encoding preset; use canonical fixture settings');
  }
}

export async function run({fixture, output, profile}) {
  if (!fixture || !output || !['simple','full'].includes(profile)) throw new Error('usage: node tools/benchmark/native.mjs --fixture fixture.json --profile simple|full --output fresh/output.mp4');
  const manifestPath = await realpath(fixture);
  const base = path.dirname(manifestPath);
  const dest = path.resolve(output);
  await mkdir(path.dirname(dest), {recursive:true});
  try { await lstat(dest); throw new Error('Refusing existing output: ' + dest); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  const f = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (f.schemaVersion !== 1 || !Number.isSafeInteger(f.frames) || f.frames <= 0 ||
      !Number.isInteger(f.fps) || f.fps < 1 || !Number.isFinite(f.durationSeconds) || Math.abs(f.frames/f.fps-f.durationSeconds)>1e-6) throw new Error('Invalid fixture timing/version');
  checkScene(f);
  async function asset(key) {
    if (typeof f[key] !== 'string' || !f[key] || path.isAbsolute(f[key])) throw new Error('Invalid relative ' + key);
    const resolved = await realpath(path.resolve(base,f[key]));
    const rel = path.relative(base,resolved);
    if (!rel || rel.startsWith('..'+path.sep) || rel === '..' || path.isAbsolute(rel) || !(await stat(resolved)).isFile()) throw new Error('Asset outside fixture or not a file: '+key);
    return resolved;
  }
  const [video,font,lrc] = await Promise.all(['video','font','lrc'].map(asset));
  const endUs = Math.round(1e6*f.frames/f.fps);
  const cues = parseLrc(await readFile(lrc,'utf8')).map(({start,end,text}) => ({
    startUs: Math.round(1e6*start), endUs: Math.min(endUs,Math.round(1e6*end)), text,
  })).filter(c => c.startUs < c.endUs);
  const binary = process.env.VERSEMOTION_NATIVE_BIN || fileURLToPath(new URL('../../experiments/native-render/target/release/versemotion-native-m0'+(process.platform==='win32'?'.exe':''),import.meta.url));
  await access(binary,constants.X_OK).catch(() => {throw new Error('Build the release worker first: cargo build --release --locked --manifest-path experiments/native-render/Cargo.toml');});
  const folder = await mkdtemp(path.join(path.dirname(dest),'.native-m0-'));
  const tmp = path.join(folder,'export.mp4');
  try {
    const job = {ffmpeg:process.env.FFMPEG||'ffmpeg',profile,video,font,output:tmp,width:f.width,height:f.height,frames:f.frames,fps:f.fps,crf:f.crf,concurrency:f.concurrency,cues,features:profile==='full'?await asset('features'):null};
    await invoke(binary,[],JSON.stringify(job));
    const probe = JSON.parse(await invoke(process.env.FFPROBE||'ffprobe',[
      '-v','error','-count_frames','-show_streams','-of','json',tmp],undefined,true));
    const v=probe.streams?.find(s => s.codec_type==='video'), a=probe.streams?.find(s=>s.codec_type==='audio');
    if (v?.codec_name!=='h264'||v.pix_fmt!=='yuv420p'||v.width!==f.width||v.height!==f.height||
        v.avg_frame_rate!==f.fps+'/1'||Number(v.nb_read_frames)!==f.frames||a?.codec_name!=='aac'||
        !(Math.abs(Number(a.duration)-f.durationSeconds)<=1/f.fps)) throw new Error('Native export failed stream validation');
    await link(tmp,dest);
    console.log(JSON.stringify({backend:'rust-skia-ffmpeg',profile,output:dest,frames:f.frames,codec:v.codec_name,audio:a.codec_name}));
  } finally { await rm(folder,{force:true,recursive:true}); }
}

if (path.resolve(process.argv[1]||'')===fileURLToPath(import.meta.url)) {
  try { const {values} = parseArgs({options:{fixture:{type:'string'},output:{type:'string'},profile:{type:'string'}}}); await run(values); }
  catch(e) {console.error(e.message);process.exitCode=1;}
}
