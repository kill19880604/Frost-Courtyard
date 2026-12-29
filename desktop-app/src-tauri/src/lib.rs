mod job;
mod managed_install;
mod mandatory_integrity;
mod local_http;
mod services;
mod tray;

use std::fs;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::services::{
    BootStatus, BootTelemetry, DesktopPrefs, EnsureServiceResult, RuntimeSnapshot, ServiceManager,
};

struct AppState {
    services: Arc<ServiceManager>,
}

#[cfg(windows)]
mod single_instance {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null_mut;

    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS, HANDLE};
    use windows_sys::Win32::System::Threading::CreateMutexW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOW,
    };

    pub struct SingleInstanceGuard(HANDLE);

    impl Drop for SingleInstanceGuard {
        fn drop(&mut self) {
            unsafe {
                if !self.0.is_null() {
                    CloseHandle(self.0);
                }
            }
        }
    }

    fn to_wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    pub fn acquire(managed_scope:Option<&str>) -> Option<SingleInstanceGuard> {
        // Scope mutex by TAVERN_DATA_DIR so isolated test harnesses do not collide with user instance.
        let suffix = managed_scope.map(str::to_owned).or_else(||std::env::var("TAVERN_DATA_DIR").ok())
            .filter(|s| !s.is_empty())
            .map(|s| {
                let mut h: u64 = 0xcbf29ce484222325;
                for b in s.as_bytes() {
                    h ^= *b as u64;
                    h = h.wrapping_mul(0x100000001b3);
                }
                format!("-iso-{h:016x}")
            })
            .unwrap_or_default();
        let name = to_wide(&format!("Local\\FrostCourtyardDesktopAppV6{suffix}"));
        unsafe {
            let handle = CreateMutexW(null_mut(), 0, name.as_ptr());
            if handle.is_null() {
                return Some(SingleInstanceGuard(null_mut()));
            }
            if GetLastError() == ERROR_ALREADY_EXISTS {
                CloseHandle(handle);
                for title in ["霜庭酒馆 · Frost Courtyard", "霜庭酒馆 · 启动中"] {
                    let wide = to_wide(title);
                    let hwnd = FindWindowW(null_mut(), wide.as_ptr());
                    if !hwnd.is_null() {
                        ShowWindow(hwnd, SW_SHOW);
                        ShowWindow(hwnd, SW_RESTORE);
                        SetForegroundWindow(hwnd);
                        break;
                    }
                }
                return None;
            }
            Some(SingleInstanceGuard(handle))
        }
    }
}

#[cfg(not(windows))]
mod single_instance {
    pub struct SingleInstanceGuard;
    pub fn acquire(_managed_scope:Option<&str>) -> Option<SingleInstanceGuard> {
        Some(SingleInstanceGuard)
    }
}

pub(crate) fn is_local_url_for_port(url: &tauri::Url, web_port: u16) -> bool {
    match url.scheme() {
        "tauri" => matches!(url.host_str(), Some("localhost")),
        "about" => url.as_str() == "about:blank",
        "blob" => {
            let rest = url.as_str().strip_prefix("blob:").unwrap_or("");
            rest.starts_with(&format!("http://127.0.0.1:{web_port}/"))
                || rest.starts_with(&format!("http://localhost:{web_port}/"))
                || rest.starts_with("tauri://localhost/")
                || rest.starts_with("http://tauri.localhost/")
        }
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") => true,
            Some("127.0.0.1" | "localhost") => url.port_or_known_default() == Some(web_port),
            _ => false,
        },
        _ => false,
    }
}

#[cfg(test)]
pub(crate) fn is_local_url(url: &tauri::Url) -> bool {
    is_local_url_for_port(url, 8000)
}

fn verify_main_caller(window: &tauri::WebviewWindow, services: &ServiceManager) -> Result<(), String> {
    if window.label() != "main" {
        return Err("未授权的窗口上下文。".into());
    }
    let current = window.url().map_err(|e| format!("无法校验窗口来源：{e}"))?;
    if !is_local_url_for_port(&current, services.ports().web) {
        return Err("拒绝来自非霜庭本机页面的宿主指令。".into());
    }
    Ok(())
}

