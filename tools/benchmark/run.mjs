import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { fail,flags,fixtureAt,inspect,newDir,run,sha,writeJSON } from './common.mjs';
import { syncEvidence } from './sync.mjs';

const here=path.dirname(fileURLToPath(import.meta.url)), root=path.resolve(here,'../..');
const backends={remotion:['simple','full','legacy-on','legacy-off'],ass:['simple'],native:['simple','full']};
const allowed=(v)=>Object.entries(backends).some(([b,profiles])=>profiles.some(p=>v===b+':'+p));
export function schedule(variants,warm) {
  if(!Number.isSafeInteger(warm)||warm<0||warm>20||!variants.length||new Set(variants).size!==variants.length||!variants.every(allowed))fail('Unknown, duplicate or unsupported variant, or invalid --warm (0..20)');
  return Array.from({length:warm+1},(_,round)=>variants.map((_,i)=>({round,variant:variants[(i+round)%variants.length]}))).flat();
}
export function summarize(rows,variants,warm) {
  return Object.fromEntries(variants.map(v=>{
    const all=rows.filter(r=>r.variant===v), wins=all.filter(r=>r.status==='verified'&&r.round>0).map(r=>r.wallSeconds).sort((a,b)=>a-b), m=wins.length>>1;
    const valid=all.length===warm+1 && all.every(r=>r.status==='verified');
    return [v,{status:valid?'verified':'incomplete',expectedRuns:warm+1,verifiedRuns:all.filter(r=>r.status==='verified').length,warmMedianSeconds:valid && wins.length?(wins.length%2?wins[m]:(wins[m-1]+wins[m])/2):null,fullTrialCountMet:valid&&warm>=3,failures:all.filter(r=>r.status!=='verified').map(r=>({round:r.round,error:r.error}))}];
  }));
}
function soft(fn){try{return fn();}catch{return null;}}
function executable(name) {
  const choices=path.isAbsolute(name)||name.includes(path.sep)?[name]:process.env.PATH.split(path.delimiter).flatMap(d=>(process.platform==='win32'?(process.env.PATHEXT||'.EXE').split(';'):['']).map(ext=>path.join(d,name+ext)));
  for(const c of choices){try{fs.accessSync(c,fs.constants.X_OK);if(fs.statSync(c).isFile())return fs.realpathSync(c);}catch{/* keep searching */}}
  return null;
}
function uniformTools(){
  const values={};
  for(const key of ['ffmpeg','ffprobe']){
    const chosen=executable(key);if(!chosen)fail('Missing '+key+' on PATH');
    for(const n of [key.toUpperCase(),key.toUpperCase()+'_PATH']){
      if(process.env[n]&&executable(process.env[n])!==chosen)fail('Conflicting '+n+' vs PATH; put the chosen executable on PATH to use it consistently for all adapters and verification.');
      values[n]=chosen;
    }
  }
  return values;
}
function platformInfo(tools){
 const cpus=os.cpus(), rev=soft(()=>run('git',['-C',root,'rev-parse','HEAD']).trim()), ffmpeg=run('ffmpeg',['-version']).split('\n'), ffprobe=run('ffprobe',['-version']).split('\n')[0];
 const src=soft(()=>run('git',['-C',root,'ls-files','-c','-o','--exclude-standard','-z','--','tools/benchmark','experiments/native-render','server.mjs','src','web','package-lock.json']).split('\0').filter(Boolean));
 const digests=Object.fromEntries((src||[]).filter(s=>!s.split('/').includes('target')&&fs.existsSync(path.join(root,s))&&fs.statSync(path.join(root,s)).isFile()).sort().map(s=>[s,sha(path.join(root,s))]));
 return {gitRevision:rev,sourceFilesSha256:digests,host:{platform:os.platform(),release:os.release(),arch:os.arch(),cpuModel:cpus[0]?.model,logicalCPUs:cpus.length,availableParallelism:os.availableParallelism(),totalMemoryBytes:os.totalmem(),cgroupCPU:soft(()=>fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim()),cgroupMemory:soft(()=>fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim()),gpuRenderDevices:soft(()=>fs.readdirSync('/dev/dri').filter(x=>x.startsWith('renderD'))),hardwareAccelerationRequested:false},versions:{node:process.version,executables:tools,nativeBinarySha256:soft(()=>sha(process.env.VERSEMOTION_NATIVE_BIN||path.join(root,'experiments/native-render/target/release/versemotion-native-m0'))),ffmpeg:ffmpeg[0],ffmpegConfiguration:ffmpeg.find(l=>l.startsWith('configuration:'))??null,ffprobe,remotion:soft(()=>JSON.parse(fs.readFileSync(path.join(root,'node_modules/remotion/package.json'),'utf8')).version),rust:soft(()=>run('rustc',['--version']).trim())}};
}
// Only aggregate RSS of descendants. /proc stat enumeration reads process topology, not cli/environment.
// RSS is sampled: short peaks may be missed, shared memory across processes may be counted twice.
function treeRss(pid){
  if(process.platform!=='linux')return null;
  const pmap=new Map();
  for(const id of fs.readdirSync('/proc').filter(s=>/^\d+$/.test(s))){
    const s=soft(()=>fs.readFileSync('/proc/'+id+'/stat','utf8'));if(!s)continue;
    const fields=s.slice(s.lastIndexOf(')')+2).split(' ');pmap.set(+id,+fields[1]);
  }
  if(!pmap.has(pid))return null;const ids=new Set([pid]), queue=[pid];
  while(queue.length){const p=queue.pop();for(const [id,parent] of pmap)if(parent===p&&!ids.has(id)){ids.add(id);queue.push(id);}}
  let kib=0,read=0;for(const id of ids){const value=soft(()=>fs.readFileSync('/proc/'+id+'/status','utf8').match(/^VmRSS:\s+(\d+) kB/m)?.[1]);if(value){kib+=+value;read++;}}
  return read?kib:null;
}
export async function timeAdapter({file,args,logPath,timeout,signal:abortSignal,env={}}){
  const fd=fs.openSync(logPath,'wx'),start=performance.now(), detached=process.platform!=='win32';
  const p=spawn(process.execPath,[file,...args],{cwd:root,stdio:['ignore',fd,fd],env:{...process.env,...env},detached});
  let peak=null,samples=0,timedOut=false,killTimer=null,spawnError=null;
  const poll=()=>{const x=p.pid&&soft(()=>treeRss(p.pid));if(x!=null){peak=Math.max(peak||0,x);samples++;}};
  const signal=sig=>{try{if(detached)process.kill(-p.pid,sig);else p.kill(sig);}catch{/* gone */}};
  const timer=setInterval(poll,200);poll();
  const stop=()=>{signal('SIGTERM');if(!killTimer)killTimer=setTimeout(()=>signal('SIGKILL'),2000);};
  const timeoutTimer=setTimeout(()=>{timedOut=true;stop();},timeout*1000);
  abortSignal?.addEventListener('abort',stop,{once:true});if(abortSignal?.aborted)stop();
  let status,signalName;
  try{[status,signalName]=await new Promise(resolve=>{p.once('error',e=>{spawnError=e.message;});p.once('close',(...a)=>resolve(a));});}
  finally{clearInterval(timer);clearTimeout(timeoutTimer);if(killTimer)clearTimeout(killTimer);abortSignal?.removeEventListener('abort',stop);fs.closeSync(fd);}
  return {wallSeconds:(performance.now()-start)/1000,exitCode:status,signal:signalName,spawnError,timedOut,interrupted:abortSignal?.aborted??false,peakTreeRssKiB:peak,rssSampleCount:samples,rssMethod:peak==null?'unavailable':'Linux /proc sum of adapter + live descendant RSS, sampled 200ms; shared pages may double count; may miss short peaks'};
}
export async function benchmark({manifest,out,variants,warm,timeout,cacheNote}){
  const queue=schedule(variants,warm);manifest=fs.realpathSync(manifest);out=path.resolve(out);
  const f=fixtureAt(manifest), tools=uniformTools();if(!Number.isSafeInteger(timeout)||timeout<=0||timeout>86400)fail('timeout must be 1..86400 seconds');
  newDir(out);const runs=path.join(out,'runs');fs.mkdirSync(runs);
  const report={schemaVersion:1,startedAt:new Date().toISOString(),fixture:f,environment:platformInfo(tools),command:process.argv.slice(2),plannedRuns:queue,cacheNote:cacheNote||'Cold = first process trial per variant. OS/page/compiler/browser caches unmanaged; every warm trial also starts a new process. Do not interpret as fresh-machine cold start.',memoryNote:'Aggregate RSS samples measure each adapter process tree only, not fixture generation or post-run verification.',timingScope:'monotonic adapter process launch through exit incl mux, CLI and adapter-internal checks; runner-level FFprobe, visual and sync checks excluded. See adapter-specific stage timings if emitted.',trials:[],summary:{},decision:'no speed or parity decision made by runner; inspect decoded frames, sync fixture, missing effects and trial count first'};
  function save(){report.summary=summarize(report.trials,variants,warm);writeJSON(path.join(out,'report.tmp.json'),report);fs.renameSync(path.join(out,'report.tmp.json'),path.join(out,'report.json'));}
  save();let idx=0;const failed=new Set(),controller=new AbortController();
  const signals=['SIGINT','SIGTERM'].map(name=>[name,()=>{controller.abort(name);report.interrupted=name;}]);for(const [name,fn] of signals)process.on(name,fn);
  try{for(const {round,variant} of queue) {
    const [backend,profile]=variant.split(':'),label=String(++idx).padStart(2,'0')+'-'+backend+'-'+profile+'-'+(round?'warm'+round:'cold');
    const dir=path.join(runs,label);fs.mkdirSync(dir);const file=path.join(here,backend+'.mjs'),output=path.join(dir,'output.mp4'),args=['--fixture',manifest,'--profile',profile,'--output',output];
    const result={variant,round,trial:label,startedAt:new Date().toISOString(),status:'failed',output:'runs/'+label+'/output.mp4',settings:{width:f.width,height:f.height,fps:f.fps,crf:f.crf,concurrency:f.concurrency,precomputedFeatureHash:f.sha256.features},coverage:profile==='simple'?{included:['caption fade','caption movement'],excluded:['zoom','vignette','pulse','waveform']} : profile==='full'?{requested:['caption fade','caption movement','zoom','vignette','pulse','waveform'],renderedParity:'requires decoded visual comparison'}:{requested:profile,comparableToFull:false},avSync:{status:'not measured',reason:'requires separate marker fixture; stream duration is not sync evidence'}};
    try{
      if(controller.signal.aborted){result.status='skipped';fail('Matrix interrupted by '+String(controller.signal.reason));}
      if(failed.has(variant)){result.status='skipped';fail('Previous trial failed; repeat after correcting failure');}
      if(!fs.existsSync(file)) fail('Adapter missing: '+backend+'.mjs');
      Object.assign(result,await timeAdapter({file,args,logPath:path.join(dir,'process.log'),timeout,signal:controller.signal,env:tools}));
      if(result.exitCode!==0||result.interrupted||result.timedOut||result.spawnError)fail('Adapter failed; see process.log (exit='+result.exitCode+', signal='+result.signal+', timedOut='+result.timedOut+')');
      if(!fs.statSync(output).isFile()||!fs.statSync(output).size)fail('Missing or empty MP4');
      result.probe=inspect(output,f);result.sha256=sha(output);result.wallPerMediaSecond=result.wallSeconds/f.durationSeconds;result.framesPerWallSecond=f.frames/result.wallSeconds;
      if(f.kind==='sync'){result.avSync=syncEvidence(output,f);if(!result.avSync.pass)fail('Flash/impulse A/V sync or presentation timeline check failed');}
      result.status='verified';
    }catch(e){result.error=e.message;failed.add(variant);}
    writeJSON(path.join(dir,'result.json'),result);report.trials.push(result);save();console.log(label+': '+result.status+(result.wallSeconds?' '+result.wallSeconds.toFixed(2)+'s':'')+(result.error?' '+result.error:''));
  }
  }finally{for(const [name,fn] of signals)process.removeListener(name,fn);}
  report.finishedAt=new Date().toISOString();save();return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const a=flags(process.argv.slice(2),['fixture','out','variants','warm','timeout','cache-note']);if(!a.fixture||!a.out||!a.variants)fail('Usage: node tools/benchmark/run.mjs --fixture fixture.json --out fresh-directory --variants remotion:simple,ass:simple [--warm 3] [--timeout 1800]');
  const r=await benchmark({manifest:a.fixture,out:a.out,variants:a.variants.split(','),warm:Number(a.warm??3),timeout:Number(a.timeout??1800),cacheNote:a['cache-note']});if(r.trials.some(t=>t.status!=='verified'))process.exitCode=1;
}
