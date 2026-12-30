import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {requestProposal,previewProposal,applyProposal,ProposalError} from "./index.mjs";
import {prepareOpenAIProposal,approveOpenAIProvider} from "./openai.mjs";

const source = await readFile(new URL("../../docs/examples/first-cut.versemotion.json",import.meta.url),"utf8");
const model = "synthetic-fixture-model";
const fakeKey = "not-a-key-test-only";
const args = (extra={}) => ({
  project:JSON.parse(source),revision:7,sceneId:"opening",layerIds:["pulse"],prompt:"softer pulse",model,...extra,
});
const proposal = {baseRevision:7,sceneId:"opening",changes:[{layerId:"pulse",property:"opacity",value:.12}]};
const output = (value=proposal) => ({
  status:"completed",error:null,output:[
    {type:"reasoning",summary:[]},
    {type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:JSON.stringify(value)}]},
  ],
});
const ok = (body=output()) => new Response(JSON.stringify(body),{status:200,headers:{"Content-Type":"application/json"}});
const code = expected => err => err instanceof ProposalError && err.code === expected && !err.message.includes("PRIVATE");
const approve = (review,fetchImpl,extra={}) => approveOpenAIProvider(review,{
  apiKey:fakeKey,confirmExternalTransferAndPossibleCharges:true,fetchImpl,...extra,
});

test("prepare discloses immutable scoped data without invoking any transport; configuration must be explicit",()=>{
  const s=args();
  const review=prepareOpenAIProposal(s);
  assert.deepEqual(Object.keys(review),[
    "provider","endpoint","model","context","maxOutputTokens","mayCharge","cancellationMayStillCharge","requestStorage",
  ]);
  assert.equal(review.model,model);
  assert.equal(review.maxOutputTokens,2048);
  assert.equal(review.mayCharge,true);
  assert.equal(review.cancellationMayStillCharge,true);
  assert.equal(review.requestStorage,false);
  assert.equal(Object.isFrozen(review.context.layers[0].properties[0]),true);
  assert.throws(()=>{review.context.prompt="altered";},TypeError);
  assert.throws(()=>prepareOpenAIProposal({...s,model:undefined}),code("INVALID"));
  assert.throws(()=>prepareOpenAIProposal({...s,model:"invalid\nmodel"}),code("INVALID"));
  let calls=0;
  const transport=async()=>{calls++;return ok();};
  assert.throws(()=>approve(review,transport,{confirmExternalTransferAndPossibleCharges:false}),code("INVALID"));
  assert.throws(()=>approve(review,transport,{apiKey:undefined}),code("INVALID"));
  assert.throws(()=>approve(review,transport,{apiKey:"PRIVATE\nheader"}),code("INVALID"));
  assert.throws(()=>approve(structuredClone(review),transport),code("INVALID"));
  approve(review,transport); // Approval itself never sends a request.
  assert.throws(()=>approve(review,transport),code("INVALID")); // Not reusable.
  assert.equal(calls,0);
});

