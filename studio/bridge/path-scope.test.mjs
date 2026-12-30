import test from 'node:test';
import assert from 'node:assert/strict';
import {posix,win32} from 'node:path';
import {within} from './server.mjs';

test('Win32 native-worker paths and Node paths use one containment boundary',()=>{
  const root='C:/Studio/日本語 First cut';
  const inside=win32.join(root,'media','track.wav');
  for(const dir of [root,win32.toNamespacedPath(root)]){
    for(const file of [inside,win32.toNamespacedPath(inside)])assert.equal(within(dir,file,win32),true);
    for(const file of [root,root+' extra/track.wav','D:/Studio/file.wav',win32.join(root,'..','foreign.wav')])
      assert.equal(within(dir,win32.toNamespacedPath(file),win32),false);
  }
  assert.equal(within(root,win32.toNamespacedPath(inside.replace('C:', 'c:').replace('Studio', 'sTuDiO')),win32),true);
  const unc=String.raw`\\server\share\Studio`;
  assert.equal(within(unc,win32.toNamespacedPath(win32.join(unc,'clip.wav')),win32),true);
  assert.equal(within(unc,win32.toNamespacedPath(String.raw`\\other\share\Studio\clip.wav`),win32),false);
  assert.equal(within('/home/me','/home/me/clip.wav',posix),true);
  assert.equal(within('/home/me','/home/other/clip.wav',posix),false);
});
