import test from 'node:test';
import assert from 'node:assert/strict';
import {checkScene} from './native.mjs';

const scene = {height:180,fontFamily:'DejaVu Sans',caption:{
  fontSize:64/6,movePixels:4,color:'#ffffff',position:'center',fadeMs:120,moveMs:180,
}};
test('canonical native caption scales to the fixture height', () => assert.doesNotThrow(() => checkScene(scene)));
test('rejects unimplemented scene changes instead of silently substituting', () => {
  for (const [k,v] of Object.entries({fontSize:96,color:'#ff0000',movePixels:0,moveMs:60,fadeMs:350,position:'left'})) {
    assert.throws(() => checkScene({...scene,caption:{...scene.caption,[k]:v}}),/Unsupported/);
  }
  assert.throws(() => checkScene({...scene,fontFamily:'Different font'}),/Unsupported/);
  assert.throws(() => checkScene({...scene,preset:'ultrafast'}),/Unsupported/);
});
