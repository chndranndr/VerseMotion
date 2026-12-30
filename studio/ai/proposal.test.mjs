import assert from "node:assert/strict";
import test from "node:test";
import {readFile} from "node:fs/promises";
import {buildProposalContext, requestProposal, previewProposal, applyProposal, undoProposal, formatDiff, localDemoProvider, ProposalError} from "./index.mjs";

const raw = await readFile(new URL("../../docs/examples/first-cut.versemotion.json",import.meta.url),"utf8");
const fresh = () => JSON.parse(raw);
const scope = (project=fresh()) => ({project,revision:7,sceneId:"opening",layerIds:["pulse"]});
const soft = () => ({baseRevision:7,sceneId:"opening",changes:[{layerId:"pulse",property:"opacity",value:0.12}]});
const getPulse = (project) => project.scenes[0].layers.find((l)=>l.id==="pulse");
const code = (expected) => (err) => err instanceof ProposalError && err.code===expected;

test("local non-AI demo changes 20%→12%, preview/discard do not edit, accepted transaction round-trips, undo restores",async () => {
 const s=scope();const proposal=await requestProposal({...s,prompt:"softer pulse"});
 assert.deepEqual(proposal,soft());const preview=previewProposal({...s,proposal});
 assert.equal(getPulse(preview.project).opacity,.12);
 assert.equal(getPulse(s.project).opacity,.2);assert.equal(s.revision,7);
 assert.deepEqual(formatDiff(preview.diff),["pulse opacity: 20% → 12%"]);
 const applied=applyProposal({...s,proposal});
 assert.equal(applied.revision,8);assert.deepEqual(applied.project,preview.project);
 const saved=JSON.parse(JSON.stringify(applied.project));assert.equal(getPulse(saved).opacity,.12);
 assert.deepEqual(s.project,fresh());
 const undone=undoProposal({project:applied.project,revision:applied.revision,undoToken:applied.undoToken});
 assert.equal(undone.revision,9);assert.deepEqual(undone.project,s.project);
 assert.throws(()=>undoProposal(applied),code("STALE"));
});
test("disclosure includes only prompt, timing, selected layer safe property values; provider receives a detached frozen copy",async()=>{
 const s=scope();s.project.title="PRIVATE_TITLE";
 s.project.assets[0].path="secret/raw.png";
 s.project.scenes[0].layers[2].cues[0].text="PRIVATE_LYRIC";
 s.project.apiKey="PRIVATE_CREDENTIAL";
 const expected=buildProposalContext({...s,prompt:"softer pulse"});
 assert.deepEqual(Object.keys(expected),["prompt","baseRevision","sceneId","timing","layers"]);
 let calls=0;
 const p=await requestProposal({...s,prompt:"softer pulse",provider:(context,options)=>{
   calls++;assert.deepEqual(context,expected);assert.equal(Object.isFrozen(context.layers[0].properties[0]),true);
   assert.equal(options.signal.aborted,false);
   const wire=JSON.stringify(context);
   for(const forbidden of ["PRIVATE_", "secret/raw.png", "assets", "cues", '"background"', '"captions"', "path", "apiKey"]) assert.equal(wire.includes(forbidden),false);
   return JSON.stringify(soft());
 }});
 assert.deepEqual(p,soft());assert.equal(calls,1);
 // Selecting a lyrics layer still excludes text, font names and asset data.
 const lyrics=buildProposalContext({...s,layerIds:["captions"],prompt:"recolor text"});
 const props=lyrics.layers[0].properties.map((p)=>p.property);
 assert.deepEqual(props,["color","x","y","fontSize"]); // animated opacity omitted
 assert.equal(JSON.stringify(lyrics).includes("PRIVATE_"),false);
});
test("stale proposal, stale undo target, scope changes and duplicate IDs all fail closed",async()=>{
 const s=scope();const proposal=await requestProposal({...s,prompt:"softer pulse"});
 assert.throws(()=>applyProposal({...s,revision:8,proposal}),code("STALE"));
 assert.throws(()=>applyProposal({...s,sceneId:"different",proposal}),code("SCOPE"));
 assert.throws(()=>applyProposal({...s,layerIds:["captions"],proposal}),code("SCOPE"));
 const next=applyProposal({...s,proposal});
 assert.throws(()=>undoProposal({...next,revision:9}),code("STALE"));
 assert.throws(()=>undoProposal({...next,project:structuredClone(next.project)}),code("STALE"));
 const dup=scope();dup.project.scenes[0].layers.push({...dup.project.scenes[0].layers[1]});
 assert.throws(()=>applyProposal({...dup,proposal}),code("SCOPE"));
 assert.throws(()=>buildProposalContext({...s,layerIds:["background"],prompt:"replace image"}),code("SCOPE"));
 assert.deepEqual(s.project,fresh());
});
test("strict values, fields, no unselected layers or animated-base-opacity edits, and atomic all-or-none",()=>{
 const s=scope();const e={layerId:"pulse",property:"opacity",value:.3};
 const proposals=[
   {...soft(),changes:[]}, {...soft(),changes:Array(17).fill(e)},
   {...soft(),changes:[e,e]}, {...soft(),changes:[{...e,value:2}]},
   {...soft(),changes:[{...e,value:NaN}]}, {...soft(),changes:[{...e,value:"0.3"}]},
   {...soft(),changes:[{...e,value:.2}]}, {...soft(),changes:[{...e,property:"__proto__"}]},
   {...soft(),changes:[{...e,property:"binding.source",value:"url"}]},
   {...soft(),changes:[{...e,property:"color",value:"https://example.test/image"}]},
   {...soft(),changes:[{...e,property:"assetId",value:"../media/clip.mp4"}]},
   {...soft(),changes:[{...e,property:"opacity",value:.3,command:"doSomething()"}]},
   {...soft(),changes:[e,{...e,property:"fontSize",value:999999}]}, {...soft(),other:"unexpected"},
   {...soft(),baseRevision:"7"},
 ];
 for(const proposal of proposals) {
   assert.throws(()=>applyProposal({...s,proposal}),ProposalError);assert.deepEqual(s.project,fresh());
 }
 const unauthorized={...soft(),changes:[e,{layerId:"captions",property:"fontSize",value:72}]};
 assert.throws(()=>applyProposal({...s,proposal:unauthorized}),code("SCOPE"));assert.deepEqual(s.project,fresh());
 const both={...s,layerIds:["pulse","captions"]};
 const animated={...soft(),changes:[{layerId:"captions",property:"opacity",value:.4}]};
 assert.throws(()=>applyProposal({...both,proposal:animated}),code("INVALID"));
 const valid={...soft(),changes:[e,{layerId:"captions",property:"fontSize",value:72},{layerId:"pulse",property:"color",value:"#101010"},{layerId:"pulse",property:"gain",value:.1}]};
 const next=applyProposal({...both,proposal:valid});
 assert.equal(next.diff.length,4);assert.equal(getPulse(next.project).color,"#101010");
 assert.equal(getPulse(next.project).binding.gain,.1);
 assert.deepEqual(undoProposal(next).project,s.project);
});
test("refusal, quota, generic SDK failure and malformed responses remain safe and never retry",async()=>{
 const s={...scope(),prompt:"softer pulse"};let calls=0;
 for(const label of ["REFUSAL","QUOTA","PROVIDER"]) {
   await assert.rejects(requestProposal({...s,provider:()=>{calls++;const e=new Error("sensitive raw SDK key");e.code=label;throw e;}}),err=>code(label)(err) && !err.message.includes("sensitive"));
 }
 for(const raw of ["{", "{}", "x".repeat(8193), null, {changes:[]}, {...soft(),changes:[{layerId:"unknown",property:"opacity",value:.12}]}]) {
   await assert.rejects(requestProposal({...s,provider:()=>{calls++;return raw;}}),ProposalError);
 }
 await assert.rejects(requestProposal({...s,prompt:"give me generated artwork",provider:localDemoProvider}),code("REFUSAL"));
 assert.equal(calls,9);assert.deepEqual(s.project,fresh());
});
test("timeout, cancellation before and during request, late replies ignored; no repeated requests",async()=>{
 const s={...scope(),prompt:"softer pulse"};let calls=0, providerSignal;
 const never=(_,o)=>{calls++;providerSignal=o.signal;return new Promise(()=>{});};
 await assert.rejects(requestProposal({...s,timeoutMs:15,provider:never}),code("TIMEOUT"));
 assert.equal(providerSignal.aborted,true);assert.equal(calls,1);
 const cancelled=new AbortController();cancelled.abort();
 await assert.rejects(requestProposal({...s,signal:cancelled.signal,provider:never}),code("CANCELLED"));
 assert.equal(calls,1);
 let resolveLate;
 const active=new AbortController();
 const pending=requestProposal({...s,signal:active.signal,provider:(_,o)=>{calls++;providerSignal=o.signal;return new Promise(resolve=>{resolveLate=resolve;});}});
 await Promise.resolve();
 active.abort();await assert.rejects(pending,code("CANCELLED"));
 assert.equal(providerSignal.aborted,true);resolveLate(soft());
 await Promise.resolve();assert.equal(calls,2);assert.deepEqual(s.project,fresh());
});
