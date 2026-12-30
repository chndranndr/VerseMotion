"""Real native browser E2E (optional): build editor and worker, then pass --worker.
Uses a temporary synthetic 3-second still project and silent audio. No APIs are mocked.
"""
import argparse,json,pathlib,shutil,subprocess,tempfile,wave
from playwright.sync_api import sync_playwright,expect
P=pathlib.Path
args=argparse.ArgumentParser()
args.add_argument('--worker',type=P,required=True)
args.add_argument('--bridge',type=P,default=P(__file__).resolve().parents[2]/'bridge/server.mjs')
args.add_argument('--chromium',default=shutil.which('chromium'))
args.add_argument('--screenshot-dir',type=P)
args.add_argument('--still',type=P,help="Optional synthetic still for evidence, copied to the temporary fixture")
a=args.parse_args()
editor=P(__file__).resolve().parents[1]
sample=json.loads((editor.parents[1]/'docs/examples/first-cut.versemotion.json').read_text())
def launch(f,export):
 sv=subprocess.Popen(['node',str(a.bridge.resolve()),'--project',str(f),'--worker',str(a.worker.resolve()),'--editor-dir',str(editor/'dist'),'--output-dir',str(export),'--font','/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
 line=sv.stdout.readline()
 if not line:raise RuntimeError(sv.stderr.read())
 return sv,json.loads(line)['url']
with tempfile.TemporaryDirectory(prefix='VM canvas UI ') as temp:
 root=P(temp);(root/'media').mkdir();(root/'exports').mkdir()
 cover=root/'media/cover.png'
 if a.still:shutil.copyfile(a.still,cover)
 else:subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=0x254858:s=320x180','-frames:v','1','-threads','1',str(cover)],check=True)
 with wave.open(str(root/'media/track.wav'),'wb') as wav:
  wav.setnchannels(1);wav.setsampwidth(2);wav.setframerate(16000);wav.writeframes(bytes(3*16000*2))
 sample.update(title='Signal study');sample['canvas'].update(width=640,height=360)
 layer=sample['scenes'][0]['layers'][-1];layer.update(x=320,y=180,fontSize=34)
 layer['cues'][0]['text']='Into the quiet';layer['cues'][1]['text']='Light takes shape'
 project=root/'Signal study.versemotion.json';project.write_text(json.dumps(sample))
 other=dict(sample,title='Second project');(root/'Other.versemotion.json').write_text(json.dumps(other))
 original=project.read_bytes();slides=a.screenshot_dir
 if slides:slides.mkdir(parents=True,exist_ok=True)
 sv,url=launch(project,root/'exports')
 try:
  with sync_playwright() as pw:
   browser=pw.chromium.launch(executable_path=a.chromium,headless=True,args=['--no-sandbox','--disable-dev-shm-usage'])
   page=browser.new_page(viewport={'width':1440,'height':900},device_scale_factor=1)
   page.set_default_timeout(14000);errors=[]
   page.on('pageerror',lambda e:errors.append(str(e)))
   page.on('dialog',lambda d:d.accept())
   def button(name):return page.get_by_role('button',name=name,exact=True)
   def frame(n):expect(page.locator('img.nativeFrame')).to_have_attribute('alt','Worker-rendered frame '+str(n))
   def mounted():expect(page.locator('.captionSurface')).to_be_visible()
   def ink():
    mounted()
    box=page.locator('.hitInk').first.bounding_box()
    return box['x']+box['width']/2,box['y']+box['height']/2
   def scale():return page.locator('.captionSurface').evaluate('(e)=>e.getScreenCTM().a')
   def ready():page.goto(url);button('Open project').click();expect(page.get_by_role('heading',name='Signal study')).to_be_visible();frame(0)
   def pos():return tuple(int(page.get_by_label('Position '+k,exact=True).input_value()) for k in ['X','Y'])
   def drag(dx,dy,cancel=False,alt=False):
    x,y=ink();z=scale();page.mouse.move(x,y);page.mouse.down()
    if alt:page.keyboard.down('Alt')
    page.mouse.move(x+dx*z,y+dy*z,steps=8)
    if cancel:page.keyboard.press('Escape')
    page.mouse.up()
    if alt:page.keyboard.up('Alt')
   ready();expect(page.locator('.captionSurface')).to_have_count(0)
   button('Cue 2: Light takes shape').click();frame(45);mounted();assert pos()==(320,180)
   if slides:
    page.set_viewport_size({'width':390,'height':844});x,y=ink();page.mouse.dblclick(x,y)
    expect(page.get_by_role('textbox',name='Inline caption text')).to_be_focused()
    assert page.evaluate('document.documentElement.scrollWidth===innerWidth'),"Phone viewport overflows"
    page.screenshot(path=str(slides/'VerseMotion-canvas-phone.png'),animations='disabled')
    page.keyboard.press('Escape');page.set_viewport_size({'width':1440,'height':900})
    x,y=ink();z=scale();page.mouse.move(x,y);page.mouse.down();page.mouse.move(x+48*z,y+2*z,steps=8)
    expect(page.locator('.canvasReadout')).to_be_visible()
    page.screenshot(path=str(slides/'VerseMotion-canvas-drag.png'),animations='disabled')
    page.keyboard.press('Escape');page.mouse.up()
   drag(37,21,cancel=True);assert pos()==(320,180);expect(button('Undo')).to_be_disabled()
   drag(37,21);mounted();assert pos()==(357,201),pos()
   button('Undo').click();mounted();assert pos()==(320,180);expect(button('Undo')).to_be_disabled()
   drag(4,0);assert pos()==(320,180);expect(button('Undo')).to_be_disabled()
   drag(4,0,alt=True);mounted();assert pos()==(324,180),pos()
   button('Undo').click();mounted();assert pos()==(320,180)
   x,y=ink();page.mouse.dblclick(x,y);caption=page.get_by_role('textbox',name='Inline caption text')
   expect(caption).to_be_focused();caption.fill('Not committed');caption.press('Escape')
   expect(page.get_by_label('Caption text',exact=True)).to_have_value('Light takes shape')
   x,y=ink();page.mouse.dblclick(x,y);caption.fill('Light takes shape\nAgain');caption.press('Enter')
   mounted();expect(page.get_by_label('Caption text',exact=True)).to_have_value('Light takes shape\nAgain')
   # Both accessible editor paths and the native saved text preserve the actual newline.
   x,y=ink();page.mouse.dblclick(x,y);expect(caption).to_have_value('Light takes shape\nAgain')
   if slides:page.screenshot(path=str(slides/'VerseMotion-inline-caption.png'),animations='disabled')
   caption.press('Escape');mounted()
   # Await the actual journal without invoking a second editor operation.
   import time
   limit=time.monotonic()+14
   while time.monotonic()<limit:
    records=list((root/'.versemotion-recovery').glob('*.json'))
    if records and any('Again' in r.read_text() for r in records):break
    page.wait_for_timeout(60)
   else:raise AssertionError('Durable journal never contained latest multiline edit')
   assert project.read_bytes()==original
   # Real browser navigation and a fresh bridge process, not simulated storage events.
   page.goto('about:blank');sv.terminate();sv.wait(10);sv,url=launch(project,root/'exports')
   ready();expect(button('Restore draft')).to_be_visible();expect(button('Save project')).to_be_disabled()
   if slides:page.screenshot(path=str(slides/'VerseMotion-native-recovery.png'),animations='disabled')
   button('Restore draft').click();expect(button('Save project')).to_be_enabled()
   button('Cue 2: Light takes shape Again').click()
   frame(45);mounted();x,y=ink();page.mouse.dblclick(x,y);expect(caption).to_have_value('Light takes shape\nAgain');caption.press('Escape')
   assert project.read_bytes()==original
   button('Save project').click();expect(page.get_by_text('Project saved.',exact=False).first).to_be_visible()
   assert json.loads(project.read_text())['scenes'][0]['layers'][-1]['cues'][1]['text']=='Light takes shape\nAgain'
   button('Browse projects').click();dialog=page.get_by_role('dialog');expect(dialog).to_have_accessible_name('Open existing project')
   dialog.get_by_role('button',name='Other.versemotion.json').click()
   expect(page.get_by_role('heading',name='Second project')).to_be_visible()
   button('Browse projects').click();page.get_by_role('dialog').get_by_role('button',name='Signal study.versemotion.json').click()
   expect(page.get_by_role('heading',name='Signal study')).to_be_visible()
   assert not errors,errors
   print('PASS native UI: invisible frame, anchored drag, single Undo, cancel, snap/bypass, multiline inline edit, restart recovery, saved source protection, scoped project switching.')
   browser.close()
 finally:
  sv.terminate();sv.wait(10)
