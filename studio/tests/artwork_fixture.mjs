// Test-only launcher. No config from process.env, no live credentials or provider calls.
// args: project, worker, editor-dist, output dir, synthetic provider PNG, call log, online|offline
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const [project,worker,editorDir,outputDir,image,log,mode,bridge]=process.argv.slice(2);
const {startBridge}=await import(pathToFileURL(bridge));
assert.ok(mode==='online'||mode==='offline');
const calls=[];
const json=(obj,status=200)=>new Response(JSON.stringify(obj),{status,headers:{'content-type':'application/json'}});
globalThis.fetch=async()=>{throw Error('External I/O forbidden in test');};
const fetchImpl=async(url,init)=>{
  assert.equal(url,'https://api.openai.com/v1/images/generations');
  const p=JSON.parse(init.body);
  assert.deepEqual(Object.keys(p).sort(),['model','n','output_format','prompt','quality','size']);
  assert.equal(p.n,1);assert.equal(p.output_format,'png');assert.equal(p.size,'1024x1024');
  calls.push(p.prompt);await fs.writeFile(log,JSON.stringify(calls));
  if(p.prompt==='Mock refusal')return json({error:{code:'content_policy_violation'}},400);
  if(p.prompt==='Mock wait'){
    await new Promise((_,reject)=>{
      if(init.signal.aborted)reject(new Error('aborted'));
      init.signal.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});
    });
  }
  const bytes=await fs.readFile(image);
  if(p.prompt==='Mock invalid PNG'){
    // Valid dimensions/chunks/CRC but no complete pixel stream. Full decode must fail.
    const {crc32}=await import('node:zlib');
    const parts=[bytes.subarray(0,33)];
    const idat=Buffer.alloc(16);
    idat.writeUInt32BE(4);idat.write('IDAT',4);idat.writeUInt32BE(0x78010000,8);
    idat.writeUInt32BE(crc32(idat.subarray(4,12)),12);parts.push(idat,bytes.subarray(-12));
    return json({data:[{b64_json:Buffer.concat(parts).toString('base64')}]});
  }
  return json({data:[{b64_json:bytes.toString('base64')}]});
};
await fs.writeFile(log,'[]');
const sv=await startBridge({project,worker,editorDir,outputDir,
  ...(mode==='online'?{openAIArtwork:{enabled:true,model:'gpt-image-1',apiKey:'synthetic-only',fetchImpl}}:{})});
process.stdout.write(JSON.stringify({url:sv.url})+'\n'); // pipe consumed privately by the parent test
process.on('SIGTERM',()=>void sv.close().finally(()=>process.exit(0)));
