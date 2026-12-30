import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {Writable} from 'node:stream';
import {ownWindow,parseArgs} from './launch.mjs';

test('accepts only a local bundle, native binary, document and destination, no public port/URL',()=>{
  const args=['--bundle','Local Bundle','--shell','Studio Shell','--project','My Doc','--output-dir','My Outputs'];
  assert.deepEqual(parseArgs(args),{bundle:'Local Bundle',shell:'Studio Shell',bridgeArgs:args.slice(4)});
  const opt=[...args,'--enable-openai','true','--image-model','gpt-image-example'];
  assert.deepEqual(parseArgs(opt).bridgeArgs,opt.slice(4));
  assert.throws(()=>parseArgs([...args,'--api-key','never-allowed']));
  for(const bad of [[...args,'--port','9876'],[...args,'--url','https://example.invalid'],[...args,'--project','Wrong'],args.slice(0,-1)]) assert.throws(()=>parseArgs(bad));
});
for (const outcome of ['success','startup failure','abnormal exit']) test('owns shell and closes bridge on '+outcome,async()=>{
  const secret='http://127.0.0.1:45123/#session='+'a'.repeat(48);
  let closed=0, wrote='';
  const invoke=ownWindow({url:secret,close:async()=>{closed++}}, 'trusted-local-shell',(file,args,opts)=>{
    assert.equal(file,'trusted-local-shell'); assert.deepEqual(args,['--session-stdin']); assert.equal(opts.stdio[0],'pipe');
    const c = new EventEmitter();
    c.stdin=new Writable({write(chunk,_,cb){wrote+=chunk;cb();}});
    process.nextTick(()=>outcome==='startup failure'?c.emit('error',Error('missing executable')):c.emit('close',outcome==='success'?0:1,null));
    return c;
  });
  if(outcome==='success') await invoke; else await assert.rejects(invoke);
  assert.equal(wrote,secret+'\n');assert.equal(closed,1);
});
