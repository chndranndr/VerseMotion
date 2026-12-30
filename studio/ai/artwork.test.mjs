import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32, deflateSync} from 'node:zlib';
import {prepareOpenAIArtwork,requestOpenAIArtwork} from './artwork.mjs';
import {ProposalError} from './index.mjs';

const model = 'gpt-image-2.6-flare';
const prompt = '  Violet sky\nwith a small white star.  ';
const size = '1024x1024';
const source = {model,prompt,size};
const opts = () => ({apiKey:'test-credential-not-real',signal:new AbortController().signal,confirmExternalTransferAndPossibleCharges:true});
const matches = code => e => e instanceof ProposalError && e.code === code && !/sensitive|test-credential|Violet sky/.test(e.message) && e.cause === undefined;
const chunk = (type,data) => {
  const b = Buffer.alloc(data.length+12);
  b.writeUInt32BE(data.length);
  b.write(type,4,4,'ascii'); data.copy(b,8);
  b.writeUInt32BE(crc32(b.subarray(4,-4)),b.length-4);
  return b;
};
function png(width=1024,height=1024) {
  const header=Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height,4);
  header[8]=8; header[9]=0;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.alloc((width+1)*height))),chunk('IEND',Buffer.alloc(0))]);
}
const binary=png();
const b64=binary.toString('base64');
const okBody=()=>({data:[{b64_json:b64}]});
const jsonResponse = (body, options={}) => Response.json(body,options);
const send = async (fn,opt={}) => requestOpenAIArtwork(prepareOpenAIArtwork(source),{...opts(),fetchImpl:fn,...opt});

test('pure frozen exact review, explicit allowlist with no project/reference context',()=>{
  const r=prepareOpenAIArtwork(source);
  assert.deepEqual(r,{provider:'OpenAI',endpoint:'https://api.openai.com/v1/images/generations',
    ...source,quality:'low',outputFormat:'png',count:1,mayCharge:true,cancellationMayStillCharge:true});
  assert(Object.isFrozen(r)); assert.throws(()=>{r.prompt='change';});
  let accessorRead=false;
  const accessor={...source,get prompt(){accessorRead=true;throw Error('unexpected');}};
  for (const v of [null,undefined,[],{},Object.create(source),accessor,{...source,[Symbol()]:1},
      {...source,project:{}},{...source,image:'bytes'},{...source,lyrics:'hidden'},{...source,path:'/path'},
      {...source,count:2},{...source,outputFormat:'svg'},{...source,model:'https://example.test'},
      {...source,model:'image'},{...source,model:'gpt-image-'},{...source,size:'auto'},
      {...source,prompt:' '},{...source,prompt:'x'.repeat(2049)},{...source,prompt:'x\u202etxt'},
      {...source,prompt:'x\0y'},{...source,prompt:'\ud800'}])
    assert.throws(()=>prepareOpenAIArtwork(v),matches('INVALID'));
  assert.equal(accessorRead,false);
  for(const s of ['1536x1024','1024x1536']) assert.equal(prepareOpenAIArtwork({...source,size:s}).size,s);
});

test('exact reviewed HTTP request once, fixed HTTPS, no ambient metadata; actual synthetic bytes', async()=>{
  const r=prepareOpenAIArtwork(source); let calls=0;
  const sendOptions={...opts(),fetchImpl:async(url,init)=>{
    calls++;
    assert.equal(url,r.endpoint); assert.equal(init.method,'POST');assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');assert.equal(init.cache,'no-store');
    assert.deepEqual(init.headers,{Authorization:'Bearer test-credential-not-real','Content-Type':'application/json',Accept:'application/json'});
    assert.deepEqual(JSON.parse(init.body),{model,prompt,size,output_format:'png',quality:'low',n:1});
    return jsonResponse({...okBody(),size,output_format:'png',usage:{total_tokens:128}});
  }};
  await assert.rejects(requestOpenAIArtwork(structuredClone(r),sendOptions),matches('INVALID'));
  const first=requestOpenAIArtwork(r,sendOptions);
  await assert.rejects(requestOpenAIArtwork(r,sendOptions),matches('INVALID'));
  const art=await first;
  assert.deepEqual(Object.keys(art).sort(),['bytes','height','mimeType','width']);
  assert.equal(art.mimeType,'image/png');assert.equal(art.width,1024);assert.equal(art.height,1024);
  assert.deepEqual(art.bytes,binary);assert.equal(calls,1);
});

test('missing/changed approval and pre-cancelled calls consume the review without touching transport',async()=>{
  for(const [bad,code] of [[{apiKey:''},'INVALID'],[{apiKey:'a\r\nAuthorization:other'},'INVALID'],
      [{confirmExternalTransferAndPossibleCharges:1},'INVALID'],[{confirmExternalTransferAndPossibleCharges:false},'INVALID'],
      [{signal:undefined},'INVALID'],[{signal:AbortSignal.abort('sensitive')},'CANCELLED']]){
    let calls=0;const review=prepareOpenAIArtwork(source),o={...opts(),fetchImpl:()=>{calls++;}};
    await assert.rejects(requestOpenAIArtwork(review,{...o,...bad}),matches(code));
    await assert.rejects(requestOpenAIArtwork(review,o),matches('INVALID'));assert.equal(calls,0);
  }
});

