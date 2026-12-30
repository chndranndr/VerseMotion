#!/usr/bin/env python3
"""Inspect decoded reference/candidate frames. Requires Python 3.9+, Pillow, NumPy, FFmpeg/FFprobe.
The report is read-only evidence, not a visual pass, A/V sync test or speed benchmark.
"""
import argparse
import hashlib
import json
import math
import shutil
import subprocess
import tempfile
from fractions import Fraction
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for part in iter(lambda: f.read(1024 * 1024), b""):
            h.update(part)
    return h.hexdigest()


def probe(path, expected):
    cmd = ["ffprobe", "-v", "error", "-count_frames", "-show_streams", "-of", "json", str(path)]
    streams = json.loads(subprocess.check_output(cmd))["streams"]
    vs = [s for s in streams if s["codec_type"] == "video"]
    aus = [s for s in streams if s["codec_type"] == "audio"]
    if len(vs) != 1 or len(aus) != 1:
        raise ValueError(f"{path.name}: expected one video and one audio stream")
    v, a = vs[0], aus[0]
    meta = {
        "width": v["width"], "height": v["height"], "frames": int(v["nb_read_frames"]),
        "fps": str(Fraction(v["avg_frame_rate"])), "videoCodec": v["codec_name"], "audioCodec": a["codec_name"],
        "color": {k: v.get(k) for k in ["pix_fmt", "color_space", "color_transfer", "color_range", "color_primaries"]},
    }
    shape = (meta["width"], meta["height"], meta["frames"], Fraction(meta["fps"]))
    if shape != expected or meta["videoCodec"] != "h264" or meta["audioCodec"] != "aac":
        raise ValueError(f"{path.name}: shape/rate/frame count or codecs differ: {meta}")
    return meta


def inside(root, value):
    p = (root / value).resolve()
    if not p.is_relative_to(root):
        raise ValueError("Fixture asset escapes manifest directory.")
    return p


