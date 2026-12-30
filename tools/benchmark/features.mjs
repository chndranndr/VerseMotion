// Offline benchmark features: compare identical input samples, not backend-specific FFT implementations.
import { run } from './common.mjs';
export const sampleRate=48000;
export function decode(file) {
  const pcm=run('ffmpeg',['-v','error','-i',file,'-map','0:a:0','-ac','1','-ar',String(sampleRate),'-f','f32le','pipe:1'],{binary:true});
  const a=new Float32Array(pcm.length/4); for(let i=0;i<a.length;i++) a[i]=pcm.readFloatLE(i*4); return a;
}
export function analyze(a,fps,frameCount) {
  const N=2048, hop=512, w=Float64Array.from({length:N},(_,i)=>0.5-0.5*Math.cos(2*Math.PI*i/(N-1)));
  const bins=[];
  for(let k=Math.ceil(40*N/sampleRate);k<=Math.floor(180*N/sampleRate);k++) bins.push(2*Math.cos(2*Math.PI*k/N));
  const env=[];
  for(let center=0; center<a.length+hop;center+=hop) {
    let sum=0;
    for(const c of bins) {
      let a1=0,a2=0;
      for(let i=0;i<N;i++){const q=(a[center+i-N/2]??0)*w[i] + c*a1-a2; a2=a1;a1=q;}
      sum+=Math.max(0,a1*a1+a2*a2-c*a1*a2);
    }
    env.push(Math.sqrt(sum));
  }
  const sorted=env.toSorted((a,b)=>a-b), normal=sorted[Math.floor((sorted.length-1)*0.95)]||1;
  const quant=x=>Math.round(x*1e6)/1e6;
  return {fps,method:'48k mono; Hann 2048; 512-sample hop; 40–180 Hz DFT-bin energy via Goertzel; 95th percentile normalized; linear interpolation, no smoothing; zero-padded centered 800 ms waveform; six decimal places',frames:Array.from({length:frameCount},(_,i)=>{
    const p=i*sampleRate/fps/hop, ix=Math.floor(p),x=p-ix;
    return {bass:quant(Math.max(0,Math.min(1,((env[ix]??0)*(1-x)+(env[ix+1]??0)*x)/normal))),waveform:Array.from({length:128},(_,j)=>quant(Math.max(-1,Math.min(1,a[Math.round(sampleRate*(i/fps+(j/127-0.5)*0.8))]??0))))};
  })};
}
