"""Optional browser benchmark: time real Next frame clicks to the confirmed DOM timecode.
Build baseline and candidate production editors using the same lockfile/toolchain.
Run: python tests/cue-sheet-bench.py /path/to/baseline/dist [--chromium /path/to/chrome]
This is a UI update metric, not paint, media decoding, native rendering, or export latency.
"""
import argparse
import functools
import http.server
import json
import math
import pathlib
import shutil
import statistics
import threading
from contextlib import ExitStack

from playwright.sync_api import expect, sync_playwright

EDITOR = pathlib.Path(__file__).resolve().parents[1]
FIXTURE = EDITOR.parents[1] / "docs/examples/first-cut.versemotion.json"


def exercise(page, url, count):
    project = json.loads(FIXTURE.read_text())
    project["title"] = f"{count}-cue fixture"
    scene = project["scenes"][0]
    scene["endUs"] = project["durationUs"] = (count + 1) * 1_000_000
    scene["layers"][2]["cues"] = [
        dict(id=f"c{i}", text=f"Synthetic caption {i}", startUs=i * 1_000_000,
             endUs=(i + 1) * 1_000_000) for i in range(count)
    ]
    page.goto(url)
    page.locator('input[accept=".json,application/json"]').set_input_files({
        "name": "fixture.json", "mimeType": "application/json", "buffer": json.dumps(project).encode()
    })
    expect(page.get_by_role("heading", name=project["title"])).to_be_visible()
    expect(page.locator(".cues li")).to_have_count(count)
    return page.evaluate("""async () => {
      const time = document.querySelector('[aria-label="Current timecode"]');
      const button = document.querySelector('[aria-label="Next frame"]');
      const ticks = [];
      for (let i = 0; i < 45; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const start = performance.now();
        const elapsed = await new Promise((resolve, reject) => {
          const observer = new MutationObserver(() => {
            observer.disconnect(); clearTimeout(timer); resolve(performance.now() - start);
          });
          const timer = setTimeout(() => { observer.disconnect(); reject(Error('No timecode change')); }, 2000);
          observer.observe(time, {childList:true, characterData:true, subtree:true});
          button.click();
        });
        const frame = i + 1;
        const expected = '00:' + String(Math.floor(frame / 30)).padStart(2, '0') + ':' + String(frame % 30).padStart(2, '0');
        if (time.textContent !== expected) throw Error(time.textContent + ' != ' + expected);
        if (i >= 5) ticks.push(elapsed);
      }
      return ticks;
    }""")


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=pathlib.Path, help="Baseline production editor dist/")
    parser.add_argument("--candidate", type=pathlib.Path, default=EDITOR / "dist")
    parser.add_argument("--chromium", default=shutil.which("chromium") or shutil.which("google-chrome"))
    args = parser.parse_args()
    with ExitStack() as stack:
        urls = []
        for root in (args.baseline, args.candidate):
            if not (root / "index.html").is_file():
                parser.error(f"Missing editor build: {root / 'index.html'}")
            server = stack.enter_context(http.server.ThreadingHTTPServer(
                ("127.0.0.1", 0), functools.partial(Handler, directory=root)))
            threading.Thread(target=server.serve_forever, daemon=True).start()
            stack.callback(server.shutdown)
            urls.append(f"http://127.0.0.1:{server.server_port}")
        pw = stack.enter_context(sync_playwright())
        browser = pw.chromium.launch(executable_path=args.chromium, headless=True,
                                     args=["--no-sandbox", "--disable-dev-shm-usage"])
        stack.callback(browser.close)
        print(f"Chromium {browser.version}: synthetic next-frame click to DOM timecode (ms)", flush=True)
        for count in (30, 300, 1200):
            data = [[], []]
            for i in (0, 1, 1, 0, 0, 1):
                page = browser.new_page(viewport={"width": 1350, "height": 850})
                data[i].extend(exercise(page, urls[i], count))
                page.close()
            for label, times in zip(("baseline", "candidate"), data):
                p95 = sorted(times)[math.ceil(len(times) * .95) - 1]
                print(f"{count:4d} cues {label:9s} n={len(times)} median={statistics.median(times):.2f} p95={p95:.2f}", flush=True)


if __name__ == "__main__":
    main()
