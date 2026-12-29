fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "get_boot_status",
        "get_boot_telemetry",
        "get_runtime_endpoints",
        "get_desktop_prefs",
        "set_close_to_tray",
        "ensure_service",
        "window_ready_handshake",
        "retry_boot",
        "continue_chat_only",
        "open_logs_dir",
        "open_external",
        "window_minimize",
        "window_toggle_maximize",
        "window_is_maximized",
        "window_close_to_tray",
        "window_start_dragging",
    ]);
    println!("cargo:rerun-if-changed=app.manifest");
    let windows = tauri_build::WindowsAttributes::new().app_manifest(include_str!("app.manifest"));
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest).windows_attributes(windows))
        .expect("failed to run tauri-build");
}
