import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {crc32,deflateSync} from 'node:zlib';
import {createArtworkProvider} from './artwork-provider.mjs';

const project=JSON.parse(await fs.readFile(new URL('../../docs/examples/first-cut.versemotion.json',import.meta.url)));
const scope={project,documentId:'fixture',revision:4,sceneId:'opening',layerId:'background',size:'1024x1024',prompt:'Indigo mountains at dawn.'};
function png(broken=false){
  const chunk=(type,b)=>{const name=Buffer.from(type),o=Buffer.alloc(12+b.length);o.writeUInt32BE(b.length);name.copy(o,4);b.copy(o,8);o.writeUInt32BE(crc32(o.subarray(4,-4)),o.length-4);return o;};
  const header=Buffer.alloc(13);header.writeUInt32BE(1024);header.writeUInt32BE(1024,4);header[8]=8;header[9]=2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('tEXt',Buffer.from('comment\0private-fixture-metadata')),chunk('IDAT',broken?Buffer.from('bad-pixels'):deflateSync(Buffer.alloc(1024*(1024*3+1)))),chunk('IEND',Buffer.alloc(0))]);
}
const reply=(bytes=png())=>Response.json({data:[{b64_json:bytes.toString('base64')}]});
const denied=(p,status)=>assert.rejects(p,e=>e.status===status);
async function fixture(t,opts={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vm-art-test-'));
 const root=path.join(dir,'project'),scratch=path.join(dir,'private');await fs.mkdir(root);await fs.mkdir(scratch);
 let clock=1_000,drift=false,doc='fixture',calls=[],caps=new Map(),allow=true;
 await fs.writeFile(path.join(root,'user-project.json'),JSON.stringify(project));await fs.writeFile(path.join(root,'original.txt'),'untouched');
 const art=createArtworkProvider({config:opts.disabled?undefined:{enabled:true,model:'gpt-image-1',apiKey:'fixture-only',
   fetchImpl:async(url,init)=>{calls.push({url,body:JSON.parse(init.body)});return opts.fetchImpl?opts.fetchImpl(url,init):reply();}},
   scratch,state:()=>({documentId:doc,projectRoot:root,baseHash:'base'}),now:()=>clock,
   assertDisk:async()=>{if(drift)throw Object.assign(Error('external conflict'),{status:409});},
   inspectProject:async p=>{const available={};if(allow)for(const a of p.assets){if(a.id.startsWith('art-')){await fs.stat(path.join(root,a.path));available[a.id]=a.path;}}return {available};},
   publishPreview:file=>{const url='/resource/'+caps.size;caps.set(url,file);return url;},revokePreview:url=>caps.delete(url)});
 t.after(async()=>{await art.close();await fs.rm(dir,{recursive:true,force:true});});
 return {art,calls,caps,root,scratch,expire:()=>clock+=600_000,switch:()=>doc='other',drift:()=>drift=true,veto:()=>allow=false};
}
const generate=(a,r,b={})=>a.confirm({...scope,reviewId:r.reviewId,confirmExternalTransferAndPossibleCharges:true,...b});
const accept=(a,c,b={})=>a.accept({...scope,candidateId:c.candidateId,...b});
test('no source document mutation, no network on review, exact consent, decoding and one explicit apply',async t=>{
 const {art,caps,calls,root}=await fixture(t);
 const ts=await art.prepare(scope);assert.equal(calls.length,0);
 assert.equal(ts.review.prompt,scope.prompt);assert.equal(ts.review.size,scope.size);assert.equal(ts.review.mayCharge,true);
 const draft=await generate(art,ts);assert.equal(calls.length,1);
 assert.deepEqual(Object.keys(calls[0].body).sort(),['model','n','output_format','prompt','quality','size']);
 assert.equal(calls[0].body.prompt,scope.prompt);assert.equal(draft.width,1024);
 const preview=await fs.readFile(caps.get(draft.imageUrl));assert.equal(preview.includes('private-fixture-metadata'),false);
 assert.equal(preview.readUInt32BE(16),1024);assert.deepEqual((await fs.readdir(root)).sort(),['original.txt','user-project.json']);
 const result=await accept(art,draft),asset=result.project.assets.at(-1);
 assert.equal(asset.id,result.assetId);assert.equal(asset.kind,'image');assert.match(asset.path,/^artwork-[a-f0-9]{48}\.png$/);
 assert.ok(preview.equals(await fs.readFile(path.join(root,asset.path))));assert.equal(caps.size,0);
 assert.equal(result.project.scenes[0].layers[0].assetId,asset.id);assert.deepEqual(result.project.scenes[0].layers.slice(1),project.scenes[0].layers.slice(1));
 assert.deepEqual(result.project.assets.slice(0,-1),project.assets);assert.equal(project.scenes[0].layers[0].assetId,'cover');
 assert.equal(await fs.readFile(path.join(root,'user-project.json'),'utf8'),JSON.stringify(project));
 assert.equal(await fs.readFile(path.join(root,'original.txt'),'utf8'),'untouched');
 await denied(accept(art,draft),409);await denied(generate(art,ts),409);assert.equal(calls.length,1);
});
test('disabled, missing consent, unreviewed scope, expired/stale/reopened/edited snapshot, and disk drift prevent submission',async t=>{
 const d=await fixture(t,{disabled:true});assert.deepEqual(d.art.capabilities(),{enabled:false});await denied(d.art.prepare(scope),403);
 const f=await fixture(t);
 await denied(f.art.prepare({...scope,layerId:'captions'}),422);await denied(f.art.prepare({...scope,reference:'/tmp/ref.png'}),400);
 for(const patch of [{confirmExternalTransferAndPossibleCharges:false},{sceneId:'other'},{layerId:'pulse'},{revision:7},{prompt:'another'},{size:'1536x1024'},{project:{...project,title:'other'}}]){
   const r=await f.art.prepare(scope);await denied(generate(f.art,r,patch),patch.confirmExternalTransferAndPossibleCharges===false?400:409);await denied(generate(f.art,r),409);
 }
 for(const action of [x=>x.expire(),x=>x.switch(),x=>x.drift(),x=>x.art.observe({...scope,revision:5}),(x,r)=>x.art.cancel({reviewId:r.reviewId})]){
   const x=await fixture(t),r=await x.art.prepare(scope);action(x,r);await denied(generate(x.art,r),409);assert.equal(x.calls.length,0);
 }
 assert.equal(f.calls.length,0);
});
test('invalid compressed pixels rejected by real decoder even with valid headers, dimensions and CRCs',async t=>{
 const x=await fixture(t,{fetchImpl:async()=>reply(png(true))});const r=await x.art.prepare(scope);
 await denied(generate(x.art,r),422);assert.equal(x.caps.size,0);assert.equal(x.calls.length,1);
});
test('discard and edit revoke draft capability; accept cannot silently retarget or publish after worker veto',async t=>{
 for(const mode of ['discard','edit','expiry','veto','scope']){
   const f=await fixture(t),r=await f.art.prepare(scope),d=await generate(f.art,r);
   if(mode==='discard')f.art.discard({candidateId:d.candidateId});if(mode==='edit')f.art.observe({...scope,revision:5});
   if(mode==='expiry')f.expire();if(mode==='veto')f.veto();
   await denied(accept(f.art,d,mode==='scope'?{layerId:'captions'}:{}),mode==='veto'?422:409);
   assert.deepEqual((await fs.readdir(f.root)).sort(),['original.txt','user-project.json']);
   if(mode==='discard'||mode==='edit')assert.equal(f.caps.size,0);
 }
});
test('cancel during an attempted request aborts it and drops late results',async t=>{
 let ready;const started=new Promise(resolve=>ready=resolve);
 const f=await fixture(t,{fetchImpl:async(_url,{signal})=>{ready(signal);await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));return reply();}});
 const r=await f.art.prepare(scope),p=generate(f.art,r),signal=await started;f.art.cancel({reviewId:r.reviewId});
 await denied(p,409);assert.equal(signal.aborted,true);assert.equal(f.calls.length,1);assert.equal(f.caps.size,0);
});
