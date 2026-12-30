# Local Studio preview package (M3 preparation)

This is a **local browser preview**, not Tauri, an installer, a self-contained
app, a released application, or a completed redistribution review. It lets a
developer move the built editor, Node loopback bridge and native worker from a
source checkout into a fresh directory on a compatible local Linux or Windows x64 host. Stage a new platform-specific package on that OS; Linux ELF and Windows PE workers are not interchangeable. It
does not bundle Node, a browser, FFmpeg, FFprobe, system libraries, fonts,
projects or media. Never pass an untrusted worker executable to the packager.

## Build and stage

First verify the M1 worker and M2 editor on the same revision. Build using the
existing pinned toolchain and caches, from the repository root:

```sh
cargo +1.91.1 build --offline --locked --release --manifest-path studio/worker/Cargo.toml
npm --prefix studio/editor run build
mkdir -p .tmp
node studio/packaging/prepare.mjs \
  --worker studio/worker/target/release/versemotion-worker \
  --out .tmp/studio-preview-01
```

If `CARGO_TARGET_DIR` is configured, use the resulting release worker from
that directory instead. The package's exact contents and SHA-256 digests,
selected tool versions, linked native libraries, FFmpeg configure flags,
available font family, and crate/npm lockfile inventory are written to
`manifest.json`. The revision identifies the staging checkout; it does not
attest that a supplied binary was built from that revision. Confirm the binary
and editor's build provenance before staging. Populate `CARGO_HOME` if using a
non-default crate cache to collect available license texts. React runtime
licenses are required. Source dependency caches, generated sourcemaps, user
media, credentials and any unexpected editor build files are excluded.

The target must be a fresh immediate child of the ignored repository `.tmp/`
directory; existing files, directories and symlinks are refused. No old results
are cleaned up. If staging fails after creating the directory, it has no
complete manifest and cannot launch; inspect and choose a new target.

## Run from the package

```sh
node /path/to/studio-preview-01/launch.mjs --check
node /path/to/studio-preview-01/launch.mjs \
  --project "/path/to/your project/first.versemotion.json" \
  --output-dir "/path/to/existing exports"
```

The launcher verifies hashes (integrity, not package authenticity), checks
worker architecture, Linux shared libraries and FFmpeg H.264/AAC encoders, then runs
only the packaged bridge on loopback; the bridge prints a URL containing a
private session fragment. Open it in a local browser. Keep that URL private and
stop the process using Ctrl+C. Existing outputs are protected by the bridge and
worker's publication rules. Project and export paths remain outside the
application bundle. `--font /path/to/font.ttf` explicitly pins the font; it is
not copied into the package. The same worker produces both preview and export.

No npm, Cargo, build tools, network or AI service is needed when launching an
already-built package on this host. The host must provide Node 24 or newer, FFmpeg with
libx264 and AAC, FFprobe, platform fonts (Linux Fontconfig or Windows Segoe UI/Arial), required worker shared
libraries, and a compatible browser. Moving to another host is not guaranteed
by these checks: validate its codec build, linker ABI, exact fonts and actual
preview/export behavior separately.

### Optional provider opt-in

Ordinary staging, integrity checks, editing and export do not require an external provider. When a
creator explicitly chooses external AI tools, supply their compatible model
IDs and a server-held `OPENAI_API_KEY` through a protected process environment.
Append `--enable-openai true --image-model GPT_IMAGE_MODEL_ID` for prompt-only
artwork, or `--enable-openai true --model TEXT_MODEL_ID` for scalar proposals,
to the package launch command. To enable both, supply both model options but
the enable flag only once. This is **not** the direct bridge's bare
`--enable-openai` switch. Never put a key on the command line. The optional
adapter modules are staged for offline/default-safe startup; no paid request
is made until an exact in-editor review and explicit approval. See
[AI integration](../../docs/AI_INTEGRATION.md). Routine verification uses
synthetic mock responses only; no live account, provider request or charge.

## Windows x64 source build (PowerShell)

Use a local, user-owned NTFS project/output directory (hard-link publication is
required), Rust 1.91.1 MSVC plus Visual Studio C++ build tools, Node 24+,
local Segoe UI or Arial, FFmpeg/FFprobe with H.264/AAC on PATH. For the native
window also install WebView2. No installer, codec, fonts, Node or WebView runtime
are supplied. Do not use this preview on a shared writable directory: Windows
files inherit host ACLs, not Unix 0700 permissions.

```powershell
cargo +1.91.1 build --release --locked --manifest-path studio/worker/Cargo.toml
npm --prefix studio/editor ci
npm --prefix studio/editor run build
New-Item -ItemType Directory -Force .tmp | Out-Null
node studio/packaging/prepare.mjs --worker studio/worker/target/release/versemotion-worker.exe --out '.tmp/Studio preview'
node '.tmp/Studio preview/launch.mjs' --check
node '.tmp/Studio preview/launch.mjs' --project 'C:\My project\first.versemotion.json' --output-dir 'C:\My exports'
```

Use the actual release worker path if `CARGO_TARGET_DIR` is set. A successful
`--check` verifies the PE x64 header, manifests and host tools; it is not a
DLL loader or native-window test. Run the [desktop transport smoke](../desktop/README.md)
with a synthetic fixture for real worker execution. File contents are flushed
before same-directory rename; Node cannot fsync directories on Windows, so
power-loss durability is not claimed. No release or codec redistribution is approved.

## Native desktop feasibility on the current VM (2026-12-30)

Debian 13.7 x86_64 contains WebKitGTK 4.1 and GTK 3 **runtime** shared
libraries, but compiler prerequisites are not installed (`pkg-config
--modversion` for `webkit2gtk-4.1`, `javascriptcoregtk-4.1`, `gtk+-3.0`,
`glib-2.0`, `librsvg-2.0`, `libsoup-3.0` and
`ayatana-appindicator3-0.1` failed). A native window display was also absent.
This earlier dependency probe did not build an installer; the later [source shell receipt](../../ROADMAP.md) supersedes the build feasibility estimate. A dedicated
disposable GUI-enabled build host with reviewed development packages and Tauri
lockfile is the next native packaging step. Test file picker, playback, focus,
native preview, offline install/update and rollback there; native integration
must preserve the same worker and project contract.

FFmpeg/FFprobe are version 7.1.6 on this VM, with `--enable-gpl` and
`--enable-libx264`; the host executable is deliberately **not** redistributed.
Skia 0.90.0 is pinned but the cached prebuilt static library is not a complete
third-party notice inventory. The package records these blockers explicitly in
`THIRD_PARTY_NOTICES.md`, alongside the project license, detected crate metadata,
available crate notices, and npm runtime licenses. Collect the exact native
Skia components' notices, review the package's licenses and update path before
distribution. No license compliance claim is made for third-party binaries.

## Verification

```sh
node --test studio/packaging/packaging.test.mjs
```

These tests use a temporary synthetic package and a small existing host executable, plus a synthetic PE header to reject wrong architectures, DLLs and malformed images.
They verify no-clobber staging, symlink and traversal refusal, allowlisted
payloads, notices, actual dependency probes, integrity check and tamper
rejection. They are not a real editor launch. For the full local proof, stage
the real build then launch it with a synthetic project from a directory with
spaces/non-ASCII text; open a preview and export [30,60) from the packaged UI
or its bridge, verifying the worker's streams and duration.
