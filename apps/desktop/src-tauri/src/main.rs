#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod push_to_talk;
mod game_detection;
mod game_presence;

use tauri::webview::NewWindowResponse;
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

const PRODUCTION_ORIGIN: &str = "https://dosvyazi.ai-b2b-saas-67-ipo-elon-musk.duckdns.org";
const DEVELOPMENT_ORIGIN: &str = "http://127.0.0.1:5173";

fn permits_navigation(url: &Url, application_url: &Url) -> bool {
    url.scheme() == application_url.scheme()
        && url.origin() == application_url.origin()
        && url.username().is_empty()
        && url.password().is_none()
}

/// Compatibility command for older web clients.
/// Invalid codes are refused and key changes are rate-limited (see `push_to_talk`).
#[tauri::command]
fn set_push_to_talk(state: tauri::State<push_to_talk::Shared>, binding: Option<push_to_talk::BindingInput>) -> bool {
    state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .set(binding.as_ref(), std::time::Instant::now())
}

#[tauri::command]
fn set_microphone_shortcut_v2(
    state: tauri::State<push_to_talk::Shared>,
    binding: Option<push_to_talk::BindingInput>,
    action: push_to_talk::Action,
    revision: u32,
) -> bool {
    state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .configure(binding.as_ref(), action, Some(revision), std::time::Instant::now())
}

fn main() {
    let origin = if cfg!(debug_assertions) {
        DEVELOPMENT_ORIGIN
    } else {
        PRODUCTION_ORIGIN
    };
    let start = Url::parse(&format!("{origin}/communities")).expect("valid application URL");

    let push_to_talk = push_to_talk::Shared::default();
    tauri::Builder::default()
        .manage(push_to_talk.clone())
        .invoke_handler(tauri::generate_handler![
            set_push_to_talk, set_microphone_shortcut_v2,
            game_detection::game_detection_available, game_detection::windows_game_processes,
            game_presence::windows_game_presence_v1,
        ])
        .setup(move |app| {
            push_to_talk::spawn(app.handle().clone(), push_to_talk.clone());
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start.clone()))
                .title("Dosvyazi Desktop Preview")
                .inner_size(1200.0, 800.0)
                .on_navigation(move |url| permits_navigation(url, &start))
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run Dosvyazi Desktop Preview");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_production_paths_and_explicit_default_port() {
        let base = Url::parse(PRODUCTION_ORIGIN).unwrap();
        let host = base.host_str().unwrap();
        for url in [
            format!("{PRODUCTION_ORIGIN}/communities"),
            format!("https://{host}:443/sign-in?next=%2Fcommunities"),
        ] {
            assert!(permits_navigation(&Url::parse(&url).unwrap(), &base), "{url}");
        }
    }

    #[test]
    fn rejects_other_origins_credentials_and_non_http_pages() {
        let base = Url::parse(PRODUCTION_ORIGIN).unwrap();
        let host = base.host_str().unwrap();
        for url in [
            format!("http://{host}/"),
            format!("https://{host}:8443/"),
            format!("https://{host}.example.invalid/"),
            format!("https://{host}@example.invalid/"),
            format!("https://guest@{host}/"),
            format!("blob:{PRODUCTION_ORIGIN}/test"),
            DEVELOPMENT_ORIGIN.to_owned(),
            "data:text/html,test".to_owned(),
            "file:///C:/test.html".to_owned(),
        ] {
            assert!(!permits_navigation(&Url::parse(&url).unwrap(), &base), "{url}");
        }
    }

    #[test]
    fn development_origin_is_exact() {
        let base = Url::parse(DEVELOPMENT_ORIGIN).unwrap();
        assert!(permits_navigation(
            &base.join("/communities").unwrap(),
            &base
        ));
        assert!(!permits_navigation(
            &Url::parse("http://localhost:5173/").unwrap(),
            &base
        ));
    }
}
