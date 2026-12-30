// Run from any directory, with the already-built local bundle. No browser is
// spawned automatically; open the loopback URL printed by the bridge.
import {readFileSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {runtime, hash, file, directory, isWithin, targetNames} from './runtime.mjs';
export function verify(bundle){
  bundle=directory(bundle);
  const mpath=path.join(bundle,'manifest.json');
  if(file(mpath).size>2*1024*1024)throw new Error('oversized bundle manifest');
  const manifest=JSON.parse(readFileSync(mpath,'utf8'));
  if(manifest.version!==1||manifest.notices?.redistributionApproved!==false||!manifest.files)throw new Error('unknown or incomplete local bundle');
  for(const required of ['bin/'+targetNames().worker,'bridge/server.mjs','bridge/bridge.js','bridge/preview-session.mjs','bridge/recovery.mjs','bridge/ai-provider.mjs','bridge/artwork-provider.mjs','ai/index.mjs','ai/openai.mjs','ai/artwork.mjs','editor/dist/index.html','launch.mjs','runtime.mjs','LICENSE.txt','THIRD_PARTY_NOTICES.md']) {
    if(!manifest.files[required])throw new Error('incomplete bundle: '+required);
  }
  for(const [rel,expected] of Object.entries(manifest.files)){
    const p=path.resolve(bundle,rel);
    if(/[\\:\x00-\x1f]/.test(rel)||path.isAbsolute(rel)||rel.split('/').some(s=>!s||s==='.'||s==='..')||!isWithin(bundle,p)||realpathSync(p)!==p||
      file(p).size!==expected.bytes||hash(p)!==expected.sha256)throw new Error('local bundle integrity check failed: '+rel);
  }
  const worker=path.join(bundle,'bin/'+targetNames().worker);
  const host=runtime(worker);
  if(host.architecture!==manifest.host.architecture||host.platform!==manifest.host.platform)throw new Error('host differs from package target');
  return {manifest,host};
}
export function argumentsFor(bundle,args){
  const opts={};
  if(args.length%2)throw new Error('expected key/value options');
  for(let i=0;i<args.length;i+=2){
    if(!['--project','--output-dir','--font','--port','--enable-openai','--model','--image-model'].includes(args[i])||args[i] in opts||!args[i+1])throw new Error('invalid or duplicate option: '+args[i]);
    opts[args[i]]=args[i+1];
  }
  if(!opts['--project']||!opts['--output-dir'])throw new Error('provide --project file.versemotion.json and --output-dir existing_directory');
  const project=realpathSync(opts['--project']);const out=directory(path.resolve(opts['--output-dir']));
  if(!project.endsWith('.versemotion.json')||!file(project).isFile())throw new Error('expected saved .versemotion.json project');
  if(isWithin(bundle,out)||isWithin(bundle,project))throw new Error('do not write projects or output inside the application bundle');
  const port=opts['--port']||'0';
  if(!/^\d+$/.test(port)||Number(port)>65535)throw new Error('invalid port number');
  const result=[path.join(bundle,'bridge/server.mjs'),'--project',project,
    '--worker',path.join(bundle,'bin/'+targetNames().worker),'--editor-dir',path.join(bundle,'editor/dist'),
    '--output-dir',out,'--port',port];
  if(opts['--font']) { const font=realpathSync(opts['--font']);file(font);result.push('--font',font); }
  const enabled=opts['--enable-openai'];
  const hasModel=Boolean(opts['--model']||opts['--image-model']);
  if(enabled!==undefined&&enabled!=='true'||Boolean(enabled)!==hasModel)throw new Error('Optional provider requires --enable-openai true and an explicit --model or --image-model.');
  if(enabled){result.push('--enable-openai');for(const k of ['--model','--image-model'])if(opts[k])result.push(k,opts[k]);}
  return result;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const bundle=path.dirname(fileURLToPath(import.meta.url));const args=process.argv.slice(2);
    const {manifest,host}=verify(bundle);
    if(args.length===1&&args[0]==='--check')console.log(JSON.stringify({status:'ready',scope:manifest.scope,host,redistributionApproved:false},null,2));
    else{
      const [server,...pairs]=argumentsFor(bundle,args);
      const {startBridge,parseArgs}=await import(pathToFileURL(server));
      const bridge=await startBridge(parseArgs(pairs));
      console.log(JSON.stringify({url:bridge.url}));
      let stopping=false;
      const stop=async()=>{if(stopping)return;stopping=true;try{await bridge.close();}catch(e){console.error(e.message);process.exitCode=1;}};
      process.once('SIGINT',stop);process.once('SIGTERM',stop);

    }
  }catch(err){console.error(err.message);process.exitCode=1;}
}
