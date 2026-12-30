"""Optional browser-only smoke. Requires Python Playwright and a local Chromium executable.
Run npm run build first, then python tests/browser-smoke.py [--screenshot path.png].
No network beyond loopback; not evidence of native renderer performance.
"""
import argparse
import functools
import http.server
import json
import pathlib
import shutil
import threading
from playwright.sync_api import sync_playwright, expect

def main():
    cli=argparse.ArgumentParser()
    cli.add_argument("--screenshot",type=pathlib.Path)
    cli.add_argument("--chromium",default=shutil.which("chromium") or shutil.which("google-chrome"))
    args=cli.parse_args()
    root=pathlib.Path(__file__).resolve().parent.parent
    if not (root/"dist"/"index.html").is_file(): raise SystemExit("Build editor first: npm run build")
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self,*args): pass
    with http.server.ThreadingHTTPServer(("127.0.0.1",0),functools.partial(Handler,directory=str(root/"dist"))) as server:
        thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=args.chromium,headless=True,args=["--no-sandbox","--disable-dev-shm-usage"])
            context=browser.new_context(viewport={"width":1350,"height":850})
            page=context.new_page();errors=[];external=[]
            page.on("pageerror",lambda error:errors.append(str(error)))
            page.on("request",lambda req:external.append(req.url) if not req.url.startswith(("http://127.0.0.1:", "blob:", "data:")) else None)
            page.goto("http://127.0.0.1:"+str(server.server_port))
            expect(page.get_by_role("heading",name="First cut")).to_be_visible()
            page.get_by_role("button",name="New project",exact=True).click()
            expect(page.get_by_role("dialog")).to_contain_text("needs the local VerseMotion worker")
            page.keyboard.press("Escape")
            assert page.locator(".surface").bounding_box()["height"]>200
            # Transport moves independently of selected rows. Edits invalidate the
            # sheet and save status; undo restores the exact saved document.
            sheet=page.locator(".cues button").nth(1)
            selected=page.locator(".cues button.selected strong")
            sheet.click()
            expect(selected).to_have_text("Second cue")
            expect(page.get_by_label("Current timecode")).to_have_text("00:01:15")
            page.get_by_label("Next frame",exact=True).click()
            expect(page.get_by_label("Current timecode")).to_have_text("00:01:16")
            expect(selected).to_have_text("Second cue")
            expect(page.locator(".saveState")).to_have_text("Local")
            caption=page.get_by_label("Caption text",exact=True)
            caption.fill("Updated caption");caption.press("Enter")
            expect(selected).to_have_text("Updated caption")
            expect(page.locator(".saveState")).to_have_text("Edited")
            page.get_by_role("button",name="Undo",exact=True).click()
            expect(selected).to_have_text("Second cue")
            expect(page.locator(".saveState")).to_have_text("Local")
            page.get_by_role("button",name="Redo",exact=True).click()
            expect(selected).to_have_text("Updated caption")
            expect(page.locator(".saveState")).to_have_text("Edited")
            page.wait_for_function("localStorage.getItem('versemotion.studio.recovery.v1')?.includes('Updated caption')")
            recovered=page.context.new_page()
            recovered.goto(page.url)
            recovered.get_by_role("button",name="Recover copy").click()
            expect(recovered.locator(".cues strong").nth(1)).to_have_text("Updated caption")
            expect(recovered.locator(".saveState")).to_have_text("Edited")
            with recovered.expect_download() as saved:
                recovered.get_by_role("button",name="Save project").click()
            saved_doc=json.loads(pathlib.Path(saved.value.path()).read_text())
            assert saved_doc["scenes"][0]["layers"][2]["cues"][1]["text"]=="Updated caption"
            expect(recovered.locator(".saveState")).to_have_text("Local")
            assert recovered.evaluate("localStorage.getItem('versemotion.studio.recovery.v1')") is None
            recovered.close()
            page.get_by_role("button",name="Undo",exact=True).click()
            expect(selected).to_have_text("Second cue")
            page.get_by_role("button",name="Cue 2: Second cue").click()
            expect(page.get_by_label("Current timecode")).to_have_text("00:01:15")
            field=page.get_by_role("spinbutton",name="Start",exact=True)
            field.fill("1.7");field.press("Enter")
            expect(page.locator(".layoutCaption")).to_have_count(0)
            page.get_by_role("button",name="Undo",exact=True).click()
            expect(page.locator(".layoutCaption")).to_have_text("Second cue")
            page.get_by_role("button",name="Redo",exact=True).click()
            expect(page.locator(".layoutCaption")).to_have_count(0)
            for _ in range(6):page.get_by_label("Next frame",exact=True).click()
            expect(page.locator(".layoutCaption")).to_have_text("Second cue")
            page.get_by_role("button",name="Show canvas guides").click()
            if args.screenshot:page.screenshot(path=str(args.screenshot))
            with page.expect_download() as dl:page.get_by_role("button",name="Save project").click()
            project=json.loads(pathlib.Path(dl.value.path()).read_text())
            assert project["scenes"][0]["layers"][2]["cues"][1]["startUs"]==1700000
            page.get_by_role("button",name="Export",exact=True).click()
            expect(page.get_by_role("button",name="Export range")).to_be_disabled()
            expect(page.get_by_role("dialog")).to_contain_text("No video has been rendered")
            page.keyboard.press("Escape");expect(page.get_by_role("dialog")).to_have_count(0); expect(page.get_by_role("button",name="Export",exact=True)).to_be_focused()
            page.get_by_role("button",name="2 missing assets · Relink").click()
            expect(page.locator(".assetList strong").filter(has_text="cover.png")).to_be_visible()
            page.get_by_role("button",name="Effects",exact=True).click()
            page.get_by_role("button",name="Bass pulse",exact=False).click()
            page.get_by_text("Local edit demo",exact=True).click()
            page.get_by_role("button",name="Preview proposal").click()
            expect(page.get_by_text("pulse opacity: 20% → 12%")).to_be_visible()
            expect(page.get_by_label("Opacity",exact=True)).to_have_value("20")
            page.get_by_role("button",name="Apply edit").click()
            expect(page.get_by_label("Opacity",exact=True)).to_have_value("12")
            page.get_by_role("button",name="Undo",exact=True).click()
            expect(page.get_by_label("Opacity",exact=True)).to_have_value("20")
            page.set_viewport_size({"width":390,"height":844})
            expect(page.get_by_role("button",name="Play",exact=True)).to_be_visible()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.get_by_role("button",name="Project",exact=True).click()
            page.get_by_role("button",name="Inspector",exact=True).click()
            page.get_by_role("button",name="Inspector",exact=True).click()
            tr=page.locator(".transport").bounding_box(); tl=page.locator(".timeline").bounding_box()
            assert tl["y"]-(tr["y"]+tr["height"])<10
            assert not errors,errors
            assert not external,external
            # Protocol/UI contract only: a synthetic adapter observes File objects.
            # Independent real worker+bridge checks verify media and persistence.
            native=browser.new_page(viewport={"width":1350,"height":850})
            native.add_init_script("""
                window.newProjectCalls=[];
                window.verseMotionBridge={version:1,open:async()=>{
                    await new Promise(resolve=>setTimeout(resolve,700));return window.mockActive||null;
                  },
                   newProject:async r=>{
                       window.newProjectCalls.push({title:r.title,canvas:r.canvas,files:Object.fromEntries(
                         ['image','audio','video','lrc'].filter(k=>r[k]).map(k=>[k,{name:r[k].name,actualFile:r[k] instanceof File,size:r[k].size}])
                       )});
                       if(!confirm('Create new folder?'))return null;
                       const n=window.newProjectCalls.length;
                       await new Promise(resolve=>setTimeout(resolve,350));
                       if(n===2)throw new Error('Mock worker rejects this media. Try again.');
                       const p=FIXTURE_PROJECT;
                       p.title=r.title;p.canvas=r.canvas;
                       return window.mockActive={documentId:'mock-created-'+n,project:p,missingAssetIds:p.assets.map(a=>a.id),diagnostics:['Mock contract result — not a real render']};
                   }
                };
            """.replace("FIXTURE_PROJECT",(root.parent.parent/"docs/examples/first-cut.versemotion.json").read_text()))
            native.goto("http://127.0.0.1:"+str(server.server_port))
            native.get_by_role("button",name="Cue 2: Second cue").click()
            native.get_by_label("Start",exact=True).fill("1.7")
            native.get_by_label("Start",exact=True).press("Enter")
            native.get_by_role("button",name="New project",exact=True).click()
            expect(native.get_by_role("dialog")).to_contain_text("Leave unsaved edits?")
            native.get_by_role("button",name="Keep editing").click()
            expect(native.get_by_label("Start",exact=True)).to_have_value("1.7")
            native.get_by_role("button",name="New project",exact=True).click()
            native.get_by_role("button",name="Continue without saving").click()
            expect(native.get_by_role("dialog")).to_have_count(1)
            native.keyboard.press("Escape")
            expect(native.get_by_role("button",name="New project",exact=True)).to_be_focused()
            native.get_by_role("button",name="New project",exact=True).click()
            native.get_by_role("button",name="Continue without saving").click()
            native.get_by_label("Project title").fill("Portrait draft")
            native.get_by_role("radio",name="Portrait 9:16").check()
            native.get_by_label("Image file",exact=True).set_input_files({"name":"still.png","mimeType":"image/png","buffer":b"mock-image-for-UI-only"})
            native.get_by_label("Audio file",exact=True).set_input_files({"name":"track.wav","mimeType":"audio/wav","buffer":b"mock-audio-for-UI-only"})
            native.get_by_label("Timed lyrics (LRC)").set_input_files({"name":"lyrics.lrc","mimeType":"text/plain","buffer":b"[00:00.00]Synthetic cue"})
            native.once("dialog", lambda d:d.dismiss())
            native.get_by_role("button",name="Create local project").click()
            expect(native.get_by_role("dialog")).to_contain_text("cancelled")
            assert native.evaluate("window.newProjectCalls.length")==1
            native.once("dialog", lambda d:d.accept())
            native.get_by_role("button",name="Create local project").click()
            expect(native.get_by_role("dialog")).to_contain_text("Mock worker rejects this media")
            expect(native.get_by_role("heading",name="First cut")).to_be_visible()
            native.get_by_role("radio",name="Video with audio").check()
            assert native.get_by_label("Video file",exact=True).evaluate("e=>e.files.length")==0
            assert native.get_by_label("Timed lyrics (LRC)").evaluate("e=>e.files.length")==1
            expect(native.get_by_role("button",name="Create local project")).to_be_disabled()
            native.get_by_label("Video file",exact=True).set_input_files({"name":"source.mp4","mimeType":"video/mp4","buffer":b"mock-video-for-UI-only"})
            native.once("dialog", lambda d:d.accept())
            native.get_by_role("button",name="Create local project").click()
            expect(native.get_by_role("dialog")).to_have_count(0)
            expect(native.get_by_role("heading",name="Portrait draft")).to_be_visible()
            expect(native.get_by_role("button",name="Undo",exact=True)).to_be_disabled()
            expect(native.get_by_role("button",name="Redo",exact=True)).to_be_disabled()
            expect(native.get_by_label("Current timecode")).to_have_text("00:00:00")
            calls=native.evaluate("window.newProjectCalls")
            assert len(calls)==3 and set(calls[0]["files"])=={"image","audio","lrc"}
            assert calls[0]["files"]["image"]["actualFile"] and calls[2]["files"]["video"]["actualFile"]
            assert set(calls[2]["files"])=={"video","lrc"}
            assert calls[2]["title"]=="Portrait draft" and calls[2]["canvas"]=={"width":1080,"height":1920,"fps":30}
            native.get_by_role("button",name="Open project").click()
            expect(native.get_by_role("button",name="Open project")).to_be_disabled()
            expect(native.get_by_role("button",name="Export",exact=True)).to_be_disabled()
            expect(native.locator('input[aria-label="Range end frame, exclusive"]')).to_be_disabled()
            expect(native.locator(".canvasMsg")).to_have_text("Opening project…")
            expect(native.get_by_role("button",name="Open project")).to_be_enabled()
            expect(native.get_by_role("button",name="Export",exact=True)).to_be_enabled()
            expect(native.get_by_label("Range end frame, exclusive")).to_be_enabled()
            native.close()
            browser.close()
        server.shutdown()
    print("PASS browser-only: open, 200 ms edit / undo / redo, frame 51, save, no fake export, keyboard close, missing assets, proposal preview/apply/undo, compact drawers, mocked new project protocol and reset, no external requests")
if __name__=="__main__":main()
