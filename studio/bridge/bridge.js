/* Trusted loopback adapter. No external network. The launch capability lives in
 * the fragment (never an HTTP referrer or request) and tab sessionStorage. */
(() => {
  'use strict';
  const params=new URLSearchParams(location.hash.slice(1));
  const supplied=params.get('session'), key='versemotion-local-session';
  if(supplied&&/^[0-9a-f]{48}$/.test(supplied)){sessionStorage.setItem(key,supplied);history.replaceState(null,'',location.pathname+location.search);}
  const token=sessionStorage.getItem(key);
  if(!token)return; // Loading editor outside of the launcher never grants a session.
  async function rpc(method,body={}){
    const r=await fetch('/api/'+method,{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body)});
    const result=await r.json();if(!r.ok)throw new Error(result.error||'Local operation failed');return result;
  }
  let activeDocument;
  const open=async()=>{
    // React starts a new edit history at revision zero on open/reload. Request a
    // fresh epoch only when the user opens the document; passive API inspection
    // must not invalidate ongoing work. Running exports always refuse reopen.
    const end=performance.now()+3000;
    for(;;)try{
      const d=await rpc('reopen',{documentId:activeDocument});activeDocument=d.documentId;return d;
    }catch(e){
      if(e.message!=='Wait for current project operations before switching documents'||performance.now()>=end)throw e;
      await new Promise(resolve=>setTimeout(resolve,150));
    }
  };
  async function newProject(b){
    const files={};for(const role of ['image','audio','video','lrc']){
      if(b[role]!==undefined){if(!(b[role] instanceof File))throw new Error('Choose local media files');files[role]={name:b[role].name,size:b[role].size};}
    }
    if(!confirm('Create a new project folder beside the originally opened project and copy only the selected local files into it? The original project and files will not be overwritten.'))return null;
    const {draftId}=await rpc('newBegin',{documentId:activeDocument,title:b.title,canvas:b.canvas,files});
    try{
      for(const role of Object.keys(files)){
        const r=await fetch('/api/newUpload/'+draftId+'/'+role,{method:'POST',credentials:'omit',headers:{'Content-Type':'application/octet-stream',Authorization:'Bearer '+token},body:b[role]});
        const result=await r.json();if(!r.ok)throw new Error(result.error||'Local file upload failed');
      }
      const d=await rpc('newCommit',{draftId});activeDocument=d.documentId;return d;
    }catch(e){await rpc('newCancel',{draftId}).catch(()=>{});throw e;}
  }
  window.verseMotionBridge=Object.freeze({
    version:1,
    open,
    newProject,
    artCapabilities:()=>rpc('artCapabilities'),artPrepare:b=>rpc('artPrepare',b),artConfirm:b=>rpc('artConfirm',b),
    artAccept:b=>rpc('artAccept',b),artCancel:b=>rpc('artCancel',b),artDiscard:b=>rpc('artDiscard',b),
    aiCapabilities:()=>rpc('aiCapabilities'),
    aiPrepare:b=>rpc('aiPrepare',b),
    aiConfirm:b=>rpc('aiConfirm',b),
    aiCancel:b=>rpc('aiCancel',b),
    listProjects:()=>rpc('listProjects'),
    async openProject(b){const d=await rpc('openProject',b);activeDocument=d.documentId;return d;},
    recoveryStatus:b=>rpc('recoveryStatus',b),
    saveRecovery:b=>rpc('saveRecovery',b),
    recover:b=>rpc('recover',b),
    discardRecovery:b=>rpc('discardRecovery',b),
    frame:b=>rpc('frame',b),
    save:b=>rpc('save',b),
    async relink(b){
      const relativePath=prompt('Relink to an existing media file using its path relative to this project folder (example: media/replacement.png). No files will be copied.');
      if(relativePath===null)return null;
      return rpc('relink',{...b,relativePath});
    },
    importLrc:b=>rpc('importLrc',b),
    async export(b){
      if(!confirm('Render this range and save a new MP4 in the local export directory? Existing exports will not be overwritten.'))return null;
      return rpc('export',b);
    },
    async exportStatus(b){const r=await rpc('exportStatus',b);return r;},
    cancelExport:b=>rpc('cancelExport',b),
    audio:b=>rpc('audio',b),
    audioPeaks:b=>rpc('audioPeaks',b),
  });
})();
