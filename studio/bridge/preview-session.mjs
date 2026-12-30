import { spawn } from 'node:child_process';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';

const MAX_LINE = 1 << 20;
const PNG = Buffer.from('89504e470d0a1a0a','hex');
const IEND = Buffer.from('0000000049454e44ae426082','hex');
const index = n => Number.isSafeInteger(n) && n >= 0;
const plain = x => x && typeof x === 'object' && !Array.isArray(x);
const failure = (status,message) => Object.assign(new Error(message),{status});
const legacy = () => Object.assign(failure(501,'This worker does not support preview-session'),{fallbackAllowed:true});
const protocol = () => failure(502,'Invalid preview worker response');
const legacyError = text => text.split('\n').some(line => {
  try { return /^unknown command; expected (?:new, )?inspect, validate, frame, export, analyze, relink or import-lrc$/.test(JSON.parse(line).error); }
  catch { return false; }
});

// Return only fields used by the browser. Geometry may be outside the canvas
// (intentional clipping), but never NaN, a negative extent, or arbitrary JSON.
export function checkedTextBounds(rows) {
  if (!Array.isArray(rows) || rows.length > 4096) throw protocol();
  return rows.map(b => {
    const out={};
    if (!plain(b)) throw protocol();
    for (const key of ['sceneId','layerId','cueId']) {
      if (typeof b[key] !== 'string' || !b[key].length || b[key].length > 1024) throw protocol();
      out[key]=b[key];
    }
    for (const key of ['x','y','width','height','anchorX','anchorY']) {
      if (!Number.isFinite(b[key]) || ((key==='width'||key==='height') && b[key]<0)) throw protocol();
      out[key]=b[key];
    }
    return out;
  });
}

function sameParent(file,dir) {
  return typeof file==='string' && path.isAbsolute(file) && path.normalize(file)===file && path.dirname(file)===dir;
}
async function checkPng(file) {
  if (!(await lstat(file)).isFile() || await realpath(file)!==file) throw protocol();
  const h=await open(file,'r');
  try {
    const {size}=await h.stat();
    if(size<57)throw protocol();
    const b=Buffer.alloc(24),end=Buffer.alloc(IEND.length);
    const [{bytesRead},tail]=await Promise.all([h.read(b,0,b.length,0),h.read(end,0,end.length,size-end.length)]);
    if (bytesRead!==b.length || tail.bytesRead!==IEND.length || !end.equals(IEND) || !b.subarray(0,8).equals(PNG) ||
        b.readUInt32BE(8)!==13 || b.toString('ascii',12,16)!=='IHDR' ||
        !b.readUInt32BE(16) || !b.readUInt32BE(20)) throw protocol();
  } finally { await h.close(); }
}

