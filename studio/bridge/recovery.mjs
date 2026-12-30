/** Local single-editor journal and shallow catalog. No paths supplied by clients. */
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {createHash,createHmac,randomUUID} from 'node:crypto';
const HASH=/^[a-f0-9]{64}$/;
const DOC=4*1024*1024, RECORD=DOC+64*1024;
export const sha=data=>createHash('sha256').update(data).digest('hex');
function fail(message,status=409){throw Object.assign(new Error(message),{status});}
const missing=e=>e.code==='ENOENT';
const privateDir='.versemotion-recovery';
export async function readDocument(file,limit=DOC) {
  // Reject symlinks in *any* component, not just the leaf. Nonblocking open
  // then fstat prevents a FIFO/device from turning an open request into a hang.
  if(await fs.realpath(file)!==file)fail('Local file location changed');
  const h=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));
  try{
    const s=await h.stat();if(!s.isFile())fail('Expected a regular file');
    if(s.size>limit)fail('Local file exceeds the size limit',413);
    const buf=Buffer.alloc(s.size+1);let used=0;
    while(used<buf.length){const {bytesRead}=await h.read(buf,used,buf.length-used,null);if(!bytesRead)break;used+=bytesRead;}
    if(used!==s.size)fail('File changed while reading; retry');
    return buf.subarray(0,used);
  }finally{await h.close();}
}
export function catalog(root,start,sessionKey){
  const identify=file=>createHmac('sha256',sessionKey).update(path.relative(root,file)).digest('hex');
  async function scan(){
    if(await fs.realpath(root)!==root)fail('Project folder changed on disk');
    const files=new Set([start]);let count=0;
    const ds=await fs.opendir(root);
    for await(const ent of ds){
      if(++count>4096||files.size>=256)break;
      if(ent.name.startsWith('.')||/[\x00-\x1f\x7f]/.test(ent.name))continue;
      const p=path.join(root,ent.name);
      let file;
      if(ent.isFile()&&ent.name.endsWith('.versemotion.json'))file=p;
      else if(ent.isDirectory())file=path.join(p,'project.versemotion.json');
      else continue;
      try{
        const s=await fs.lstat(file);if(s.isFile()&&s.nlink===1&&s.size<=DOC&&await fs.realpath(file)===file)files.add(file);
      }catch(e){if(!missing(e)&&e.code!=='EACCES'&&e.code!=='ENOTDIR')throw e;}
    }
    return [...files].sort().map(file=>({file,id:identify(file),label:path.relative(root,file).split(path.sep).join('/')}));
  }
  return {async list(current){return (await scan()).map(({id,label,file})=>({id,label,current:file===current}));},
    async resolve(id){if(typeof id!=='string'||!HASH.test(id))fail('Unknown project',404);
      const item=(await scan()).find(x=>x.id===id);if(!item)fail('Project is no longer available',404);return item.file;}};
}
async function syncDir(dir){
  // Windows does not support fsync on directory handles via Node. The file is
  // still flushed before same-directory rename; do not promise power-loss durability.
  if(process.platform==='win32')return;
  const h=await fs.open(dir,'r');try{await h.sync();}finally{await h.close();}
}
// A separate per-project key and integrity digest detect torn/edited records;
// neither a record nor its metadata confers authority to open another document.
export function journal(root,projectPath){
  const key=sha(path.relative(root,projectPath));
  const dir=path.join(root,privateDir),file=path.join(dir,key+'.json');
  async function directory(create=false){
    if(await fs.realpath(root)!==root)fail('Project folder changed on disk');
    if(create){
      try{await fs.mkdir(dir,{mode:0o700});await syncDir(root);}
      catch(e){if(e.code!=='EEXIST')throw e;}
    }
    const s=await fs.lstat(dir);if(!s.isDirectory()||await fs.realpath(dir)!==dir)
      fail('Unsafe recovery folder; no data was written');
    if(process.getuid&&(s.uid!==process.getuid()||(s.mode&0o077)!==0))
      fail('Recovery folder must be private and owned by the current user (mode 0700)');
  }
  async function read(){
    let bytes;
    try{await directory();bytes=await readDocument(file,RECORD);}catch(e){if(missing(e))return null;if(e.status===413)return {corrupt:true};throw e;}
    try{
      const rec=JSON.parse(bytes);
      const {integrity,...data}=rec;
      if(data.version!==1||data.key!==key||!HASH.test(data.baseHash)||!Number.isSafeInteger(data.revision)||data.revision<0||
        !Number.isFinite(Date.parse(data.updatedAt))||typeof data.project!=='object'||data.project?.schemaVersion!==1||
        sha(JSON.stringify(data))!==integrity)throw Error();
      return {...data,integrity};
    }catch{return {corrupt:true};}
  }
  async function write(project,revision,baseHash){
    await directory(true);
    const data={version:1,key,baseHash,revision,updatedAt:new Date().toISOString(),project};
    const integrity=sha(JSON.stringify(data)),bytes=Buffer.from(JSON.stringify({...data,integrity}));
    if(bytes.length>RECORD)fail('Recovery exceeds size limit',413);
    const tmp=path.join(dir,key+'-'+randomUUID()+'.tmp');
    let h;
    try{
      h=await fs.open(tmp,'wx',0o600);await h.writeFile(bytes);await h.sync();await h.close();h=null;
      await fs.rename(tmp,file);await syncDir(dir);
    }finally{if(h)await h.close();await fs.unlink(tmp).catch(e=>{if(!missing(e))throw e;});}
    return integrity;
  }
  async function discard(){try{await directory();await fs.unlink(file);await syncDir(dir);}catch(e){if(!missing(e))throw e;}}
  return {read,write,discard};
}