def sampler(frames, fps, bass):
    if not 0 < fps <= 240 or frames < 2:
        raise ValueError("Invalid fixture rate or frame count")
    # The fade is transparent on each exact cue boundary. Include visible frames on either side.
    candidates = [
        (0, "first"), (1, "first visible"), (min(5, fps-1), "first held"),
        (fps-2, "before cue, -2"), (fps-1, "before cue, -1"), (fps, "cue boundary"),
        (fps+1, "after cue, +1"), (fps+5, "after cue, held"),
        (frames//2, "middle"), (frames-2, "penultimate"), (frames-1, "last"),
    ]
    if len(bass):
        candidates.extend([(int(np.argmin(bass)), "bass minimum"), (int(np.argmax(bass)), "bass maximum")])
    tags = {}
    for n, why in candidates:
        if 0 <= n < frames:
            tags.setdefault(n, []).append(why)
    return dict(sorted(tags.items()))


def sampled(path, selected, w, h):
    marks = "+".join(f"eq(n\\,{n})" for n in selected)
    args = ["ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-threads", "2", "-i", str(path),
            "-map", "0:v:0", "-an", "-vf", "select=" + marks, "-vsync", "0", "-threads", "1",
            "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]
    with tempfile.TemporaryFile() as log:
        p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=log)
        try:
            for n in selected:
                data = p.stdout.read(w*h*3)
                if len(data) != w*h*3:
                    raise ValueError(f"{path.name}: incomplete decoded frame {n}")
                yield np.frombuffer(data, np.uint8).reshape(h, w, 3)
            if p.stdout.read(1) or p.wait() != 0:
                raise ValueError(f"{path.name}: unexpected trailing frames or decode error")
        finally:
            if p.poll() is None:
                p.kill()
            p.wait()
            p.stdout.close()


def regions(h, w, bass):
    # Slices rather than one global number. Frames with only compression changes can have nonzero MAE.
    hh, ww = h/1080, w
    def rect(x0, x1, y0, y1):
        return (slice(max(0, int(y0)), min(h, max(1, int(np.ceil(y1))))),
                slice(max(0, int(x0)), min(w, max(1, int(np.ceil(x1))))))
    r = 180 * hh * (1 + .22*bass)
    return {
        "caption-center": rect(.20*ww, .80*ww, .44*h, .57*h),
        "waveform-band": rect(.05*ww, .95*ww, .78*h - 74*hh, .78*h + 74*hh),
        "pulse-top-edge": rect(w/2-.35*r, w/2+.35*r, h/2-1.07*r, h/2-.83*r),
        "vignette-corner": rect(0, .12*ww, 0, .12*h),
        "background-left": rect(.08*ww, .19*ww, .40*h, .60*h),
    }


def metrics(a, b):
    # MAE is over all RGB channels. p95 and fraction use each pixel's maximum channel error.
    d = np.abs(a.astype(np.int16) - b.astype(np.int16))
    px = d.max(axis=-1)
    return {"rgbMae": round(float(d.mean()), 4), "p95MaxChannel": round(float(np.percentile(px, 95)), 3),
            "fractionMaxChannelOver16": round(float(np.count_nonzero(px > 16))/px.size, 6)}


def tile(sheet, x, y, arr, size):
    im = Image.fromarray(arr, "RGB")
    im.thumbnail(size, Image.Resampling.LANCZOS)
    sheet.paste(im, (x+(size[0]-im.width)//2, y+(size[1]-im.height)//2))


def compare(args):
    fpath = Path(args.fixture).resolve()
    fixture = json.loads(fpath.read_text())
    w,h,fr,rate = (fixture[k] for k in ("width", "height", "frames", "fps"))
    if not all(type(x) is int for x in [w,h,fr,rate]) or w < 32 or h < 32 or w*h > 3840*2160:
        raise ValueError("Invalid raster metadata")
    root = fpath.parent
    source = inside(root, fixture["video"])
    files = [source, Path(args.reference).resolve(), Path(args.candidate).resolve()]
    feature_path = inside(root, fixture["features"])
    for key, p in [("video", source), ("features", feature_path)]:
        if digest(p) != fixture["sha256"][key]:
            raise ValueError(f"Fixture {key} hash mismatch")
    features = json.loads(feature_path.read_text())
    bass = np.array([x["bass"] for x in features["frames"]], dtype=float)
    if len(bass)!=fr or not np.isfinite(bass).all() or (bass<0).any() or (bass>1).any():
        raise ValueError("Invalid per-frame feature vector")
    tags = sampler(fr,rate,bass)
    probes = [probe(p, (w,h,fr,Fraction(rate))) for p in files]
    hashes = [digest(p) for p in files]
    panel_w = 270
    panel_h = max(80, round(panel_w*h/w))
    # Protect extreme aspect ratios even if total input pixels are modest.
    panel_h = min(panel_h, 340)
    gutter, header = 25, 20
    sheet = Image.new("RGB",(panel_w*4,header+(panel_h+gutter)*len(tags)),"#161820")
    crops = Image.new("RGB",(panel_w*4,header+(110+gutter)*len(tags)),"#161820")
    for target in [sheet,crops]:
        d = ImageDraw.Draw(target)
        for j,s in enumerate(["SOURCE","REFERENCE","CANDIDATE","|REF - CAND| x 4"]):
            d.text((panel_w*j+5,3),s)
    streams = [sampled(p, list(tags), w,h) for p in files]
    results = []
    try:
        for idx,(n,reasons) in enumerate(tags.items()):
            original,left,right = (next(s) for s in streams)
            delta = np.minimum(255, np.abs(left.astype(np.int16)-right.astype(np.int16))*4).astype(np.uint8)
            areas = regions(h,w,bass[n])
            per_roi = {k:metrics(left[r],right[r]) for k,r in areas.items()}
            per_roi["full-frame"] = metrics(left,right)
            results.append({"frame":n,"timeSeconds":round(n/rate,6),"reasons":reasons,
                            "bass":float(bass[n]),"referenceVsCandidate":per_roi})
            txt = f"Frame {n:04}   t={n/rate:.3f}s   bass={bass[n]:.3f}   " + ", ".join(reasons)
            for target, th in [(sheet,panel_h),(crops,110)]:
                base = header+idx*(th+gutter)
                ImageDraw.Draw(target).text((5,base+4),txt)
                for j,arr in enumerate([original,left,right,delta]):
                    sub = arr if target is sheet else arr[areas["caption-center"]]
                    tile(target,j*panel_w,base+gutter,sub,(panel_w,th))
        for stream in streams:
            if next(stream, None) is not None:
                raise ValueError("Unexpected decode data beyond selected frames")
    finally:
        for stream in streams:
            stream.close()
    report = {
        "schemaVersion":1, "profile":args.profile,"fixtureSha256":digest(fpath),
        "roles":{role:{"file":p.name,"sha256":sha,**m}
                 for role,p,sha,m in zip(["source","reference","candidate"],files,hashes,probes)},
        "treatment":"decoded RGB24, native resolution, same frame indices; heatmap amplified 4x",
        "interpretation":"Descriptive measurements only. Inspect the sheets. A low global error does not show that text, layout, cues or effects match. Regions overlap; lossy color and encoding also contribute. No sync or speed verdict.",
        "frames":results,
    }
    out = Path(args.out).resolve()
    # Prepare files privately before creating a new result directory; never overwrite an earlier comparison.
    with tempfile.TemporaryDirectory(dir=out.parent) as work:
        stage = Path(work)
        sheet.save(stage/"frames.jpg",quality=93,subsampling=0)
        crops.save(stage/"captions.jpg",quality=95,subsampling=0)
        (stage/"comparison.json").write_text(json.dumps(report,indent=2)+"\n")
        out.mkdir(exist_ok=False)
        for name in ("frames.jpg","captions.jpg","comparison.json"):
            shutil.move(str(stage/name),str(out/name))
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for name in ("fixture","reference","candidate","out"):
        p.add_argument("--"+name,required=True)
    p.add_argument("--profile",required=True,choices=["simple","full","legacy"])
    a = p.parse_args()
    if Path(a.out).exists() or not Path(a.out).resolve().parent.is_dir():
        p.error("Choose a new output directory under an existing parent.")
    print("Sampled frame evidence:", compare(a))


if __name__ == "__main__":
    main()
