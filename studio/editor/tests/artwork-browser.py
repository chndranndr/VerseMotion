"""Artwork UI contract in real Chromium against a deliberately mocked local bridge.
No provider contacts, external assets or credentials. Build the editor first.
Requires Python Playwright + Pillow, a local headless Chromium binary.
python tests/artwork-browser.py --chromium /path/to/chromium [--screenshots /tmp/art-shots]
"""
import argparse
import functools
import http.server
import io
import json
import math
import pathlib
import shutil
import threading
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright, expect

BASE = pathlib.Path(__file__).resolve().parent.parent
FIXTURE = BASE.parent.parent / "docs/examples/first-cut.versemotion.json"


def art_png(width, height):
    # Original mathematical test fixture, not AI output or a production asset.
    im = Image.new("RGB", (width, height))
    d = ImageDraw.Draw(im)
    for y in range(height):
        t = y / height
        d.line((0,y,width,y), fill=(round(29+113*t),round(42+44*t),round(70+50*t)))
    sun = min(width,height)*.115
    cx,cy = width*.67,height*.44
    d.ellipse((cx-sun,cy-sun,cx+sun,cy+sun),fill=(235,193,154))
    for i,color in enumerate(((107,99,138),(73,73,110),(52,58,86),(33,46,65))):
        ridge = [(x, height*(.56+i*.086 + .058*math.sin(x/width*8+i*.9) + .032*math.cos(x/width*17+i))) for x in range(0,width+3,3)]
        d.polygon([(0,height),*ridge,(width,height)],fill=color)
    buf=io.BytesIO();im.save(buf,"PNG");return buf.getvalue()


