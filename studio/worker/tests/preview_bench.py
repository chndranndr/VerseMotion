#!/usr/bin/env python3
"""Seeded, offline worker/stdio roundtrips. Keep golden comparisons outside timed sections.
python3 preview_bench.py --worker ... --project ... --report timing.json [--samples 100]
"""
import argparse, hashlib, json, math, pathlib, random, statistics, subprocess, tempfile, time
def summary(ms):
    return {"p50":statistics.median(ms),"p95":sorted(ms)[math.ceil(.95*len(ms))-1],"max":max(ms)}
def command(args):
    return subprocess.run([str(a) for a in args],check=True,capture_output=True).stdout
def pixels(path):
    return command(["ffmpeg","-v","error","-threads","1","-i",path,"-frames:v","1","-threads","1","-pix_fmt","rgba","-f","hash","-hash","sha256","pipe:1"]).strip()
def measure(worker,doc,root,frames,mode):
    out=root/mode; out.mkdir(); results=[];png_ms=[];sizes=[]
    start=time.perf_counter(); child=None
    if mode!="one-shot":
        child=subprocess.Popen([worker,"preview-session","--project-root",doc.parent,"--output-dir",out]+(["--fast-preview"] if mode=="fast" else []),
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True)
    try:
        for i,n in enumerate([0]+frames):
            began=start if i==0 else time.perf_counter()
            p=out/f"{i}.png"
            if child:
                child.stdin.write(json.dumps({"requestId":i,"revision":0,"frame":n,"project":str(doc),"output":str(p)})+"\n")
                child.stdin.flush();receipt=json.loads(child.stdout.readline());assert receipt["ok"], receipt
                png_ms.append(receipt.get("pngMs",0))
            else: command([worker,"frame","--project",doc,"--frame",n,"--output",p,"--cache-dir",root/"disk"])
            results.append((time.perf_counter()-began)*1000); sizes.append(p.stat().st_size)
    finally:
        if child:
            child.stdin.close();child.wait(timeout=10);child.stdout.close()
    r={"firstMs":results[0],"warmMs":summary(results[1:]),"bytesP50":statistics.median(sizes[1:]),"samplesMs":results[1:]}
    if png_ms:r["encodeMs"]=summary(png_ms[1:])
    return r

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--worker",type=pathlib.Path,required=True)
    ap.add_argument("--project",type=pathlib.Path,required=True)
    ap.add_argument("--report",type=pathlib.Path,required=True)
    ap.add_argument("--samples",type=int,default=16)
    ap.add_argument("--seed",type=int,default=763)
    opts=ap.parse_args();w=opts.worker.resolve();doc=opts.project.resolve();rng=random.Random(opts.seed)
    assert 1<=opts.samples<=1000
    info=json.loads(command([w,"inspect","--project",doc]));frames=[rng.randrange(info["totalFrames"]) for _ in range(opts.samples)]
    with tempfile.TemporaryDirectory(prefix="vm-seeks-") as tmp:
        root=pathlib.Path(tmp);stats={mode:measure(w,doc,root,frames,mode) for mode in ["one-shot","standard","fast"]}
        for i in range(len(frames)+1):
            paths=[root/mode/f"{i}.png" for mode in ["one-shot","standard","fast"]]
            assert paths[0].read_bytes()==paths[1].read_bytes(),"standard PNG byte mismatch"
            assert pixels(paths[0])==pixels(paths[2]),"fast PNG decoded RGBA mismatch"
        result={"scope":"local CLI/stdio PNG publication; no browser decode, paint or export", "projectSHA256":hashlib.sha256(doc.read_bytes()).hexdigest(),"canvas":info["canvas"],
            "seed":opts.seed,"frames":frames,"verifiedFramesIncludingFirst":len(frames)+1,"stats":stats}
        opts.report.write_text(json.dumps(result,indent=2)+"\n");print(json.dumps({k:v["warmMs"] for k,v in stats.items()}))
if __name__=="__main__":main()
