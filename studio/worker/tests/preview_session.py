#!/usr/bin/env python3
"""Real persistent worker regression: no server, network, user media or Python dependencies.
VERSEMOTION_WORKER=/absolute/.../versemotion-worker python3 studio/worker/tests/preview_session.py
"""
from pathlib import Path
import json, os, shutil, subprocess, sys, tempfile, time
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests"))
from m1_blackbox import WORKER, make_inputs, png, save, run, fingerprint

def exercise(directory):
    root=directory/"project"; output=directory/"outputs"; output.mkdir(); doc=make_inputs(root)
    project=root/"fixture.json"; doc["canvas"]={"fps":30,"width":1280,"height":720}
    # The first cut example includes a video and an independent synthetic click track.
    img=next(asset for asset in doc["assets"] if asset["kind"]=="image")
    scene=doc["scenes"][0]; scene["layers"]=[{"id":"wall","type":"image","assetId":img["id"],"fit":"cover"},
        {"id":"wave","type":"waveform","color":"#FFFFFF","opacity":1,"y":360}]
    doc["scenes"]=[scene]; scene["endUs"]=doc["durationUs"]=3_000_000
    save(project,doc)
    froot=Path("/usr/share/fonts/truetype/dejavu")
    fonts=[froot/"DejaVuSans.ttf",froot/"DejaVuSans-Bold.ttf"]
    have_fonts=all(p.exists() for p in fonts)
    font_args=[]
    if have_fonts:
        local=directory/"test-face.ttf";shutil.copyfile(fonts[0],local);font_args=["--font",str(local)]
    def start():
        return subprocess.Popen([WORKER,"preview-session","--project-root",root,"--output-dir",output,*font_args],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    child=start()
    def req(i,frame,rev=0,**overrides):
        path=output/f"s{i}.png"; data={"requestId":i,"frame":frame,"revision":rev,"project":str(project),"output":str(path),**overrides}
        child.stdin.write(json.dumps(data)+"\n");child.stdin.flush()
        res=json.loads(child.stdout.readline())
        assert (res["requestId"],res["revision"],res["frame"])==(i,rev,frame),res
        return res,path
    def golden(frame,idx):
        p=output/f"one{idx}.png";run([WORKER,"frame","--project",project,"--frame",frame,"--output",p,"--cache-dir",directory/"disk-cache",*font_args])
        return fingerprint(p)
    try:
        for i,f in enumerate((36,1,88,36)):
            res,p=req(i,f)
            assert res["ok"] and res["audioCacheHit"]==(i>0) and res["staticCacheHits"]==int(i>0),res
            assert golden(f,i)==fingerprint(p)
        # Replace static bytes at the same path with same source mtime (ctime/inode differ).
        before=fingerprint(p); old=(root/img["path"]).stat()
        png(root/img["path"],(220,5,10))
        os.utime(root/img["path"],ns=(old.st_atime_ns,old.st_mtime_ns))
        res,p=req(4,36,1);assert res["ok"] and res["staticCacheHits"]==0 and res["audioCacheHit"]
        assert golden(36,4)==fingerprint(p)!=before
        # Edit the request document alone; the static and audio hashes still hit.
        scene["layers"][1]["color"]="#80A0E0"; save(project,doc); res,p=req(5,36,2)
        assert res["ok"] and res["staticCacheHits"]==1 and res["audioCacheHit"] and golden(36,5)==fingerprint(p)
        # Preserve length+mtime while mutating audio; force a different content hash.
        track=root/next(a["path"] for a in doc["assets"] if a["id"]==doc["audioAssetId"])
        old=track.stat(); raw=bytearray(track.read_bytes()); raw[44:]=bytes(len(raw)-44); track.write_bytes(raw)
        os.utime(track,ns=(old.st_atime_ns,old.st_mtime_ns));res,p=req(6,36,3)
        assert res["ok"] and not res["audioCacheHit"] and golden(36,6)==fingerprint(p)
        # Unknown/outside files, stale targets, malformed source and ranges never publish or crash session.
        for n,extra in [(7,{"output":str(output/"s1.png")}),(8,{"output":str(directory/"escape.png")}),(9,{"project":str(directory/"outside.json")})]:
            res,_=req(n,1,3,**extra);assert not res["ok"]
        assert not (directory/"escape.png").exists()
        res,p=req(10,1000);assert not res["ok"] and not p.exists()
        original=(root/img["path"]).read_bytes(); (root/img["path"]).write_bytes(b"not media")
        res,p=req(11,1,4);assert not res["ok"] and not p.exists();(root/img["path"]).write_bytes(original)
        res,p=req(12,1,5);assert res["ok"] and golden(1,12)==fingerprint(p)
        v={"id":"vfr","kind":"video","path":"media/change.mkv"}; doc["assets"].append(v)
        scene["layers"]=[{"id":"moving","type":"video","assetId":v["id"],"fit":"contain"}];save(project,doc)
        for i,f in enumerate((39,4,35,61,39),start=13):
            res,p=req(i,f,6); assert res["ok"] and golden(f,i)==fingerprint(p),(f,res)
        if sys.platform.startswith("linux"):
            time.sleep(.1)
            pids=subprocess.check_output(["ps","-eo","ppid="],text=True).split()
            assert str(child.pid) not in pids,"decoder survived a completed seek"
        if have_fonts:
            label={"id":"letters","type":"lyrics","x":640,"y":360,"fontFamily":"DejaVu Sans","fontSize":80,
                "color":"#FFFFFF","opacity":1,"cues":[{"id":"label","startUs":0,"endUs":3_000_000,"text":"Letters"}]}
            scene["layers"]=[label];save(project,doc)
            res,p=req(20,1,7);before=fingerprint(p);assert golden(1,20)==before
            assert res["textBounds"] and res["textBounds"][0]["cueId"]=="label"
            shutil.copyfile(fonts[1],local);res,p=req(21,1,7)
            assert golden(1,21)==fingerprint(p)!=before
        else:
            print("SKIP explicit font rotation: DejaVu font pair not installed")
    finally:
        child.stdin.close()
        try: rc=child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            child.kill();child.wait();raise
        child.stdout.close()
        assert rc==0
    assert not list(output.glob(".versemotion-*")),"session scratch not cleaned on EOF"

if __name__=="__main__":
    with tempfile.TemporaryDirectory(prefix="verse-preview-test-") as tmp:exercise(Path(tmp))
    print("PASS: random still seeks; cache hits, invalidation, confinement, failure/recovery, VFR parity, child shutdown/EOF")
