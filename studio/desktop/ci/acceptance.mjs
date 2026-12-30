// Host acceptance against generated silence + a single color field, never personal media.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const root = path.join(repo, '.tmp');
const input = path.join(root, 'native-ci-input');
const bundle = path.join(root, 'native-ci-stage');
const evidence = path.join(repo, 'studio-ci-evidence');
const exe = process.platform === 'win32' ? '.exe' : '';
const sha = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

export function verifyRange(probe) {
  const [v] = probe.streams.filter(s => s.codec_type === 'video');
  const [a] = probe.streams.filter(s => s.codec_type === 'audio');
  assert.equal(probe.streams.length, 2);
  assert.equal(v?.codec_name, 'h264');
  assert.equal(v.width, 1920); assert.equal(v.height, 1080);
  assert.equal(v.nb_read_frames, '30'); assert.equal(v.avg_frame_rate, '30/1');
  assert.equal(a?.codec_name, 'aac'); assert.equal(a.sample_rate, '48000');
  for (const s of [v, a]) {
    assert.ok(Math.abs(Number(s.start_time)) < 0.001, 'expected stream start at zero');
    assert.ok(Math.abs(Number(s.duration) - 1) < 0.025, 'expected one-second media');
  }
  return {width: v.width, height: v.height, frames: Number(v.nb_read_frames),
    fps: v.avg_frame_rate, video: v.codec_name, audio: a.codec_name, audioHz: Number(a.sample_rate),
    videoSeconds: Number(v.duration), audioSeconds: Number(a.duration)};
}

function run(bin, args, timeout = 60_000) {
  return execFileSync(bin, args, {cwd: repo, stdio: ['ignore','pipe','inherit'],
    encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, windowsHide: true, timeout}).trim();
}
export function fixture() {
  fs.mkdirSync(root, {recursive: true});
  fs.mkdirSync(input); // Refuse to replace any prior inputs or evidence.
  fs.mkdirSync(path.join(input, 'media'));
  fs.mkdirSync(path.join(input, 'exports'));
  const project = path.join(input, 'first-cut.versemotion.json');
  fs.copyFileSync(path.join(repo,'docs/examples/first-cut.versemotion.json'), project, fs.constants.COPYFILE_EXCL);
  const doc = JSON.parse(fs.readFileSync(project, 'utf8'));
  fs.writeFileSync(path.join(input,'ui.versemotion.json'), JSON.stringify({...doc, title: 'Cobalt Finch'}), {flag:'wx'});
  run('ffmpeg', ['-nostdin','-n','-v','error','-filter_threads','1','-f','lavfi','-i',
    'color=c=navy:s=1920x1080','-frames:v','1','-threads','1', path.join(input,'media','cover.png')]);
  run('ffmpeg', ['-nostdin','-n','-v','error','-f','lavfi','-i',
    'anullsrc=r=48000:cl=mono','-t','3','-c:a','pcm_s16le',path.join(input,'media','track.wav')]);
  return project;
}
export function smoke() {
  fs.mkdirSync(evidence); // Only run in a disposable, clean checkout.
  const host = {platform: process.platform, arch: process.arch, node: process.version,
    head: run('git',['rev-parse','HEAD']), checks: {}, distributionApproved:false,
    nativeGui: process.platform === 'linux' ? 'see separate linux-window evidence' : 'not exercised',
    scope: 'Local source build; no installer, media distribution, API or physical-device test.'};
  const save = () => fs.writeFileSync(path.join(evidence,'host.json'),JSON.stringify(host,null,2)+'\n');
  let current = 'fixture';
  try {
    const project = fixture(); const source = sha(project);
    host.checks.fixture = 'synthetic first cut, navy + silence'; save();
    current = 'version';
    const names = ['worker','desktop'].map((n,i) => path.resolve(repo,
      process.env.CARGO_TARGET_DIR || path.join('studio',n,'target'), i?'debug':'release','versemotion-'+n+exe));
    const [worker,shell] = names;
    const ver = run(shell, ['--version']);
    assert.match(ver, /^VerseMotion Studio native shell \d+\.\d+\.\d+$/);
    host.checks.version = ver;
    current = 'stage';
    process.env.CARGO_HOME ||= path.join(os.homedir(), '.cargo');
    run(process.execPath,['studio/packaging/prepare.mjs','--worker', worker,'--out',bundle]);
    const report = JSON.parse(run(process.execPath,[path.join(bundle,'launch.mjs'),'--check']));
    assert.equal(report.status,'ready'); assert.equal(report.redistributionApproved,false);
    assert.equal(report.host.platform,process.platform); assert.equal(report.host.architecture,process.arch);
    const shipped = 'versemotion-worker'+exe;
    assert.equal(sha(path.join(bundle,'bin',shipped)),sha(worker));
    host.checks.stage = {workerSha256:sha(worker), shellSha256:sha(shell), ffmpeg:report.host.ffmpeg.split('\n')[0],ffprobe:report.host.ffprobe.split('\n')[0]};
    current = 'privatePipe';
    const exports = path.join(input,'exports');
    run(process.execPath,['studio/desktop/smoke-transport.mjs',bundle,project,exports]);
    host.checks.privatePipe = 'opened First cut, worker PNG frame 45 and owner shutdown; not GUI';
    current = 'export';
    const output = path.join(exports,'proof.mp4');
    run(path.join(bundle,'bin',shipped), ['export','--project',project,'--start-frame','30','--end-frame','60','--output',output],90_000);
    const probe = JSON.parse(run('ffprobe',['-v','error','-count_frames','-show_entries',
      'stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames,sample_rate,duration,start_time','-of','json',output]));
    host.checks.export = verifyRange(probe);
    assert.equal(sha(project),source);
    host.checks.sourceUnchanged = true;
  } catch (err) {
    host.failedStep = current; throw err;
  } finally { save(); }
}
if(process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) smoke();
