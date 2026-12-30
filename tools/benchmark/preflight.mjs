// Read-only diagnostic for the M0 worker. Does not install, download or render.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const usage = 'node tools/benchmark/preflight.mjs [--backend common|ass|remotion|native|all] [--font path.ttf] [--browser path]';
const { values } = parseArgs({ options: {
  backend: {type:'string',default:'all'}, font:{type:'string'}, browser:{type:'string'}, help:{type:'boolean'},
} });
if (values.help) { console.log(usage); process.exit(0); }
if (!['common','ass','remotion','native','all'].includes(values.backend)) { console.error(usage); process.exit(2); }
const has = (name) => values.backend === name || values.backend === 'all';
const checks=[];
const add=(name,ok,detail)=>checks.push({name,ok:Boolean(ok),detail});
const cmd=(program,args)=>{
  const r=spawnSync(program,args,{encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024,windowsHide:true});
  return {ok:r.status===0&&!r.error,stdout:r.stdout||'',detail:r.error?.code||String(r.stderr||r.stdout||`exit ${r.status}`).trim().split(/\r?\n/)[0]};
};
const tool=(program,args)=>{const r=cmd(program,args); add(program,r.ok,r.ok?(r.stdout.trim().split(/\r?\n/)[0]||r.detail):r.detail); return r;};
add('node',true,process.version);
tool('ffmpeg',['-version']);tool('ffprobe',['-version']);
const enc=cmd('ffmpeg',['-hide_banner','-encoders']);
const filters=cmd('ffmpeg',['-hide_banner','-filters']);
for(const name of ['libx264','aac']) add(`encoder:${name}`,enc.ok&&new RegExp(`^\\s*\\S+\\s+${name}\\s`,'m').test(enc.stdout),'FFmpeg encoder inventory');
for(const name of ['testsrc2','anoisesrc',...(has('ass')?['ass']:[])]) add(`filter:${name}`,filters.ok&&new RegExp(`^\\s*\\S+\\s+${name}\\s`,'m').test(filters.stdout),'FFmpeg filter inventory');
const font=values.font || cmd('fc-match',['--format=%{file}','DejaVu Sans']).stdout.trim();
try { if (!font || !statSync(font).isFile()) throw new Error('Pass --font <benchmark TTF>.'); add('font:sha256',true,createHash('sha256').update(readFileSync(font)).digest('hex')); }
catch(e) {add('font:sha256',false,e.message);}
if (has('remotion')) {
  const req = createRequire(resolve('package.json'));
  for (const name of ['remotion','@remotion/cli','@remotion/renderer']) {
    try { const pkg=req(`${name}/package.json`); add(name,true,pkg.version); } catch(e){ add(name,false,`${e.code}: run npm ci in the repository root`); }
  }
  // The pinned 4.0.459 renderer performs this check before selecting a port,
  // including with HTTP serveUrl, because OffthreadVideo requires its proxy.
  try {networkInterfaces(); add('network-interface-enumeration',true,'Node can enumerate host interfaces (addresses not recorded)');}
  catch(e) { add('network-interface-enumeration',false,`${e.code} ${e.syscall||e.info?.syscall||''}; use a host permitting normal interface enumeration`); }
  const platform = process.platform==='win32'?'win64':process.platform==='darwin'?`mac-${process.arch==='arm64'?'arm64':'x64'}`:process.arch==='arm64'?'linux-arm64':'linux64';
  const managed=resolve('node_modules/.remotion/chrome-headless-shell',platform,`chrome-headless-shell-${platform}`);
  const path=values.browser||process.env.VERSEMOTION_BROWSER||['chrome-headless-shell','headless_shell','chrome-headless-shell.exe'].map(s=>resolve(managed,s)).find(existsSync);
  if (!path) add('chromium',false,'Run the locked local Remotion CLI: remotion browser ensure, or pass --browser <executable>.');
  else { const r=cmd(path,['--version']); add('chromium',r.ok,r.ok?(r.stdout.trim().split('\n')[0]||r.detail):r.detail); }
}
if (has('native')) {
  tool('cargo',['--version']);tool('rustc',['--version']);
  const lock='experiments/native-render/Cargo.lock';
  const match=existsSync(lock)&&/\[\[package\]\]\s*name = "skia-safe"\s*version = "([^"]+)"/.exec(readFileSync(lock,'utf8'));
  add('skia-safe:lock',Boolean(match),match?`locked ${match[1]}; availability must be proven with an actual release build`:'Missing skia-safe in the native worker lockfile');
  const binary=process.env.VERSEMOTION_NATIVE_BIN||resolve('experiments/native-render/target/release',`versemotion-native-m0${process.platform==='win32'?'.exe':''}`);
  let regular=false; try {regular=statSync(binary).isFile();} catch {}
  add('native:release-binary',regular,'Build the locked release worker before timing; the subsequent smoke render verifies it starts.');
}
const ok=checks.every(c=>c.ok);
console.log(JSON.stringify({backend:values.backend,platform:process.platform,arch:process.arch,prerequisitesPassed:ok,checks},null,2));
process.exitCode=ok?0:1;
