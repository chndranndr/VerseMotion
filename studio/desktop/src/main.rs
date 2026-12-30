use std::io::{self, Read};
use tauri::{webview::NewWindowResponse, WebviewUrl, WebviewWindowBuilder};
use versemotion_desktop::read_session;

fn launch() -> Result<(), Box<dyn std::error::Error>> {
    let args = std::env::args_os().skip(1).collect::<Vec<_>>();
    if args == ["--version"] {
        println!(
            "VerseMotion Studio native shell {}",
            env!("CARGO_PKG_VERSION")
        );
        return Ok(());
    }
    if args != ["--session-stdin"] {
        return Err("start with the local studio/desktop/launch.mjs supervisor".into());
    }
    let (secret, origin) = read_session(io::stdin().lock())?;
    let url = tauri::Url::parse(&secret)?;
    tauri::Builder::default()
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "studio", WebviewUrl::External(url))
                .title("VerseMotion Studio")
                .inner_size(1280.0, 800.0)
                .min_inner_size(390.0, 540.0)
                .incognito(true)
                .on_navigation(move |url| {
                    url.origin().ascii_serialization() == origin
                        && url.path() == "/"
                        && url.query().is_none()
                })
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            // Supervisor holds the pipe open while it owns the bridge. Also exit if killed unexpectedly.
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                let _ = io::stdin().lock().read(&mut [0u8; 1]);
                app_handle.exit(0);
            });
            Ok(())
        })
        .run(tauri::generate_context!())?;
    Ok(())
}

fn main() {
    if let Err(_err) = launch() {
        // Never include a URL, token, or a user's path in the console.
        eprintln!("VerseMotion Studio could not open its local desktop window. Check the handoff, display and host prerequisites.");
        std::process::exit(1);
    }
}