test("exact reviewed transfer, fixed endpoint, no credentials in body, structured output, no edit without apply",async()=>{
  const s=args({layerIds:["pulse","captions"]});
  s.project.title="PRIVATE_TITLE";
  s.project.assets[0].path="PRIVATE_PATH";
  s.project.apiKey="PRIVATE_CREDENTIAL";
  s.project.scenes[0].layers[2].cues[0].text="PRIVATE_LYRICS";
  s.project.scenes[0].layers[2].fontFamily="PRIVATE_FONT";
  const review=prepareOpenAIProposal(s);
  let calls=0;
  const provider=approve(review,async(url,options)=>{
    calls++;
    assert.equal(url,"https://api.openai.com/v1/responses");
    assert.equal(options.redirect,"error");
    assert.equal(options.method,"POST");
    assert.equal(options.headers.Authorization,`Bearer ${fakeKey}`);
    assert.equal(options.signal.aborted,false);
    const body=JSON.parse(options.body);
    assert.deepEqual(JSON.parse(body.input[0].content),review.context);
    assert.equal(body.model,model);
    assert.equal(body.store,false);
    assert.equal(body.stream,false);
    assert.equal(body.max_output_tokens,2048);
    assert.equal(body.text.format.type,"json_schema");
    assert.equal(body.text.format.strict,true);
    assert.equal(body.text.format.schema.additionalProperties,false);
    assert.deepEqual(body.text.format.schema.properties.sceneId.enum,["opening"]);
    assert.deepEqual(body.text.format.schema.properties.changes.items.properties.layerId.enum,["pulse","captions"]);
    assert.ok(!Object.hasOwn(body,"tools") && !Object.hasOwn(body,"previous_response_id"));
    for (const forbidden of ["PRIVATE_",fakeKey,'"background"','"assets"','"cues"','"fontFamily"','"apiKey"','"path"','"text":"PRIVATE_LYRICS"']) assert.ok(!options.body.includes(forbidden),forbidden);
    return ok();
  });
  const result=await requestProposal({...s,provider});
  assert.deepEqual(result,proposal);
  const before=structuredClone(s.project);
  assert.equal(previewProposal({...s,proposal:result}).project.scenes[0].layers[1].opacity,.12);
  assert.deepEqual(s.project,before);
  const applied=applyProposal({...s,proposal:result});
  assert.equal(applied.project.scenes[0].layers[1].opacity,.12);
  await assert.rejects(requestProposal({...s,provider}),code("PROVIDER"));
  assert.equal(calls,1);
});

test("review binds exact context; changed prompt, revision, selected values or selection cannot transmit",async()=>{
  for (const alter of [
    s=>({...s,prompt:"different prompt"}),
    s=>({...s,revision:8}),
    s=>({...s,layerIds:["captions"]}),
    s=>{s.project.scenes[0].layers[1].opacity=.4;return s;},
  ]) {
    const s=args();
    let calls=0;
    const provider=approve(prepareOpenAIProposal(s),async()=>{calls++;return ok();});
    await assert.rejects(requestProposal({...alter(s),provider}),code("PROVIDER"));
    assert.equal(calls,0);
    await assert.rejects(requestProposal({...args(),provider}),code("PROVIDER"));
    assert.equal(calls,0);
  }
  const canceled=new AbortController();canceled.abort();
  let calls=0;
  const s=args();
  const provider=approve(prepareOpenAIProposal(s),async()=>{calls++;return ok();});
  await assert.rejects(requestProposal({...s,provider,signal:canceled.signal}),code("CANCELLED"));
  assert.equal(calls,0);
});

test("strict transport envelopes, refusal/incomplete, quota and errors remain safe without retry",async()=>{
  const refusal=output();
  refusal.output[1].content=[{type:"refusal",refusal:"PRIVATE_REFUSAL"}];
  const bad=[
    [()=>new Response("PRIVATE_QUOTA",{status:429}),"QUOTA"],
    [()=>new Response("PRIVATE_AUTH",{status:401}),"PROVIDER"],
    [()=>new Response("PRIVATE_SERVER",{status:500}),"PROVIDER"],
    [()=>{throw new Error("PRIVATE_NETWORK");},"PROVIDER"],
    [()=>ok(refusal),"REFUSAL"],
    [()=>ok({status:"incomplete",incomplete_details:{reason:"content_filter"}}),"REFUSAL"],
    [()=>ok({status:"incomplete",incomplete_details:{reason:"max_output_tokens"}}),"PROVIDER"],
    [()=>ok({...output(),status:"failed"}),"PROVIDER"],
    [()=>ok({...output(),error:{message:"PRIVATE_REMOTE"}}),"PROVIDER"],
    [()=>ok({status:"completed",output_text:JSON.stringify(proposal)}),"PROVIDER"],
    [()=>ok({...output(),output:[...output().output,{type:"function_call",arguments:"PRIVATE_TOOL"}]}),"PROVIDER"],
    [()=>ok({...output(),output:[...output().output,output().output[1]]}),"PROVIDER"],
    [()=>new Response("{",{status:200}),"PROVIDER"],
  ];
  for (const [respond,expected] of bad) {
    const s=args();let calls=0;
    const provider=approve(prepareOpenAIProposal(s),async()=>{calls++;return respond();});
    await assert.rejects(requestProposal({...s,provider}),code(expected));
    assert.equal(calls,1);
    await assert.rejects(requestProposal({...s,provider}),code("PROVIDER"));
    assert.equal(calls,1);
  }
});