fn navigate_main_window_to(app: &AppHandle, services: &ServiceManager, url_str: &str) -> Result<(), String> {
    let parsed = url_str
        .parse::<tauri::Url>()
        .map_err(|e| format!("无效目标地址：{e}"))?;
    if !is_local_url_for_port(&parsed, services.ports().web) {
        return Err("拒绝在宿主窗口内打开外部站点或非主站端口。".into());
    }
    if let Some(win) = app.get_webview_window("main") {
        let win_clone = win.clone();
        let target = parsed.clone();
        app.run_on_main_thread(move || {
            let _ = win_clone.navigate(target);
            let _ = win_clone.unminimize();
            let _ = win_clone.show();
            let _ = win_clone.set_focus();
        })
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn get_boot_status(state: State<'_, AppState>) -> BootStatus {
    state.services.boot.lock().map(|b| b.clone()).unwrap_or_default()
}

#[tauri::command]
fn get_boot_telemetry(state: State<'_, AppState>) -> BootTelemetry {
    state.services.telemetry.lock().map(|t| t.clone()).unwrap_or_default()
}

#[tauri::command]
fn get_runtime_endpoints(window: tauri::WebviewWindow, state: State<'_, AppState>) -> Result<RuntimeSnapshot, String> {
    verify_main_caller(&window, &state.services)?;
    Ok(state.services.runtime_snapshot())
}

#[tauri::command]
fn get_desktop_prefs(state: State<'_, AppState>) -> DesktopPrefs {
    state.services.get_prefs()
}

#[tauri::command]
fn set_close_to_tray(
    window: tauri::WebviewWindow,
    close_to_tray: bool,
    state: State<'_, AppState>,
) -> Result<DesktopPrefs, String> {
    verify_main_caller(&window, &state.services)?;
    Ok(state.services.set_close_to_tray(close_to_tray))
}

#[tauri::command]
async fn ensure_service(
    window: tauri::WebviewWindow,
    service_id: String,
    wait_ready: Option<bool>,
    state: State<'_, AppState>,
) -> Result<EnsureServiceResult, String> {
    verify_main_caller(&window, &state.services)?;
    let svc = state.services.clone();
    let wait = wait_ready.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || svc.ensure_service(&service_id, wait))
        .await
        .map_err(|e| format!("唤醒线程异常：{e}"))?
}

#[tauri::command]
fn window_ready_handshake(app: AppHandle, state: State<'_, AppState>) {
    state.services.mark_interactive_ready();
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
    }
}

#[tauri::command]
fn retry_boot(state: State<'_, AppState>) {
    let services = state.services.clone();
    services.reset_navigation_flag();
    std::thread::spawn(move || {
        let _ = services.boot_all();
    });
}

#[tauri::command]
fn continue_chat_only(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let url = state.services.main_url();
    navigate_main_window_to(&app, &state.services, &url)
}

#[tauri::command]
fn open_logs_dir(window: tauri::WebviewWindow, state: State<'_, AppState>) -> Result<(), String> {
    verify_main_caller(&window, &state.services)?;
    tray::open_folder(&state.services.logs_dir);
    Ok(())
}

