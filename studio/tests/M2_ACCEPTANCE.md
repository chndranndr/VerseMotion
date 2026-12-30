# Independent local bridge and editor acceptance

Run from the repository root using a built native release worker, built editor,
Node 24 and an available Chromium/Chrome Headless Shell executable:

```sh
node studio/tests/m2_bridge_blackbox.mjs \
  --worker /absolute/path/versemotion-worker \
  --bridge studio/bridge/server.mjs \
  --editor-dir studio/editor/dist \
  --chromium /absolute/path/chrome-headless-shell
```

Add `--new-project` to exercise both creation modes with real local file pickers
and staged upload rejection. Optional `--api-only` skips the real browser; do
not count that as a UI pass.
Optional `--screenshot .tmp/m2-editor.png` saves the actual opened editor with
the fixture. Test fixtures are disposable synthetic media; no accounts,
external network destinations, model, API keys or user media are required.

Initial saved-project verified run: Linux x86-64, FFmpeg 7.1.6, Node 24, Chromium Headless Shell
149.0.7790.0. Release worker SHA-256
`6ac6cce2f124851c8781e169f78311a4f4a6a7bd505f01d2ae301a8e0dbdf621`;
editor JS SHA-256
`5a6752db86782903629410eca2eb3e63700721a0b834cd4a9e8ec1d6e20d275f`.
This records the tested binary/build, not an unconditional promise about
subsequent changes.

| Case | Verified result |
| --- | --- |
| Origin, session, Host, paths | Invalid/missing tokens, cross-origin/cross-site, unexpected Host, invalid document, out-of-root paths rejected. Selected audio range request delivers exactly 44 bytes. |
| Native peaks | Finite bounded array, real nonzero click at 0.75 s out of 3 s located within 2.5% of the expected index; timeline displays native waveform. |
| Native PNG and edits | Out-of-order/repeated seek preview image hashes, cue boundary 44/45, 200 ms move changes second cue start to 51; saved JSON reopened. |
| Save protection | Reject invalid schema and external disk edit, no original overwritten. |
| Relink and import | Missing asset reports ID, saves relative replacement; two valid LRC lines survive malformed row with diagnostic, all-malformed rejected, import does not silently save. |
| Actual MP4 | [30,60), 640×360, H.264 30 fps/30 frames, AAC 1.000 s, download bytes match file. Cancel genuinely in flight, preserve prior completed output, invalid range reports failure. |
| Headless browser | Click actual Open, scrub including rapid seeks, inspector edit, undo/redo, save/reopen, export, audio-clock loop. Published edited range frame 20 blank/21 visible. Zero page exceptions or page-initiated external requests. |
| Offline proposal | Fixed local demo preview changes no state; explicit apply sets pulse opacity 20%→12%, actual worker pixels change; Undo restores prior preview pixels. Disk remains at 20%. No external provider. |

All six M2 groups passed, including actual browser journey in 9.393 s.
The final corrected M1 suite also passed 9/9 in 18.261 s (1080p and portrait,
seek/export comparison and synthetic VFR flash-click drift about 0.008 ms).
These are short functional checks, not real-time performance benchmarks.
They do not establish clean-machine packaging, offline OS-level isolation,
Windows/macOS support, long-track responsiveness, a live provider, or a
guarantee against arbitrary future failures.

## Verified New Project extension

The later exact integrated run with `--new-project` passed **seven of seven**
groups including the entire saved-project journey. Native Chromium journey
15.649 s; final negative upload cases 603 ms. Release worker SHA-256
`12fe35a53979ec51eb44c5331563668f392a2cb1f7f39ff25d54001ce01cb1b4`;
built editor JS SHA-256
`ec9502e6f56032bd10cba20cbd5a06012217a9ad23c1d27c30988d2bca0da9c2`.
The earlier M1 9/9 evidence remains tied to the earlier worker hash above.

- Selected actual image + WAV through the local browser file pickers, then
  created and reopened a landscape (1920×1080) project. Exported [0,6):
  six H.264 frames at 30 fps, 0.200 s of AAC audio.
- Selected actual MP4 containing audio, switched to portrait (1080×1920),
  created/reopened and exported the same verified six-frame proof.
- Verified that the selected originals, existing project and copied media
  remained byte-identical where expected; copied assets used project-relative
  paths and both valid LRC cues survived publication. Actual file pickers
  cleared on still→video→still mode switch.
- A real video without an audio stream failed visibly, left the previous
  project open, and published nothing. New-project requests with invalid
  session, disallowed origin, old document capability, missing/short uploads
  or invalid audio were rejected. No partial publication or hidden staging
  folders remained after completion/cancel. Existing project and selected
  media hashes were unchanged.
- The independent browser still exercised cached peaks, exact cue boundaries,
  edit/undo/save/reopen, export, playback, and deterministic local proposal.
  It observed no page exceptions or page-initiated external network requests.

These tests use tiny disposable synthetic media; the proof range intentionally
tests the full-resolution renderer without a long 1080p performance run.