test("local proposal validation rejects even completed model output with unauthorized fields, edits or stale revision",async()=>{
  for (const value of [
    {...proposal,baseRevision:8},
    {...proposal,sceneId:"other"},
    {...proposal,changes:[{layerId:"captions",property:"color",value:"#123456"}]},
    {...proposal,changes:[{layerId:"pulse",property:"opacity",value:42}]},
    {...proposal,changes:[{layerId:"pulse",property:"color",value:"https://example.invalid"}]},
    {...proposal,changes:[{layerId:"pulse",property:"code",value:"PRIVATE_CODE"}]},
    {...proposal,changes:[proposal.changes[0],proposal.changes[0]]},
    {...proposal,changes:[]},
    {...proposal,unrecognized:"PRIVATE"},
  ]) {
    const s=args();let calls=0;
    const provider=approve(prepareOpenAIProposal(s),async()=>{calls++;return ok(output(value));});
    await assert.rejects(requestProposal({...s,provider}),ProposalError);
    assert.equal(calls,1);
    assert.deepEqual(s.project,JSON.parse(source));
  }
});

test("oversized length, unadvertised chunked bytes and malformed UTF-8 fail before parse; body cancelled",async()=>{
  let cancelled=0;
  const body = () => new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(32*1024)); },
    pull(controller) { controller.enqueue(new Uint8Array(33*1024)); },
    cancel() { cancelled++; },
  });
  const oversized=[
    ()=>new Response(body(),{headers:{"content-length":"1000000"}}),
    ()=>new Response(body()),
    ()=>new Response(new Uint8Array([0x7b,0xff,0x7d])),
    ()=>ok({status:"completed",output:[{type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"x".repeat(8193)}]}]}),
  ];
  for (const respond of oversized) {
    const s=args();let calls=0;
    const provider=approve(prepareOpenAIProposal(s),async()=>{calls++;return respond();});
    await assert.rejects(requestProposal({...s,provider}),code("PROVIDER"));
    assert.equal(calls,1);
  }
  assert.equal(cancelled,2);
});

test("cancel/timeout forwards signal to the transport and body reader; no retry or late edit",async()=>{
  const s=args();
  let observed,started;
  let calls=0;
  const ready=new Promise(resolve=>{started=resolve;});
  const provider=approve(prepareOpenAIProposal(s),async(_,o)=>{
    calls++;observed=o.signal;started();
    return new Promise(()=>{}); // Deliberate mock that fails to honor abort.
  });
  const controller=new AbortController();
  const pending=requestProposal({...s,provider,signal:controller.signal});
  await ready;controller.abort();
  await assert.rejects(pending,code("CANCELLED"));
  assert.equal(observed.aborted,true);
  assert.equal(calls,1);
  let bodyCancelled=false;
  const provider2=approve(prepareOpenAIProposal(s),async(_,o)=>{
    calls++;observed=o.signal;
    return new Response(new ReadableStream({cancel(){bodyCancelled=true;}}));
  });
  await assert.rejects(requestProposal({...s,provider:provider2,timeoutMs:20}),code("TIMEOUT"));
  assert.equal(observed.aborted,true);
  assert.equal(bodyCancelled,true);
  assert.equal(calls,2);
  assert.deepEqual(s.project,JSON.parse(source));
});
