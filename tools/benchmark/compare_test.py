"""Optional offline visual-evidence self-test: python3 tools/benchmark/compare_test.py."""
import argparse
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from compare import compare, digest


class CompareTest(unittest.TestCase):
    def test_identity_and_removed_overlay_controls(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            video = d/"source.mp4"
            marked = d/"marked.mp4"
            feature = d/"features.json"
            manifest = d/"fixture.json"
            # A test card and silence only. Both outputs use the same streams and dimensions.
            subprocess.run(["ffmpeg","-nostdin","-v","error","-f","lavfi","-i","color=black:s=160x90:r=30",
                            "-f","lavfi","-i","anullsrc=r=48000:cl=mono","-t","2","-c:v","libx264",
                            "-threads","1","-pix_fmt","yuv420p","-c:a","aac",str(video)],check=True)
            subprocess.run(["ffmpeg","-nostdin","-v","error","-i",str(video),
                            "-vf","drawbox=x=40:y=42:w=80:h=6:color=white:t=fill",
                            "-c:v","libx264","-threads","1","-pix_fmt","yuv420p","-c:a","copy",str(marked)],check=True)
            feature.write_text(json.dumps({"fps":30,"frames":[{"bass":i/59} for i in range(60)]}))
            doc={"fps":30,"width":160,"height":90,"frames":60,"video":video.name,"features":feature.name,
                 "sha256":{"video":digest(video),"features":digest(feature)}}
            manifest.write_text(json.dumps(doc))
            def check(name, a, b):
                dest=d/name
                compare(argparse.Namespace(fixture=manifest,reference=a,candidate=b,profile="simple",out=dest))
                self.assertTrue((dest/"frames.jpg").stat().st_size>0)
                self.assertTrue((dest/"captions.jpg").stat().st_size>0)
                return json.loads((dest/"comparison.json").read_text())
            identity=check("identity",video,video)
            self.assertTrue(all(m["rgbMae"]==0 for f in identity["frames"]
                                for m in f["referenceVsCandidate"].values()))
            self.assertTrue({28,29,30,31,35,59}.issubset(f["frame"] for f in identity["frames"]))
            negative=check("missing-caption",marked,video)
            for f in negative["frames"]:
                m=f["referenceVsCandidate"]
                self.assertGreater(m["caption-center"]["rgbMae"],m["full-frame"]["rgbMae"]*3)
            with self.assertRaises(FileExistsError):
                check("identity",video,video)
            # Refuse a different manifest input even if a result could still be decoded.
            doc["sha256"]["video"]="0"*64
            manifest.write_text(json.dumps(doc))
            with self.assertRaisesRegex(ValueError,"hash mismatch"):
                check("hash-drift",marked,video)


if __name__=="__main__":
    unittest.main()
