import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRange} from './acceptance.mjs';

const good = () => ({streams:[{codec_type:'video',codec_name:'h264',width:1920,height:1080,
  nb_read_frames:'30',avg_frame_rate:'30/1',start_time:'0.000000',duration:'1.000000'},
  {codec_type:'audio',codec_name:'aac',sample_rate:'48000',start_time:'0.000000',duration:'1.000000'}]});
test('exact range and AAC timing pass',()=>assert.equal(verifyRange(good()).frames,30));
test('missing audio, wrong fps, frame loss and shifted or short audio fail',()=>{
  for (const change of [s=>s.pop(),s=>s[0].avg_frame_rate='24/1',s=>s[0].nb_read_frames='29',
    s=>s[1].start_time='0.035',s=>s[1].duration='.8',s=>delete s[1].duration]) {
    const p=good(); change(p.streams); assert.throws(()=>verifyRange(p));
  }
});
