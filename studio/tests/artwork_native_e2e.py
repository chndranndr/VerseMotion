"""Offline M4 acceptance: actual React/Chromium, bridge, local Rust worker and FFmpeg.
Only the provider transport is replaced. No personal assets, API key or live endpoint.
Requires Node 24, Pillow, Playwright, FFmpeg, Chromium, built worker and built editor.
"""
import argparse, concurrent.futures, contextlib, hashlib, io, json, pathlib, subprocess
import tempfile, time, urllib.request, urllib.error, wave
from urllib.parse import urlsplit, parse_qs
from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright, expect

P = pathlib.Path
ROOT = P(__file__).resolve().parents[2]
ap = argparse.ArgumentParser(description=__doc__)
for key in ('worker', 'chromium'):
    ap.add_argument('--'+key, type=P, required=True)
ap.add_argument('--bridge', type=P, default=ROOT/'studio/bridge/server.mjs')
ap.add_argument('--editor-dir', type=P, default=ROOT/'studio/editor/dist')
ap.add_argument('--screenshot-dir', type=P, help='Optional synthetic screenshots; not versioned.')
args = ap.parse_args()
prompt = 'A coral sun above stepped mountains, in ink-blue and sea-green.'
def wait(fn, label, seconds=18):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        result=fn()
        if result: return result
        time.sleep(.08)
    raise AssertionError('Timed out: '+label)

def still(directory):
    # Distinct flat regions give this offline test an independent pixel oracle.
    im=Image.new('RGB',(1024,1024),'#83d1c3'); d=ImageDraw.Draw(im)
    d.ellipse((560,150,875,465),fill='#ef876d')
    d.polygon([(0,665),(190,440),(350,570),(530,380),(860,650),(1024,535),(1024,1024),(0,1024)],fill='#397083')
    d.polygon([(0,775),(260,585),(425,720),(650,495),(920,700),(1024,620),(1024,1024),(0,1024)],fill='#273f5a')
    d.polygon([(0,850),(280,730),(460,800),(650,695),(820,742),(1024,642),(1024,1024),(0,1024)],fill='#162e42')
    im.save(directory/'synthetic-draft.png')
def rgb(data):
    with Image.open(io.BytesIO(data)) as im:
        return im.convert('RGB')
def frame_pixels(project_data):
    # fixed reference samples at 10%,30% and 80%,30% of the canvas
    im=rgb(project_data)
    return [im.getpixel((int(im.width*x),int(im.height*.3))) for x in (.1,.8)]
def distance(a,b):
    return sum(abs(x-y) for x,y in zip(a,b))
