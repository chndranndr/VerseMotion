import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {stage} from './prepare.mjs';
import {verify,argumentsFor} from './launch.mjs';
import {checkArchitecture,targetNames} from './runtime.mjs';

const scripts=path.dirname(fileURLToPath(import.meta.url));
function fixture(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'studio-package-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(relative,content)=>{
    const f=path.join(root,relative);fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,content);
  };
  fs.mkdirSync(path.join(root,'.tmp'));
  const worker=path.join(root,targetNames().worker);
  fs.copyFileSync(process.platform==='win32'?path.join(process.env.SystemRoot,'System32/where.exe'):'/usr/bin/true',worker);fs.chmodSync(worker,0o700);
  put('LICENSE','test fixture, not an application');
  put('studio/editor/dist/index.html','<html><script src="/assets/index-abc.js"></script></html>');
  put('studio/editor/dist/assets/index-abc.js','console.log("local");');
  put('studio/editor/dist/assets/index-def.css','div{color:blue}');
  put('studio/editor/package-lock.json',JSON.stringify({packages: {
    'node_modules/react':{version:'19.2.3',license:'MIT'},
    'node_modules/react-dom':{version:'19.2.3',license:'MIT'}
  }}));
  put('studio/editor/node_modules/react/LICENSE','fixture MIT notice');
  put('studio/editor/node_modules/react-dom/LICENSE','fixture MIT notice');
  put('studio/worker/Cargo.lock','[[package]]\nname = "skia-safe"\nversion = "0.90.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n');
  put('studio/bridge/server.mjs','console.log("example entry");');
  put('studio/bridge/bridge.js','console.log("example client");');
  for(const name of ['preview-session.mjs','recovery.mjs','ai-provider.mjs','artwork-provider.mjs'])put('studio/bridge/'+name,'export const fixture = true;');
  put('studio/bridge/experimental.mjs','console.log("not shipped");');
  put('studio/bridge/bridge.test.mjs','console.log("not shipped");');
  put('studio/ai/index.mjs','export const fixture = true;');
  put('studio/ai/openai.mjs','export const fixture = true;');
  put('studio/ai/artwork.mjs','export const fixture = true;');
  put('personal-api-key.txt','do not bundle');
  put('song.wav','not bundled');
  for(const n of ['launch.mjs','runtime.mjs'])put('studio/packaging/'+n,fs.readFileSync(path.join(scripts,n)));
  return {root,worker,put};
}
test('stage allowlisted files, notices, versions and hashes; no incidental files',t=>{
  const {root,worker}=fixture(t);
  const bundle=stage({root,worker,out:'.tmp/Fresh Bundle'});
  const {manifest}=verify(bundle);
  assert.equal(manifest.notices.redistributionApproved,false);
  assert.ok(manifest.files['notices/npm/react-LICENSE.txt']);
  assert.ok(manifest.files['bridge/bridge.js']);
  assert.ok(manifest.files['ai/index.mjs']);
  assert.ok(manifest.files['ai/openai.mjs']);
  assert.ok(manifest.host.ffmpeg.includes('ffmpeg version'));
  assert.equal(manifest.files['bridge/bridge.test.mjs'],undefined);
  assert.equal(fs.existsSync(path.join(bundle,'song.wav')),false);
  assert.equal(fs.existsSync(path.join(bundle,'personal-api-key.txt')),false);
  const before=fs.readFileSync(path.join(bundle,'manifest.json'));
  assert.throws(()=>stage({root,worker,out:'.tmp/Fresh Bundle'}),/refusing overwrite/);
  assert.deepEqual(fs.readFileSync(path.join(bundle,'manifest.json')),before);
  const result=JSON.parse(execFileSync(process.execPath,[path.join(bundle,'launch.mjs'),'--check'],{encoding:'utf8',cwd:os.tmpdir()}));
  assert.equal(result.status,'ready');
  fs.writeFileSync(path.join(bundle,'editor/dist/assets/index-abc.js'),'changed');
  assert.throws(()=>verify(bundle),/integrity check failed/);
});
test('out-of-root, nested output, symlink and existing file rejected before staging',t=>{
  const {root,worker,put}=fixture(t);
  put('.tmp/existing','keep forever');
  fs.symlinkSync(root,path.join(root,'.tmp/linked'),process.platform==='win32'?'junction':'dir');
  for(const out of ['outside','../outside','.tmp/nested/new','.tmp/existing','.tmp/linked'])
    assert.throws(()=>stage({root,worker,out}),/output/);
  assert.equal(fs.readFileSync(path.join(root,'.tmp/existing'),'utf8'),'keep forever');
  assert.equal(fs.lstatSync(path.join(root,'.tmp/linked')).isSymbolicLink(),true);
});
test('reject unexpected media artifacts and symlinked editor assets before making output',t=>{
  const {root,worker,put}=fixture(t); put('studio/editor/dist/assets/hidden.wav','secret');
  assert.throws(()=>stage({root,worker,out:'.tmp/a'}),/unexpected built editor asset/);
  fs.unlinkSync(path.join(root,'studio/editor/dist/assets/hidden.wav'));
  // Windows without Developer Mode may disallow creating file symlinks. A
  // junction named like an allowlisted JS asset exercises the same refusal.
  if(process.platform==='win32')fs.symlinkSync(root,path.join(root,'studio/editor/dist/assets/leak.js'),'junction');
  else fs.symlinkSync(path.join(root,'personal-api-key.txt'),path.join(root,'studio/editor/dist/assets/leak.js'));
  assert.throws(()=>stage({root,worker,out:'.tmp/b'}),/regular nonsymlink/);
  assert.deepEqual(fs.readdirSync(path.join(root,'.tmp')),[]);
});
test('refuse incomplete npm runtime license and mismatched worker binary',t=>{
  const {root,worker}=fixture(t);
  fs.unlinkSync(path.join(root,'studio/editor/node_modules/react/LICENSE'));
  assert.throws(()=>stage({root,worker,out:'.tmp/a'}),/LICENSE/);
  const bytes=fs.readFileSync(worker);if(process.platform==='win32')bytes.writeUInt16LE(0xaa64,bytes.readUInt32LE(60)+4);
  else bytes[18]=0xff;fs.writeFileSync(worker,bytes);
  assert.throws(()=>stage({root,worker,out:'.tmp/b'}),/(ELF|PE) architecture/);
  assert.deepEqual(fs.readdirSync(path.join(root,'.tmp')),[]);
});

