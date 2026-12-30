# Native window (local source preview)

A Tauri 2 / Wry shell (WebKitGTK or WebView2) for the existing Studio editor. It starts with an explicitly selected local document. It does not ship a prebuilt executable, an installer, a native file picker, an embedded Node/FFmpeg runtime or any cloud service. **Do not redistribute the staged bundle** until its third-party notices and target-platform checks are complete.

## Build and run

1. Stage the trusted **Linux** worker, editor and bridge using [the portable preview instructions](../packaging/README.md). Keep that original bundle unmodified; keep project media and export directories outside it. The same host Node, FFmpeg/FFprobe and font checks still apply.
2. On a Linux desktop with [Tauri's Linux host prerequisites](https://v2.tauri.app/start/prerequisites/) (compiler, pkg-config, GTK 3 and WebKitGTK 4.1 development packages), build the pinned shell. This is optional for the ordinary browser editor. Do not install system packages automatically.
3. Launch on a graphical session from the repository root; the worker and web editor come from **the verified local bundle you select**, not from a remote URL:

```sh
cargo +1.91.1 build --locked --manifest-path studio/desktop/Cargo.toml
shell="${CARGO_TARGET_DIR:-$PWD/studio/desktop/target}/debug/versemotion-desktop"
"$shell" --version
node studio/desktop/launch.mjs \
  --bundle "$PWD/.tmp/my-staged-studio" --shell "$shell" \
  --project "/absolute/path/My Project/First cut.versemotion.json" \
  --output-dir "/absolute/path/My Exports"
```

With dependencies previously fetched, append `--offline` to the Cargo build. A Wayland or X11 display is required to present the actual window. The shell lockfile deliberately targets the same Rust 1.91 toolchain as the worker. `bundle.active=false`: running Cargo does **not** make or sign an installer.

## Windows x64 developer launch

Stage the matching [Windows package](../packaging/README.md#windows-x64-source-build-powershell)
locally. With Visual Studio C++ tools, WebView2 and a Windows interactive session:

```powershell
cargo +1.91.1 build --locked --manifest-path studio/desktop/Cargo.toml
$shell = (Resolve-Path studio/desktop/target/debug/versemotion-desktop.exe).Path
& $shell --version
node studio/desktop/launch.mjs --bundle '.tmp/Studio preview' --shell $shell --project 'C:\My project\first.versemotion.json' --output-dir 'C:\My exports'
```

Use the actual shell from `CARGO_TARGET_DIR` if configured. The source-local
supervisor passes the session through stdin, not in process arguments. Worker
process trees use a Windows Job Object; an environment that does not permit
attaching a kill-on-close job fails before media work starts. A successful
transport check or binary version probe does not verify WebView2 input, layout,
playback, an offline install, or a signed update.

## Optional provider opt-in

The local supervisor remains offline by default. If choosing an external
provider, set the creator's server credential through a protected process
environment and append the same key/value options as the staged launcher,
for example `--enable-openai true --image-model GPT_IMAGE_MODEL_ID` or
`--enable-openai true --model TEXT_MODEL_ID`; one enable flag suffices for
both explicit model IDs. Never pass the key as an argument or WebView value.
Only in-editor review and confirmation authorize a provider request. See
[the consent and local artwork flow](../../docs/AI_INTEGRATION.md). No live
provider, billing or native WebView artwork experience is certified.

## Session and lifecycle

The supervisor verifies the staged file manifest and worker dependencies, then imports that exact loopback bridge into the owning Node process. It always binds an ephemeral port on explicit IPv4 loopback. Only the trusted **local** native shell should be passed as `--shell`; the digest inventory is not a signing or provenance service. A private pipe, not a command-line argument, log or network query, passes the bridge's initial capability. The bridge still performs the existing token, Origin, host, resource and project-path checks.

Only the exact startup origin's root document is allowed in the webview. New windows are denied. The native shell has no frontend command handler, global Tauri object, remote permission declarations or filesystem plugins. The private window consumes the URL fragment as before. Closing the shell shuts down this session and cancels owned worker jobs through the bridge cleanup; loss of the supervisor's stdin pipe tells the shell to exit. There is no independent always-on daemon.

## Verification

```sh
cargo +1.91.1 test --locked --manifest-path studio/desktop/Cargo.toml
node --test studio/desktop/launch.test.mjs studio/packaging/packaging.test.mjs
```

The Rust tests reject malformed URLs and stale/non-loopback launch formats; Node tests cover argument boundaries, secret transport and shutdown on normal, nonzero and failed child startup. These are **not** proof of a rendered webview. On a real Linux graphical session, open a synthetic project, seek to a known cue, export a short range, close the native window and verify the bridge exits. A browser screenshot is not a native-window screenshot. To work without a native display, use the [portable local browser launcher](../packaging/README.md).

For an executable transport check without a display, generate the synthetic 1920×1080 **First cut** fixture from the [setup guide](../../docs/index.md#studio-local-build-and-launch). Its title and frame 45 are intentional. Run:

```sh
node studio/desktop/smoke-transport.mjs "$PWD/.tmp/my-staged-studio" \
  "$demo/first-cut.versemotion.json" "$demo/exports"
```

This uses a disposable pipe client instead of a webview: it verifies a real authenticated project open, native worker PNG at frame 45 and bridge shutdown, not layout or input in WebKit.
