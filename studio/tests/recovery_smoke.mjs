/* Black-box recovery over real HTTP and a supplied native Studio worker.
 * Uses no source media: the synthetic sample's missing assets stay explicitly missing.
 * The editor is a minimal shell, not a browser UI test. Focus is launcher crash safety. */
import * as fs from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const [flag,worker]=process.argv.slice(2);
assert.equal(flag,'--worker','Usage: node studio/tests/recovery_smoke.mjs --worker FILE');assert.ok(worker);
const root=fileURLToPath(new URL('../../',import.meta.url));
const example=path.join(root,'docs/examples/first-cut.versemotion.json');
const temp=await fs.mkdtemp(path.join(tmpdir(),'versemotion-crash-test-'));
let running;
try{
  for(const name of ['projects','shell','exports','scratch'])await fs.mkdir(path.join(temp,name));
  const project=path.join(temp,'projects','opening.versemotion.json'),shell=path.join(temp,'shell');
  await fs.copyFile(example,project);
  await fs.writeFile(path.join(shell,'index.html'),'<html><head></head><body>fixture</body></html>');
  const original=await fs.readFile(project);
  async function launch(){
    const child=spawn(process.execPath,[path.join(root,'studio/bridge/server.mjs'),'--project',project,'--worker',path.resolve(worker),
      '--editor-dir',shell,'--output-dir',path.join(temp,'exports')],{stdio:['ignore','pipe','pipe'],env:{...process.env,TMPDIR:path.join(temp,'scratch')}});
    const closed=once(child,'close');running={child,closed};
    const lines=createInterface({input:child.stdout});let timer;
    try{
      const [line]=await Promise.race([once(lines,'line'),closed.then(([code])=>{throw Error('Bridge exited; code '+code);}),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Bridge startup timed out')),10_000);})]);
      const url=new URL(JSON.parse(line).url),token=new URLSearchParams(url.hash.slice(1)).get('session');
      return async(method,body={})=>{
        const r=await fetch(url.origin+'/api/'+method,{method:'POST',headers:{Origin:url.origin,Authorization:'Bearer '+token,
          'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10_000)});
        return {status:r.status,data:await r.json()};
      };
    }finally{clearTimeout(timer);lines.close();}
  }
  async function kill(signal){running.child.kill(signal);await running.closed;running=null;}
  let api=await launch(), opened=await api('open');assert.equal(opened.status,200);
  const one=opened.data,modified={...one.project,title:'Recovered native edit'};
  assert.equal((await api('saveRecovery',{documentId:one.documentId,revision:3,project:modified})).status,200);
  const invalid={...modified,canvas:{...modified.canvas,fps:0}};
  assert.equal((await api('saveRecovery',{documentId:one.documentId,revision:4,project:invalid})).status,422);
  await kill('SIGKILL');
  assert.deepEqual(await fs.readFile(project),original);
  api=await launch();opened=await api('open');assert.equal(opened.status,200);
  const d={documentId:opened.data.documentId};assert.notEqual(d.documentId,one.documentId);assert.equal(opened.data.project.title,'First cut');
  const status=await api('recoveryStatus',d);assert.equal(status.data.state,'available');assert.equal(status.data.revision,3);
  const recovered=await api('recover',d);assert.equal(recovered.status,200);assert.equal(recovered.data.project.title,modified.title);
  assert.deepEqual(recovered.data.missingAssetIds.sort(),['cover','track']);
  assert.deepEqual(await fs.readFile(project),original);
  assert.equal((await api('save',{...d,revision:0,project:recovered.data.project})).status,200);
  assert.equal((await api('recoveryStatus',d)).data.state,'none');
  assert.equal(JSON.parse(await fs.readFile(project)).title,modified.title);
  // Same launcher, new browser edit history: a high old save revision must
  // not lock out a freshly opened editor. Retired documents cannot write.
  const eight={...recovered.data.project,title:'Revision eight'};
  assert.equal((await api('save',{...d,revision:8,project:eight})).status,200);
  assert.equal((await api('open')).data.documentId,d.documentId);
  const fresh=await api('reopen',{});assert.equal(fresh.status,200);assert.notEqual(fresh.data.documentId,d.documentId);
  assert.equal((await api('save',{...d,revision:9,project:eight})).status,404);
  const oneAfterReload={...eight,title:'First edit after reopening'};
  assert.equal((await api('save',{documentId:fresh.data.documentId,revision:1,project:oneAfterReload})).status,200);
  assert.equal(JSON.parse(await fs.readFile(project)).title,oneAfterReload.title);
  await kill('SIGTERM');
  console.log('PASS: real worker rejects invalid edit; journal survives SIGKILL and changed session; validated recovery preserves missing assets and original until explicit Save; same-launcher reopen accepts fresh revision 1 and rejects retired handle.');
}finally{
  if(running){running.child.kill('SIGKILL');await running.closed.catch(()=>{});}
  await fs.rm(temp,{recursive:true,force:true});
}
