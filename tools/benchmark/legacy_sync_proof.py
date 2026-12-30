#!/usr/bin/env python3
"""Independent, resolution-matched legacy-only marker proof; no timing benchmark."""
import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

W,H,FPS,FRAMES,SR=1920,1080,30,90,48000
EXPECTED=[.5,1.5,2.5]
# Fixed before rendering. Deliberately away from center captions, frame edges
# and the waveform baseline (78% height). Grid consensus rejects local motion.
TILES=[(x,y) for x in (.17,.83) for y in (.17,.34,.59,.88)]
MIN_STEP=12
MIN_VOTES=5

def cmd(*args):
    return subprocess.run([str(x) for x in args],check=True,capture_output=True,timeout=150).stdout

def ff(*args):
    return cmd('ffmpeg','-v','error','-nostdin','-n',*args)

def save(path,obj):
    path.write_text(json.dumps(obj,indent=2)+'\n')

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def analyze(file):
    meta=json.loads(cmd('ffprobe','-v','error','-count_frames','-show_streams','-of','json',file))['streams']
    v,a=[s for s in meta if s['codec_type']=='video'],[s for s in meta if s['codec_type']=='audio']
    if len(meta)!=2 or len(v)!=1 or len(a)!=1:
        raise ValueError('Expected one video and one audio')
    v,a=v[0],a[0]
    pts=[float(f['best_effort_timestamp_time']) for f in json.loads(cmd('ffprobe','-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp_time','-of','json',file))['frames']]
    raw=ff('-i',file,'-map','0:v:0','-vf','scale=96:54:flags=area,format=gray','-fps_mode','passthrough','-an','-f','rawvideo','pipe:1')
    im=np.frombuffer(raw,np.uint8).reshape(-1,54,96)
    if len(pts)!=FRAMES or len(im)!=FRAMES:
        raise ValueError('Unexpected frame count')
    cadence_ok=all(abs(t-i/FPS)<.001 for i,t in enumerate(pts))
    valid=bool(cadence_ok and v['codec_name']=='h264' and a['codec_name']=='aac' and (v['width'],v['height'])==(W,H) and abs(float(a['duration'])-3)<=1/FPS+.001)
    levels=[]
    for x,y in TILES:
        cx,cy=round(96*x),round(54*y)
        levels.append(im[:,cy-2:cy+3,cx-2:cx+3].mean(axis=(1,2)))
    levels=np.array(levels).T
    # A true marker spans one frame, rises relative to BOTH immediate neighbors,
    # and affects many independently placed tiles. No search around known markers.
    rise=np.zeros_like(levels)
    rise[1:-1]=levels[1:-1]-np.maximum(levels[:-2],levels[2:])
    votes=(rise>=MIN_STEP).sum(axis=1)
    # Boundaries cannot silently hide a shifted marker: check one-sided rise too.
    rise[0]=levels[0]-levels[1]; rise[-1]=levels[-1]-levels[-2]
    votes=(rise>=MIN_STEP).sum(axis=1)
    flashes=[pts[i] for i in range(FRAMES) if votes[i]>=MIN_VOTES]
    pcm=np.frombuffer(ff('-copyts','-i',file,'-map','0:a:0','-af',f'aresample={SR}:async=1:first_pts=0','-ac','1','-ar',str(SR),'-f','f32le','pipe:1'),'<f4')
    hits=np.flatnonzero(np.abs(pcm)>.18)
    starts=hits[np.r_[True,np.diff(hits)>.10*SR]] if len(hits) else []
    impulses=[float(n/SR) for n in starts]
    matched=len(flashes)==len(impulses)==len(EXPECTED)
    av=[a-v for a,v in zip(impulses,flashes)] if matched else []
    timeline=[max(abs(a-t),abs(v-t)) for a,v,t in zip(impulses,flashes,EXPECTED)] if matched else []
    return {'sha256':digest(file),'validStreamsAndCadence':valid,'flashes':flashes,'impulses':impulses,
            'markerCountMatches':matched,'avOffsetsSeconds':av,'timelineErrorsSeconds':timeline,
            'pass':bool(valid and matched and max(map(abs,av))<=1/FPS+1/SR and max(timeline)<=1/FPS+1/SR),
            'rows':[{'frame':i,'pts':pts[i],'tileLuma':levels[i].round(2).tolist(),'tileStep':rise[i].round(2).tolist(),'votes':int(votes[i])} for i in range(FRAMES)]}

def no_flash(r):
    return bool(r['validStreamsAndCadence'] and not r['flashes'] and len(r['impulses'])==3 and all(abs(a-t)<=1/FPS+1/SR for a,t in zip(r['impulses'],EXPECTED)))

def rejects_shift(r):
    # Require correct cardinality but numeric rejection of known >1-frame shift.
    return bool(r['validStreamsAndCadence'] and r['markerCountMatches'] and not r['pass'] and all(abs(a-2/FPS)<.005 for a in r['avOffsetsSeconds']))

def shifted(src,target):
    ff('-i',src,'-map','0:v:0','-map','0:a:0','-c:v','copy','-af','adelay=3200S:all=1','-c:a','aac','-t','3',target)

