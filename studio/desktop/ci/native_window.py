"""Linux CI-only proof: capture the isolated native window, not a desktop or browser."""
import json
import os
from pathlib import Path
import re
import signal
import subprocess as sp
import sys
import time

ROOT = Path(__file__).resolve().parents[3]
EVIDENCE = ROOT / 'studio-ci-evidence'
SCRATCH = ROOT / '.tmp'
APP = SCRATCH / 'native-ci-input'
SHELL = ROOT / 'studio/desktop/target/debug/versemotion-desktop'


def opened_editor(text):
    words = ' '.join(re.findall(r'[a-z0-9]+', text.lower()))
    return 'cobalt finch' in words and len(set(words.split()) & {'export', 'timeline', 'lyrics', 'media'}) >= 2


def run(cmd, *, check=True, timeout=10):
    return sp.run(cmd, stdout=sp.PIPE, stderr=sp.DEVNULL, text=True,
                  check=check, timeout=timeout).stdout


def stop_owned(process):
    if process and process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except sp.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=5)


def main():
    # Never capture an existing personal desktop. This CI entry point runs on
    # a fresh ephemeral Linux runner in a dedicated Xvfb + private D-Bus session.
    if os.environ.get('GITHUB_ACTIONS') != 'true' or os.environ.get('RUNNER_OS') != 'Linux':
        raise RuntimeError('dedicated Linux Actions runner required for window evidence')
    if not re.fullmatch(r':\d+(\.0)?', os.environ.get('DISPLAY', '')):
        raise RuntimeError('dedicated local Xvfb display required')
    wm, app = None, None
    report = {'nativeWindow': False, 'openedProjectVisible': False, 'normalClose': False,
              'scope': 'WebKitGTK inside an isolated Xvfb window; not GPU, Windows UI or playback performance'}
    evidence = EVIDENCE / 'linux-window.png'
    pending = APP / 'pending.png'
    try:
        wm = sp.Popen(['openbox'], stdout=sp.DEVNULL, stderr=sp.DEVNULL, start_new_session=True)
        for _ in range(25):
            if wm.poll() is not None:
                raise RuntimeError('window manager exited')
            if 'Openbox' in run(['wmctrl','-m'],check=False):
                break
            time.sleep(.2)
        else:
            raise RuntimeError('window manager not ready')
        app = sp.Popen(['node','studio/desktop/launch.mjs','--bundle',str(SCRATCH/'native-ci-stage'),
                        '--shell',str(SHELL),'--project',str(APP/'ui.versemotion.json'),
                        '--output-dir',str(APP/'exports')], cwd=ROOT, start_new_session=True)
        deadline = time.monotonic() + 45
        next_open = 0
        while time.monotonic() < deadline:
            if app.poll() is not None:
                raise RuntimeError('native supervisor exited before image proof')
            # Exact window title. Private ephemeral display has no user windows.
            windows = run(['xdotool','search','--onlyvisible','--name','^VerseMotion Studio$'],check=False).split()
            if len(windows) == 1 and windows[0].isdigit():
                wid = windows[0]
                report['nativeWindow'] = True
                run(['import','-silent','-window',wid,str(pending)])
                if pending.stat().st_size > 4*1024*1024:
                    raise RuntimeError('unexpectedly large capture')
                # Small light text on dark chrome needs more pixels for sparse OCR.
                # Keep the original capture as evidence, process only a scratch copy.
                enlarged = APP / 'ocr.png'
                run(['convert', str(pending), '-colorspace', 'Gray', '-negate',
                     '-resize', '250%', '-contrast-stretch', '1%x1%', str(enlarged)])
                text = run(['tesseract', str(enlarged), 'stdout', '-l', 'eng', '--psm', '11'])
                words = set(re.findall(r'[a-z0-9]+', text.lower()))
                report['recognizedLabels'] = sorted(words & {
                    'cobalt', 'finch', 'export', 'timeline', 'lyrics', 'media', 'first', 'cut'})
                # Fixed title differs from default browser/project fallback, therefore a
                # chrome-only, blank, error, or sample view is not an acceptance pass.
                if opened_editor(text):
                    pending.replace(evidence)
                    report['openedProjectVisible'] = True
                    run(['wmctrl','-ic',hex(int(wid))])
                    if app.wait(timeout=15) != 0:
                        raise RuntimeError('native supervisor did not close normally')
                    report['normalClose'] = True
                    return
                # The editor starts on its sample. Exercise the same guarded Open
                # action as the toolbar, retrying if WebKit was still starting.
                if time.monotonic() >= next_open and 'cobalt' not in words:
                    run(['xdotool', 'windowactivate', '--sync', wid])
                    run(['xdotool', 'key', '--clearmodifiers', 'ctrl+o'])
                    next_open = time.monotonic() + 5
            time.sleep(.6)
        raise RuntimeError('no window containing the opened fixture and editor controls within timeout')
    finally:
        stop_owned(app)
        stop_owned(wm)
        (EVIDENCE/'linux-window.json').write_text(json.dumps(report,indent=2)+'\n', encoding='utf-8')


if __name__ == '__main__':
    main()
