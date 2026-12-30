#!/usr/bin/env python3
"""Offline, black-box Studio worker checks; only Python stdlib + ffmpeg/ffprobe."""
import argparse
from array import array
import copy
import hashlib
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import wave
import zlib

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "docs/examples/first-cut.versemotion.json"
FPS = 30
FF = ["ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-filter_threads", "1", "-threads", "1"]
FP = ["ffprobe", "-v", "error", "-print_format", "json"]
WORKER = os.environ.get("VERSEMOTION_WORKER", "versemotion-worker")


def run(args, **kwargs):
    result = subprocess.run(list(map(str, args)), capture_output=True, timeout=180, **kwargs)
    if result.returncode:
        raise AssertionError(f"{args[0]} {args[1:3]} exited {result.returncode}: "
                             + result.stderr.decode(errors="replace")[-2400:])
    return result.stdout


def fingerprint(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def save(path, doc):
    path.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return path


def png(path, color, w=160, h=90):
    # No system fonts, codecs, synthetic music, or network required for the source image.
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    raw = (b"\0" + bytes(color) * w) * h
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w,h,8,2,0,0,0))
                     + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def video_input(media):
    # Unequal gap lengths: in particular the frame covering 1.1 s is red (not nearest white).
    colors = [(160,0,0), (160,0,0), (255,255,255), (0,0,180), (0,160,0), (0,160,0), (0,160,0)]
    durations = [.4, .8, .12, .68, .4, .6]
    lines = ["ffconcat version 1.0"]
    for i, color in enumerate(colors):
        name = f"swatch{i}.png"
        png(media / name, color)
        lines.append("file " + name)
        if i < len(durations):
            lines.append("duration " + str(durations[i]))
    manifest = media / "palette.ffconcat"
    manifest.write_text("\n".join(lines) + "\n")
    target = media / "change.mkv"
    run(FF + ["-f","concat","-safe","1","-i",manifest,"-i",media/"track.wav","-map","0:v","-map","1:a",
              "-fps_mode","vfr","-threads","1","-c:v","ffv1","-pix_fmt","bgr0","-c:a","pcm_s16le",target])
    times = [float(f["best_effort_timestamp_time"]) for f in json.loads(run(
        FP + ["-select_streams","v:0","-show_frames","-show_entries","frame=best_effort_timestamp_time", target]
    ))["frames"]]
    assert len(times) == 7 and all(abs(a-b)<.002 for a,b in zip(times,[0,.4,1.2,1.32,2,2.4,3])), times
    return target


def make_inputs(folder):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    media = folder / "media"
    media.mkdir()
    png(media/"cover.png",(0,0,90))
    # Deterministic non-musical timing marker: a short noise click centered 1.200s.
    import random
    rng = random.Random(1959)
    rate = 48000
    samples = array("h", [0]) * (3*rate)
    for n in range(int(1.197*rate),int(1.203*rate)):
        samples[n] = rng.randrange(-28000,28001)
    if sys.byteorder != "little":
        samples.byteswap()
    with wave.open(str(media/"track.wav"), "wb") as f:
        f.setparams((1,2,rate,0,"NONE","not compressed"))
        f.writeframes(samples.tobytes())
    video_input(media)
    doc = json.loads(EXAMPLE.read_bytes())
    save(folder/"First cut.versemotion.json", doc)
    return doc


def decode(path, n=0, vf="scale=384:216", pix_fmt="gray"):
    # Lossless PNG has frame 0; video extracts by frame index, not by time seeking.
    filt = f"select=eq(n\\,{n})," + vf
    return run(FF + ["-i",path,"-vf",filt,"-frames:v","1","-threads","1","-pix_fmt",pix_fmt,"-f","rawvideo","-"])


def reduce_roi(data):
    return b"".join(data[y*384+108:y*384+276] for y in range(87,130))


def media_probe(path):
    streams = json.loads(run(FP + ["-count_frames","-show_streams",path]))["streams"]
    return next(s for s in streams if s["codec_type"]=="video"), next(s for s in streams if s["codec_type"]=="audio")