test('require complete runtime allowlist before stage and reject a missing manifest entry',t=>{
  const {root,worker}=fixture(t);
  const required=['bridge/preview-session.mjs','bridge/recovery.mjs','bridge/ai-provider.mjs','bridge/artwork-provider.mjs','ai/index.mjs','ai/openai.mjs','ai/artwork.mjs'];
  const bundle=stage({root,worker,out:'.tmp/complete'});
  const mp=path.join(bundle,'manifest.json');
  const original=fs.readFileSync(mp,'utf8');
  for(const relative of required) {
    const manifest=JSON.parse(original);
    assert.ok(manifest.files[relative]);
    delete manifest.files[relative];
    fs.writeFileSync(mp,JSON.stringify(manifest));
    assert.throws(()=>verify(bundle),new RegExp('incomplete bundle: '+relative));
  }
  fs.writeFileSync(mp,original);
  assert.doesNotThrow(()=>verify(bundle));
  assert.equal(fs.existsSync(path.join(bundle,'bridge/experimental.mjs')),false);
  fs.unlinkSync(path.join(root,'studio/bridge/preview-session.mjs'));
  assert.throws(()=>stage({root,worker,out:'.tmp/incomplete'}),/preview-session\.mjs/);
  assert.equal(fs.existsSync(path.join(root,'.tmp/incomplete')),false);
});

test('target-specific worker/shell names and real PE64 characteristics, not just MZ',()=>{
  assert.deepEqual(targetNames('win32','x64'),{worker:'versemotion-worker.exe',desktop:'versemotion-desktop.exe'});
  assert.equal(targetNames('linux','x64').worker,'versemotion-worker');
  assert.throws(()=>targetNames('win32','arm64'),/unsupported/);
  const pe=Buffer.alloc(320); pe.write('MZ');pe.writeUInt32LE(128,60);
  pe.writeUInt32LE(0x4550,128);pe.writeUInt16LE(0x8664,132);pe.writeUInt16LE(1,134);pe.writeUInt16LE(112,148);
  pe.writeUInt16LE(2,150);pe.writeUInt16LE(0x20b,152);
  assert.doesNotThrow(()=>checkArchitecture(pe,'win32','x64'));
  for(const [offset,value] of [[60,0xff],[128,0],[132,0x4c],[134,0],[149,0xff],[150,0],[151,0x20],[153,1]]) {
    const b=Buffer.from(pe);b[offset]=value;
    // Mismatch in pointer/CPU/image type/optional header must reject before running a worker.
    assert.throws(()=>checkArchitecture(b,'win32','x64'),/PE architecture/);
  }
  assert.throws(()=>checkArchitecture(pe.subarray(0,100),'win32','x64'),/PE architecture/);
});

 test('optional provider launcher flags require explicit enablement and never accept a key',t=>{
  const {root,worker,put}=fixture(t);
  const bundle=stage({root,worker,out:'.tmp/optional-provider'});
  put('project.versemotion.json','{}');fs.mkdirSync(path.join(root,'outputs'));
  const common=['--project',path.join(root,'project.versemotion.json'),'--output-dir',path.join(root,'outputs')];
  assert.ok(!argumentsFor(bundle,common).includes('--enable-openai'));
  const args=argumentsFor(bundle,[...common,'--enable-openai','true','--image-model','gpt-image-example']);
  assert.deepEqual(args.slice(-3),['--enable-openai','--image-model','gpt-image-example']);
  for(const extra of [['--image-model','gpt-image-example'],['--enable-openai','true'],['--enable-openai','false','--model','test'],['--api-key','never-allowed']])
    assert.throws(()=>argumentsFor(bundle,[...common,...extra]));
 });
