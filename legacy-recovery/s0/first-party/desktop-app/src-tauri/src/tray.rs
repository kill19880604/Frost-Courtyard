use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::local_http;
use crate::services::ServiceManager;

#[cfg(windows)]
fn to_wide_null(s: &str) -> Vec<u16> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

pub struct TrayHandles {
    pub qq_item: CheckMenuItem<tauri::Wry>,
    pub agy_fuse_item: CheckMenuItem<tauri::Wry>,
    pub codex_fuse_item: CheckMenuItem<tauri::Wry>,
    pub close_to_tray_item: CheckMenuItem<tauri::Wry>,
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    } else if let Some(splash) = app.get_webview_window("splash") {
        let _ = splash.show();
        let _ = splash.set_focus();
    }
}

pub fn open_folder(path: &std::path::Path) {
    let mut cmd = std::process::Command::new("explorer.exe");
    cmd.arg(path);
    let _ = cmd.spawn();
}

pub(crate) fn validate_external_url(url: &str) -> Result<String, &'static str> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.len() > 8192 {
        return Err("外部链接长度无效");
    }
    if trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f) {
        return Err("外部链接包含非法控制字符或空白");
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "外部链接格式无效")?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅允许打开 http 或 https 外部链接");
    }
    if parsed.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return Err("外部链接缺少主机名");
    }
    Ok(parsed.as_str().to_string())
}