def audio_click(path):
    pcm = array("f")
    pcm.frombytes(run(FF+["-i",path,"-map","0:a:0","-ac","1","-ar","48000","-f","f32le","-"]))
    if sys.byteorder != "little":
        pcm.byteswap()
    # Signal-energy centroid is robust to encoder priming, ringing and sample peak displacement.
    energy = [v*v if abs(v)>.03 else 0 for v in pcm]
    if sum(energy) < .5:
        raise AssertionError(f"Expected a real amplitude marker, E={sum(energy):.3f}")
    return sum(i*e for i,e in enumerate(energy)) / sum(energy) / 48000


class StudioCLI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="VerseMotion M1 日本語 ")
        cls.addClassCleanup(cls.temp.cleanup)
        cls.path = Path(cls.temp.name)
        cls.fixture = cls.path / "project"
        cls.doc = make_inputs(cls.fixture)
        cls.project = cls.fixture/"First cut.versemotion.json"
        worker = shutil.which(WORKER)
        if not worker:
            raise AssertionError(f"Worker not found: {WORKER}; build the worker and pass --worker PATH")
        cls.worker = str(Path(worker).resolve())

    def setUp(self):
        self.tmp = self.path/self._testMethodName
        self.tmp.mkdir()
        self.cache = self.tmp/"feature cache"

    def variant(self, doc):
        # Keep media project-relative using a fresh sibling project file.
        return save(self.fixture/(self._testMethodName+".versemotion.json"),doc)

    def args(self, command, *args, project=None):
        return list(map(str,[self.worker,command,"--project",project or self.project,*args]))

    def ok(self, command, *args, project=None):
        raw = run(self.args(command,*args,project=project), cwd=self.tmp)
        return json.loads(raw)

    def fail(self, command, *args, project=None):
        r = subprocess.run(self.args(command,*args,project=project), cwd=self.tmp,
                           capture_output=True,timeout=150)
        self.assertNotEqual(r.returncode, 0, "Unexpected success")
        self.assertTrue(r.stderr.strip(),"Expected actionable diagnostic")
        return r.stderr.decode(errors="replace")

    def frame(self, n, tag="", project=None):
        p = self.tmp/f"seek-{tag}{n}.png"
        self.ok("frame","--frame",n,"--output",p,"--cache-dir",self.cache,project=project)
        return p

    def export(self, out, start=None, end=None, project=None, extra=()):
        limits = [] if start is None else ["--start-frame",start,"--end-frame",end]
        self.ok("export","--output",out,*limits,"--cache-dir",self.cache,*extra,project=project)

    def streams(self, path, size, frames, secs):
        v,a = media_probe(path)
        self.assertEqual((v["codec_name"],v["width"],v["height"],v["avg_frame_rate"],
                        v["pix_fmt"],int(v["nb_read_frames"])),
                        ("h264",*size,"30/1","yuv420p",frames))
        self.assertEqual(a["codec_name"],"aac")
        for stream in (v,a):
            self.assertLessEqual(abs(float(stream["duration"])-secs),1/FPS+1e-4,stream)
            self.assertLessEqual(abs(float(stream["start_time"])),.001,stream)
        print(f"  {v['width']}x{v['height']}, {frames} @ 30 fps; audio {a['duration']}s AAC",flush=True)

    def test_01_first_cut_preview_and_trim(self):
        original = fingerprint(self.project)
        self.ok("inspect")
        order = (89,3,45,44,0,6)
        shots = {n: reduce_roi(decode(self.frame(n))) for n in order}
        self.assertEqual(shots[3],reduce_roi(decode(self.frame(3,"repeat"))))
        hi = [i for i,(a,b) in enumerate(zip(shots[0],shots[6])) if b>210 and b-a>100]
        self.assertGreater(len(hi),100,"No opaque caption at frame 6")
        ratio = sum(shots[3][i]-shots[0][i] for i in hi)/sum(shots[6][i]-shots[0][i] for i in hi)
        # Accept either linear-light or encoded-sRGB blending, not fully off/on.
        self.assertGreater(ratio,.38); self.assertLess(ratio,.8)
        self.assertGreater(sum(abs(a-b)>90 for a,b in zip(shots[44],shots[45])),90)
        self.fail("frame","--frame",90,"--output",self.tmp/"past.png")
        movie = self.tmp/"range.mp4"
        self.export(movie,30,60)
        self.streams(movie,(1920,1080),30,1)
        # Glyph-only comparison: an all-black/pure-background renderer must not pass.
        mask = [i for i,(a,b) in enumerate(zip(shots[44],shots[45])) if abs(a-b)>90]
        for local,expected,wrong in ((0,44,45),(14,44,45),(15,45,44),(29,45,44)):
            observed = reduce_roi(decode(movie,local))
            corr = sum(abs(observed[i]-shots[expected][i]) for i in mask)/len(mask)
            other = sum(abs(observed[i]-shots[wrong][i]) for i in mask)/len(mask)
            self.assertLess(corr, max(25,other*.35),(local,corr,other))
        click = audio_click(movie)
        self.assertLess(abs(click-.2),1/FPS)
        self.assertEqual(original,fingerprint(self.project))
        print(f"  glyph pixels: {len(mask)}; fade fraction {ratio:.3f}; trimmed click {click:.4f}s",flush=True)

    def test_02_single_cue_and_negative_offset(self):
        doc = copy.deepcopy(self.doc)
        scene = doc["scenes"][0]
        layer = scene["layers"][-1]
        scene["layers"] = [scene["layers"][0],layer]
        layer.pop("keyframes")
        # Applying -0.2s ONCE moves [0.5,1.0) to [0.3,0.8): only [9,24) shows text.
        layer["cues"] = [dict(layer["cues"][0],startUs=500000,endUs=1000000)]
        doc["lyricOffsetUs"] = -200000
        f = self.variant(doc)
        visible = [sum(x>190 for x in reduce_roi(decode(self.frame(n,project=f)))) for n in (8,9,23,24)]
        self.assertTrue(visible[0]==visible[3]==0 and min(visible[1:3])>100,visible)

    def test_03_video_vfr_portrait_full_and_range(self):
        doc = copy.deepcopy(self.doc)
        doc.update(canvas={"width":270,"height":480,"fps":30},assets=[{"id":"clip","kind":"video","path":"media/change.mkv"}],audioAssetId="clip")
        doc["scenes"][0]["layers"] = [{"id":"bg","type":"video","assetId":"clip","fit":"cover"}]
        f = self.variant(doc)
        full = self.tmp/"portrait.mp4"
        self.export(full,project=f)
        self.streams(full,(270,480),90,3)
        def color(path,n):
            # RGB, not a grayscale Y plane: BT.601/709 encode the luminance of
            # saturated red differently even when their decoded colors match.
            rgb=decode(path,n,"scale=4:4","rgb24")
            self.assertEqual(len(rgb),48)
            return tuple(sum(rgb[c::3])/16 for c in range(3))
        for n in (39,33,40,35,36,37,89):
            # Covering PTS, not nearest/source-index: 33 and 35 must still be red.
            preview = color(self.frame(n,project=f),0)
            encoded = color(full,n)
            expected = (160,0,0) if n<36 else (255,255,255) if n<40 else (0,0,180) if n<60 else (0,160,0)
            self.assertLess(max(abs(a-b) for a,b in zip(preview,encoded)),10,(n,preview,encoded))
            self.assertLess(max(abs(a-b) for a,b in zip(encoded,expected)),15,(n,encoded,expected))
        trimmed = self.tmp/"portrait excerpt.mp4"
        self.export(trimmed,30,42,project=f)
        self.streams(trimmed,(270,480),12,.4)
        flashes = [n for n in range(12) if min(color(trimmed,n))>220]
        self.assertEqual(flashes,[6,7,8,9])
        click = audio_click(trimmed)
        drift = abs(click-flashes[0]/FPS)
        self.assertLess(drift,1/FPS)
        print(f"  VFR: flash at output {flashes}; click {click:.6f}s; drift {1000*drift:.2f}ms", flush=True)

    def test_04_missing_and_reopen(self):
        doc = copy.deepcopy(self.doc)
        doc["assets"][0]["path"] = "media/moved-cover.png"
        f = self.variant(doc)
        initial = fingerprint(f)
        report = self.ok("inspect",project=f)
        missing_fields = []
        def collect(node):
            if isinstance(node,dict):
                for k,v in node.items():
                    if "missing" in k.lower(): missing_fields.append(v)
                    else: collect(v)
            elif isinstance(node,list):
                for item in node: collect(item)
        collect(report)
        self.assertTrue(any("cover" in json.dumps(v) for v in missing_fields),report)
        self.fail("validate",project=f)
        missing = self.tmp/"missing.mp4"
        self.fail("export","--output",missing,project=f)
        self.assertFalse(missing.exists())
        self.assertEqual(fingerprint(f),initial)
        # The missing logical asset is relinked to a new *relative* path in the saved document.
        dest = self.fixture/"media/relinked-cover.png"
        shutil.copyfile(self.fixture/"media/cover.png",dest)
        new_file = self.fixture/"Relinked.versemotion.json"
        self.ok("relink","--asset","cover","--path","media/relinked-cover.png","--output",new_file,project=f)
        self.assertEqual(fingerprint(f),initial)
        self.assertEqual(json.loads(new_file.read_bytes())["assets"][0]["path"],"media/relinked-cover.png")
        self.ok("validate",project=new_file)
        self.frame(6,project=new_file)

    def test_05_disallow_outside_project(self):
        doc = copy.deepcopy(self.doc)
        outside = self.path/"outside.png"
        png(outside,(20,90,100))
        link = self.fixture/"media/looks-local.png"
        link.symlink_to(outside)
        for value in ("../outside.png",str(outside),"https://example.invalid/cover.png","media/looks-local.png"):
            with self.subTest(value=value):
                doc["assets"][0]["path"] = value
                f = self.variant(doc)
                self.fail("validate",project=f)

    def test_06_cancel_mid_export_then_retry(self):
        # Start with a known valid prior MP4, not a placeholder success-path fake.
        out = self.tmp/"previous.mp4"
        self.export(out,30,31)
        before = fingerprint(out)
        self.fail("export","--output",out,"--start-frame",30,"--end-frame",33)
        self.assertEqual(fingerprint(out),before)
        flag = self.tmp/"cancel.flag"
        events = []
        args = self.args("export","--output",out,"--overwrite","--cancel-file",flag,"--cache-dir",self.cache)
        p = subprocess.Popen(args,cwd=self.tmp,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE,text=True)
        def observe():
            for line in p.stderr:
                try: e = json.loads(line)
                except ValueError: continue
                events.append(e)
                if e.get("stage")=="rendering" and 0<e.get("completedFrames",0)<e.get("totalFrames",0):
                    flag.touch()
        t = threading.Thread(target=observe,daemon=True)
        t.start()
        try:
            code = p.wait(timeout=90)
        finally:
            if p.poll() is None:
                p.kill(); p.wait()
            t.join(timeout=5)
            p.stderr.close()
        self.assertTrue(flag.exists(),f"No in-flight progress signal: {events[-4:]}")
        self.assertNotEqual(code,0)
        self.assertEqual(fingerprint(out),before,"Cancellation replaced a complete earlier movie")
        unexpected = [n.name for n in self.tmp.iterdir() if n not in (out,flag,self.cache)]
        self.assertFalse(unexpected,f"Abandoned job files: {unexpected}")
        self.export(out,30,33,extra=("--overwrite",))
        self.streams(out,(1920,1080),3,.1)
        self.assertNotEqual(fingerprint(out),before)

    def test_07_import_lrc_and_reopen(self):
        src = self.tmp/"timestamps.lrc"
        src.write_text("[00:00.00]Eyes open\n[00:01.50]Other words\nmalformed row\n",encoding="utf-8")
        target = self.fixture/"Imported.versemotion.json"
        before = fingerprint(self.project)
        result = self.ok("import-lrc","--layer","captions","--lrc",src,"--output",target)
        self.assertTrue(result.get("diagnostics"), "Expected an explicit diagnostic for malformed line alongside imported cues")
        self.assertEqual(fingerprint(self.project),before)
        self.ok("validate",project=target)
        cues = next(l for l in json.loads(target.read_bytes())["scenes"][0]["layers"] if l["id"]=="captions")["cues"]
        self.assertEqual([(c["text"],c["startUs"],c["endUs"]) for c in cues],
                         [("Eyes open",0,1500000),("Other words",1500000,3000000)])

    def test_08_bad_schema_and_ranges(self):
        for key in ("version","duplicate"):
            with self.subTest(key=key):
                doc = copy.deepcopy(self.doc)
                if key=="version":
                    doc["schemaVersion"]=999
                else:
                    doc["assets"][0]["id"]=doc["assets"][1]["id"]
                f = self.variant(doc)
                before = fingerprint(f)
                self.fail("validate",project=f)
                self.assertEqual(fingerprint(f),before)
        for a,b in ((0,0),(45,44),(89,91)):
            with self.subTest(start=a,end=b):
                dest = self.tmp/f"range-{a}-{b}.mp4"
                self.fail("export","--start-frame",a,"--end-frame",b,"--output",dest)
                self.assertFalse(dest.exists())


    def test_09_rotated_video_metadata_and_contain(self):
        media = self.fixture/"media"
        raw, rotated = media/"coded-landscape.mp4", media/"oriented.mp4"
        # The actual pixels are left red/right blue. A +90 display matrix makes the
        # top blue and bottom red, filling a 2:3 canvas without letterbox bars.
        run(FF+["-f","lavfi","-i","color=red:s=96x64:r=30:d=1,drawbox=x=48:y=0:w=48:h=ih:t=fill:c=blue",
                "-f","lavfi","-i","anullsrc=r=48000:cl=stereo","-t","1","-map","0:v","-map","1:a",
                "-c:v","libx264","-threads","1","-c:a","aac",raw])
        try:
            run(FF+["-display_rotation:v:0","90","-i",raw,"-map","0","-c","copy",rotated])
        except AssertionError:
            # FFmpeg releases older than 6 write the matrix via stream metadata.
            run(FF+["-i",raw,"-map","0","-c","copy","-metadata:s:v:0","rotate=90","-y",rotated])
        ss=json.loads(run(FP+["-select_streams","v:0","-show_entries","stream_side_data=rotation",rotated]))["streams"]
        self.assertTrue(any(s.get("rotation")==90 for s in ss[0].get("side_data_list",[])),ss)
        doc = copy.deepcopy(self.doc)
        doc.update(canvas={"width":64,"height":96,"fps":30},durationUs=1_000_000,
                   assets=[{"id":"clip","kind":"video","path":"media/oriented.mp4"}],audioAssetId="clip")
        doc["scenes"][0].update(endUs=1_000_000,layers=[{"id":"bg","type":"video","assetId":"clip","fit":"contain"}])
        f = self.variant(doc)
        rendered = self.frame(0,project=f)
        out = self.tmp/"orientation.mp4"
        self.export(out,0,3,project=f)
        self.streams(out,(64,96),3,.1)
        video,audio = media_probe(out)
        self.assertEqual(audio["channels"],2)
        for src in (rendered,out):
            grid = decode(src,0,"scale=4:4:flags=neighbor","rgb24")
            for y in (0,3):
                for x in (0,3):
                    rgb = grid[(y*4+x)*3:(y*4+x+1)*3]
                    self.assertGreater(rgb[2 if y==0 else 0],200,(src,x,y,rgb))
                    self.assertLess(rgb[0 if y==0 else 2],35,(src,x,y,rgb))


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker",default=WORKER,help="Absolute path to a release or debug worker")
    parser.add_argument("--fixtures-only",type=Path,metavar="EMPTY_DIR",help="Generate/check synthetic media without a worker")
    args, test_args = parser.parse_known_args()
    WORKER = os.path.abspath(args.worker) if os.path.sep in args.worker else args.worker
    if args.fixtures_only:
        make_inputs(args.fixtures_only)
        print(f"Verified synthetic input VFR timestamps; First cut saved in {args.fixtures_only}")
    else:
        unittest.main(argv=[sys.argv[0],*test_args],verbosity=2)
