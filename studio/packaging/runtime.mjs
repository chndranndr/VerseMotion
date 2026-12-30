// Host-specific local browser preview dependency checks. No installation or network.
import {execFileSync} from 'node:child_process';
import {readFileSync, lstatSync, realpathSync, existsSync, accessSync, constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute, relative, resolve, join, sep} from 'node:path';

export function command(executable, args, {required = true} = {}) {
  try {
    return execFileSync(executable,args,{encoding:'utf8',timeout:15000,
      maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe']}).trim();
  } catch (err) {
    if (!required) return null;
    throw new Error(executable + ' ' + args.join(' ') + ' failed: ' + (err.stderr?.toString().trim() || err.message));
  }
}
export function isWithin(dir, candidate) {
  const rel=relative(dir,candidate);
  return rel==='' || (!isAbsolute(rel) && rel!=='..' && !rel.startsWith('..'+sep));
}
export function file(path) {
  const meta=lstatSync(path);
  if (!meta.isFile() || meta.isSymbolicLink()) throw new Error('expected regular nonsymlink file: '+path);
  return meta;
}
export function directory(path) {
  if (!lstatSync(path).isDirectory()) throw new Error('expected nonsymlink directory: '+path);
  const actual=realpathSync(path);
  if (actual!==resolve(path)) throw new Error('unexpected symlink in directory path: '+path);
  return actual;
}
export function hash(path) { file(path); return createHash('sha256').update(readFileSync(path)).digest('hex'); }
export function targetNames(platform=process.platform, arch=process.arch) {
  if (!(platform==='linux' && ['x64','arm64'].includes(arch)) && !(platform==='win32' && arch==='x64'))
    throw new Error('unsupported preview target: '+platform+' '+arch);
  const suffix=platform==='win32'?'.exe':'';
  return {worker:'versemotion-worker'+suffix,desktop:'versemotion-desktop'+suffix};
}
// Header checks protect against accidental cross-staging, not untrusted executables.
export function checkArchitecture(b,platform=process.platform,arch=process.arch) {
  targetNames(platform,arch);
  if(platform==='win32'){
    const pos=b.length>=64?b.readUInt32LE(60):0;
    if (b[0]!==0x4d || b[1]!==0x5a || pos<64 || pos>b.length-26 ||
        b.readUInt32LE(pos)!==0x4550 || b.readUInt16LE(pos+4)!==0x8664 ||
        b.readUInt16LE(pos+6)===0 || b.readUInt16LE(pos+20)<112 || pos+24+b.readUInt16LE(pos+20)>b.length ||
        b.readUInt16LE(pos+24)!==0x20b ||
        !(b.readUInt16LE(pos+22)&2) || (b.readUInt16LE(pos+22)&0x2000))
      throw new Error('worker PE architecture or image type does not match Windows x64 executable');
  }else if(b.length<64||!b.subarray(0,4).equals(Buffer.from([0x7f,0x45,0x4c,0x46]))||
    b[4]!==2||b[5]!==1||b.readUInt16LE(18)!==({x64:62,arm64:183})[arch])
      throw new Error('worker ELF architecture does not match this host');
}
export function runtime(worker) {
  targetNames();
  if(Number(process.versions.node.split('.')[0])<24) throw new Error('Node 24 or newer is required');
  if(file(worker).size>64*1024*1024)throw new Error('worker exceeds package limit (64 MiB)');
  accessSync(worker,constants.X_OK);
  checkArchitecture(readFileSync(worker));
  const windows=process.platform==='win32';
  const deps=windows?null:command('ldd',[worker]);
  if(deps && /not found/i.test(deps)) throw new Error('worker is missing shared libraries: '+deps);
  const encoders=command('ffmpeg',['-hide_banner','-encoders']);
  if(!/^\s*V\S*\s+libx264\b/m.test(encoders) || !/^\s*A\S*\s+aac\b/m.test(encoders))
    throw new Error('FFmpeg lacks libx264 or AAC encoding support');
  const ffmpeg=command('ffmpeg',['-version']);
  const ffprobe=command('ffprobe',['-version']);
  const defaultFont=windows
    ? ['segoeui.ttf','arial.ttf'].map(n=>join(process.env.SystemRoot||'C:\\Windows','Fonts',n)).find(existsSync)
    : command('fc-match',['-f','%{family}','DejaVu Sans']);
  if(!defaultFont?.trim()) throw new Error('no supported system font found');
  const tauri={};
  if(!windows) for(const name of ['webkit2gtk-4.1','javascriptcoregtk-4.1','gtk+-3.0','glib-2.0','librsvg-2.0','libsoup-3.0','ayatana-appindicator3-0.1']) {
    tauri[name]=command('pkg-config',['--modversion',name],{required:false});
  }
  return {platform:process.platform,architecture:process.arch,node:process.version,
    ffmpeg:ffmpeg.split('\n')[0],ffprobe:ffprobe.split('\n')[0],
    ffmpegConfiguration:ffmpeg.split('\n').find(l=>l.startsWith('configuration:'))||'not reported',
    linkedLibraries:deps?deps.replace(/0x[0-9a-f]+/gi,'0x…').split('\n').map(x=>x.trim()):null,
    defaultFont,tauriDevelopmentPackages:tauri,hasDisplay:windows?null:Boolean(process.env.DISPLAY||process.env.WAYLAND_DISPLAY),
    rust:command('rustc',['--version'],{required:false}),
    note:'Node, browser, FFmpeg/FFprobe, installed fonts and system libraries are host prerequisites, not included.'};
}