MOCK = """
const p=FIXTURE; p.title="Artwork QA · synthetic fixture";
const then = ms => new Promise(resolve => setTimeout(resolve,ms));
const log=window.artCalls={reviews:[],sends:[],discards:[],cancel:[],applied:[],saved:[]};
window.artMode='ok';
window.verseMotionBridge={version:1,
  open:async()=>({documentId:'native-art-test', project:p,missingAssetIds:p.assets.map(a=>a.id)}),
  save:async s=>{log.saved.push(structuredClone(s));return {revision:s.revision};},
  artCapabilities:async()=>({enabled:true,model:'gpt-image-test',provider:'OpenAI'}),
  artPrepare:async s=>{log.reviews.push(s);return {reviewId:'review-'+log.reviews.length,expiresAt:Date.now()+120000,
    review:{provider:'OpenAI',endpoint:'https://api.openai.com/v1/images/generations',model:'gpt-image-test',
      prompt:s.prompt,size:s.size,count:1,outputFormat:'png',quality:'low',mayCharge:true,cancellationMayStillCharge:true}};},
  artConfirm:async s=>{log.sends.push(s);const i=log.sends.length, mode=window.artMode;
    await then(mode==='late'?450:75);if(mode==='fail')throw Error('Provider quota unavailable.');
    const [w,h]=s.size.split('x').map(Number);return {candidateId:'image-'+i,width:w,height:h,expiresAt:Date.now()+120000,
      imageUrl: mode==='external'?'https://invalid.example/image.png':mode==='wrong'?'/art/1x1.png':'/art/'+s.size+'.png'};},
  artCancel:async r=>{log.cancel.push(r);},artDiscard:async r=>{log.discards.push(r);},
  artAccept:async s=>{log.applied.push(s);const project=structuredClone(s.project);
    project.assets.push({id:'art-generated',kind:'image',path:'media/generated-art.png'});
    project.scenes.find(x=>x.id===s.sceneId).layers.find(x=>x.id===s.layerId).assetId='art-generated';
    return {project,assetId:'art-generated'};}
};
"""


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument("--chromium",default=shutil.which("chromium") or shutil.which("google-chrome"))
    ap.add_argument("--screenshots", type=pathlib.Path)
    args=ap.parse_args()
    if args.screenshots: args.screenshots.mkdir(parents=True,exist_ok=True)
    assert (BASE/"dist/index.html").is_file(), "Run npm run build in studio/editor first"
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self,*args): pass
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=str(BASE/"dist"))) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        url="http://127.0.0.1:"+str(server.server_port)
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=args.chromium,headless=True,args=["--no-sandbox","--disable-dev-shm-usage"])
            off=browser.new_page(viewport={"width":1200,"height":800})
            off.goto(url);off.get_by_role("button",name="Media",exact=True).click()
            off.get_by_role("button",name="Generate artwork").click()
            expect(off.get_by_role("dialog")).to_contain_text("Image generation is off")
            expect(off.get_by_role("button",name="Agree & generate once")).to_have_count(0);off.close()
            page=browser.new_page(viewport={"width":1200,"height":800}); errors=[]; external=[]
            page.add_init_script(MOCK.replace("FIXTURE",FIXTURE.read_text()))
            page.on("pageerror",lambda e:errors.append(str(e)))
            def guard(route):
                if not route.request.url.startswith(url+"/"):
                    external.append(route.request.url);route.abort();return
                path=route.request.url.split("/")[-1].split(".")[0]
                if "/art/" in route.request.url and path in ("1536x1024","1024x1536","1024x1024","1x1"):
                    route.fulfill(content_type="image/png",body=art_png(*map(int,path.split("x"))));return
                route.continue_()
            page.route("**/*",guard);page.goto(url)
            b=lambda n:page.get_by_role("button",name=n,exact=True)
            b("Open project").click()
            expect(page.get_by_role("heading",name="Artwork QA · synthetic fixture")).to_be_visible()
            b("Media").click();b("Generate artwork").click()
            expect(b("Review request")).to_be_disabled()
            prompt="Quiet violet mountains, an amber moon; three overlapping silhouettes."
            page.get_by_label("Describe the artwork").fill(prompt)
            def review(): b("Review request").click();expect(b("Agree & generate once")).to_be_visible()
            def ready(): expect(b("Apply to layer")).to_be_enabled()
            review()
            page.get_by_text("Exact request payload",exact=True).click()
            body=json.loads(page.locator(".artPayload pre").inner_text())
            assert body==dict(model="gpt-image-test",prompt=prompt,size="1536x1024",output_format="png",quality="low",n=1)
            assert page.evaluate("artCalls.sends.length") == 0
            page.get_by_text("Exact request payload",exact=True).click()
            if args.screenshots: page.screenshot(path=str(args.screenshots/"artwork-review.png"))
            b("Edit request").click();expect(b("Review request")).to_be_enabled()
            expect(page.get_by_label("Describe the artwork")).to_have_value(prompt)
            review();page.evaluate("artMode='late'")
            b("Agree & generate once").evaluate("e=>{e.click();e.click()}")
            expect(b("Cancel generation")).to_be_visible();b("Cancel generation").click()
            page.wait_for_function("artCalls.discards.some(d=>d.candidateId==='image-1')")
            assert page.evaluate("artCalls.sends.length===1 && artCalls.applied.length===0")
            for mode, message in [("external","not a local image"),("wrong","decoded image"),("fail","quota")]:
                page.evaluate("(m)=>window.artMode=m",mode);review();b("Agree & generate once").click()
                expect(page.get_by_role("alert")).to_contain_text(message)
                expect(b("Apply to layer")).to_have_count(0)
            page.evaluate("artMode='ok'");review();b("Agree & generate once").click();ready()
            b("Discard image").click();expect(page.get_by_role("status")).to_contain_text("Preview discarded")
            assert page.evaluate("artCalls.applied.length") == 0
            review();b("Agree & generate once").click();ready()
            img=page.get_by_alt_text("Generated artwork preview")
            assert img.evaluate("e=>e.complete && e.naturalWidth===1536 && e.naturalHeight===1024")
            if args.screenshots: page.screenshot(path=str(args.screenshots/"artwork-preview.png"))
            page.set_viewport_size({"width":390,"height":844})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            if args.screenshots: page.screenshot(path=str(args.screenshots/"artwork-preview-mobile.png"))
            page.set_viewport_size({"width":1200,"height":800})
            b("Apply to layer").click();expect(page.get_by_role("dialog")).to_have_count(0)
            assert page.evaluate("artCalls.applied.length===1 && artCalls.saved.length===0")
            expect(b("Undo")).to_be_enabled();b("Save project").click()
            page.wait_for_function("artCalls.saved.length===1")
            edited=page.evaluate("artCalls.saved[0]")
            assert edited["revision"]==1 and edited["project"]["scenes"][0]["layers"][0]["assetId"]=="art-generated"
            b("Undo").click();expect(b("Undo")).to_be_disabled();b("Save project").click()
            page.wait_for_function("artCalls.saved.length===2")
            restored=page.evaluate("artCalls.saved[1].project"); original=json.loads(FIXTURE.read_text())
            original["title"]="Artwork QA · synthetic fixture";assert restored==original
            assert not errors,errors;assert not external,external
            browser.close()
            print("PASS actual Chromium/mock UI: offline, exact reviewed request before sending, one-shot, late cancellation cleanup, external URL/decode failure, quota, discard, image preview, mobile bounds, apply/undo; 0 external requests.")

if __name__=="__main__": main()