// One in-flight request, no queue. The editor already coalesces rapid seeks.
// Construct with canonical, host-authorized directories; paths never come from HTTP.
export class PreviewSession {
  #run; #closed=false; #busy=false; #unsupported=false;
  constructor({worker,projectRoot,outputDir,font,timeoutMs=30000}) {
    if (![worker,projectRoot,outputDir].every(x=>typeof x==='string' && path.isAbsolute(x)) ||
       (font && !path.isAbsolute(font)) || projectRoot===outputDir || !index(timeoutMs) || timeoutMs<1)
      throw Error('Invalid preview configuration');
    Object.assign(this,{worker,projectRoot,outputDir,font,timeoutMs});
  }
  #kill(run,err) {
    if (!run) return;
    run.fatal ||= err;
    const child=run.child;
    if (child.pid && !run.ended) {
      // A dead leader can leave a decoder alive in its process group holding a
      // copy of stdout. Do not wait indefinitely on inherited pipe handles.
      try { if(process.platform==='win32') child.kill('SIGKILL'); else process.kill(-child.pid,'SIGKILL'); }
      catch(e) { if(e.code!=='ESRCH') child.kill('SIGKILL'); }
      child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();
    }
  }
  #start() {
    const args=['preview-session','--project-root',this.projectRoot,'--output-dir',this.outputDir,'--fast-preview'];
    if(this.font)args.push('--font',this.font);
    const child=spawn(this.worker,args,{cwd:this.outputDir,stdio:['pipe','pipe','pipe'],shell:false,
      windowsHide:true,detached:process.platform!=='win32'});
    const r={child,seen:false,buf:Buffer.alloc(0),err:'',pending:null,fatal:null};
    this.#run=r;
    r.done=new Promise(resolve=>child.once('close',(code,signal)=>{
      r.ended=true;
      if (!r.fatal && !r.seen && code===1 && !signal && legacyError(r.err)) {
        this.#unsupported=true; r.fatal=legacy();
      }
      if (this.#run===r) this.#run=undefined;
      r.pending?.reject(r.fatal || failure(502,'Preview worker exited before replying'));
      resolve();
    }));
    child.once('error',()=>this.#kill(r,failure(502,'Preview worker could not start')));
    // An unsupported old CLI can close stdin before its diagnostic is delivered:
    // decide on EPIPE only after the process closes or times out.
    child.stdin.on('error',e=>{if(e.code!=='EPIPE')this.#kill(r,failure(502,'Preview worker input failed'));});
    child.stderr.on('data',b=>{r.err=(r.err+b.toString('utf8')).slice(-8192);});
    child.stdout.on('data',b=>{
      if(r.fatal)return;
      const p=r.pending;
      if(!p || p.answered || r.buf.length+b.length>MAX_LINE){this.#kill(r,protocol());return;}
      r.buf=Buffer.concat([r.buf,b]);
      const nl=r.buf.indexOf(10);
      if(nl<0)return;
      r.seen=true;
      if(nl!==r.buf.length-1){this.#kill(r,protocol());return;}
      try {
        const msg=JSON.parse(r.buf.toString('utf8',0,nl));r.buf=Buffer.alloc(0);
        if(!plain(msg) || typeof msg.ok!=='boolean' || ['requestId','revision','frame'].some(k=>msg[k]!==p.request[k])) throw protocol();
        p.answered=true;
        if(!msg.ok){
          if(typeof msg.error!=='string' || !msg.error.length) throw protocol();
          p.reject(failure(422,msg.error.slice(0,1000)));return;
        }
        if(msg.output!==p.request.output || !Number.isFinite(msg.wallMs) || msg.wallMs<0 ||
           !Array.isArray(msg.warnings) || msg.warnings.length>4096 ||
           msg.warnings.some(w=>typeof w!=='string'||w.length>4096)) throw protocol();
        p.resolve({requestId:msg.requestId,revision:msg.revision,frame:msg.frame,output:msg.output,
          wallMs:msg.wallMs,warnings:msg.warnings,textBounds:checkedTextBounds(msg.textBounds)});
      } catch {this.#kill(r,protocol());}
    });
    return r;
  }
  async request({project,output,requestId,revision,frame}) {
    if(this.#closed)throw failure(409,'Preview session closed');
    if(this.#busy)throw failure(409,'Preview already rendering; retry latest request');
    if(this.#unsupported)throw legacy();
    if(![requestId,revision,frame].every(index) || !sameParent(project,this.projectRoot) ||
       !sameParent(output,this.outputDir) || path.extname(output)!=='.png') throw failure(400,'Invalid internal preview request');
    this.#busy=true;
    let r,timer;
    try{
      if(await realpath(project)!==project || !(await lstat(project)).isFile() || await realpath(this.outputDir)!==this.outputDir)
        throw failure(409,'Preview inputs changed on disk');
      try{await lstat(output);throw failure(409,'Preview output already exists');}catch(e){if(e.code!=='ENOENT')throw e;}
      if(this.#closed)throw failure(409,'Preview session closed');
      r=this.#run || this.#start();
      if(r.fatal)throw r.fatal;
      const request={requestId,revision,frame,project,output};
      const response=new Promise((resolve,reject)=>{r.pending={request,resolve,reject,answered:false};});
      timer=setTimeout(()=>this.#kill(r,failure(504,'Preview worker timed out')),this.timeoutMs);
      r.child.stdin.write(JSON.stringify(request)+'\n');
      const msg=await response;
      try {await checkPng(output);} catch {this.#kill(r,protocol());}
      if(r.fatal)throw r.fatal;
      if(this.#closed)throw failure(409,'Preview session closed');
      return msg;
    } finally {
      clearTimeout(timer);
      if(r){r.pending=null;if(r.fatal)await r.done;}
      this.#busy=false;
    }
  }
  async close() {
    this.#closed=true;
    const r=this.#run;
    if(!r)return;
    if(r.pending)this.#kill(r,failure(409,'Preview session closed'));
    else r.child.stdin.end(); // EOF lets Rust drop its frozen media and cache.
    const timer=setTimeout(()=>this.#kill(r,failure(409,'Preview session closed')),500);
    try{await r.done;}finally{clearTimeout(timer);}
  }
}
