fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(
            tauri_build::AppManifest::new().commands(&["set_push_to_talk", "set_microphone_shortcut_v2"]),
        ),
    )
    .expect("failed to run tauri-build");
}