def sheet(file,target):
    indices=[i for m in (15,45,75) for i in (m-1,m,m+1)]
    raw=ff('-i',file,'-vf','select='+ '+'.join(f'eq(n\\,{i})' for i in indices)+',scale=320:180','-fps_mode','passthrough','-an','-pix_fmt','rgb24','-f','rawvideo','pipe:1')
    frames=np.frombuffer(raw,np.uint8).reshape(-1,180,320,3)
    if len(frames)!=len(indices): raise ValueError('Sample sheet count mismatch')
    im=Image.new('RGB',(960,615),'#15171c'); d=ImageDraw.Draw(im)
    for n,(i,f) in enumerate(zip(indices,frames)):
        x,y=n%3*320,n//3*205
        d.text((x+5,y+4),f'Frame {i}   t={i/FPS:.3f}s',fill='white')
        im.paste(Image.fromarray(f),(x,y+25))
    im.save(target,quality=90)

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--out',required=True,type=Path);p.add_argument('--font',required=True,type=Path)
    p.add_argument('--oracle-only',action='store_true')
    args=p.parse_args(); out=args.out.resolve();out.mkdir(parents=True,exist_ok=False)
    report={'schemaVersion':1,'gitRevision':cmd('git','rev-parse','HEAD').decode().strip(),'source':'synthetic only',
            'resolution':[W,H],'fps':FPS,'expectedSeconds':EXPECTED,'threshold':{'minimumLumaRise':MIN_STEP,'minVotes':MIN_VOTES,'tiles':TILES,'algorithm':'local peak vs both neighboring frames; all 90 frames scanned; 5x5 luma average after area downsample; independent spatial quorum'},
            'audioThreshold':.18,'shiftControlSamples':3200,'cases':{},'errors':[]}
    def record(label,file):
        r=analyze(file);report['cases'][label]=r;save(out/'report.json',report);return r
    with tempfile.TemporaryDirectory(prefix='legacy-sync-') as d:
        temp=Path(d); positive=temp/'positive'; neg=temp/'no-flash'
        cmd('node','tools/benchmark/fixture.mjs','--dir',positive,'--kind','sync','--width',W,'--height',H,'--seconds','3','--font',args.font)
        fixture=json.loads((positive/'fixture.json').read_text())
        save(out/'fixture.json',fixture)
        shutil.copytree(positive,neg,ignore=shutil.ignore_patterns('source.mp4','source-probe.json'))
        # Replace only pixels; preserve the original AAC stream, lyrics and features.
        ff('-i',positive/'source.mp4','-map','0:v:0','-map','0:a:0','-vf','drawbox=color=black:t=fill','-c:v','libx264','-threads','2','-pix_fmt','yuv420p','-c:a','copy',neg/'source.mp4')
        negf=json.loads((neg/'fixture.json').read_text());negf['sha256']['video']=digest(neg/'source.mp4');save(neg/'fixture.json',negf)
        save(out/'no-flash-fixture.json',negf)
        original=positive/'source.mp4'; bad=temp/'source-shifted.mp4';shifted(original,bad)
        good=record('source-positive',original); empty=record('source-no-flash',neg/'source.mp4'); delayed=record('source-audio-shifted',bad)
        report['oraclePass']=good['pass'] and no_flash(empty) and rejects_shift(delayed)
        save(out/'report.json',report)
        if not report['oraclePass']: raise SystemExit('Synthetic oracle controls failed; no renderer verdict')
        if not args.oracle_only:
            for profile in ('legacy-on','legacy-off'):
                try:
                    posout=temp/(profile+'-positive.mp4');negout=temp/(profile+'-no-flash.mp4');shiftout=temp/(profile+'-shifted.mp4')
                    for src,dst in [(positive,posout),(neg,negout)]:
                        cmd('node','tools/benchmark/remotion.mjs','--fixture',src/'fixture.json','--profile',profile,'--output',dst)
                    shifted(posout,shiftout)
                    pr=record(profile+'-positive',posout);nr=record(profile+'-no-flash',negout);sr=record(profile+'-audio-shifted',shiftout)
                    sheet(posout,out/(profile+'-positive.jpg'));sheet(negout,out/(profile+'-no-flash.jpg'))
                    report[profile+'Pass']=pr['pass'] and no_flash(nr) and rejects_shift(sr)
                except Exception as e:
                    report['errors'].append({'profile':profile,'error':str(e)[:500]})
                    report[profile+'Pass']=False
                save(out/'report.json',report)
    passed=report['oraclePass'] and (args.oracle_only or all(report.get(p+'Pass',False) for p in ('legacy-on','legacy-off')))
    report['pass']=bool(passed);report['oracleOnly']=args.oracle_only;save(out/'report.json',report)
    print(json.dumps({k:{'flashes':r['flashes'],'impulses':r['impulses'],'pass':r['pass']} for k,r in report['cases'].items()},indent=2))
    if not passed: raise SystemExit('Legacy-only sync proof incomplete/failed; retain prior measured benchmark unchanged')

if __name__=='__main__':
    main()