test('no retries, raw errors sanitized, refusals and quota recognized',async()=>{
  const responses=[
    [()=>jsonResponse({error:{message:'sensitive',code:'content_policy_violation'}},{status:400}),'REFUSAL'],
    [()=>jsonResponse({error:{code:'moderation_blocked'}},{status:403}),'REFUSAL'],
    [()=>new Response('sensitive',{status:429}),'QUOTA'],
    [()=>jsonResponse({error:{message:'sensitive',code:'unknown'}},{status:400}),'PROVIDER'],
    [()=>new Response('sensitive',{status:401}),'PROVIDER'],[()=>new Response(null,{status:307}),'PROVIDER'],
    [()=>new Response('sensitive',{status:500}),'PROVIDER'],[()=>{throw Error('sensitive');},'PROVIDER'],
  ];
  for(const [fn,code] of responses){
    let calls=0;await assert.rejects(send(async()=>{calls++;return fn();}),matches(code));assert.equal(calls,1);
  }
});

test('b64 only, single PNG, CRC and dimensions; do not dereference returned URLs', async()=>{
  const corrupt=Buffer.from(binary);corrupt[corrupt.length-1]^=1;
  const apng=Buffer.concat([binary.subarray(0,33),chunk('acTL',Buffer.alloc(8)),binary.subarray(33)]);
  const cases=[{},null,{data:[]},{data:[...okBody().data,...okBody().data]},
    {data:[{url:'https://example.invalid/sensitive'}]},{data:[{b64_json:b64,url:'https://example.invalid/sensitive'}]},
    {...okBody(),output_format:'svg'},{...okBody(),size:'17x9'},{...okBody(),error:{message:'sensitive'}}];
  for(const invalid of [b64+'=',b64+'AAAA','<svg/>',Buffer.from('<svg/>').toString('base64'),42,null,
      Buffer.from([255,216,255,224,1,2,3]).toString('base64'),png(1,1).toString('base64'),
      corrupt.toString('base64'),apng.toString('base64'),binary.subarray(0,-12).toString('base64'),
      Buffer.concat([binary,Buffer.alloc(1)]).toString('base64')])
    cases.push({data:[{b64_json:invalid}]});
  for(const payload of cases) {
    let calls=0;
    await assert.rejects(send(async()=>{calls++;return jsonResponse(payload);}),matches('PROVIDER'));
    assert.equal(calls,1);
  }
});

test('bound both advertised and chunked bodies and refuse malformed JSON/UTF-8', async()=>{
  for(const response of [
    new Response('not json',{headers:{'content-type':'application/json'}}),
    new Response(new Uint8Array([255]),{headers:{'content-type':'application/json'}}),
    new Response(JSON.stringify(okBody()),{headers:{'content-type':'text/plain'}}),
    new Response('{}',{headers:{'content-type':'application/json','content-length':'20000000'}}),
    new Response(null,{headers:{'content-type':'application/json'}}),
  ]) await assert.rejects(send(async()=>response),matches('PROVIDER'));
  let reads=0,cancelled=false;
  const big=new ReadableStream({pull(controller){reads++;controller.enqueue(new Uint8Array(1024*1024));},cancel(){cancelled=true;}});
  await assert.rejects(send(async()=>new Response(big,{headers:{'content-type':'application/json','content-length':'20'}})),matches('PROVIDER'));
  assert(cancelled);assert(reads<20);
});

test('cancel during fetch and body read, suppress late success, never resend', async()=>{
  const abort=new AbortController();
  let seenSignal, i=0, resolve;
  const late = new Promise(r=>{resolve=r;});
  const result=send((_u,{signal})=>{seenSignal=signal;i++;return late;},{signal:abort.signal});
  abort.abort('sensitive');
  await assert.rejects(result,matches('CANCELLED'));assert(seenSignal.aborted);assert.equal(i,1);
  resolve(jsonResponse(okBody()));
  const duringRead=new AbortController();let cancelled=false,read;
  const reading=new Promise(r=>{read=r;});
  const waitingResponse=new Response(new ReadableStream({pull(){read();},cancel(){cancelled=true;}}),{headers:{'content-type':'application/json'}});
  const waiting=send(async()=>waitingResponse,{signal:duringRead.signal});
  await reading;duringRead.abort();await assert.rejects(waiting,matches('CANCELLED'));
  assert(cancelled);
});

test('120s deadline covers even a non-cooperative transport; review remains consumed',async(t)=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const review=prepareOpenAIArtwork(source);let calls=0, sent;
  const o={...opts(),fetchImpl:(_url,{signal})=>{sent=signal;calls++;return new Promise(()=>{});}};
  const pending=requestOpenAIArtwork(review,o);
  t.mock.timers.tick(120_000);
  await assert.rejects(pending,matches('TIMEOUT'));assert(sent.aborted);
  await assert.rejects(requestOpenAIArtwork(review,o),matches('INVALID'));
  assert.equal(calls,1);
});
