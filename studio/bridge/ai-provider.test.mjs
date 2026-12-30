import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createAIProvider} from './ai-provider.mjs';
const project=JSON.parse(readFileSync(new URL('../../docs/examples/first-cut.versemotion.json',import.meta.url),'utf8'));
const body={documentId:'local-doc',revision:4,project,sceneId:'opening',layerIds:['pulse'],prompt:'softer pulse'};
const expected={baseRevision:4,sceneId:'opening',changes:[{layerId:'pulse',property:'opacity',value:.12}]};
const reply=(p=expected)=>new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify(p)}]}]}));
function instance(fetchImpl=async()=>reply()){
  let clock=1000,current='local-doc',disk='base',drift=false,calls=0,last;
  const ai=createAIProvider({config:{enabled:true,model:'fixture-model',apiKey:'mock-only-not-a-real-key',
    fetchImpl:async(...args)=>{calls++;last=args;return fetchImpl(...args);}},
    state:()=>({documentId:current,baseHash:disk}),now:()=>clock,validate:async()=>{},
    assertDisk:async()=>{if(drift)throw Object.assign(Error('Conflict'),{status:409});}});
  return {ai,expire:()=>{clock+=120001;},switchDoc:()=>{current='another-doc';},changeBase:()=>{disk='other';},drift:()=>{drift=true;},
    calls:()=>calls,last:()=>last};
}
const confirm=(ai,ticket,patch={})=>ai.confirm({...body,reviewId:ticket.reviewId,confirmExternalTransferAndPossibleCharges:true,...patch});
const reject=(p,status)=>assert.rejects(p,e=>e.status===status);
test('offline default and explicit invalid configuration fail closed without reading any environment key',async()=>{
 const ai=createAIProvider({state:()=>({}),validate:async()=>assert.fail(),assertDisk:async()=>assert.fail()});
 assert.deepEqual(ai.capabilities(),{enabled:false});
 await reject(ai.prepare(body),403);await reject(ai.confirm(body),403);
 for(const config of [{},{enabled:true,model:'model'},{enabled:true,apiKey:'fixture'},{enabled:true,apiKey:'abc',model:'invalid model'},{enabled:false,model:'model',apiKey:'fixture'}])
  assert.throws(()=>createAIProvider({config}),e=>e.status===400);
});
test('exact review, explicit consent, structured result and single transfer; private project fields excluded',async()=>{
 const f=instance(),ai=f.ai,ticket=await ai.prepare(body);
 assert.equal(f.calls(),0);assert.equal(ticket.review.provider,'OpenAI');
 assert.equal(ticket.review.model,'fixture-model');assert.equal(ticket.review.context.prompt,body.prompt);
 assert.equal(ticket.review.maxOutputTokens,2048);assert.equal(ticket.review.mayCharge,true);
 await reject(confirm(ai,ticket,{confirmExternalTransferAndPossibleCharges:false}),400);assert.equal(f.calls(),0);
 await reject(confirm(ai,ticket),409);
 const again=await ai.prepare(body);assert.deepEqual(await confirm(ai,again),{proposal:expected});
 assert.equal(f.calls(),1);assert.equal(f.last()[0],'https://api.openai.com/v1/responses');
 const outgoing=JSON.parse(f.last()[1].body),context=JSON.parse(outgoing.input[0].content);
 assert.deepEqual(context,again.review.context);
 assert.equal(outgoing.store,false);assert.equal(outgoing.max_output_tokens,2048);
 for(const forbidden of ['First cut','First frame','Second cue','cover.png','track.wav','DejaVu Sans','mock-only-not-a-real-key','local-doc'])
  assert.ok(!f.last()[1].body.includes(forbidden));
 assert.equal(project.scenes[0].layers[1].opacity,.2);
 await reject(confirm(ai,again),409);assert.equal(f.calls(),1);
});
test('expired, stale document/revision/scope/prompt/content, disk conflict and canceled reviews make no call',async()=>{
 const fixtures=[
   {change:f=>f.expire()}, {change:f=>f.switchDoc()}, {change:f=>f.changeBase()}, {change:f=>f.drift()},
   {change:f=>f.ai.observe({...body,revision:5})},
   {patch:{revision:3}}, {patch:{project:{...project,title:'Different hidden snapshot data'}}},
   {patch:{layerIds:['captions']}}, {patch:{sceneId:'other-scene'}}, {patch:{prompt:'Other prompt'}},
   {change:(f,t)=>f.ai.cancel({reviewId:t.reviewId})}, {change:f=>f.ai.reset()},
 ];
 for(const scenario of fixtures){
   const f=instance(),t=await f.ai.prepare(body);scenario.change?.(f,t);
   await reject(confirm(f.ai,t,scenario.patch),409);
   await reject(confirm(f.ai,t),409);assert.equal(f.calls(),0);
 }
});
test('cancelling an in-flight or superseded review aborts once; new scope invalidates late output',async()=>{
 for(const action of ['cancel','edit','close']){
   let start;const started=new Promise(resolve=>start=resolve);
   const f=instance(async(_url,{signal})=>{start(signal);return await new Promise(resolve=>signal.addEventListener('abort',()=>resolve(reply()),{once:true}));});
   const t=await f.ai.prepare(body),p=confirm(f.ai,t),signal=await started;
   if(action==='cancel')f.ai.cancel({reviewId:t.reviewId});
   else if(action==='edit')f.ai.observe({...body,revision:5});
   else f.ai.close();
   await reject(p,409);assert.ok(signal.aborted);assert.equal(f.calls(),1);
 }
});
test('quota/refusal, malformed/out-of-scope result and non-disclosing transport failure never retry',async()=>{
 const cases=[
   [async()=>new Response('private provider details',{status:429}),429],
   [async()=>new Response(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'refusal',refusal:'secret'}]}]})),422],
   [async()=>reply({...expected,changes:[{layerId:'captions',property:'x',value:10}]}),422],
   [async()=>{throw Error('DO NOT LEAK PRIVATE DETAILS');},502],
 ];
 for(const [fetchImpl,status] of cases){
   const f=instance(fetchImpl),t=await f.ai.prepare(body);
   await assert.rejects(confirm(f.ai,t),e=>e.status===status&&!/private|secret/i.test(e.message));
   assert.equal(f.calls(),1);await reject(confirm(f.ai,t),409);assert.equal(f.calls(),1);
 }
});
