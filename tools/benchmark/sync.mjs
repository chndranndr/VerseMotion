// Measure actual audiovisual marker times. Stream duration equality is deliberately insufficient.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {flags,fail,run,fixtureAt,writeJSON} from './common.mjs';

export function syncEvidence(file,f) {
  if(f.kind!=='sync'||!Array.isArray(f.markers)||!f.markers.length) fail('A flash-and-impulse fixture with marker times is required.');
  const frameMeta=JSON.parse(run('ffprobe',['-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp_time','-of','json',file])).frames;
  // Fixed near-top-left ROI avoids the center caption, pulse and low waveform overlay.
  const gray=run('ffmpeg',['-v','error','-i',file,'-map','0:v:0','-vf','crop=16:16:iw/8:ih/8,scale=1:1:flags=area,format=gray','-fps_mode','passthrough','-an','-f','rawvideo','pipe:1'],{binary:true});
  if(gray.length!==frameMeta.length) fail('Video decode and PTS counts differ');
  const levels=Array.from(gray).sort((a,b)=>a-b), floor=levels[Math.floor((levels.length-1)*0.5)], peak=levels[Math.floor((levels.length-1)*0.985)], contrast=peak-floor;
  // Legacy scene grading may turn white into dark gray. Insist on a detectable
  // contrast, then place the threshold relative to the actual decoded ROI levels.
  const threshold=floor+contrast/2, flashes=[];
  if(contrast>=12)for(let i=0;i<gray.length;i++) if(gray[i]>threshold) flashes.push(Number(frameMeta[i].best_effort_timestamp_time));
  const audio=run('ffmpeg',['-v','error','-copyts','-i',file,'-map','0:a:0','-af','aresample=48000:async=1:first_pts=0','-ac','1','-ar','48000','-f','f32le','pipe:1'],{binary:true});
  let last=-Infinity;const impulses=[];
  for(let i=0;i<audio.length/4;i++) if(Math.abs(audio.readFloatLE(i*4))>0.18){if(i-last>0.10*48000) impulses.push(i/48000);last=i;}
  const markerCountMatches=flashes.length===f.markers.length&&impulses.length===f.markers.length;
  const events=markerCountMatches?f.markers.map(({seconds},i)=>({expected:seconds,visual:flashes[i],audio:impulses[i],avOffsetSeconds:impulses[i]-flashes[i],visualOffsetSeconds:flashes[i]-seconds,audioOffsetSeconds:impulses[i]-seconds})):[];
  const worst=events.length?Math.max(...events.map(e=>Math.abs(e.avOffsetSeconds))):null;
  const maxOffset=events.length?Math.max(...events.map(e=>Math.max(Math.abs(e.visualOffsetSeconds),Math.abs(e.audioOffsetSeconds)))):null;
  return {pass:markerCountMatches && worst<=1/f.fps+1/48000 && maxOffset<=1/f.fps+1/48000,method:'Drawbox white for exactly one frame; test 16x16 ROI at W/8,H/8, area-mean crossing midpoint of median and p98.5 (minimum 12/255 contrast); mono PCM abs>0.18, clusters separated by >100ms, aligned to source PTS using first_pts=0; expected timeline and A/V each within 1 frame',markerCountMatches,roiLuma:{floor,peak,contrast,threshold},flashes,impulses,events,worstAbsoluteAVOffsetSeconds:worst,maxAbsoluteTimelineOffsetSeconds:maxOffset,maxAllowedSeconds:1/f.fps};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const a=flags(process.argv.slice(2),['fixture','input','out']);if(!a.fixture||!a.input) fail('Pass --fixture FILE --input rendered.mp4');
  const result=syncEvidence(a.input,fixtureAt(a.fixture));if(a.out){if(fs.existsSync(a.out))fail('Refusing to overwrite sync evidence');writeJSON(a.out,result);}console.log(JSON.stringify(result,null,2));if(!result.pass)process.exitCode=1;
}
