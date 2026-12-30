// Local Linux browser preview dependency checks. No installation or network.
import {execFileSync} from 'node:child_process';
import {readFileSync, lstatSync, realpathSync, accessSync, constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute, relative, resolve, sep} from 'node:path';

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
export function runtime(worker) {
  if(process.platform!=='linux') throw new Error('local package currently supports Linux only; this is not an installer');
  if(Number(process.versions.node.split('.')[0])<22) throw new Error('Node 22 or newer is required');
  if(file(worker).size>64*1024*1024)throw new Error('worker exceeds package limit (64 MiB)');
  accessSync(worker,constants.X_OK);
  const header=readFileSync(worker).subarray(0,64);
  const machine={x64:62,arm64:183}[process.arch];
  if(!header.subarray(0,4).equals(Buffer.from([0x7f,0x45,0x4c,0x46])) ||
     header.length<64 || header[4]!==2 || header[5]!==1 || !machine || header.readUInt16LE(18)!==machine)
    throw new Error('worker ELF architecture does not match this host');
  // Only inspect the trusted locally built worker. Do not package a foreign executable.
  const deps=command('ldd',[worker]);
  if(/not found/i.test(deps)) throw new Error('worker is missing shared libraries: '+deps);
  const encoders=command('ffmpeg',['-hide_banner','-encoders']);
  if(!/^\s*V\S*\s+libx264\b/m.test(encoders) || !/^\s*A\S*\s+aac\b/m.test(encoders))
    throw new Error('FFmpeg lacks libx264 or AAC encoding support');
  const ffmpeg=command('ffmpeg',['-version']);
  const ffprobe=command('ffprobe',['-version']);
  const defaultFont=command('fc-match',['-f','%{family}','DejaVu Sans']);
  if(!defaultFont.trim()) throw new Error('no font available from Fontconfig');
  const tauri={};
  for(const name of ['webkit2gtk-4.1','javascriptcoregtk-4.1','gtk+-3.0','glib-2.0','librsvg-2.0','libsoup-3.0','ayatana-appindicator3-0.1']) {
    tauri[name]=command('pkg-config',['--modversion',name],{required:false});
  }
  return {platform:process.platform,architecture:process.arch,node:process.version,
    ffmpeg:ffmpeg.split('\n')[0],ffprobe:ffprobe.split('\n')[0],
    ffmpegConfiguration:ffmpeg.split('\n').find(l=>l.startsWith('configuration:'))||'not reported',
    linkedLibraries:deps.replace(/0x[0-9a-f]+/gi,'0x…').split('\n').map(x=>x.trim()),
    defaultFont,tauriDevelopmentPackages:tauri,hasDisplay:Boolean(process.env.DISPLAY||process.env.WAYLAND_DISPLAY),
    rust:command('rustc',['--version'],{required:false}),
    note:'Node, browser, FFmpeg/FFprobe, Fontconfig, installed fonts and linked system libraries are host prerequisites, not included.'};
}
