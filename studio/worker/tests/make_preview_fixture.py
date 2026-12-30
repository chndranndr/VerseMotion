#!/usr/bin/env python3
"""Optional reproduction of the 720p synthetic benchmark fixture.
Uses NumPy and Pillow for seeded grain; neither is required by Studio or its worker tests.
Refuses to reuse a directory. No user media or remote assets.
"""
import argparse, json, wave
from pathlib import Path
import numpy as np
from PIL import Image
ap=argparse.ArgumentParser(description=__doc__)
ap.add_argument("output",type=Path)
fx=ap.parse_args().output
fx.mkdir(mode=0o700,parents=True,exist_ok=False)
med=fx/"media";med.mkdir()
repo=Path(__file__).resolve().parents[3]
sw,sh=1280,720
Y,X=np.mgrid[0:sh,0:sw];x=X/sw;y=Y/sh
# Procedural, original QA artwork; no externally sourced images or music.
sky=np.array([22,27,42])+(np.array([214,106,69])-np.array([22,27,42]))*np.minimum(1,y[:,:,None]/.87)**1.4
cx,cy=.81,.45; disk=((x-cx)**2+((y-cy)*sh/sw)**2)<.103**2
sky[disk]=np.array([249,175,112]); stripe=disk&(y>.49)&((Y%11)<2);sky[stripe]*=.82
for n,(base,amp,col) in enumerate([(.73,.08,[96,75,89]),(.75,.075,[62,60,79]),(.81,.085,[40,45,61]),(.9,.08,[22,30,43])]):
 ridge=base+amp*np.sin(x*(7.5+n)+n)+amp*.24*np.sin(x*22+n*1.7)+amp*.12*np.sin(x*65+3*n)
 sky[y>=ridge]=col
grain=np.random.default_rng(5).normal(0,.65,(sh,sw,1));Image.fromarray(np.uint8(np.clip(sky+grain,0,255))).save(med/'cover.png')
rate=48000; t=np.arange(rate*3)/rate; rng=np.random.default_rng(19); envelope=sum(np.exp(-((t-c)/w)**2) for c,w in [(.36,.085),(.86,.11),(1.41,.07),(1.91,.16),(2.54,.1)]);samples=np.int16(rng.normal(0,.12,t.size)*envelope*32767)
with wave.open(str(med/'track.wav'),'wb') as wav: wav.setnchannels(1);wav.setsampwidth(2);wav.setframerate(rate);wav.writeframes(samples.tobytes())
doc=json.loads((repo/'docs/examples/first-cut.versemotion.json').read_text());doc['title']='Signal study';doc['canvas'].update(width=sw,height=sh);l=doc['scenes'][0]['layers'][-1];l.update(x=sw//2,y=int(.56*sh),fontSize=63);l['cues'][0]['text']='Into the quiet';l['cues'][1]['text']='Light takes shape';pfile=fx/'Signal study.versemotion.json';pfile.write_text(json.dumps(doc))
print(pfile)