#[tauri::command]
fn open_external(window: tauri::WebviewWindow, url: String, state: State<'_, AppState>) -> Result<(), String> {
    verify_main_caller(&window, &state.services)?;
    tray::open_external_url(&url).map_err(|e| e.to_string())
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_toggle_maximize(window: tauri::WebviewWindow) -> Result<bool, String> {
    let currently = window.is_maximized().unwrap_or(false);
    if currently {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn window_is_maximized(window: tauri::WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn window_close_to_tray(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if state.services.get_prefs().close_to_tray {
        state.services.record_tray_hide();
        window.hide().map_err(|e| e.to_string())
    } else {
        let svc = state.services.clone();
        std::thread::spawn(move || {
            svc.shutdown();
            app.exit(0);
        });
        Ok(())
    }
}

#[tauri::command]
fn window_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let binding=match std::env::current_exe().ok().and_then(|p|p.parent().map(|d|d.to_path_buf())).map(|p|managed_install::load(&p)).transpose(){
        Ok(m)=>m.flatten(),Err(err)=>{eprintln!("Frost Courtyard startup error: {err}");return;}
    };
    // Production preserves the old single-instance mutex even if the parent shell exports isolation variables. Concurrent writers never share one real storage root.
    let mutex_scope=binding.as_ref().map(|m|if m.profile=="synthetic"{m.storage_root.to_string_lossy().to_string()}else{String::new()});
    let Some(_instance_guard)=single_instance::acquire(mutex_scope.as_deref()) else{return;};
    let services = match ServiceManager::new() {
        Ok(s) => Arc::new(s),
        Err(err) => {
            eprintln!("Frost Courtyard startup error: {err}");
            return;
        }
    };

    let wv2_dir = services.webview_data_dir();
    if services.managed_profile().is_none(){let _=fs::create_dir_all(&wv2_dir);}else if !wv2_dir.is_dir(){eprintln!("Frost Courtyard: 安装器预置的浏览器状态目录缺失。");return;}
    if let Some(profile)=services.managed_profile(){
        // WebView loader options, injected DLL/browser paths and remote debugging flags must not come from an inherited environment.
        for key in ["WEBVIEW2_BROWSER_EXECUTABLE_FOLDER","WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS","WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER","WEBVIEW2_WAIT_FOR_SCRIPT_DEBUGGER","WEBVIEW2_RELEASE_CHANNEL_PREFERENCE"]{std::env::remove_var(key);}
        // A QA port is a number only. Normal production never grants CDP from environment.
        if profile=="synthetic"{if let Ok(port)=std::env::var("FROST_QA_CDP_PORT").unwrap_or_default().parse::<u16>(){if port>=1024{std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",format!("--remote-debugging-address=127.0.0.1 --remote-debugging-port={port}"));}}}
    }
    if services.managed_profile().is_some() || std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &wv2_dir);
    }

    // Kick off backend service bootstrap IMMEDIATELY at T≈2ms in parallel with WebView2 creation!
    let early_boot_services = services.clone();
    std::thread::spawn(move || {
        let _ = early_boot_services.boot_all();
    });

    let services_for_setup = services.clone();
    let logs_dir = services.logs_dir.clone();

    let result = tauri::Builder::default()
        .manage(AppState {
            services: services.clone(),
        })
        .invoke_handler(tauri::generate_handler![
            get_boot_status,
            get_boot_telemetry,
            get_runtime_endpoints,
            get_desktop_prefs,
            set_close_to_tray,
            ensure_service,
            window_ready_handshake,
            retry_boot,
            continue_chat_only,
            open_logs_dir,
            open_external,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close_to_tray,
            window_start_dragging,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            tray::setup_tray(&handle, services_for_setup.clone())?;

            let initial_url = if services_for_setup.try_claim_initial_navigation() {
                services_for_setup
                    .main_url()
                    .parse::<tauri::Url>()
                    .map(WebviewUrl::External)
                    .unwrap_or_else(|_| WebviewUrl::App("index.html".into()))
            } else {
                WebviewUrl::App("index.html".into())
            };

            let services_for_nav = services_for_setup.clone();
            let main_win = WebviewWindowBuilder::new(app, "main", initial_url)
                .title("霜庭酒馆 · Frost Courtyard")
                .inner_size(1360.0, 860.0)
                .min_inner_size(1024.0, 680.0)
                .decorations(false)
                .center()
                .visible(true)
                .on_navigation(move |url| {
                    if is_local_url_for_port(url, services_for_nav.ports().web) {
                        true
                    } else {
                        let _ = tray::open_external_url(url.as_str());
                        false
                    }
                })
                .build()?;

            services_for_setup.mark_window_presented();
            let handle_nav = handle.clone();
            let svc_ready = services_for_setup.clone();
            services_for_setup.set_on_st_ready(move |url| {
                let _ = navigate_main_window_to(&handle_nav, &svc_ready, &url);
            });

            let win_close = main_win.clone();
            let svc_close = services_for_setup.clone();
            let app_close = handle.clone();
            main_win.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    if svc_close.get_prefs().close_to_tray {
                        svc_close.record_tray_hide();
                        let _ = win_close.hide();
                    } else {
                        let svc_q = svc_close.clone();
                        let app_q = app_close.clone();
                        std::thread::spawn(move || {
                            svc_q.shutdown();
                            app_q.exit(0);
                        });
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!());

    if let Err(err) = result {
        let _ = fs::write(
            logs_dir.join("desktop-error.log"),
            format!("Frost Courtyard desktop error: {err}\n"),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_url_guard_allows_loopback_and_blocks_external() {
        assert!(is_local_url(&"http://127.0.0.1:8000/?cw-main=1".parse().unwrap()));
        assert!(is_local_url(&"http://localhost:8000/".parse().unwrap()));
        assert!(is_local_url(&"tauri://localhost/index.html".parse().unwrap()));
        assert!(is_local_url(&"http://tauri.localhost/index.html".parse().unwrap()));
        assert!(is_local_url_for_port(&"http://127.0.0.1:18080/".parse().unwrap(), 18080));
        assert!(!is_local_url_for_port(&"http://127.0.0.1:9090/".parse().unwrap(), 8000));
        assert!(!is_local_url(&"data:text/html,<h1>x</h1>".parse().unwrap()));
        assert!(!is_local_url(&"https://chatgpt.com/codex/settings/usage".parse().unwrap()));
        assert!(!is_local_url(&"https://evil.example/".parse().unwrap()));
    }
}
