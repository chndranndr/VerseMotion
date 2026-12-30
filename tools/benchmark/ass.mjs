import { spawnSync } from 'node:child_process';
import { copyFile, readFile, mkdtemp, mkdir, realpath, rm, link, access, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { parseLrc } from '../../scripts/lrc-parser.mjs';

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const centis = (t) => {
  const n = Math.round(t * 100);
  assert(Math.abs(t * 100 - n) < 1e-5, 'ASS only represents centisecond timestamps in this comparison');
  return `${Math.floor(n / 360000)}:${String(Math.floor(n / 6000) % 60).padStart(2,'0')}:${String(Math.floor(n / 100) % 60).padStart(2,'0')}.${String(n % 100).padStart(2,'0')}`;
};
const escapeText = text => {
  // Deliberately fail instead of allowing LRC content to be interpreted as ASS tags.
  assert(typeof text === 'string' && text.trim() && !/[\\{}\x00-\x1f\x7f]/u.test(text), 'M0 simple captions require literal single-line text without ASS delimiters');
  return text;
};

// libass interprets ASS Fontsize as REAL_DIM (ascender - descender), unlike
// CSS font-size in EM units. Translate using the pinned TTF/OTF hhea metrics.
export const sizeRatio = font => {
  assert(font.length >= 12, 'Invalid SFNT font');
  const count = font.readUInt16BE(4);
  assert(12 + count * 16 <= font.length, 'Invalid SFNT table directory');
  const tables = {};
  for (let k=0; k<count; k++) {
    const start = 12 + k*16;
    const tag = font.toString('ascii',start,start+4);
    const offset = font.readUInt32BE(start+8), len = font.readUInt32BE(start+12);
    assert(offset + len <= font.length, 'Invalid SFNT table length');
    if (tag === 'head' || tag === 'hhea') tables[tag] = font.subarray(offset, offset+len);
  }
  assert(tables.head?.length >= 20 && tables.hhea?.length >= 8, 'Font requires head + hhea tables');
  const units = tables.head.readUInt16BE(18), asc = tables.hhea.readInt16BE(4), desc = tables.hhea.readInt16BE(6);
  assert(units > 0 && asc > desc, 'Invalid SFNT metrics');
  return (asc - desc) / units;
};

export function buildAss(f, lyrics, fontRatio = 1) {
  const {width,height,durationSeconds,fontFamily} = f;
  assert([width,height].every(v => Number.isSafeInteger(v) && v>0 && v%2===0), 'Invalid canvas dimensions');
  assert(Number.isFinite(durationSeconds) && durationSeconds>0, 'Invalid fixture duration');
  assert(typeof fontFamily === 'string' && /^[A-Za-z0-9 ._-]{1,96}$/.test(fontFamily), 'Invalid font family');
  assert(Number.isFinite(fontRatio) && fontRatio>0, 'Invalid font scale');
  const px = (n) => +Number(n).toFixed(5);
  const cap = f.caption;
  assert(cap && cap.position === 'center' && /^#[a-f0-9]{6}$/i.test(cap.color), 'Simple profile requires centered RGB captions');
  assert(Number.isFinite(cap.fontSize) && cap.fontSize > 0 && Number.isFinite(cap.movePixels)
    && Number.isSafeInteger(cap.fadeMs) && cap.fadeMs > 0 && Number.isSafeInteger(cap.moveMs) && cap.moveMs > 0, 'Invalid caption parameters');
  const color = '&H00' + cap.color.slice(1).toUpperCase().match(/../g).reverse().join('');
  const size = px(cap.fontSize * fontRatio);
  const x=px(width/2), y=px(height/2), top=px(height/2+cap.movePixels);
  const events = [];
  for (const row of lyrics) {
    const start = row.start, end = Math.min(row.end, durationSeconds);
    if (start >= durationSeconds) continue;
    assert(Number.isFinite(start) && start>=0 && end>start, 'Zero-length/invalid fixture cue');
    assert((end-start)*1000 >= 2*cap.fadeMs-1e-6, 'Short cue cannot express independent fades in M0');
    events.push(`Dialogue: 0,${centis(start)},${centis(end)},Default,,0,0,0,,{\\an5\\fad(${cap.fadeMs},${cap.fadeMs})\\move(${x},${top},${x},${y},0,${cap.moveMs})}${escapeText(row.text)}`);
  }
  assert(events.length, 'No cues within fixture duration');
  return `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes
WrapStyle: 2
YCbCr Matrix: TV.709
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontFamily},${size},${color},${color},&HFF000000,&HFF000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
}

const run = (cmd,args,opts={}) => {
  const result = spawnSync(cmd,args,{encoding:'utf8',maxBuffer:4*1024*1024,...opts});
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${cmd} failed (${result.signal || result.status}): ${result.stderr.slice(-1800)}`);
  return result;
};

async function asset(root, rel) {
  assert(typeof rel === 'string' && rel.length && !path.isAbsolute(rel), 'Fixture asset must be a relative path');
  const p = await realpath(path.resolve(root,rel)), r = path.relative(root,p);
  assert(r && !path.isAbsolute(r) && !r.split(path.sep).includes('..'), 'Asset must resolve inside fixture directory');
  return p;
}

export async function renderAss({fixture,profile,output}) {
  assert(profile === 'simple', 'ASS supports only simple captions; full waveform/pulse/zoom/vignette are not equivalent');
  const src=await realpath(fixture), root=path.dirname(src);
  const f=JSON.parse(await readFile(src,'utf8'));
  assert(Number.isSafeInteger(f.frames) && f.frames > 0 && Number.isSafeInteger(f.fps) && f.fps>0 && Math.abs(f.frames-f.fps*f.durationSeconds)<1e-5, 'Invalid frame count or duration');
  assert(Number.isInteger(f.crf) && f.crf >= 0 && f.crf <= 51, 'Invalid H.264 CRF');
  assert(Number.isInteger(f.concurrency) && f.concurrency>0, 'Invalid concurrency');
  const [v,l,font] = await Promise.all([f.video,f.lrc,f.font].map(k=>asset(root,k)));
  const target=path.resolve(output), parent=path.dirname(target);
  await mkdir(parent,{recursive:true});
  try { await access(target); throw new Error('Refusing to overwrite existing output'); } catch (e) { if(e.code !== 'ENOENT') throw e; }
  const scratch=await mkdtemp(path.join(parent,'.ass-work-'));
  try {
    // Only static names in the filtergraph. No path interpolation or shell.
    await mkdir(path.join(scratch,'fonts'));
    await copyFile(font,path.join(scratch,'fonts','pinned.ttf'));
    await writeFile(path.join(scratch,'caption.ass'),buildAss(f,parseLrc(await readFile(l,'utf8')),sizeRatio(await readFile(font))));
    // Isolate font lookup so a host-installed family can't silently replace the fixture font.
    await writeFile(path.join(scratch,'fonts.conf'),'<fontconfig><dir prefix="relative">fonts</dir><cachedir prefix="relative">font-cache</cachedir></fontconfig>');
    const temp=path.join(scratch,'out.mp4');
    const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg', ffprobe = process.env.FFPROBE_PATH || 'ffprobe';
    const encodeStart = performance.now();
    run(ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-n','-threads',String(f.concurrency),'-i',v,'-map','0:v:0','-map','0:a:0','-filter_threads',String(f.concurrency),'-vf','ass=caption.ass:fontsdir=fonts','-t',String(f.durationSeconds),'-c:v','libx264','-pix_fmt','yuv420p','-crf',String(f.crf),'-preset',f.preset ?? 'medium','-threads',String(f.concurrency),'-c:a','aac','-b:a','128k','-ar','48000',temp],{cwd:scratch,env:{...process.env,FONTCONFIG_FILE:path.join(scratch,'fonts.conf')}});
    const encodeMuxSeconds = (performance.now() - encodeStart) / 1000;
    const {streams}=JSON.parse(run(ffprobe,['-v','error','-count_frames','-show_streams','-of','json',temp]).stdout);
    const video=streams.find(s=>s.codec_type==='video'), audio=streams.find(s=>s.codec_type==='audio');
    assert(video?.codec_name==='h264' && video.pix_fmt==='yuv420p' && video.width===f.width && video.height===f.height && Number(video.nb_read_frames)===f.frames && video.avg_frame_rate===`${f.fps}/1`, 'Video verification failed');
    assert(audio?.codec_name==='aac' && Number.isFinite(Number(audio.duration)) && Math.abs(Number(audio.duration)-f.durationSeconds)<=1/f.fps+0.001,'Audio verification failed');
    // link is atomic and cannot replace a previously complete file.
    await link(temp,target);
    return {backend:'ass',profile:'simple',output:target,frames:f.frames,encodeMuxSeconds,effects:['caption','fade','move'],missingFullEffects:['waveform','bass-pulse','vignette','background-zoom']};
  } finally { await rm(scratch,{recursive:true,force:true}); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const {values} = parseArgs({options:{fixture:{type:'string'},profile:{type:'string'},output:{type:'string'}}});
    assert(values.fixture && values.output && values.profile,'Usage: ass.mjs --fixture manifest.json --profile simple --output /fresh/output.mp4');
    console.log(JSON.stringify(await renderAss(values)));
  } catch(e) { console.error(e.message); process.exitCode=1; }
}
