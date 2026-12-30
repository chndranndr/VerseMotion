// Stage only prebuilt trusted project artifacts. Never installs or publishes.
import * as fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runtime, file, directory, isWithin, hash, command, targetNames} from './runtime.mjs';

const sourceRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const MB=1024*1024;
function text(pathname,max=8*MB){
  if(file(pathname).size>max) throw new Error('metadata too large: '+pathname);
  return fs.readFileSync(pathname,'utf8');
}
function parseLock(lock){
  return lock.split(/^\[\[package\]\]$/m).slice(1).map(block=>({
    name:block.match(/^name = "([^"]+)"$/m)?.[1],version:block.match(/^version = "([^"]+)"$/m)?.[1],
    source:block.match(/^source = "([^"]+)"$/m)?.[1]})).filter(p=>p.name&&p.version);
}
function copyNoticeSources(root, add) {
  const npmLock=path.join(root,'studio/editor/package-lock.json');
  const lock=JSON.parse(text(npmLock)); const npm=[];
  for(const [key,entry] of Object.entries(lock.packages || {})) {
    if(!key || entry.dev || entry.optional) continue;
    if(!/^node_modules\/(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(key)) throw new Error('unexpected runtime npm path');
    const name=key.slice('node_modules/'.length);
    const license=path.join(root,'studio/editor',key,'LICENSE');
    file(license); // require actual license text for the React runtime and its dependencies
    const safe=name.replace(/[\/]/g,'__');
    add(license,'notices/npm/'+safe+'-LICENSE.txt',MB);
    npm.push({name,version:entry.version,license:entry.license||'see notice'});
  }
  if(!npm.some(p=>p.name==='react') || !npm.some(p=>p.name==='react-dom')) throw new Error('editor runtime lock lacks React dependencies');

  const cargoLock=path.join(root,'studio/worker/Cargo.lock');
  const cargo=parseLock(text(cargoLock));
  if(!cargo.some(p=>p.name==='skia-safe' && p.version==='0.90.0')) throw new Error('expected pinned M1 Skia crate in lock');
  const registry=process.env.CARGO_HOME ? path.join(process.env.CARGO_HOME,'registry/src') : null;
  const registries=registry&&fs.existsSync(registry)?fs.readdirSync(registry).map(x=>path.join(registry,x)):[];
  for(const c of cargo) {
    if(!c.source) continue;
    if(!/^[a-z0-9_-]+$/i.test(c.name)||!/^[a-z0-9.+-]+$/i.test(c.version)) throw new Error('unexpected Cargo lock package entry');
    const src=registries.map(base=>path.join(base,c.name+'-'+c.version)).find(dir=>fs.existsSync(path.join(dir,'Cargo.toml')));
    c.license=src?text(path.join(src,'Cargo.toml')).match(/^license = "([^"]+)"$/m)?.[1]||'metadata unavailable':'cache unavailable';
    c.noticeFiles=[];
    if(src) for(const n of fs.readdirSync(src)) {
      if(!/^(LICENSE|COPYING|NOTICE)([._-].*)?$/i.test(n) || !fs.lstatSync(path.join(src,n)).isFile())continue;
      if(!/^[a-z0-9._-]+$/i.test(n)) continue;
      const target='notices/cargo/'+c.name+'-'+c.version+'/'+n;
      add(path.join(src,n),target,MB);c.noticeFiles.push(target);
    }
  }
  add(npmLock,'notices/editor-package-lock.json',8*MB);
  add(cargoLock,'notices/worker-Cargo.lock',8*MB);
  return {npm,cargo,redistributionApproved:false,
    blockers:['Complete exact statically linked Skia binary (including transitive native libraries) notices not available from the M0 cache receipt.',
      'Verify runtime/build dependency distinction and licensing, font and FFmpeg build obligations, and target OS compatibility before external distribution.']};
}

export function stage({root=sourceRoot, worker, out}) {
  root=directory(root);
  const tmp=directory(path.join(root,'.tmp'));
  const target=path.resolve(root,out);
  if(path.dirname(target)!==tmp) throw new Error('output must be a fresh, direct child of the ignored .tmp directory');
  // lstat catches a dangling link just as it catches an existing result.
  try { fs.lstatSync(target); throw new Error('output already exists; refusing overwrite: '+target); }
  catch(e){if(e.code!=='ENOENT')throw e;}
  worker=path.resolve(root,worker);
  const workerName=targetNames().worker;
  if(path.basename(worker)!==workerName) throw new Error('expected trusted built versemotion-worker binary');
  const host=runtime(worker);
  const bridge=directory(path.join(root,'studio/bridge'));
  const dist=directory(path.join(root,'studio/editor/dist'));
  const assets=directory(path.join(dist,'assets'));
  const queue=[];
  function add(src,relative,max=32*MB) {
    const info=file(src);
    if(info.size===0||info.size>max) throw new Error('empty or oversized bundle input: '+src);
    queue.push({src,relative});
  }
  add(worker,'bin/'+workerName,64*MB);
  add(path.join(root,'LICENSE'),'LICENSE.txt',MB);
  add(path.join(dist,'index.html'),'editor/dist/index.html',MB);
  // Only generated Vite JS/CSS. Refuse any unexpected assets instead of copying
  // project media, sourcemaps, config files, credentials, or node_modules.
  if(fs.readdirSync(dist).some(name=>!['index.html','assets'].includes(name)))throw new Error('unexpected editor dist entry');
  const built=fs.readdirSync(assets).sort();
  if(!built.some(n=>n.endsWith('.js')))throw new Error('editor has no built JavaScript');
  for(const n of built){
    if(!/^[a-zA-Z0-9_-]+\.(js|css)$/.test(n))throw new Error('unexpected built editor asset: '+n);
    add(path.join(assets,n),'editor/dist/assets/'+n,8*MB);
  }
  for(const name of ['server.mjs','bridge.js','preview-session.mjs','recovery.mjs','ai-provider.mjs','artwork-provider.mjs'])
    add(path.join(bridge,name),'bridge/'+name,MB);
  for(const name of ['index.mjs','openai.mjs','artwork.mjs'])add(path.join(root,'studio/ai',name),'ai/'+name,MB);
  add(path.join(root,'studio/packaging/launch.mjs'),'launch.mjs',MB);
  add(path.join(root,'studio/packaging/runtime.mjs'),'runtime.mjs',MB);
  const notices=copyNoticeSources(root,add);
  const revision=command('git',['-C',root,'rev-parse','HEAD'],{required:false});
  const scope=host.platform+' '+host.architecture+' local browser preview; not a native installer or distribution-ready artifact';
  // Exclusive mkdir and copy; no destructive cleanup. Manifest written last marks a complete stage.
  fs.mkdirSync(target,{mode:0o700});
  const files={};
  for(const {src,relative} of queue) {
    const dest=path.join(target,relative);
    if(!isWithin(target,dest))throw new Error('unsafe internal destination');
    fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
    fs.copyFileSync(src,dest,fs.constants.COPYFILE_EXCL);
    fs.chmodSync(dest,relative.startsWith('bin/')?0o700:0o600);
    files[relative]={bytes:file(dest).size,sha256:hash(dest)};
  }
  const noticeText='# Local-only package\n\n'+scope+'\n\n'+notices.blockers.map(x=>'- '+x).join('\n')+'\n\nSee LICENSE.txt, manifest.json and notices/ for exact dependency records.\n';
  const noticeFile=path.join(target,'THIRD_PARTY_NOTICES.md');
  fs.writeFileSync(noticeFile,noticeText,{flag:'wx',mode:0o600});
  files['THIRD_PARTY_NOTICES.md']={bytes:file(noticeFile).size,sha256:hash(noticeFile)};
  fs.writeFileSync(path.join(target,'manifest.json'),JSON.stringify({version:1,scope,revision,host,notices,files},null,2)+'\n',{flag:'wx',mode:0o600});
  return target;
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try {
    const args=process.argv.slice(2);
    if(args.length!==4||args[0]!=='--worker'||!args[1]||args[2]!=='--out'||!args[3])throw new Error('usage: node studio/packaging/prepare.mjs --worker /trusted/path/versemotion-worker --out .tmp/bundle-name (create .tmp first)');
    const target=stage({worker:args[1],out:args[3]});
    console.log(JSON.stringify({bundle:target,launch:'node '+JSON.stringify(path.join(target,'launch.mjs'))+' --check',redistributionApproved:false}));
  } catch(err){console.error(err.message);process.exitCode=1;}
}