pub fn open_external_url(url: &str) -> Result<(), &'static str> {
    let safe_url = validate_external_url(url)?;
    #[cfg(windows)]
    {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        // Direct Win32 ShellExecuteW bypasses cmd.exe entirely: zero shell metacharacter
        // injection (&, |, ^, %) and preserves multi-parameter OAuth URLs intact.
        let verb = to_wide_null("open");
        let target = to_wide_null(&safe_url);
        let rc = unsafe {
            ShellExecuteW(
                null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        };
        if (rc as isize) <= 32 {
            return Err("系统未能打开外部浏览器");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = safe_url;
    }
    Ok(())
}

pub fn setup_tray(app: &AppHandle, services: Arc<ServiceManager>) -> Result<(), tauri::Error> {
    let prefs = services.get_prefs();
    let open_item = MenuItem::with_id(app, "open_main", "打开霜庭酒馆", true, None::<&str>)?;
    let qq_item = CheckMenuItem::with_id(app, "toggle_qq", "QQ 自动回复总开关", true, false, None::<&str>)?;
    let agy_fuse_item = CheckMenuItem::with_id(app, "toggle_agy_fuse", "AGY 额度紧急手动熔断", true, false, None::<&str>)?;
    let codex_fuse_item = CheckMenuItem::with_id(app, "toggle_codex_fuse", "Codex 额度紧急手动熔断", true, false, None::<&str>)?;
    let close_to_tray_item = CheckMenuItem::with_id(
        app,
        "toggle_close_to_tray",
        "关闭按钮最小化到托盘",
        true,
        prefs.close_to_tray,
        None::<&str>,
    )?;
    let unload_item = MenuItem::with_id(app, "unload_vram", "一键释放全部显存", true, None::<&str>)?;
    let logs_item = MenuItem::with_id(app, "open_logs", "打开日志目录", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit_app", "彻底退出霜庭酒馆", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &PredefinedMenuItem::separator(app)?,
            &qq_item,
            &agy_fuse_item,
            &codex_fuse_item,
            &PredefinedMenuItem::separator(app)?,
            &close_to_tray_item,
            &unload_item,
            &logs_item,
            &PredefinedMenuItem::separator(app)?,
            &quit_item,
        ],
    )?;

    let handles = Arc::new(TrayHandles {
        qq_item: qq_item.clone(),
        agy_fuse_item: agy_fuse_item.clone(),
        codex_fuse_item: codex_fuse_item.clone(),
        close_to_tray_item: close_to_tray_item.clone(),
    });

    let services_for_menu = services.clone();
    let handles_for_menu = handles.clone();

    let mut builder = TrayIconBuilder::with_id("frost-courtyard-tray")
        .tooltip("霜庭酒馆 · Frost Courtyard")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .on_menu_event(move |app, event| {
            let id = event.id.as_ref();
            let svc = services_for_menu.clone();
            let hdls = handles_for_menu.clone();
            match id {
                "open_main" => show_main_window(app),
                "open_logs" => open_folder(&svc.logs_dir),
                "toggle_close_to_tray" => {
                    let target = hdls.close_to_tray_item.is_checked().unwrap_or(true);
                    let saved = svc.set_close_to_tray(target);
                    let _ = hdls.close_to_tray_item.set_checked(saved.close_to_tray);
                }
                "unload_vram" => {
                    std::thread::spawn(move || {
                        let p = svc.ports();
                        let origin = p.web_origin();
                        let _ = local_http::post_json_with_token(
                            p.bridge,
                            "/api/models/unload-vram",
                            &origin,
                            svc.bridge_token(),
                            &json!({}),
                            6000,
                        );
                    });
                }
                "toggle_qq" => {
                    let target = hdls.qq_item.is_checked().unwrap_or(false);
                    std::thread::spawn(move || {
                        let p = svc.ports();
                        let origin = p.web_origin();
                        let tok = svc.bridge_token();
                        if let Ok(state) = local_http::get_json_with_token(p.bridge, "/api/tray-status", &origin, tok, 2000) {
                            let account = state.get("preferenceAccount").and_then(|v| v.as_str()).unwrap_or("");
                            let revision = state.get("revision").and_then(|v| v.as_i64()).unwrap_or(0);
                            if !account.is_empty() {
                                if let Ok(updated) = local_http::post_json_with_token(
                                    p.bridge,
                                    "/api/enabled",
                                    &origin,
                                    tok,
                                    &json!({ "account": account, "revision": revision, "enabled": target }),
                                    4000,
                                ) {
                                    let real = updated.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
                                    let _ = hdls.qq_item.set_checked(real);
                                    return;
                                }
                            }
                        }
                        let _ = hdls.qq_item.set_checked(!target);
                    });
                }
                "toggle_agy_fuse" => {
                    let target = hdls.agy_fuse_item.is_checked().unwrap_or(false);
                    std::thread::spawn(move || {
                        let p = svc.ports();
                        let origin = p.web_origin();
                        match local_http::post_json_with_token(
                            p.bridge,
                            "/api/agy/fuse",
                            &origin,
                            svc.bridge_token(),
                            &json!({ "manualFuse": target }),
                            4000,
                        ) {
                            Ok(snap) => {
                                let real = snap.pointer("/config/manualFuse").and_then(|v| v.as_bool()).unwrap_or(target);
                                let _ = hdls.agy_fuse_item.set_checked(real);
                            }
                            Err(_) => {
                                let _ = hdls.agy_fuse_item.set_checked(!target);
                            }
                        }
                    });
                }
                "toggle_codex_fuse" => {
                    let target = hdls.codex_fuse_item.is_checked().unwrap_or(false);
                    std::thread::spawn(move || {
                        let p = svc.ports();
                        let origin = p.web_origin();
                        match local_http::post_json_with_token(
                            p.bridge,
                            "/api/codex/fuse",
                            &origin,
                            svc.bridge_token(),
                            &json!({ "manualFuse": target }),
                            4000,
                        ) {
                            Ok(snap) => {
                                let real = snap.pointer("/config/manualFuse").and_then(|v| v.as_bool()).unwrap_or(target);
                                let _ = hdls.codex_fuse_item.set_checked(real);
                            }
                            Err(_) => {
                                let _ = hdls.codex_fuse_item.set_checked(!target);
                            }
                        }
                    });
                }
                "quit_app" => {
                    let app_clone = app.clone();
                    std::thread::spawn(move || {
                        svc.shutdown();
                        app_clone.exit(0);
                    });
                }
                _ => {}
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;

    // Lightweight tray sync against minimal /api/tray-status with backoff when offline (fixes P11).
    std::thread::spawn(move || {
        let mut backoff_secs = 4u64;
        while !services.is_shutting_down() {
            std::thread::sleep(Duration::from_secs(backoff_secs));
            if services.is_shutting_down() {
                break;
            }
            let p = services.ports();
            let origin = p.web_origin();
            match local_http::get_json_with_token(p.bridge, "/api/tray-status", &origin, services.bridge_token(), 1500) {
                Ok(mini) => {
                    if let Some(enabled) = mini.get("enabled").and_then(|v| v.as_bool()) {
                        let _ = handles.qq_item.set_checked(enabled);
                    }
                    if let Some(agy) = mini.get("agyManualFuse").and_then(|v| v.as_bool()) {
                        let _ = handles.agy_fuse_item.set_checked(agy);
                    }
                    if let Some(codex) = mini.get("codexManualFuse").and_then(|v| v.as_bool()) {
                        let _ = handles.codex_fuse_item.set_checked(codex);
                    }
                    backoff_secs = 15;
                }
                Err(_) => {
                    backoff_secs = (backoff_secs * 2).min(30);
                }
            }
        }
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_external_url_preserves_oauth_ampersands_and_blocks_bad_schemes() {
        let oauth = "https://auth.openai.com/api/accounts/authorize?client_id=abc&ext_agent_host_id=urn%3Auuid%3A1&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A9090%2Fauth%2Fcallback&state=xyz&code_challenge=123";
        let ok = validate_external_url(oauth).expect("valid oauth url");
        assert!(ok.contains("&ext_agent_host_id="));
        assert!(ok.contains("&code_challenge=123"));

        // Ampersands remain strictly URL query characters; no shell is ever used.
        let tricky = "https://example.com/?a=1&echo.INJECTED";
        assert_eq!(validate_external_url(tricky).unwrap(), tricky);

        assert!(validate_external_url("javascript:alert(1)").is_err());
        assert!(validate_external_url("file:///C:/Windows/win.ini").is_err());
        assert!(validate_external_url("https://example.com/a\r\nb").is_err());
        assert!(validate_external_url("https://example.com/a & calc").is_err());
        assert!(validate_external_url("").is_err());
    }
}