with tempfile.TemporaryDirectory(prefix='VerseMotion artwork QA ') as t:
    root=P(t); pr=root/'studio'; pr.mkdir(); media=pr/'media'; media.mkdir()
    out=root/'exports';out.mkdir(); log=root/'calls.json'
    still(root)
    cover=media/'cover.png';Image.new('RGB',(320,180),'#304358').save(cover)
    with wave.open(str(media/'track.wav'),'wb') as w:
        w.setparams((1,2,16000,0,'NONE','not compressed'));w.writeframes(bytes(96000))
    doc=json.loads((ROOT/'docs/examples/first-cut.versemotion.json').read_text())
    doc['title']='Colour study · Offline QA'; doc['canvas'].update(width=640,height=360)
    doc['scenes'][0]['layers'][1]['opacity']=0
    cap=doc['scenes'][0]['layers'][2];cap.update(x=320,y=180,fontSize=24)
    project=pr/'Colour study.versemotion.json'; project.write_text(json.dumps(doc))
    first_hash=hashlib.sha256(cover.read_bytes()).digest()
    def calls():
        try:return json.loads(log.read_text())
        except json.JSONDecodeError:return []
    @contextlib.contextmanager
    def launch(mode):
        command=['node',str(ROOT/'studio/tests/artwork_fixture.mjs'),str(project),
                 str(args.worker.resolve()),str(args.editor_dir.resolve()),str(out),str(root/'synthetic-draft.png'),str(log),mode,str(args.bridge.resolve())]
        child=subprocess.Popen(command,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
        try:
            line=child.stdout.readline()
            if not line:raise RuntimeError('No bridge: '+child.stderr.read()[-1200:])
            yield json.loads(line)['url']
        finally:
            child.terminate()
            try:child.wait(timeout=8)
            except subprocess.TimeoutExpired:child.kill();child.wait()
    def access(url):
        u=urlsplit(url);origin=u.scheme+'://'+u.netloc; assert u.hostname=='127.0.0.1'
        token=parse_qs(u.fragment)['session'][0]
        def rpc(method,payload=None,expected=200):
            req=urllib.request.Request(origin+'/api/'+method,data=json.dumps(payload or {}).encode(),
              headers={'Origin':origin,'Authorization':'Bearer '+token,'Content-Type':'application/json'})
            try:r=urllib.request.urlopen(req,timeout=30)
            except urllib.error.HTTPError as e:r=e
            with r:
                data=json.load(r); assert r.status in ([expected] if isinstance(expected,int) else expected), (method,r.status,data)
                return data
        def resource(route):
            assert route.startswith('/resource/') and '?' not in route
            with urllib.request.urlopen(origin+route,timeout=15) as r:return r.read()
        return rpc,resource
    def files():return sorted(str(f.relative_to(pr)) for f in pr.rglob('*') if f.is_file() and not f.name.startswith('.'))
    def shot(page,name):
        if args.screenshot_dir:
            args.screenshot_dir.mkdir(parents=True,exist_ok=True)
            page.screenshot(path=str(args.screenshot_dir/name),animations='disabled')
    with launch('online') as url:
        rpc,resource=access(url); h=rpc('open')
        S={**{k:h[k] for k in ('documentId','project')},'revision':0,'sceneId':'opening','layerId':'background','prompt':prompt,'size':'1024x1024'}
        def review(s):return rpc('artPrepare',s)['reviewId']
        def confirm(s,t,expected=200):return rpc('artConfirm',{**s,'reviewId':t,'confirmExternalTransferAndPossibleCharges':True},expected)
        original_files=files();staged=project.read_bytes()
        tk=review(S);rpc('artConfirm',{**S,'reviewId':tk,'confirmExternalTransferAndPossibleCharges':False},400)
        tk=review(S);rpc('artCancel',{'reviewId':tk});confirm(S,tk,409)
        tk=review(S);confirm({**S,'revision':1},tk,409)
        assert calls()==[],'Never contact provider before exact fresh consent'
        for description,expected in [('Mock refusal',422),('Mock invalid PNG',(422,502))]:
            scoped={**S,'prompt':description};tk=review(scoped);confirm(scoped,tk,expected);confirm(scoped,tk,409)
        scoped={**S,'prompt':'Mock wait'};tk=review(scoped)
        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as e:
            pending=e.submit(confirm,scoped,tk,409);wait(lambda:'Mock wait' in calls(),'fake transport submitted')
            rpc('artCancel',{'reviewId':tk});pending.result(timeout=8)
        tk=review(S);c=confirm(S,tk)
        assert c['width']==c['height']==1024 and rgb(resource(c['imageUrl'])).size==(1024,1024)
        rpc('artDiscard',{'candidateId':c['candidateId']})
        rpc('artAccept',{**S,'candidateId':c['candidateId']},409)
        tk=review(S);c=confirm(S,tk)
        # A different saved base invalidates acceptance even from an authorized tab.
        project.write_text(json.dumps({**doc,'title':'External change'}))
        rpc('artAccept',{**S,'candidateId':c['candidateId']},409)
        h2=rpc('open');assert h2['documentId']!=S['documentId']
        rpc('artAccept',{**S,'candidateId':c['candidateId']},(404,409))
        try: resource(c['imageUrl']); raise AssertionError('Old preview survived document switch')
        except urllib.error.HTTPError as err: assert err.code==404
        project.write_bytes(staged)
        assert calls()==['Mock refusal','Mock invalid PNG','Mock wait',prompt,prompt]
        assert files()==original_files and project.read_bytes()==staged
        print('PASS bridge: consent, pre/post-send cancellation, refusal, invalid data, one shot, discard and stale disk; no project writes',flush=True)
    with launch('online') as url, sync_playwright() as pw:
        rpc,resource=access(url)
        browser=pw.chromium.launch(executable_path=str(args.chromium.resolve()),headless=True,args=['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking'])
        try:
            page=browser.new_page(viewport={'width':1360,'height':900},device_scale_factor=1);page.set_default_timeout(16000);requests=[];errors=[]
            page.on('request',lambda r: requests.append(r.url)); page.on('pageerror',lambda e:errors.append(str(e))); page.on('dialog',lambda d:d.accept())
            def btn(name):return page.get_by_role('button',name=name,exact=True)
            def visible_image(previous=None):
                loc=page.locator('img.nativeFrame')
                page.wait_for_function('old=>{const i=document.querySelector("img.nativeFrame");return i?.complete&&i.naturalWidth>0&&i.getAttribute("src")!==old}',arg=previous)
                return loc.get_attribute('src')
            page.goto(url);btn('Open project').click();expect(page.get_by_role('heading',name=doc['title'])).to_be_visible()
            base_src=visible_image();base=frame_pixels(resource(base_src)); assert calls()==[]
            btn('Media').click();btn('Generate artwork').click()
            page.get_by_label('Describe the artwork').fill(prompt);page.get_by_role('radio',name='Square 1:1').check()
            btn('Review request').click();expect(page.get_by_role('heading',name='Review before sending')).to_be_visible()
            expect(page.get_by_text('API charges may apply',exact=False)).to_be_visible()
            assert calls()==[] and project.read_bytes()==staged
            page.get_by_text('Exact request payload',exact=True).click()
            payload=json.loads(page.locator('.artPayload pre').text_content());assert payload=={'model':'gpt-image-1','prompt':prompt,'size':'1024x1024','output_format':'png','quality':'low','n':1}
            page.get_by_text('Exact request payload',exact=True).click()
            btn('Agree & generate once').click(); candidate=page.get_by_alt_text('Generated artwork preview')
            expect(candidate).to_be_visible();expect(btn('Apply to layer')).to_be_enabled()
            assert candidate.evaluate('i=>i.complete&&i.naturalWidth===1024&&i.naturalHeight===1024')
            assert calls()==[prompt] and project.read_bytes()==staged and files()==original_files
            assert page.evaluate('location.hash')==''
            shot(page,'VerseMotion-artwork-preview-offline.png')
            page.set_viewport_size({'width':390,'height':844})
            expect(btn('Apply to layer')).to_be_in_viewport()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'), 'Mobile horizontal overflow'
            shot(page,'VerseMotion-artwork-preview-phone-offline.png')
            page.set_viewport_size({'width':1360,'height':900});btn('Apply to layer').click()
            after_src=visible_image(base_src); after=frame_pixels(resource(after_src));assert max(distance(x,y) for x,y in zip(base,after))>85,(base,after)
            # 1:1 fixture is center-cropped to 16:9: both samples contain known authored colors.
            assert distance(after[0],(131,209,195))<16 and distance(after[1],(239,135,109))<16,after
            assert project.read_bytes()==staged and len(files())==len(original_files)+1
            btn('Undo').click();undo_src=visible_image(after_src);assert frame_pixels(resource(undo_src))==base
            expect(btn('Undo')).to_be_disabled()
            btn('Redo').click();redo_src=visible_image(undo_src);assert frame_pixels(resource(redo_src))==after
            btn('Save project').click();expect(page.locator('.saveState')).to_have_text('Saved')
            saved=json.loads(project.read_text()); assert saved['assets'][:2]==doc['assets'] and len(saved['assets'])==3
            assert saved['scenes'][0]['layers'][0]['assetId']==saved['assets'][2]['id']
            p=(pr/saved['assets'][2]['path']).resolve(); assert p.is_relative_to(pr) and p!=cover and p.is_file()
            with Image.open(p) as asset:assert asset.size==(1024,1024)
            assert hashlib.sha256(cover.read_bytes()).digest()==first_hash and calls()==[prompt]
            assert not errors,errors
            assert all(r.startswith(('data:','blob:')) or urlsplit(r).netloc==urlsplit(url).netloc for r in requests)
            print('PASS actual Chromium: exact disclosure, no pre-send I/O, candidate preview, phone layout, native accepted pixels, single-step Undo/Redo, Save, no overwrite',flush=True)
        finally:browser.close()
    with launch('offline') as url:
        rpc,resource=access(url);h=rpc('open');assert rpc('artCapabilities')=={'enabled':False}
        assert h['project']==saved and h['missingAssetIds']==[]
        snap={'documentId':h['documentId'],'project':saved,'revision':0}
        rpc('artPrepare',{**snap,'sceneId':'opening','layerId':'background','size':'1024x1024','prompt':prompt},403)
        frame=rpc('frame',{**snap,'requestId':1,'frame':0})
        assert frame_pixels(resource(frame['imageUrl']))==after
        job=rpc('export',{**snap,'startFrame':0,'endFrame':3})
        def done():
            s=rpc('exportStatus',{'jobId':job['jobId']});return s if s['state']!='running' else None
        done=wait(done,'3-frame export',45);assert done['state']=='done',done['state']
        movie=root/'output.mp4';movie.write_bytes(resource(done['downloadUrl']))
        streams=json.loads(subprocess.check_output(['ffprobe','-v','error','-count_frames','-show_streams','-of','json',str(movie)]))['streams']
        v=next(s for s in streams if s['codec_type']=='video');assert (v['codec_name'],v['width'],v['height'],v['nb_read_frames'])==('h264',640,360,'3')
        assert any(s.get('codec_name')=='aac' for s in streams)
        encoded=subprocess.check_output(['ffmpeg','-v','error','-i',str(movie),'-map','0:v:0','-frames:v','1','-threads','1','-c:v','png','-f','image2pipe','pipe:1'])
        assert max(distance(x,y) for x,y in zip(frame_pixels(encoded),after))<24,(frame_pixels(encoded),after)
        assert calls()==[] and hashlib.sha256(cover.read_bytes()).digest()==first_hash
        print('PASS offline cold reopen: default provider disabled; 640x360 / 3 decoded H.264 frames + AAC; exported pixels match accepted native preview',flush=True)
