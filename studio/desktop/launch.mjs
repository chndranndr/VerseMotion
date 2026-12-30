// Local, explicitly selected source build. No installation, shell command strings,
// remote URL, public bind, or Tauri filesystem/command permissions.
import {spawn} from 'node:child_process';
import {accessSync,constants,lstatSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {targetNames} from '../packaging/runtime.mjs';
import {verify,argumentsFor} from '../packaging/launch.mjs';

export function parseArgs(args) {
  const opts = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const [key,value] = args.slice(i,i+2);
    if (!['--bundle','--shell','--project','--output-dir','--font'].includes(key) || opts.has(key) || !value || value.startsWith('--')) throw Error('Invalid or duplicate local desktop option');
    opts.set(key, value);
  }
  for (const key of ['--bundle','--shell','--project','--output-dir']) if (!opts.has(key)) throw Error('Required: --bundle DIR --shell FILE --project FILE --output-dir DIR');
  const bundle = opts.get('--bundle'), shell = opts.get('--shell');
  opts.delete('--bundle'); opts.delete('--shell');
  return {bundle, shell, bridgeArgs: [...opts].flat()};
}

/** Only the trusted locally built native shell is spawned. The URL never appears in argv or logs. */
export async function ownWindow(bridge, executable, spawnWindow=spawn) {
  let child;
  const stop = () => child?.kill('SIGTERM');
  let stopping = false;
  const interrupt = () => { stopping = true; stop(); };
  const signals = ['SIGINT','SIGTERM','SIGHUP'];
  try {
    child = spawnWindow(executable, ['--session-stdin'], {stdio:['pipe','ignore','inherit']});
    for (const signal of signals) process.once(signal, interrupt);
    const exit = new Promise((resolve,reject) => {
      child.once('error', reject);
      child.once('close', (code,signal) => resolve({code,signal}));
    });
    child.stdin.on('error', () => {}); // Child exit/error determines result.
    child.stdin.write(bridge.url+'\n');
    const {code,signal} = await exit;
    if (code !== 0 && !stopping) throw Error('Native Studio shell exited without a successful close'+(signal ? ' ('+signal+')' : ''));
  } finally {
    for (const signal of signals) process.removeListener(signal,interrupt);
    child?.stdin?.destroy();
    await bridge.close();
  }
}

export async function runDesktop(args) {
  const names=targetNames();
  if (process.platform === 'linux' && !(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) throw Error('A local Linux graphical display is required (the portable browser launcher is separate).');
  const opts = parseArgs(args);
  const bundle = realpathSync(opts.bundle);
  const executable = realpathSync(opts.shell);
  if (executable !== path.resolve(opts.shell) || path.basename(executable) !== names.desktop || !lstatSync(executable).isFile()) throw Error('Select the locally built versemotion-desktop executable');
  accessSync(executable, constants.X_OK);
  await ownWindow(await startVerifiedBridge(bundle, opts.bridgeArgs), executable);
}

export async function startVerifiedBridge(bundle, bridgeArgs) {
  verify(bundle);  // Same staged worker hashes, runtime checks and host restriction as the portable fallback.
  const [modulePath, ...pairs] = argumentsFor(bundle,bridgeArgs);
  const k = {'--project':'project','--worker':'worker','--editor-dir':'editorDir','--output-dir':'outputDir','--port':'port','--font':'font'};
  const options = Object.fromEntries(Array.from({length:pairs.length/2},(_,i)=>[k[pairs[2*i]],pairs[2*i+1]]));
  options.port = 0; // never reuse another session's address
  const {startBridge} = await import(pathToFileURL(modulePath));
  return startBridge(options);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runDesktop(process.argv.slice(2)).catch(err => { console.error(err.message); process.exitCode=1; });
}
