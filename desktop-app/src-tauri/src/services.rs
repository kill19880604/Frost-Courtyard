use std::collections::hash_map::RandomState;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::job::ProcessJob;
use crate::local_http;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
#[link(name = "bcrypt")]
extern "system" {
    fn BCryptGenRandom(
        h_algorithm: *mut std::ffi::c_void,
        pb_buffer: *mut u8,
        cb_buffer: u32,
        dw_flags: u32,
    ) -> i32;
}

fn generate_random_token() -> String {
    let mut bytes = [0u8; 32];
    let mut filled = false;
    #[cfg(windows)]
    {
        const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
        let status = unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                bytes.as_mut_ptr(),
                bytes.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        };
        if status == 0 {
            filled = true;
        }
    }
    if !filled {
        for (i, chunk) in bytes.chunks_exact_mut(8).enumerate() {
            let state = RandomState::new();
            let mut hasher = state.build_hasher();
            hasher.write_u64(i as u64);
            hasher.write_u32(std::process::id());
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            hasher.write_u128(nanos);
            chunk.copy_from_slice(&hasher.finish().to_le_bytes());
        }
    }
    let mut out = String::with_capacity(64);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

// A shared backend credential must be OS-cryptographic or startup fails. It
// is deliberately distinct from the web-window proof and legacy bridge token.
fn native_backend_secret()->Result<String,String>{
    #[cfg(windows)]{
        let mut bytes=[0u8;32];
        if unsafe{BCryptGenRandom(std::ptr::null_mut(),bytes.as_mut_ptr(),32,0x00000002)}==0{
            return Ok(bytes.iter().map(|b|format!("{b:02x}")).collect());
        }
    }
    Err("无法生成本次启动的后台授权，已停止。".into())
}

pub(crate) fn is_safe_launcher_exe(exe_path: &Path) -> bool {
    let ext_ok = exe_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.eq_ignore_ascii_case("exe"))
        .unwrap_or(false);
    if !ext_ok {
        return false;
    }
    let lower_name = exe_path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    const BLOCKED_SHELLS: &[&str] = &[
        "cmd.exe",
        "powershell.exe",
        "pwsh.exe",
        "wscript.exe",
        "cscript.exe",
        "mshta.exe",
        "rundll32.exe",
        "regsvr32.exe",
        "msiexec.exe",
        "bitsadmin.exe",
        "certutil.exe",
    ];
    if BLOCKED_SHELLS.contains(&lower_name.as_str()) {
        return false;
    }
    let lower_full = exe_path.to_string_lossy().to_ascii_lowercase().replace('/', "\\");
    if lower_full.contains("\\windows\\temp\\")
        || lower_full.contains("\\appdata\\local\\temp\\")
        || lower_full.contains("\\tmp\\")
    {
        return false;
    }
    true
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Ports {
    pub web: u16,
    pub worker: u16,
    pub gateway: u16,
    pub comfy: u16,
    pub bridge: u16,
    pub voice: u16,
    pub onebot: u16,
}

impl Default for Ports {
    fn default() -> Self {
        Self {
            web: 8000,
            worker: 8001,
            gateway: 9090,
            comfy: 8188,
            bridge: 9190,
            voice: 9880,
            onebot: 9192,
        }
    }
}

impl Ports {
    pub fn web_origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.web)
    }

    pub fn port_for(&self, service_id: &str) -> Option<u16> {
        match service_id {
            "sillytavern" => Some(self.web),
            "worker" => Some(self.worker),
            "gateway" => Some(self.gateway),
            "comfyui" => Some(self.comfy),
            "qq" => Some(self.bridge),
            "voice" => Some(self.voice),
            "onebot" => Some(self.onebot),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeSnapshot {
    pub revision: u64,
    pub run_id: String,
    pub web: u16,
    pub worker: u16,
    pub gateway: u16,
    pub comfy: u16,
    pub bridge: u16,
    pub voice: u16,
    pub onebot: u16,
    pub bridge_token: String,
    pub voice_token: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrefs {
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
}

fn default_true() -> bool {
    true
}

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            close_to_tray: true,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceBootItem {
    pub id: String,
    pub label: String,
    /// dormant | discovering | starting | ready | degraded | failed | draining | stopped
    pub state: String,
    /// none | owned | external
    pub ownership: String,
    pub port: u16,
    pub detail: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootTelemetry {
    pub run_id: String,
    pub generation: u64,
    pub window_presented_ms: Option<u64>,
    pub ports_ready_ms: Option<u64>,
    pub gateway_ready_ms: Option<u64>,
    pub bridge_ready_ms: Option<u64>,
    pub web_ready_ms: Option<u64>,
    pub navigated_ms: Option<u64>,
    pub interactive_ms: Option<u64>,
    pub exit_reaped_ms: Option<u64>,
    pub tray_hide_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_summary: Option<Value>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootStatus {
    pub phase: String,
    pub generation: u64,
    pub progress: u8,
    pub message: String,
    pub ready: bool,
    pub st_ready: bool,
    pub bridge_ready: bool,
    pub can_continue_chat_only: bool,
    pub error: String,
    pub services: Vec<ServiceBootItem>,
}

impl Default for BootStatus {
    fn default() -> Self {
        Self {
            phase: "discovering".into(),
            generation: 0,
            progress: 8,
            message: "正在初始化霜庭酒馆本机环境…".into(),
            ready: false,
            st_ready: false,
            bridge_ready: false,
            can_continue_chat_only: false,
            error: String::new(),
            services: vec![
                ServiceBootItem { id: "gateway".into(), label: "ChatGPT Work 订阅网关".into(), state: "discovering".into(), ownership: "none".into(), port: 9090, detail: "等待检测".into() },
                ServiceBootItem { id: "sillytavern".into(), label: "霜庭酒馆兼容引擎".into(), state: "discovering".into(), ownership: "none".into(), port: 8000, detail: "等待检测".into() },
                ServiceBootItem { id: "qq".into(), label: "协调中枢与额度护栏".into(), state: "discovering".into(), ownership: "none".into(), port: 9190, detail: "等待检测".into() },
                ServiceBootItem { id: "comfyui".into(), label: "本机绘图引擎 (ComfyUI)".into(), state: "dormant".into(), ownership: "none".into(), port: 8188, detail: "按需就绪".into() },
                ServiceBootItem { id: "voice".into(), label: "本机语音引擎 (GPT-SoVITS)".into(), state: "dormant".into(), ownership: "none".into(), port: 9880, detail: "按需就绪".into() },
            ],
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnsureServiceResult {
    pub ok: bool,
    pub service_id: String,
    pub status: String,
    pub ownership: String,
    pub port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_path: Option<String>,
}

#[allow(dead_code)]
struct ManagedChild {
    pid: u32,
    port: Option<u16>,
    exe: PathBuf,
    err_log: PathBuf,
    started_at: Instant,
    child: Child,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PortIdentity {
    Free,
    VerifiedService,
    OccupiedOther,
}

fn native_workspace_allowed(requested:bool,profile:Option<&str>)->Result<bool,String>{
    if requested&&profile!=Some("synthetic"){return Err("无 ST 只读候选仅允许托管合成资料；未启动正式账户。".into());}
    Ok(requested)
}
fn native_workspace_ports(web:u16)->Ports{Ports{web,worker:0,gateway:0,comfy:0,bridge:0,voice:0,onebot:0}}
fn native_workspace_url(port:u16,token:&str)->String{format!("http://127.0.0.1:{port}/native/#launch={token}")}
fn env_port_override(key: &str) -> Result<Option<u16>, String> {
    let Ok(raw) = std::env::var(key) else { return Ok(None) };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let parsed = trimmed
        .parse::<u16>()
        .map_err(|_| format!("环境变量 {key} 端口无效：{trimmed}"))?;
    if parsed < 1024 {
        return Err(format!("环境变量 {key} 端口必须在 1024–65535 之间：{parsed}"));
    }
    Ok(Some(parsed))
}

fn verify_service_identity(id: &str, port: u16) -> bool {
    match id {
        "gateway" => local_http::probe_json(port, "/health", 220)
            .and_then(|v| v.get("status").and_then(|s| s.as_str()).map(|s| s == "ok"))
            .unwrap_or(false),
        "qq" => local_http::probe_json(port, "/health", 220)
            .map(|v| {
                v.get("status").and_then(|s| s.as_str()) == Some("ok")
                    && v.get("buildId").and_then(|s| s.as_str()).is_some()
            })
            .unwrap_or(false),
        "sillytavern" => local_http::request(port, "GET", "/", None, None, 260)
            .map(|r| r.status >= 200 && r.status < 400 && (r.body.contains("SillyTavern") || r.body.contains("courtyard")))
            .unwrap_or(false),
        "comfyui" => local_http::probe_json(port, "/system_stats", 260)
            .map(|v| v.get("system").is_some() || v.get("devices").is_some())
            .unwrap_or(false),
        "voice" => local_http::probe_json(port, "/health", 260)
            .map(|v| v.get("engine_label").is_some() || v.get("voice_name").is_some() || v.get("status").is_some())
            .unwrap_or(false),
        _ => false,
    }
}

fn inspect_port(id: &str, port: u16, has_http_probe: bool) -> PortIdentity {
    if TcpListener::bind(("127.0.0.1", port)).is_ok() {
        return PortIdentity::Free;
    }
    if has_http_probe && verify_service_identity(id, port) {
        return PortIdentity::VerifiedService;
    }
    PortIdentity::OccupiedOther
}

fn allocate_free_port(used: &HashSet<u16>) -> Result<u16, String> {
    for _ in 0..16 {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|e| format!("无法分配本机空闲端口：{e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("读取分配端口失败：{e}"))?
            .port();
        if !used.contains(&port) {
            return Ok(port);
        }
    }
    Err("未能分配到不冲突的本机端口。".into())
}

pub struct ServiceManager {
    managed: Option<crate::managed_install::ManagedInstall>,
    pub root: PathBuf,
    pub data_dir: PathBuf,
    pub web_data_dir: Option<PathBuf>,
    pub logs_dir: PathBuf,
    pub run_id: String,
    pub t0: Instant,
    supervisor_token: String,
    shutdown_token: String,
    bridge_token: String,
    voice_token: String,
    native_readonly: bool,
    native_write_fixture: bool,
    native_credentials: Mutex<(String,String)>,
    native_backend_token: Option<String>,
    supervisor_port: AtomicU16,
    shutting_down: AtomicBool,
    ports: Mutex<Ports>,
    runtime_revision: AtomicU64,
    generation: AtomicU64,
    boot_in_flight: AtomicBool,
    navigated_to_st: AtomicBool,
    on_st_ready: Mutex<Option<Arc<dyn Fn(String) + Send + Sync>>>,
    external_services: Mutex<HashSet<String>>,
    ensure_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    job: Option<ProcessJob>,
    children: Mutex<HashMap<String, ManagedChild>>,
    pub boot: Arc<Mutex<BootStatus>>,
    pub telemetry: Arc<Mutex<BootTelemetry>>,
    pub prefs: Arc<Mutex<DesktopPrefs>>,
}

impl ServiceManager {
    /// Ultra-fast lazy initialization safe to run before Tauri window creation.
    /// Zero network calls, zero port probes, zero directory scans.
    pub fn new() -> Result<Self, String> {
        let t0 = Instant::now();
        let exe_parent=std::env::current_exe().map_err(|e|e.to_string())?.parent().ok_or("无法确定宿主目录。")?.to_path_buf();
        let managed=crate::managed_install::load(&exe_parent)?;
        let mut native_topology=false;
        let qa_read=native_workspace_allowed(std::env::var("FROST_QA_NATIVE_WORKSPACE").ok().as_deref()==Some("1"),managed.as_ref().map(|m|m.profile.as_str()))?;
        let qa_write=std::env::var("FROST_QA_NATIVE_WRITE").ok().as_deref()==Some("1");
        if qa_write&&!qa_read{return Err("旧式写候选只允许在隔离合成模式下启动。".into());}
        if let Some(m)=&managed{
            let state=crate::managed_install::ensure_mutable_state(m,&exe_parent)?;
            let mut owned:Vec<PathBuf>=exe_parent.ancestors().map(Path::to_path_buf).collect();
            owned.extend(state.ancestors().map(Path::to_path_buf));
            owned.push(exe_parent.ancestors().nth(2).ok_or("缺少产品目录")?.join("managed-state-v2.json"));
            owned.extend(["Frost Courtyard.exe","frost-install-v2.json",".frost-program-v2.json","frost-execution-v2.json",".frost-distribution.json"].map(|n|exe_parent.join(n)));
            owned.extend(["WebView2","Temp","compute-cache",".frost-managed-state-v2.json"].map(|n|state.join(n)));
            owned.sort();owned.dedup();crate::mandatory_integrity::require(&owned.iter().map(|p|p.as_path()).collect::<Vec<_>>())?;
            native_topology=crate::managed_install::desktop_native(m,&exe_parent)?;
            if native_topology{crate::managed_install::verify_native_files(&exe_parent,m)?;}
        }
        let native_readonly=native_topology||qa_read;let native_write_fixture=native_topology||qa_write;
        let root=if managed.is_some(){exe_parent}else{resolve_tavern_root()?};
        let custom_data = std::env::var_os("TAVERN_DATA_DIR")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from);
        let data_dir = match &custom_data {
            Some(base) => base.join("data"),
            None => root.join("tavern-kit").join("data"),
        };
        let logs_dir = match &custom_data {
            Some(base) => base.join("logs"),
            None => root.join("logs"),
        };
        let web_data_dir = isolated_web_root(
            custom_data.as_deref(),
            std::env::var_os("TAVERN_WEB_DATA_DIR").filter(|v| !v.is_empty()).map(PathBuf::from),
        );

        let (data_dir,logs_dir,web_data_dir)=if let Some(m)=managed.as_ref(){(m.storage_root.join("Data/Settings/Bridge"),m.storage_root.join("Logs"),Some(m.storage_root.join("Data/Settings/Web")))}else{(data_dir,logs_dir,web_data_dir)};
        if !native_readonly{let _ = fs::create_dir_all(&data_dir);}
        let _ = fs::create_dir_all(&logs_dir);

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let run_id = format!("tauri-{}-{ts}", std::process::id());
        let prefs = if native_readonly{DesktopPrefs{close_to_tray:false}}else{load_desktop_prefs(&data_dir)};

        let mut tel = BootTelemetry::default();
        tel.run_id = run_id.clone();

        Ok(Self {
            managed,
            root,
            data_dir,
            web_data_dir,
            logs_dir,
            run_id,
            t0,
            supervisor_token: generate_random_token(),
            shutdown_token: generate_random_token(),
            bridge_token: generate_random_token(),
            voice_token: generate_random_token(),
            native_readonly,
            native_write_fixture,
            native_credentials: Mutex::new((generate_random_token(),generate_random_token())),
            native_backend_token: if native_topology{Some(native_backend_secret()?)}else{None},
            supervisor_port: AtomicU16::new(0),
            shutting_down: AtomicBool::new(false),
            ports: Mutex::new(if native_readonly{native_workspace_ports(0)}else{Ports::default()}),
            runtime_revision: AtomicU64::new(0),
            generation: AtomicU64::new(0),
            boot_in_flight: AtomicBool::new(false),
            navigated_to_st: AtomicBool::new(false),
            on_st_ready: Mutex::new(None),
            external_services: Mutex::new(HashSet::new()),
            ensure_locks: Mutex::new(HashMap::new()),
            job: ProcessJob::new(),
            children: Mutex::new(HashMap::new()),
            boot: Arc::new(Mutex::new(BootStatus::default())),
            telemetry: Arc::new(Mutex::new(tel)),
            prefs: Arc::new(Mutex::new(prefs)),
        })
    }

    pub fn is_shutting_down(&self) -> bool {
        self.shutting_down.load(Ordering::SeqCst)
    }

    pub fn elapsed_ms(&self) -> u64 {
        self.t0.elapsed().as_millis() as u64
    }

    pub fn managed_profile(&self)->Option<&str>{self.managed.as_ref().map(|m|m.profile.as_str())}
    pub fn webview_data_dir(&self) -> PathBuf {
        if let Some(m)=&self.managed{return crate::managed_install::mutable_state(m,&self.root).join("WebView2");}
        if std::env::var_os("TAVERN_DATA_DIR").filter(|v| !v.is_empty()).is_some() {
            self.data_dir.parent().unwrap_or(&self.data_dir).join("cache").join("webview2")
        } else {
            self.root.join("cache").join("webview2")
        }
    }

    pub fn ports(&self) -> Ports {
        self.ports.lock().map(|p| p.clone()).unwrap_or_default()
    }

    pub fn bridge_token(&self) -> &str {
        &self.bridge_token
    }

    pub fn runtime_snapshot(&self) -> RuntimeSnapshot {
        let p = self.ports();
        RuntimeSnapshot {
            revision: self.runtime_revision.load(Ordering::Relaxed),
            run_id: self.run_id.clone(),
            web: p.web,
            worker: p.worker,
            gateway: p.gateway,
            comfy: p.comfy,
            bridge: p.bridge,
            voice: p.voice,
            onebot: p.onebot,
            bridge_token: if self.native_readonly{String::new()}else{self.bridge_token.clone()},
            voice_token: if self.native_readonly{String::new()}else{self.voice_token.clone()},
        }
    }

    pub fn main_url(&self) -> String {
        let p = self.ports();
        if self.native_readonly{
            let token=self.native_credentials.lock().map(|v|v.0.clone()).unwrap_or_default();
            // Fragment never reaches HTTP logs; the renderer redeems once then strips it.
            return native_workspace_url(p.web,&token);
        }
        format!("http://127.0.0.1:{}/?cw-main={}", p.web, self.run_id)
    }

    pub fn try_claim_initial_navigation(&self) -> bool {
        let ready = self.boot.lock().map(|b| b.st_ready).unwrap_or(false);
        if ready && !self.navigated_to_st.swap(true, Ordering::SeqCst) {
            if let Ok(mut t) = self.telemetry.lock() {
                if t.navigated_ms.is_none() {
                    t.navigated_ms = Some(self.elapsed_ms());
                }
            }
            return true;
        }
        false
    }

    pub fn reset_navigation_flag(&self) {
        self.navigated_to_st.store(false, Ordering::SeqCst);
    }

    pub fn set_on_st_ready<F>(&self, cb: F)
    where
        F: Fn(String) + Send + Sync + 'static,
    {
        let cb_arc: Arc<dyn Fn(String) + Send + Sync> = Arc::new(cb);
        if let Ok(mut slot) = self.on_st_ready.lock() {
            *slot = Some(Arc::clone(&cb_arc));
        }
        if self.boot.lock().map(|b| b.st_ready).unwrap_or(false) {
            self.trigger_st_ready_navigation();
        }
    }

    fn trigger_st_ready_navigation(&self) {
        let cb = self.on_st_ready.lock().ok().and_then(|slot| slot.clone());
        let Some(callback) = cb else { return };
        if !self.navigated_to_st.swap(true, Ordering::SeqCst) {
            if let Ok(mut t) = self.telemetry.lock() {
                if t.navigated_ms.is_none() {
                    t.navigated_ms = Some(self.elapsed_ms());
                }
            }
            self.flush_telemetry();
            callback(self.main_url());
        }
    }

    pub fn mark_window_presented(&self) {
        if let Ok(mut t) = self.telemetry.lock() {
            if t.window_presented_ms.is_none() {
                t.window_presented_ms = Some(self.elapsed_ms());
            }
        }
    }

    pub fn mark_interactive_ready(&self) {
        if let Ok(mut t) = self.telemetry.lock() {
            if t.interactive_ms.is_none() {
                t.interactive_ms = Some(self.elapsed_ms());
            }
        }
        self.flush_telemetry();
    }

    pub fn record_tray_hide(&self) {
        if let Ok(mut t) = self.telemetry.lock() {
            t.tray_hide_count = t.tray_hide_count.saturating_add(1);
        }
        self.flush_telemetry();
    }

    pub fn get_prefs(&self) -> DesktopPrefs {
        self.prefs.lock().map(|p| p.clone()).unwrap_or_default()
    }

    pub fn set_close_to_tray(&self, close_to_tray: bool) -> DesktopPrefs {
        if self.native_readonly{return self.get_prefs();}
        let mut next = self.get_prefs();
        next.close_to_tray = close_to_tray;
        if let Ok(mut p) = self.prefs.lock() {
            *p = next.clone();
        }
        save_desktop_prefs(&self.data_dir, &next);
        next
    }

    fn flush_telemetry(&self) {
        if let Ok(t) = self.telemetry.lock() {
            let path = self.logs_dir.join(format!("boot-metrics-{}.json", self.run_id));
            if let Ok(payload) = serde_json::to_string_pretty(&*t) {
                let _ = atomic_write(&path, payload.as_bytes());
            }
        }
        rotate_boot_metrics(&self.logs_dir, 20);
    }

    fn set_service(&self, gen: u64, id: &str, state: &str, ownership: Option<&str>, port: Option<u16>, detail: &str) {
        if self.generation.load(Ordering::SeqCst) != gen {
            return;
        }
        if let Ok(mut b) = self.boot.lock() {
            if let Some(item) = b.services.iter_mut().find(|s| s.id == id) {
                item.state = state.into();
                if let Some(o) = ownership {
                    item.ownership = o.into();
                }
                if let Some(p) = port {
                    item.port = p;
                }
                item.detail = detail.into();
            }
        }
    }

    fn update_boot(&self, gen: u64, phase: &str, progress: u8, message: &str, error: &str) {
        if self.generation.load(Ordering::SeqCst) != gen {
            return;
        }
        if let Ok(mut b) = self.boot.lock() {
            b.generation = gen;
            b.phase = phase.into();
            b.progress = progress;
            b.message = message.into();
            b.error = error.into();
        }
    }

    /// Starts the loopback-only authenticated supervisor control endpoint so the coordinator
    /// (9190) can wake dormant heavy engines (comfyui / voice) on demand from any entry point.
    pub fn start_supervisor_server(self: &Arc<Self>) -> Result<u16, String> {
        let existing = self.supervisor_port.load(Ordering::SeqCst);
        if existing > 0 {
            return Ok(existing);
        }
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("无法绑定内部监督端点：{e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("读取内部监督端口失败：{e}"))?
            .port();
        let _ = listener.set_nonblocking(true);
        self.supervisor_port.store(port, Ordering::SeqCst);

        let svc = Arc::clone(self);
        let active_conns = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        std::thread::spawn(move || {
            while !svc.is_shutting_down() {
                match listener.accept() {
                    Ok((mut stream, _addr)) => {
                        if active_conns.load(Ordering::SeqCst) >= 32 {
                            write_http_json(&mut stream, 503, "Service Unavailable", &json!({ "error": "Supervisor busy" }));
                            continue;
                        }
                        let svc_req = Arc::clone(&svc);
                        let counter = Arc::clone(&active_conns);
                        counter.fetch_add(1, Ordering::SeqCst);
                        std::thread::spawn(move || {
                            struct ConnGuard(Arc<std::sync::atomic::AtomicUsize>);
                            impl Drop for ConnGuard {
                                fn drop(&mut self) {
                                    self.0.fetch_sub(1, Ordering::SeqCst);
                                }
                            }
                            let _guard = ConnGuard(counter);
                            handle_supervisor_connection(&svc_req, stream);
                        });
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(Duration::from_millis(25));
                    }
                    Err(_) => break,
                }
            }
        });
        Ok(port)
    }

    fn get_ensure_lock(&self, id: &str) -> Arc<Mutex<()>> {
        let mut map = self.ensure_locks.lock().unwrap();
        map.entry(id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    fn is_engine_installed(&self, id: &str) -> bool {
        // Presence of a binary does not prove the complete Python/engine/plugin dependency chain. Do not auto-enable before provisioning.
        if self.managed.is_some(){return false;}
        match id {
            "comfyui" => {
                self.root.join("ComfyUI_windows_portable\\python_embeded\\python.exe").is_file()
                    && self.root.join("ComfyUI_windows_portable\\ComfyUI\\main.py").is_file()
            }
            "voice" => {
                self.root.join("voice-env\\Scripts\\python.exe").is_file()
                    && self.root.join("tavern-kit\\voice\\server.py").is_file()
                    && self.root.join("GPT-SoVITS").is_dir()
            }
            _ => false,
        }
    }

    /// Single-flight on-demand wakeup for heavy optional engines (comfyui / voice).
    /// Safe to invoke concurrently from UI IPC, voice drawer, chat image, drawing workbench, or QQ agent.
    pub fn ensure_service_blocking(&self, id: &str, wait_ready: bool, timeout_ms: u64) -> EnsureServiceResult {
        if self.native_readonly{return EnsureServiceResult{ok:false,service_id:id.into(),status:"unavailable".into(),ownership:"none".into(),port:0,error:Some("合成只读候选不启动模型、QQ 或媒体引擎。".into()),log_path:None};}
        let ports = self.ports();
        let (port, check_path) = match id {
            "comfyui" => (ports.comfy, "/system_stats"),
            "voice" => (ports.voice, "/health"),
            _ => {
                return EnsureServiceResult {
                    ok: false,
                    service_id: id.into(),
                    status: "unsupported".into(),
                    ownership: "none".into(),
                    port: 0,
                    error: Some(format!("不支持按需启动服务：{id}")),
                    log_path: None,
                };
            }
        };

        // Serialize concurrent wake requests for the same engine so rapid double-clicks spawn at most one process.
        let lock = self.get_ensure_lock(id);
        let _guard = lock.lock().unwrap();
        let gen = self.generation.load(Ordering::SeqCst);
        let external = self.external_services.lock().map(|e| e.clone()).unwrap_or_default();

        if self.managed.is_some()&&!self.is_engine_installed(id){
            let err="此引擎的程序、依赖和插件尚未在托管版完成来源验证，未启动，也不会接管未知端口。";
            self.set_service(gen,id,"dormant",Some("none"),Some(port),err);
            return EnsureServiceResult{ok:false,service_id:id.into(),status:"unverified".into(),ownership:"none".into(),port,error:Some(err.into()),log_path:None};
        }
        if local_http::probe_json(port, check_path, 350).is_some() {
            let ownership = if external.contains(id) { "external" } else { "owned" };
            self.set_service(gen, id, "ready", Some(ownership), Some(port), &format!("在线 :{port}"));
            return EnsureServiceResult {
                ok: true,
                service_id: id.into(),
                status: "ready".into(),
                ownership: ownership.into(),
                port,
                error: None,
                log_path: None,
            };
        }

        if !self.is_engine_installed(id) {
            let err = if id == "voice" {
                "本机未安装 GPT-SoVITS 语音运行环境。".to_string()
            } else {
                "本机未安装 ComfyUI 绘图运行环境。".to_string()
            };
            self.set_service(gen, id, "dormant", Some("none"), Some(port), "未安装");
            return EnsureServiceResult {
                ok: false,
                service_id: id.into(),
                status: "uninstalled".into(),
                ownership: "none".into(),
                port,
                error: Some(err),
                log_path: None,
            };
        }

        if !self.is_owned_alive(id) {
            self.set_service(gen, id, "starting", Some("owned"), Some(port), "按需启动中…");
            if let Err(err) = self.spawn_optional_engine(id, &ports, &external) {
                self.set_service(gen, id, "failed", Some("none"), Some(port), "启动失败");
                return EnsureServiceResult {
                    ok: false,
                    service_id: id.into(),
                    status: "failed".into(),
                    ownership: "none".into(),
                    port,
                    error: Some(err),
                    log_path: None,
                };
            }
        }

        if !wait_ready {
            return EnsureServiceResult {
                ok: true,
                service_id: id.into(),
                status: "starting".into(),
                ownership: "owned".into(),
                port,
                error: None,
                log_path: None,
            };
        }

        let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(5_000, 180_000));
        while Instant::now() < deadline {
            if self.is_shutting_down() {
                return EnsureServiceResult {
                    ok: false,
                    service_id: id.into(),
                    status: "cancelled".into(),
                    ownership: "owned".into(),
                    port,
                    error: Some("应用正在退出，已取消唤醒等待。".into()),
                    log_path: None,
                };
            }
            if local_http::probe_json(port, check_path, 350).is_some() {
                self.set_service(gen, id, "ready", Some("owned"), Some(port), &format!("在线 :{port}"));
                return EnsureServiceResult {
                    ok: true,
                    service_id: id.into(),
                    status: "ready".into(),
                    ownership: "owned".into(),
                    port,
                    error: None,
                    log_path: None,
                };
            }
            if !self.is_owned_alive(id) {
                let log_hint = self.child_err_log_name(id);
                let err = format!(
                    "{}进程启动后提前退出，请检查日志 {}。",
                    if id == "voice" { "语音服务" } else { "ComfyUI 绘图服务" },
                    log_hint.as_deref().unwrap_or("logs/")
                );
                self.set_service(gen, id, "failed", Some("none"), Some(port), "启动失败");
                return EnsureServiceResult {
                    ok: false,
                    service_id: id.into(),
                    status: "failed".into(),
                    ownership: "none".into(),
                    port,
                    error: Some(err),
                    log_path: log_hint,
                };
            }
            std::thread::sleep(Duration::from_millis(180));
        }

        let log_hint = self.child_err_log_name(id);
        let err = format!(
            "等待{}就绪超时（{} 秒），请查看日志或稍后重试。",
            if id == "voice" { "本机语音服务" } else { "本机绘图服务" },
            timeout_ms / 1000
        );
        self.set_service(gen, id, "degraded", Some("owned"), Some(port), "启动超时");
        EnsureServiceResult {
            ok: false,
            service_id: id.into(),
            status: "timeout".into(),
            ownership: "owned".into(),
            port,
            error: Some(err),
            log_path: log_hint,
        }
    }

    pub fn ensure_service(&self, id: &str, wait_ready: bool) -> Result<EnsureServiceResult, String> {
        let res = self.ensure_service_blocking(id, wait_ready, 90_000);
        if res.ok {
            Ok(res)
        } else {
            Err(res.error.unwrap_or_else(|| format!("启动服务 {id} 失败")))
        }
    }

    pub fn optional_engines_status(&self) -> Value {
        let ports = self.ports();
        let external = self.external_services.lock().map(|e| e.clone()).unwrap_or_default();
        let describe = |id: &str, port: u16, path: &str| {
            let online = local_http::probe_json(port, path, 220).is_some();
            let owned_alive = self.is_owned_alive(id);
            let is_ext = external.contains(id);
            let status = if online {
                "ready"
            } else if owned_alive {
                "starting"
            } else if !self.is_engine_installed(id) {
                "uninstalled"
            } else {
                "dormant"
            };
            let ownership = if is_ext {
                "external"
            } else if owned_alive || online {
                "owned"
            } else {
                "none"
            };
            json!({
                "id": id,
                "status": status,
                "ownership": ownership,
                "port": port,
                "alive": owned_alive || online,
            })
        };
        json!({
            "comfyui": describe("comfyui", ports.comfy, "/system_stats"),
            "voice": describe("voice", ports.voice, "/health"),
        })
    }

    fn discover_and_allocate_ports(&self) -> Result<(Ports, HashSet<String>), String> {
        let specs: [(&str, &str, u16, bool); 7] = [
            ("sillytavern", "TAVERN_WEB_PORT", 8000, true),
            ("worker", "TAVERN_WORKER_PORT", 8001, false),
            ("gateway", "TAVERN_GATEWAY_PORT", 9090, true),
            ("comfyui", "TAVERN_COMFY_PORT", 8188, true),
            ("qq", "TAVERN_BRIDGE_PORT", 9190, true),
            ("voice", "TAVERN_VOICE_PORT", 9880, true),
            ("onebot", "TAVERN_ONEBOT_PORT", 9192, false),
        ];

        let mut handles = Vec::with_capacity(specs.len());
        for (id, env_key, default_port, has_probe) in specs {
            let explicit=if self.managed.as_ref().map(|m|m.profile=="production").unwrap_or(false){None}else{env_port_override(env_key)?};
            let target = explicit.unwrap_or(default_port);
            handles.push(std::thread::spawn(move || {
                let status = inspect_port(id, target, has_probe);
                (id, env_key, target, explicit.is_some(), status)
            }));
        }

        let mut used = HashSet::new();
        let mut assigned = HashMap::new();
        let mut external = HashSet::new();

        for h in handles {
            let (id, env_key, target, is_explicit, status) = h
                .join()
                .map_err(|_| "端口探测线程异常退出。".to_string())?;
            match status {
                PortIdentity::Free => {
                    if used.contains(&target) {
                        if is_explicit {
                            return Err(format!("端口配置重复：{env_key}={target}"));
                        }
                        let free = allocate_free_port(&used)?;
                        used.insert(free);
                        assigned.insert(id, free);
                    } else {
                        used.insert(target);
                        assigned.insert(id, target);
                    }
                }
                PortIdentity::VerifiedService if self.managed.is_some()=>{
                    if is_explicit{return Err(format!("托管安装不能复用指定端口上的其他服务：{env_key}={target}"));}
                    let free=allocate_free_port(&used)?;used.insert(free);assigned.insert(id,free);
                }
                PortIdentity::VerifiedService => {
                    used.insert(target);
                    assigned.insert(id, target);
                    external.insert(id.to_string());
                }
                PortIdentity::OccupiedOther => {
                    if is_explicit {
                        return Err(format!("显式指定端口被其他程序占用：{env_key}={target}"));
                    }
                    let free = allocate_free_port(&used)?;
                    used.insert(free);
                    assigned.insert(id, free);
                }
            }
        }

        let ports = Ports {
            web: assigned["sillytavern"],
            worker: assigned["worker"],
            gateway: assigned["gateway"],
            comfy: assigned["comfyui"],
            bridge: assigned["qq"],
            voice: assigned["voice"],
            onebot: assigned["onebot"],
        };
        Ok((ports, external))
    }

    fn write_runtime_json(&self) {
        let rev = self.runtime_revision.fetch_add(1, Ordering::SeqCst) + 1;
        let p = self.ports();
        let payload = json!({
            "web": p.web,
            "worker": p.worker,
            "gateway": p.gateway,
            "comfy": p.comfy,
            "bridge": p.bridge,
            "voice": p.voice,
            "onebot": p.onebot,
            "revision": rev,
            "runId": self.run_id,
        })
        .to_string();

        let isolated = std::env::var_os("TAVERN_DATA_DIR").filter(|v| !v.is_empty()).is_some();
        let _ = atomic_write(&self.data_dir.join("runtime.json"), payload.as_bytes());
        if self.managed.is_some(){return;}
        if isolated && std::env::var("TAVERN_WRITE_REPO_RUNTIME").ok().as_deref() != Some("1") {
            return;
        }
        for rel in [
            "extensions\\courtyard-workspace",
            "tavern-kit\\search\\chrome-extension",
        ] {
            let dir = self.root.join(rel);
            if dir.is_dir() {
                let target = dir.join("runtime.json");
                let same = fs::read_to_string(&target).map(|s| s == payload).unwrap_or(false);
                if !same {
                    let _ = atomic_write(&target, payload.as_bytes());
                }
            }
        }
    }

    fn apply_common_env(&self, name: &str, cmd: &mut Command, ports: &Ports, external: &HashSet<String>) -> Result<(),String> {
        if let Some(m)=&self.managed{crate::managed_install::child_env(m,&self.root,cmd)?;}
        let tmp_dir = if let Some(m)=&self.managed{crate::managed_install::mutable_state(m,&self.root).join("Temp")}else if std::env::var_os("TAVERN_DATA_DIR").filter(|v| !v.is_empty()).is_some() {
            self.data_dir.parent().unwrap_or(&self.data_dir).join("cache").join("tmp")
        } else {
            self.root.join("cache").join("tmp")
        };
        let _ = fs::create_dir_all(&tmp_dir);

        let compute_cache=if let Some(m)=&self.managed{crate::managed_install::mutable_state(m,&self.root).join("compute-cache")}else{self.root.join("cache")};
        cmd.env("NODE_ENV", "production")
            .env("PYTHONUNBUFFERED", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("TAVERN_RUN_ID", &self.run_id)
            .env("TAVERN_WEB_PORT", ports.web.to_string())
            .env("TAVERN_WORKER_PORT", ports.worker.to_string())
            .env("TAVERN_GATEWAY_PORT", ports.gateway.to_string())
            .env("TAVERN_COMFY_PORT", ports.comfy.to_string())
            .env("TAVERN_BRIDGE_PORT", ports.bridge.to_string())
            .env("TAVERN_VOICE_PORT", ports.voice.to_string())
            .env("TAVERN_ONEBOT_PORT", ports.onebot.to_string())
            .env("HF_HOME", compute_cache.join("huggingface"))
            .env("TORCH_HOME", compute_cache.join("torch"))
            .env("TORCHINDUCTOR_CACHE_DIR", compute_cache.join("torchinductor"))
            .env("CUDA_CACHE_PATH", compute_cache.join("cuda"))
            .env("TEMP", &tmp_dir)
            .env("TMP", &tmp_dir)
            .env("SQLITE_TMPDIR", &tmp_dir);

        if matches!(name, "gateway" | "sillytavern" | "voice" | "qq") {
            cmd.env("TAVERN_SHUTDOWN_TOKEN", &self.shutdown_token);
        }
        if let Some(token)=self.native_backend_token.as_ref(){
            if matches!(name,"sillytavern"|"qq"){
                cmd.env("FROST_NATIVE_BACKEND_TOKEN",token).env("FROST_NATIVE_RUN_ID",&self.run_id);
            }
        }
        if self.native_readonly && name=="sillytavern" {
            let creds=self.native_credentials.lock().map_err(|_|"本机启动授权不可用。".to_string())?;
            cmd.env("FROST_NATIVE_WORKSPACE","1").env("FROST_NATIVE_BOOT_TOKEN",&creds.0).env("FROST_NATIVE_PROBE_TOKEN",&creds.1);
            if self.native_write_fixture{
                cmd.env("FROST_NATIVE_WRITE","1");
                if self.managed.as_ref().is_some_and(|m|m.profile=="synthetic"){
                    if let Some(port)=env_port_override("FROST_QA_NATIVE_PROVIDER_PORT")?{
                        let native=self.managed.as_ref().and_then(|m|m.desktop_topology.as_deref())==Some("native-no-st");
                        cmd.env(if native{"FROST_NATIVE_OWNED_TEST_PROVIDER_PORT"}else{"FROST_NATIVE_FIXTURE_PROVIDER_PORT"},port.to_string());}
                }
            }
        }
        if name == "qq" {
            cmd.env("TAVERN_BRIDGE_TOKEN", &self.bridge_token)
                .env("TAVERN_VOICE_TOKEN", &self.voice_token);
            let sup_port = self.supervisor_port.load(Ordering::SeqCst);
            if sup_port > 0 {
                cmd.env("TAVERN_SUPERVISOR_URL", format!("http://127.0.0.1:{sup_port}"))
                    .env("TAVERN_SUPERVISOR_TOKEN", &self.supervisor_token);
            }
        }
        if name == "voice" {
            cmd.env("TAVERN_VOICE_TOKEN", &self.voice_token);
        }
        if external.contains("comfyui") {
            cmd.env("TAVERN_SHARED_COMFY", "1");
        }
        if external.contains("voice") {
            cmd.env("TAVERN_SHARED_VOICE", "1");
        }
        Ok(())
    }

    fn is_owned_alive(&self, name: &str) -> bool {
        if let Ok(mut map) = self.children.lock() {
            if let Some(entry) = map.get_mut(name) {
                return matches!(entry.child.try_wait(), Ok(None));
            }
        }
        false
    }

    fn child_err_log_name(&self, name: &str) -> Option<String> {
        self.children
            .lock()
            .ok()?
            .get(name)
            .and_then(|e| e.err_log.file_name())
            .and_then(|s| s.to_str())
            .map(|s| s.to_string())
    }

    fn spawn_managed(
        &self,
        name: &str,
        exe: &Path,
        args: &[String],
        cwd: &Path,
        strip_proxy: bool,
        ports: &Ports,
        external: &HashSet<String>,
    ) -> Result<(), String> {
        if self.is_owned_alive(name) {
            return Ok(());
        }
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let out_log = self.logs_dir.join(format!("{name}-{ts}.out.log"));
        let err_log = self.logs_dir.join(format!("{name}-{ts}.err.log"));

        if self.managed.is_some(){crate::managed_install::packaged(&self.root,exe)?;crate::managed_install::packaged(&self.root,cwd)?;}
        let mut cmd = Command::new(exe);
        cmd.args(args).current_dir(cwd);
        self.apply_common_env(name, &mut cmd, ports, external)?;

        if strip_proxy {
            for k in [
                "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
                "http_proxy", "https_proxy", "all_proxy",
            ] {
                cmd.env_remove(k);
            }
            cmd.env("NO_PROXY", "*").env("no_proxy", "*");
        }

        if let Ok(f) = File::create(&out_log) {
            cmd.stdout(Stdio::from(f));
        } else {
            cmd.stdout(Stdio::null());
        }
        if let Ok(f) = File::create(&err_log) {
            cmd.stderr(Stdio::from(f));
        } else {
            cmd.stderr(Stdio::null());
        }
        cmd.stdin(Stdio::null());

        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let child = cmd
            .spawn()
            .map_err(|e| format!("启动 {name} 失败：{}", e))?;
        let pid = child.id();

        if let Some(job) = &self.job {
            job.assign(&child);
        }
        if let Ok(mut map) = self.children.lock() {
            map.insert(
                name.to_string(),
                ManagedChild {
                    pid,
                    port: ports.port_for(name),
                    exe: exe.to_path_buf(),
                    err_log,
                    started_at: Instant::now(),
                    child,
                },
            );
        }
        Ok(())
    }

    fn native_bridge_proof(&self,port:u16)->bool{
        let Some(token)=self.native_backend_token.as_ref() else{return true;};
        if port==0||!self.is_owned_alive("qq"){return false;}
        local_http::request_with_headers(port,"GET","/_native-backend/v1/health",&[("X-Frost-Native-Backend",token.as_str())],None,250).ok()
          .and_then(|r|if r.status==200{serde_json::from_str::<Value>(&r.body).ok()}else{None})
          .is_some_and(|v|v.get("appIdentity").and_then(Value::as_str)==Some("frost-native-bridge")
              &&v.get("runId").and_then(Value::as_str)==Some(self.run_id.as_str())
              &&v.get("protocol").and_then(Value::as_u64)==Some(1)
              &&v.get("synthetic").and_then(Value::as_bool)==Some(self.managed.as_ref().is_some_and(|m|m.profile=="synthetic"))
              &&self.is_owned_alive("qq"))
    }
    fn native_ready_proof(&self,port:u16)->bool{
        if port==0||!self.is_owned_alive("sillytavern"){return false;}
        let expected=self.native_credentials.lock().map(|v|v.1.clone()).unwrap_or_default();
        local_http::probe_json(port,"/health",220).map(|v|{
            v.get("status").and_then(|x|x.as_str())==Some("ok") &&
            v.get("mode").and_then(|x|x.as_str())==Some(if self.managed.as_ref().is_some_and(|m|m.profile=="production"){"native-workspace"}else if self.native_write_fixture{"native-write-fixture"}else{"native-readonly"}) &&
            v.get("runId").and_then(|x|x.as_str())==Some(self.run_id.as_str()) &&
            v.get("proof").and_then(|x|x.as_str())==Some(expected.as_str()) &&
            self.is_owned_alive("sillytavern")
        }).unwrap_or(false)
    }
    fn mark_native_ready(&self,gen:u64,port:u16){
        if let Ok(mut b)=self.boot.lock(){
            b.progress=100;b.ready=true;b.st_ready=true;b.bridge_ready=self.native_backend_token.is_some();b.can_continue_chat_only=false;
            b.phase="ready".into();b.message=if self.managed.as_ref().is_some_and(|m|m.profile=="production"){"工作区及本地协调服务已就绪，没有启动 ST。".into()}else if self.native_write_fixture{"本地合成工作区已就绪；真实 QQ、模型未启动。".into()}else{"本地只读工作区已就绪。没有启动 ST、QQ 或模型。".into()};b.error.clear();
        }
        if let Ok(mut t)=self.telemetry.lock(){t.web_ready_ms=Some(self.elapsed_ms());}
        self.set_service(gen,"sillytavern","ready",Some("owned"),Some(port),if self.managed.as_ref().is_some_and(|m|m.profile=="production"){"本地工作区（无 ST）"}else if self.native_write_fixture{"本地合成写工作区（无 ST）"}else{"本地只读工作区（无 ST）"});
        self.trigger_st_ready_navigation();self.flush_telemetry();
    }
    fn boot_native_readonly(self:&Arc<Self>,gen:u64)->Result<(),String>{
        if let Ok(mut b)=self.boot.lock(){
            b.ready=false;b.st_ready=false;b.bridge_ready=false;b.can_continue_chat_only=false;
            if let Some(web)=b.services.iter_mut().find(|x|x.id=="sillytavern"){web.label=if self.native_write_fixture{"霜庭本地合成写工作区".into()}else{"霜庭本地只读工作区".into()};}
        }
        let current=self.ports().web;
        if self.is_owned_alive("sillytavern"){
            if self.native_ready_proof(current)&&self.native_bridge_proof(self.ports().bridge){self.mark_native_ready(gen,current);return Ok(());}
            return Err("现有本地只读子进程身份未核验；请退出后重启合成候选。".into());
        }
        if self.native_backend_token.is_some()&&self.is_owned_alive("qq"){
            return Err("旧的本次协调进程仍在；请完整退出本程序后重新启动。不会把新窗口连接到未核验进程。".into());
        }
        let qa=self.managed.as_ref().is_some_and(|m|m.profile=="synthetic");
        let mut used=HashSet::new();
        let mut allocate=|env:&str|->Result<u16,String>{
           let override_port=if qa{env_port_override(env)?}else{None};
           let port=if let Some(p)=override_port {
              if used.contains(&p)||TcpListener::bind(("127.0.0.1",p)).is_err(){return Err("隔离端口与既有运行冲突，未复用旧服务。".into());} p
           }else{allocate_free_port(&used)?};
           used.insert(port);Ok(port)
        };
        let port=allocate("TAVERN_WEB_PORT")?;
        let mut ports=native_workspace_ports(port);
        if self.native_backend_token.is_some(){
            ports.bridge=allocate("TAVERN_BRIDGE_PORT")?;
            // No legacy worker. The separate bridge does not open QQ until explicitly enabled;
            // the reserved reverse-transport port is likewise never another process' port.
            ports.onebot=allocate("TAVERN_ONEBOT_PORT")?;
        }
        if let Ok(mut p)=self.ports.lock(){*p=ports.clone();}
        if let Ok(mut creds)=self.native_credentials.lock(){*creds=(generate_random_token(),generate_random_token());}
        if let Ok(mut t)=self.telemetry.lock(){t.ports_ready_ms=Some(self.elapsed_ms());}
        for name in ["gateway","qq","comfyui","voice"]{self.set_service(gen,name,"dormant",Some("none"),Some(0),"未启动所选服务");}
        self.update_boot(gen,"starting",45,"正在启动本地只读工作区…","");
        self.set_service(gen,"sillytavern","starting",Some("owned"),Some(port),"无 ST 本机服务");
        let node=crate::managed_install::packaged(&self.root,&self.root.join("node/node.exe"))?;
        let script=crate::managed_install::packaged(&self.root,&self.root.join("tavern-kit/native-workspace/server.mjs"))?;
        if !script.is_file(){return Err("缺少本地只读工作区程序。".into());}
        if self.native_backend_token.is_some(){
            let bridge=crate::managed_install::packaged(&self.root,&self.root.join("tavern-kit/qq/server.mjs"))?;
            self.set_service(gen,"qq","starting",Some("owned"),Some(ports.bridge),"仅本机协调服务");
            self.spawn_managed("qq",&node,&[bridge.to_string_lossy().to_string()],&self.root.join("tavern-kit/qq"),false,&ports,&HashSet::new())?;
            let until=Instant::now()+Duration::from_secs(18);
            while Instant::now()<until&&!self.is_shutting_down()&&self.generation.load(Ordering::SeqCst)==gen{
                if self.native_bridge_proof(ports.bridge){break;}
                if !self.is_owned_alive("qq"){return Err("本机协调服务提前结束，未启动真实模型，也未回退 ST。".into());}
                std::thread::sleep(Duration::from_millis(60));
            }
            if !self.native_bridge_proof(ports.bridge){return Err("未取得同一次启动的本机协调服务证明。请完整退出后重开。".into());}
            self.set_service(gen,"qq","ready",Some("owned"),Some(ports.bridge),"本机协调服务已核验；外部连接尚未启用");
        }
        self.spawn_managed("sillytavern",&node,&[script.to_string_lossy().to_string()],&self.root.join("tavern-kit"),true,&ports,&HashSet::new())?;
        let deadline=Instant::now()+Duration::from_secs(20);
        while Instant::now()<deadline&&!self.is_shutting_down()&&self.generation.load(Ordering::SeqCst)==gen{
            if self.native_ready_proof(port)&&self.native_bridge_proof(ports.bridge){self.mark_native_ready(gen,port);return Ok(());}
            if !self.is_owned_alive("sillytavern"){return Err("本地只读子进程提前退出；原资料未更改。".into());}
            std::thread::sleep(Duration::from_millis(40));
        }
        Err("本地只读工作区未取得真实就绪证明。退出候选即可回到原正常启动。".into())
    }

    pub fn boot_all(self: &Arc<Self>) -> Result<(), String> {
        if self.boot_in_flight.swap(true, Ordering::SeqCst) {
            while self.boot_in_flight.load(Ordering::SeqCst) && !self.is_shutting_down() {
                std::thread::sleep(Duration::from_millis(50));
            }
            let ok = self.boot.lock().map(|b| b.ready).unwrap_or(false);
            return if ok { Ok(()) } else { Err("已有启动任务未完成。".into()) };
        }
        struct ResetFlag<'a>(&'a AtomicBool);
        impl Drop for ResetFlag<'_> {
            fn drop(&mut self) {
                self.0.store(false, Ordering::SeqCst);
            }
        }
        let _guard = ResetFlag(&self.boot_in_flight);

        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        if let Ok(mut t) = self.telemetry.lock() {
            t.generation = gen;
        }

        if self.native_readonly{
            return match self.boot_native_readonly(gen){
                Ok(())=>Ok(()),
                Err(error)=>{self.update_boot(gen,"failed",25,"本地只读候选未能启动",&error);self.flush_telemetry();Err(error)}
            };
        }
        // Start authenticated loopback supervisor endpoint before launching bridge.
        let _ = self.start_supervisor_server();

        // Off-thread log rotation.
        let logs_dir_rot = self.logs_dir.clone();
        std::thread::spawn(move || rotate_logs(&logs_dir_rot, 30));

        self.update_boot(gen, "discovering", 12, "正在并发校验本机端口与已有服务…", "");
        let (ports, external) = match self.discover_and_allocate_ports() {
            Ok(v) => v,
            Err(err) => {
                self.update_boot(gen, "failed", 15, "端口分配冲突", &err);
                return Err(err);
            }
        };
        if let Ok(mut p) = self.ports.lock() {
            *p = ports.clone();
        }
        if let Ok(mut ext) = self.external_services.lock() {
            *ext = external.clone();
        }
        if let Ok(mut t) = self.telemetry.lock() {
            t.ports_ready_ms = Some(self.elapsed_ms());
        }
        self.write_runtime_json();

        let selected_node=if self.managed.is_some(){crate::managed_install::packaged(&self.root,&self.root.join("node/node.exe"))}else{resolve_node_exe(&self.root)};
        let node_exe = match selected_node {
            Ok(p) => p,
            Err(err) => {
                self.update_boot(gen, "failed", 20, "缺少 Node.js 运行时", &err);
                return Err(err);
            }
        };

        // 1. SillyTavern Web Core — launch FIRST so the critical-path main UI server gets an immediate head start.
        if external.contains("sillytavern") {
            self.set_service(gen, "sillytavern", "ready", Some("external"), Some(ports.web), &format!("复用在线 :{}", ports.web));
        } else {
            let st_script = self.root.join("SillyTavern\\server.js");
            if !st_script.is_file() {
                let err = "未找到酒馆核心文件 SillyTavern/server.js。".to_string();
                self.set_service(gen, "sillytavern", "failed", Some("none"), Some(ports.web), "文件缺失");
                self.update_boot(gen, "failed", 25, "核心组件缺失", &err);
                return Err(err);
            }
            self.set_service(gen, "sillytavern", "starting", Some("owned"), Some(ports.web), "正在启动…");
            let mut st_args = vec![
                st_script.to_string_lossy().to_string(),
                "--port".into(),
                ports.web.to_string(),
                "--browserLaunchEnabled".into(),
                "false".into(),
            ];
            if self.managed.is_some(){
                let stock=crate::managed_install::packaged(&self.root,&self.root.join("SillyTavern/default/config.yaml"))?;
                st_args.push("--configPath".into());st_args.push(stock.to_string_lossy().to_string());
            }
            if let Some(web_data) = &self.web_data_dir {
                st_args.push("--dataRoot".into());
                st_args.push(web_data.to_string_lossy().to_string());
            }
            if let Err(err) = self.spawn_managed(
                "sillytavern",
                &node_exe,
                &st_args,
                &self.root.join("SillyTavern"),
                false,
                &ports,
                &external,
            ) {
                self.set_service(gen, "sillytavern", "failed", Some("none"), Some(ports.web), &err);
                self.update_boot(gen, "failed", 25, "酒馆核心启动失败", &err);
                return Err(err);
            }
        }

        // 2. Coordinator / Bridge (9190)
        if external.contains("qq") {
            self.set_service(gen, "qq", "ready", Some("external"), Some(ports.bridge), &format!("复用在线 :{}", ports.bridge));
        } else {
            let qq_script = self.root.join("tavern-kit\\qq\\server.mjs");
            if !qq_script.is_file() {
                let err = "未找到协调服务文件 tavern-kit/qq/server.mjs。".to_string();
                self.set_service(gen, "qq", "failed", Some("none"), Some(ports.bridge), "文件缺失");
                self.update_boot(gen, "failed", 30, "协调服务缺失", &err);
                return Err(err);
            }
            self.set_service(gen, "qq", "starting", Some("owned"), Some(ports.bridge), "正在启动…");
            if let Err(err) = self.spawn_managed(
                "qq",
                &node_exe,
                &[qq_script.to_string_lossy().to_string()],
                &self.root.join("tavern-kit\\qq"),
                false,
                &ports,
                &external,
            ) {
                self.set_service(gen, "qq", "failed", Some("none"), Some(ports.bridge), &err);
                self.update_boot(gen, "failed", 30, "协调服务启动失败", &err);
                return Err(err);
            }
        }

        // 3. Gateway (Codex / ChatGPT Work)
        if external.contains("gateway") {
            self.set_service(gen, "gateway", "ready", Some("external"), Some(ports.gateway), &format!("复用在线 :{}", ports.gateway));
        } else {
            let gw_script = self.root.join("tavern-kit\\gateway\\server.mjs");
            if gw_script.is_file() {
                self.set_service(gen, "gateway", "starting", Some("owned"), Some(ports.gateway), "正在启动…");
                if let Err(err) = self.spawn_managed(
                    "gateway",
                    &node_exe,
                    &[gw_script.to_string_lossy().to_string()],
                    &self.root.join("tavern-kit"),
                    false,
                    &ports,
                    &external,
                ) {
                    self.set_service(gen, "gateway", "degraded", Some("none"), Some(ports.gateway), &err);
                }
            } else {
                self.set_service(gen, "gateway", "dormant", Some("none"), Some(ports.gateway), "未安装");
            }
        }

        // 4 & 5. Heavy Python GPU engines: dormant (on-demand via supervisor) unless already external or TAVERN_EAGER_PYTHON=1
        let eager_python = std::env::var("TAVERN_EAGER_PYTHON").ok().as_deref() == Some("1");
        self.init_optional_engine(gen, "comfyui", ports.comfy, &ports, &external, eager_python);
        self.init_optional_engine(gen, "voice", ports.voice, &ports, &external, eager_python);

        // 6. Optional External QQ protocol launcher (proxy env stripped; skipped in isolated mode)
        self.try_launch_external_qq(&ports, &external);

        // Parallel bounded probes for gateway, bridge, and ST (40ms cadence).
        self.update_boot(gen, "starting", 45, "正在等待核心服务就绪…", "");
        let deadline = Instant::now() + Duration::from_secs(60);
        let gw_done = Arc::new(AtomicBool::new(external.contains("gateway")));
        let qq_done = Arc::new(AtomicBool::new(external.contains("qq")));
        let st_done = Arc::new(AtomicBool::new(external.contains("sillytavern")));

        let gw_handle = {
            let svc = Arc::clone(self);
            let flag = Arc::clone(&gw_done);
            let port = ports.gateway;
            let is_ext = external.contains("gateway");
            std::thread::spawn(move || {
                if flag.load(Ordering::SeqCst) {
                    return;
                }
                while Instant::now() < deadline && !svc.is_shutting_down() && svc.generation.load(Ordering::SeqCst) == gen {
                    if local_http::probe_json(port, "/health", 150).is_some() {
                        flag.store(true, Ordering::SeqCst);
                        if let Ok(mut t) = svc.telemetry.lock() {
                            t.gateway_ready_ms = Some(svc.elapsed_ms());
                        }
                        svc.set_service(gen, "gateway", "ready", None, Some(port), &format!("在线 :{port}"));
                        return;
                    }
                    if !is_ext && !svc.is_owned_alive("gateway") {
                        svc.set_service(gen, "gateway", "degraded", Some("none"), Some(port), "提前退出");
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(40));
                }
            })
        };

        let qq_handle = {
            let svc = Arc::clone(self);
            let flag = Arc::clone(&qq_done);
            let port = ports.bridge;
            let is_ext = external.contains("qq");
            std::thread::spawn(move || -> Result<(), String> {
                if flag.load(Ordering::SeqCst) {
                    if let Ok(mut b) = svc.boot.lock() {
                        b.bridge_ready = true;
                    }
                    return Ok(());
                }
                while Instant::now() < deadline && !svc.is_shutting_down() && svc.generation.load(Ordering::SeqCst) == gen {
                    if local_http::probe_json(port, "/health", 150).is_some() {
                        flag.store(true, Ordering::SeqCst);
                        if let Ok(mut t) = svc.telemetry.lock() {
                            t.bridge_ready_ms = Some(svc.elapsed_ms());
                        }
                        if let Ok(mut b) = svc.boot.lock() {
                            b.bridge_ready = true;
                        }
                        svc.set_service(gen, "qq", "ready", None, Some(port), &format!("在线 :{port}"));
                        svc.flush_telemetry();
                        return Ok(());
                    }
                    if !is_ext && !svc.is_owned_alive("qq") {
                        let err = "协调服务进程提前退出，请打开日志目录查看 qq-*.err.log。".to_string();
                        svc.set_service(gen, "qq", "failed", Some("none"), Some(port), "提前退出");
                        return Err(err);
                    }
                    std::thread::sleep(Duration::from_millis(40));
                }
                Err("协调服务启动超时。".into())
            })
        };

        let st_handle = {
            let svc = Arc::clone(self);
            let flag = Arc::clone(&st_done);
            let port = ports.web;
            let is_ext = external.contains("sillytavern");
            std::thread::spawn(move || -> Result<(), String> {
                if flag.load(Ordering::SeqCst) {
                    if let Ok(mut b) = svc.boot.lock() {
                        b.st_ready = true;
                        b.can_continue_chat_only = true;
                    }
                    svc.trigger_st_ready_navigation();
                    return Ok(());
                }
                while Instant::now() < deadline && !svc.is_shutting_down() && svc.generation.load(Ordering::SeqCst) == gen {
                    if local_http::head_or_get_ok(port, "/", 120) {
                        flag.store(true, Ordering::SeqCst);
                        if let Ok(mut t) = svc.telemetry.lock() {
                            t.web_ready_ms = Some(svc.elapsed_ms());
                        }
                        if let Ok(mut b) = svc.boot.lock() {
                            b.st_ready = true;
                            b.can_continue_chat_only = true;
                        }
                        svc.set_service(gen, "sillytavern", "ready", None, Some(port), &format!("在线 :{port}"));
                        svc.trigger_st_ready_navigation();
                        svc.flush_telemetry();
                        return Ok(());
                    }
                    if !is_ext && !svc.is_owned_alive("sillytavern") {
                        let err = "酒馆核心进程提前退出，请打开日志目录查看 sillytavern-*.err.log。".to_string();
                        svc.set_service(gen, "sillytavern", "failed", Some("none"), Some(port), "提前退出");
                        return Err(err);
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err("酒馆核心启动超时。".into())
            })
        };

        // Monitor aggregate progress until both bridge and ST conclude.
        while Instant::now() < deadline && !self.is_shutting_down() {
            if self.generation.load(Ordering::SeqCst) != gen {
                return Err("启动任务已被新一轮替代。".into());
            }
            let gw_ok = gw_done.load(Ordering::SeqCst);
            let qq_ok = qq_done.load(Ordering::SeqCst);
            let st_ok = st_done.load(Ordering::SeqCst);
            let pct = 45
                + (if gw_ok { 12 } else { 0 })
                + (if qq_ok { 20 } else { 0 })
                + (if st_ok { 20 } else { 0 });
            if let Ok(mut b) = self.boot.lock() {
                b.progress = pct.min(97);
                b.bridge_ready = qq_ok;
                b.st_ready = st_ok;
                b.can_continue_chat_only = st_ok || qq_ok;
            }
            if qq_ok && st_ok {
                break;
            }
            if qq_handle.is_finished() && !qq_ok {
                break;
            }
            if st_handle.is_finished() && !st_ok {
                break;
            }
            std::thread::sleep(Duration::from_millis(45));
        }

        let qq_res = qq_handle.join().unwrap_or_else(|_| Err("协调探活线程异常。".into()));
        let st_res = st_handle.join().unwrap_or_else(|_| Err("酒馆探活线程异常。".into()));
        let _ = gw_handle.join();

        if self.is_shutting_down() {
            return Err("应用正在退出。".into());
        }
        if let Err(err) = qq_res {
            self.update_boot(gen, "failed", 60, "协调服务异常", &err);
            self.flush_telemetry();
            return Err(err);
        }
        if let Err(err) = st_res {
            self.update_boot(gen, "failed", 60, "酒馆核心异常", &err);
            self.flush_telemetry();
            return Err(err);
        }

        if let Ok(mut b) = self.boot.lock() {
            b.progress = 100;
            b.ready = true;
            b.st_ready = true;
            b.bridge_ready = true;
            b.phase = "ready".into();
            b.message = "核心服务已全部就绪。".into();
        }
        self.flush_telemetry();
        Ok(())
    }

    fn init_optional_engine(
        &self,
        gen: u64,
        id: &str,
        port: u16,
        ports: &Ports,
        external: &HashSet<String>,
        eager: bool,
    ) {
        if external.contains(id) {
            self.set_service(gen, id, "ready", Some("external"), Some(port), &format!("复用在线 :{port}"));
            return;
        }
        if !self.is_engine_installed(id) {
            self.set_service(gen, id, "dormant", Some("none"), Some(port), "未安装（纯聊天可用）");
            return;
        }
        if eager {
            let _ = self.spawn_optional_engine(id, ports, external);
            self.set_service(gen, id, "starting", Some("owned"), Some(port), "后台预热中");
        } else {
            self.set_service(gen, id, "dormant", Some("none"), Some(port), "按需就绪（不占启动资源）");
        }
    }

    fn spawn_optional_engine(&self, id: &str, ports: &Ports, external: &HashSet<String>) -> Result<(), String> {
        match id {
            "comfyui" => {
                let py = self.root.join("ComfyUI_windows_portable\\python_embeded\\python.exe");
                let main_py = self.root.join("ComfyUI_windows_portable\\ComfyUI\\main.py");
                if !(py.is_file() && main_py.is_file()) {
                    return Err("本机未安装 ComfyUI 便携运行环境。".into());
                }
                self.spawn_managed(
                    "comfyui",
                    &py,
                    &[
                        "-s".into(),
                        main_py.to_string_lossy().to_string(),
                        "--windows-standalone-build".into(),
                        "--disable-auto-launch".into(),
                        "--listen".into(),
                        "127.0.0.1".into(),
                        "--port".into(),
                        ports.comfy.to_string(),
                        "--disable-partner-nodes".into(),
                        "--lowvram".into(),
                        "--enable-dynamic-vram".into(),
                        "--preview-method".into(),
                        "latent2rgb".into(),
                    ],
                    &self.root.join("ComfyUI_windows_portable"),
                    false,
                    ports,
                    external,
                )
            }
            "voice" => {
                let py = self.root.join("voice-env\\Scripts\\python.exe");
                let srv = self.root.join("tavern-kit\\voice\\server.py");
                let dir = self.root.join("GPT-SoVITS");
                if !(py.is_file() && srv.is_file() && dir.is_dir()) {
                    return Err("本机未安装 GPT-SoVITS 语音运行环境。".into());
                }
                self.spawn_managed(
                    "voice",
                    &py,
                    &["-u".into(), srv.to_string_lossy().to_string()],
                    &dir,
                    false,
                    ports,
                    external,
                )
            }
            _ => Err(format!("未知服务：{id}")),
        }
    }

    fn try_launch_external_qq(&self, ports: &Ports, external: &HashSet<String>) {
        // Legacy launchers allow argv/cwd/exe from user settings. A managed slot must bind a reviewed fixed launch contract instead.
        if self.managed.is_some(){return;}
        if std::env::var("TAVERN_SKIP_EXTERNAL_QQ").ok().as_deref() == Some("1") {
            return;
        }
        if std::env::var_os("TAVERN_DATA_DIR").filter(|v| !v.is_empty()).is_some() {
            return;
        }
        let backend_file = self.root.join("tavern-kit\\qq\\backend.json");
        let Ok(raw) = fs::read_to_string(&backend_file) else { return };
        let Ok(val) = serde_json::from_str::<Value>(&raw) else { return };
        let launcher = val.get("launcher").or_else(|| val.get("napcat"));
        let Some(ext) = launcher else { return };
        if ext.get("autoStart").and_then(|v| v.as_bool()) == Some(false) {
            return;
        }
        let Some(exe_str) = ext.get("exe").and_then(|v| v.as_str()) else { return };
        if exe_str.is_empty() {
            return;
        }
        let qq_dir = self.root.join("tavern-kit\\qq");
        let exe_path = if Path::new(exe_str).is_absolute() {
            PathBuf::from(exe_str)
        } else {
            qq_dir.join(exe_str)
        };
        if !exe_path.is_file() || !is_safe_launcher_exe(&exe_path) {
            return;
        }
        let cwd_path = ext
            .get("cwd")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|c| if Path::new(c).is_absolute() { PathBuf::from(c) } else { qq_dir.join(c) })
            .unwrap_or_else(|| exe_path.parent().unwrap_or(&qq_dir).to_path_buf());
        let args: Vec<String> = ext
            .get("args")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let _ = self.spawn_managed("qq-external", &exe_path, &args, &cwd_path, true, ports, external);
    }

    pub fn shutdown(&self) {
        if self.shutting_down.swap(true, Ordering::SeqCst) {
            return;
        }
        let stop_t0 = Instant::now();
        let ports = self.ports();
        let external = self.external_services.lock().map(|e| e.clone()).unwrap_or_default();
        let origin = ports.web_origin();
        let run_id = self.run_id.clone();
        let shutdown_token = self.shutdown_token.clone();

        // Snapshot owned child names to notify gracefully in parallel (never touch external reused services!).
        let owned_names: Vec<String> = self
            .children
            .lock()
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();

        let shutdown_meta = Arc::new(Mutex::new(Value::Null));
        let mut notify_handles = Vec::new();
        for name in owned_names {
            if external.contains(&name) {
                continue;
            }
            let p = ports.clone();
            let org = origin.clone();
            let rid = run_id.clone();
            let tok = shutdown_token.clone();
            let btok = self.bridge_token.clone();
            let meta_slot = Arc::clone(&shutdown_meta);
            notify_handles.push(std::thread::spawn(move || {
                match name.as_str() {
                    "qq" => {
                        let body = json!({ "run": rid }).to_string();
                        if let Ok(resp) = local_http::request_with_headers(
                            p.bridge,
                            "POST",
                            "/api/shutdown",
                            &[
                                ("Origin", org.as_str()),
                                ("X-Tavern-Token", btok.as_str()),
                                ("X-Tavern-Shutdown-Token", tok.as_str()),
                            ],
                            Some(&body),
                            6000,
                        ) {
                            if let Ok(parsed) = serde_json::from_str::<Value>(&resp.body) {
                                if let Ok(mut slot) = meta_slot.lock() {
                                    *slot = parsed;
                                }
                            }
                        }
                    }
                    "gateway" => {
                        let _ = local_http::request_with_headers(
                            p.gateway,
                            "POST",
                            "/admin/shutdown",
                            &[("X-Tavern-Shutdown-Token", tok.as_str())],
                            Some("{}"),
                            2500,
                        );
                    }
                    "sillytavern" => {
                        let _ = local_http::request_with_headers(
                            p.web,
                            "POST",
                            "/api/courtyard/shutdown",
                            &[("X-Tavern-Shutdown-Token", tok.as_str())],
                            Some("{}"),
                            2500,
                        );
                    }
                    "voice" => {
                        let _ = local_http::request_with_headers(
                            p.voice,
                            "POST",
                            "/shutdown",
                            &[("X-Tavern-Shutdown-Token", tok.as_str())],
                            Some("{}"),
                            2500,
                        );
                    }
                    "comfyui" => {
                        let _ = local_http::request(
                            p.comfy,
                            "POST",
                            "/free",
                            None,
                            Some("{\"unload_models\":true,\"free_memory\":true}"),
                            1500,
                        );
                    }
                    _ => {}
                }
            }));
        }

        // Wait for parallel notifications (bounded) while simultaneously polling child exits.
        for h in notify_handles {
            let _ = h.join();
        }

        let drain_deadline = Instant::now() + Duration::from_secs(4);
        let mut reaped_graceful = 0usize;
        let mut reaped_forced = 0usize;
        let mut items: Vec<Value> = Vec::new();
        let mut remaining: Vec<Value> = Vec::new();

        while Instant::now() < drain_deadline {
            let mut still_running_graceful = false;
            if let Ok(mut map) = self.children.lock() {
                let keys: Vec<String> = map.keys().cloned().collect();
                for k in keys {
                    if let Some(entry) = map.get_mut(&k) {
                        match entry.child.try_wait() {
                            Ok(Some(status)) => {
                                let pid = entry.pid;
                                let port = entry.port;
                                map.remove(&k);
                                reaped_graceful += 1;
                                items.push(json!({
                                    "name": k,
                                    "managed": true,
                                    "pid": pid,
                                    "port": port.map(Value::from).unwrap_or_else(|| Value::String("n/a".into())),
                                    "outcome": "graceful",
                                    "exitCode": status.code(),
                                    "portReleased": if port.is_some() { Value::Null } else { Value::String("n/a".into()) },
                                    "durationMs": stop_t0.elapsed().as_millis() as u64,
                                }));
                            }
                            Ok(None) => {
                                // ComfyUI has no upstream /shutdown endpoint (/free already completed above);
                                // do not block graceful drain waiting for a process that never self-exits.
                                if !matches!(k.as_str(), "comfyui" | "qq-external") {
                                    still_running_graceful = true;
                                }
                            }
                            Err(_) => {
                                map.remove(&k);
                            }
                        }
                    }
                }
            }
            if !still_running_graceful {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }

        // Force-kill only owned children that exceeded graceful drain deadline, and verify actual termination.
        if let Ok(mut map) = self.children.lock() {
            for (name, mut entry) in map.drain() {
                let pid = entry.pid;
                let port = entry.port;
                let _ = entry.child.kill();
                let wait_res = entry.child.wait();
                let verified_exited = wait_res.is_ok();
                let exit_code = wait_res.ok().and_then(|s| s.code());
                let port_released_opt = port.map(|p| TcpListener::bind(("127.0.0.1", p)).is_ok());
                let port_released_ok = port_released_opt.unwrap_or(true);
                reaped_forced += 1;
                let record = json!({
                    "name": name,
                    "managed": true,
                    "pid": pid,
                    "port": port.map(Value::from).unwrap_or_else(|| Value::String("n/a".into())),
                    "outcome": if verified_exited && port_released_ok { "forced" } else { "remaining" },
                    "exitCode": exit_code,
                    "portReleased": port_released_opt.map(Value::Bool).unwrap_or_else(|| Value::String("n/a".into())),
                    "durationMs": stop_t0.elapsed().as_millis() as u64,
                });
                if !verified_exited || !port_released_ok {
                    remaining.push(record.clone());
                }
                items.push(record);
            }
        }

        // Verify port release for gracefully exited owned services too.
        for item in &mut items {
            if item.get("outcome").and_then(|v| v.as_str()) == Some("graceful") {
                if let Some(p) = item.get("port").and_then(|v| v.as_u64()).map(|n| n as u16) {
                    let released = TcpListener::bind(("127.0.0.1", p)).is_ok();
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("portReleased".into(), Value::Bool(released));
                    }
                    if !released {
                        remaining.push(item.clone());
                    }
                }
            }
        }

        // Record reused external services explicitly as unmanaged & preserved.
        let mut external_names: Vec<String> = external.into_iter().collect();
        external_names.sort();
        let external_preserved = external_names.len();
        for ext_name in external_names {
            let port_val = ports
                .port_for(&ext_name)
                .map(Value::from)
                .unwrap_or_else(|| Value::String("n/a".into()));
            items.push(json!({
                "name": ext_name,
                "managed": false,
                "pid": Value::Null,
                "port": port_val,
                "outcome": "external_preserved",
                "exitCode": Value::Null,
                "portReleased": "n/a",
                "durationMs": 0,
            }));
        }

        let duration_ms = stop_t0.elapsed().as_millis() as u64;
        let meta = shutdown_meta.lock().map(|v| v.clone()).unwrap_or(Value::Null);
        let exit_summary = json!({
            "runId": self.run_id,
            "exitMode": "full",
            "durationMs": duration_ms,
            "reapedGraceful": reaped_graceful,
            "reapedForced": reaped_forced,
            "externalPreserved": external_preserved,
            "items": items,
            "remaining": remaining,
            "pending": meta.get("pending").and_then(|v| v.as_u64()).unwrap_or(0),
            "pendingWrites": meta.get("pendingWrites").and_then(|v| v.as_u64()).unwrap_or(0),
            "drafts": meta.get("drafts").and_then(|v| v.as_u64()).unwrap_or(0),
        });
        if let Ok(mut t) = self.telemetry.lock() {
            t.exit_reaped_ms = Some(duration_ms);
            t.exit_summary = Some(exit_summary.clone());
        }
        self.flush_telemetry();
        let _ = atomic_write(
            &self.logs_dir.join("last-exit.json"),
            exit_summary.to_string().as_bytes(),
        );
    }
}

fn write_http_json(stream: &mut TcpStream, status: u16, status_text: &str, body: &Value) {
    let payload = body.to_string();
    let response = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{payload}",
        payload.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn handle_supervisor_connection(svc: &Arc<ServiceManager>, mut stream: TcpStream) {
    // On Windows, a TcpStream accepted from a nonblocking TcpListener inherits nonblocking mode.
    // Restore blocking mode explicitly so read/write timeouts are deterministic and never hit spurious WouldBlock.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut header_end = None;
    let mut content_length = 0usize;
    let mut content_length_invalid = false;
    while buf.len() < 64 * 1024 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let head_str = String::from_utf8_lossy(&buf[..pos]);
                        for line in head_str.lines() {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    match v.trim().parse::<usize>() {
                                        Ok(len) if len <= 60 * 1024 => content_length = len,
                                        _ => {
                                            content_length_invalid = true;
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                        if content_length_invalid {
                            break;
                        }
                    }
                }
                if let Some(end) = header_end {
                    if buf.len() >= end + content_length {
                        break;
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    if content_length_invalid {
        write_http_json(&mut stream, 413, "Payload Too Large", &json!({ "error": "Supervisor request body too large" }));
        return;
    }
    let Some(end) = header_end else {
        write_http_json(&mut stream, 400, "Bad Request", &json!({ "error": "Invalid HTTP request" }));
        return;
    };
    let head_str = String::from_utf8_lossy(&buf[..end - 4]);
    let mut lines = head_str.lines();
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    let mut auth_header = String::new();
    let mut host_header = String::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("authorization") {
                auth_header = v.trim().to_string();
            } else if k.trim().eq_ignore_ascii_case("host") {
                host_header = v.trim().to_ascii_lowercase();
            }
        }
    }
    let sup_port = svc.supervisor_port.load(Ordering::SeqCst);
    let expected_host_ip = format!("127.0.0.1:{sup_port}");
    let expected_host_local = format!("localhost:{sup_port}");
    if !host_header.is_empty() && host_header != expected_host_ip && host_header != expected_host_local {
        write_http_json(&mut stream, 403, "Forbidden", &json!({ "error": "Invalid supervisor Host header" }));
        return;
    }
    let expected_auth = format!("Bearer {}", svc.supervisor_token);
    if !constant_time_eq(&auth_header, &expected_auth) {
        write_http_json(&mut stream, 403, "Forbidden", &json!({ "error": "Unauthorized supervisor request" }));
        return;
    }

    if method == "GET" && path == "/internal/services/status" {
        write_http_json(&mut stream, 200, "OK", &svc.optional_engines_status());
        return;
    }

    if method == "POST" && path == "/internal/services/ensure" {
        let body_bytes = &buf[end..buf.len().min(end + content_length)];
        let parsed: Value = serde_json::from_slice(body_bytes).unwrap_or_else(|_| json!({}));
        let service_id = parsed.get("serviceId").and_then(|v| v.as_str()).unwrap_or("");
        if !matches!(service_id, "comfyui" | "voice") {
            write_http_json(&mut stream, 400, "Bad Request", &json!({ "ok": false, "status": "unsupported", "error": "仅允许唤醒 comfyui 或 voice 服务。" }));
            return;
        }
        let wait_ready = parsed.get("waitReady").and_then(|v| v.as_bool()).unwrap_or(true);
        let timeout_ms = parsed.get("timeoutMs").and_then(|v| v.as_u64()).unwrap_or(90_000);
        let res = svc.ensure_service_blocking(service_id, wait_ready, timeout_ms);
        let code = if res.ok { 200 } else { 503 };
        let text = if res.ok { "OK" } else { "Service Unavailable" };
        write_http_json(&mut stream, code, text, &serde_json::to_value(res).unwrap_or_default());
        return;
    }

    write_http_json(&mut stream, 404, "Not Found", &json!({ "error": "Not found" }));
}

fn load_desktop_prefs(data_dir: &Path) -> DesktopPrefs {
    let file = data_dir.join("desktop-prefs.json");
    fs::read_to_string(file)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_desktop_prefs(data_dir: &Path, prefs: &DesktopPrefs) {
    let file = data_dir.join("desktop-prefs.json");
    if let Ok(raw) = serde_json::to_string_pretty(prefs) {
        let _ = atomic_write(&file, raw.as_bytes());
    }
}

fn atomic_write(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = target.with_extension(format!("tmp.{}", std::process::id()));
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    if fs::rename(&tmp, target).is_err() {
        let _ = fs::remove_file(target);
        fs::rename(&tmp, target).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// Match the bridge resolver: specifying only TAVERN_DATA_DIR isolates web records too.
fn isolated_web_root(custom: Option<&Path>, explicit: Option<PathBuf>) -> Option<PathBuf> {
    explicit.or_else(|| custom.map(|base| base.join("web")))
}

fn resolve_tavern_root() -> Result<PathBuf, String> {
    if let Ok(env_root) = std::env::var("TAVERN_ROOT") {
        let p = PathBuf::from(env_root);
        if is_valid_root(&p) {
            return Ok(p);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent();
        for _ in 0..6 {
            if let Some(dir) = cur {
                if is_valid_root(dir) {
                    return Ok(dir.to_path_buf());
                }
                cur = dir.parent();
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        let mut cur = Some(cwd.as_path());
        for _ in 0..5 {
            if let Some(dir) = cur {
                if is_valid_root(dir) {
                    return Ok(dir.to_path_buf());
                }
                cur = dir.parent();
            }
        }
    }
    Err("未能定位霜庭酒馆安装根目录（未找到 SillyTavern/server.js 与 tavern-kit/qq/server.mjs）。".into())
}

fn is_valid_root(dir: &Path) -> bool {
    dir.join("SillyTavern\\server.js").is_file() && dir.join("tavern-kit\\qq\\server.mjs").is_file()
}

fn resolve_node_exe(root: &Path) -> Result<PathBuf, String> {
    for candidate in [
        root.join("runtime\\node\\node.exe"),
        root.join("node\\node.exe"),
    ] {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let cand = dir.join("node.exe");
            if cand.is_file() {
                return Ok(cand);
            }
        }
    }
    Err("未在本机找到 Node.js (node.exe)，请先安装 Node.js 22+ 或使用内置运行时的发行版。".into())
}

fn rotate_boot_metrics(dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut metrics: Vec<(SystemTime, String, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("");
            name.starts_with("boot-metrics-tauri-") && name.ends_with(".json")
        })
        .filter_map(|p| {
            let mtime = p.metadata().ok()?.modified().ok()?;
            let name = p.file_name()?.to_str()?.to_string();
            Some((mtime, name, p))
        })
        .collect();
    metrics.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    for (_, _, old) in metrics.into_iter().skip(keep) {
        let _ = fs::remove_file(old);
    }
}

fn rotate_logs(dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut logs: Vec<(SystemTime, PathBuf)> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.extension().and_then(|s| s.to_str()) == Some("log")
                && p.file_name().and_then(|s| s.to_str()) != Some("startup-latest.log")
        })
        .filter_map(|p| {
            let mtime = p.metadata().ok()?.modified().ok()?;
            Some((mtime, p))
        })
        .collect();
    logs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, old) in logs.into_iter().skip(keep) {
        let _ = fs::remove_file(old);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn native_first_slice_does_not_authorize_production_or_other_service_ports(){
        assert_eq!(super::native_workspace_allowed(false,Some("production")).unwrap(),false);
        assert_eq!(super::native_workspace_allowed(true,Some("synthetic")).unwrap(),true);
        assert!(super::native_workspace_allowed(true,Some("production")).is_err());
        assert!(super::native_workspace_allowed(true,None).is_err());
        let p=super::native_workspace_ports(19283);
        assert_eq!((p.web,p.worker,p.gateway,p.bridge,p.comfy,p.voice,p.onebot),(19283,0,0,0,0,0,0));
        let launch=super::native_workspace_url(p.web,"fixture-ticket");
        assert_eq!(launch,"http://127.0.0.1:19283/native/#launch=fixture-ticket");
        assert!(!launch.contains('?'));
    }

    use super::*;

    #[test]
    fn isolated_web_root_never_falls_through_to_the_legacy_profile() {
        let qa = Path::new("synthetic-qa");
        let explicit = PathBuf::from("explicit-web");
        assert_eq!(isolated_web_root(Some(qa), None), Some(qa.join("web")));
        assert_eq!(isolated_web_root(Some(qa), Some(explicit.clone())), Some(explicit));
        assert_eq!(isolated_web_root(None, None), None);
    }

    #[test]
    fn bind_first_detects_free_and_occupied_ports() {
        let blocker = TcpListener::bind("127.0.0.1:0").unwrap();
        let busy_port = blocker.local_addr().unwrap().port();
        assert_eq!(inspect_port("worker", busy_port, false), PortIdentity::OccupiedOther);

        let mut used = HashSet::new();
        used.insert(busy_port);
        let fallback = allocate_free_port(&used).unwrap();
        assert_ne!(fallback, busy_port);
        assert_eq!(inspect_port("worker", fallback, false), PortIdentity::Free);
        drop(blocker);
    }

    #[test]
    fn atomic_write_persists_runtime_and_prefs() {
        let tmp = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("test-tmp-{}", std::process::id()));
        fs::create_dir_all(&tmp).expect("create temp dir");
        let prefs = DesktopPrefs {
            close_to_tray: false,
        };
        save_desktop_prefs(&tmp, &prefs);
        let loaded = load_desktop_prefs(&tmp);
        assert!(!loaded.close_to_tray);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn env_port_override_rejects_privileged_or_invalid_values() {
        std::env::set_var("TAVERN_TEST_BAD_PORT", "80");
        assert!(env_port_override("TAVERN_TEST_BAD_PORT").is_err());
        std::env::set_var("TAVERN_TEST_OK_PORT", "39100");
        assert_eq!(env_port_override("TAVERN_TEST_OK_PORT").unwrap(), Some(39100));
        std::env::remove_var("TAVERN_TEST_BAD_PORT");
        std::env::remove_var("TAVERN_TEST_OK_PORT");
    }

    #[test]
    fn boot_status_defaults_heavy_engines_to_dormant() {
        let b = BootStatus::default();
        let comfy = b.services.iter().find(|s| s.id == "comfyui").unwrap();
        let voice = b.services.iter().find(|s| s.id == "voice").unwrap();
        assert_eq!(comfy.state, "dormant");
        assert_eq!(voice.state, "dormant");
    }

    #[test]
    fn supervisor_token_auth_and_whitelist_guard() {
        let tmp_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("test-sup-{}", std::process::id()));
        fs::create_dir_all(tmp_root.join("SillyTavern")).unwrap();
        fs::create_dir_all(tmp_root.join("tavern-kit\\qq")).unwrap();
        fs::write(tmp_root.join("SillyTavern\\server.js"), "// stub").unwrap();
        fs::write(tmp_root.join("tavern-kit\\qq\\server.mjs"), "// stub").unwrap();
        std::env::set_var("TAVERN_ROOT", &tmp_root);
        let mgr = Arc::new(ServiceManager::new().expect("ServiceManager"));
        std::env::remove_var("TAVERN_ROOT");

        let sup_port = mgr.start_supervisor_server().expect("start supervisor");
        // Missing token -> 403
        let unauth = local_http::request(sup_port, "GET", "/internal/services/status", None, None, 1000).unwrap();
        assert_eq!(unauth.status, 403);

        // Authorized status -> 200
        let auth_val = format!("Bearer {}", mgr.supervisor_token);
        let ok = local_http::request_with_headers(
            sup_port,
            "GET",
            "/internal/services/status",
            &[("Authorization", auth_val.as_str())],
            None,
            1000,
        )
        .unwrap();
        assert_eq!(ok.status, 200);

        // Disallowed service ID -> 400
        let bad_id = local_http::request_with_headers(
            sup_port,
            "POST",
            "/internal/services/ensure",
            &[("Authorization", auth_val.as_str())],
            Some("{\"serviceId\":\"sillytavern\"}"),
            1000,
        )
        .unwrap();
        assert_eq!(bad_id.status, 400);

        // Uninstalled voice -> 503 with explicit uninstalled status
        let uninst = local_http::request_with_headers(
            sup_port,
            "POST",
            "/internal/services/ensure",
            &[("Authorization", auth_val.as_str())],
            Some("{\"serviceId\":\"voice\",\"waitReady\":true}"),
            1000,
        )
        .unwrap();
        assert_eq!(uninst.status, 503);
        assert!(uninst.body.contains("uninstalled"));

        // Delayed split-write TCP request (reproduces Windows inherited-nonblocking accept race)
        {
            let mut sock = TcpStream::connect(("127.0.0.1", sup_port)).expect("connect");
            let _ = sock.set_read_timeout(Some(Duration::from_secs(2)));
            std::thread::sleep(Duration::from_millis(80));
            let part1 = format!("GET /internal/services/status HTTP/1.1\r\nHost: 127.0.0.1:{sup_port}\r\n");
            let part2 = format!("Authorization: {auth_val}\r\nConnection: close\r\n\r\n");
            sock.write_all(part1.as_bytes()).unwrap();
            sock.flush().unwrap();
            std::thread::sleep(Duration::from_millis(25));
            sock.write_all(part2.as_bytes()).unwrap();
            sock.flush().unwrap();
            let mut resp = String::new();
            sock.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 200 OK"), "delayed request failed: {resp}");
        }

        // Reject foreign Host header (DNS rebinding guard) and oversized Content-Length (413)
        {
            let mut sock = TcpStream::connect(("127.0.0.1", sup_port)).expect("connect");
            let _ = sock.set_read_timeout(Some(Duration::from_secs(2)));
            let req = format!("GET /internal/services/status HTTP/1.1\r\nHost: evil.example\r\nAuthorization: {auth_val}\r\nConnection: close\r\n\r\n");
            sock.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            sock.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 403 Forbidden"), "expected 403 on bad host: {resp}");
        }
        {
            let mut sock = TcpStream::connect(("127.0.0.1", sup_port)).expect("connect");
            let _ = sock.set_read_timeout(Some(Duration::from_secs(2)));
            let req = format!("POST /internal/services/ensure HTTP/1.1\r\nHost: 127.0.0.1:{sup_port}\r\nAuthorization: {auth_val}\r\nContent-Length: 999999\r\nConnection: close\r\n\r\n");
            sock.write_all(req.as_bytes()).unwrap();
            let mut resp = String::new();
            sock.read_to_string(&mut resp).unwrap();
            assert!(resp.starts_with("HTTP/1.1 413 Payload Too Large"), "expected 413 on huge body: {resp}");
        }

        mgr.shutting_down.store(true, Ordering::SeqCst);
        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn random_tokens_are_unique_and_64_hex_chars() {
        let a = generate_random_token();
        let b = generate_random_token();
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert_ne!(a, b);
        assert!(constant_time_eq(&a, &a));
        assert!(!constant_time_eq(&a, &b));
    }

    #[test]
    fn boot_metrics_rotation_keeps_latest_20_and_preserves_other_files() {
        let tmp = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("test-rot-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("last-exit.json"), "{}").unwrap();
        fs::write(tmp.join("user-note.json"), "keep").unwrap();
        for i in 0..25u32 {
            let f = tmp.join(format!("boot-metrics-tauri-1-{i:04}.json"));
            fs::write(&f, format!("{{\"i\":{i}}}")).unwrap();
            std::thread::sleep(Duration::from_millis(5));
        }
        rotate_boot_metrics(&tmp, 20);
        let kept: Vec<String> = fs::read_dir(&tmp)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter_map(|e| e.file_name().into_string().ok())
            .collect();
        let boot_files: Vec<&String> = kept
            .iter()
            .filter(|n| n.starts_with("boot-metrics-tauri-"))
            .collect();
        assert_eq!(boot_files.len(), 20);
        assert!(kept.iter().any(|n| n == "last-exit.json"));
        assert!(kept.iter().any(|n| n == "user-note.json"));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn exit_summary_records_managed_external_and_na_port_fields() {
        let tmp_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("test-exit-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp_root);
        fs::create_dir_all(tmp_root.join("SillyTavern")).unwrap();
        fs::create_dir_all(tmp_root.join("tavern-kit\\qq")).unwrap();
        fs::write(tmp_root.join("SillyTavern\\server.js"), "// stub").unwrap();
        fs::write(tmp_root.join("tavern-kit\\qq\\server.mjs"), "// stub").unwrap();
        std::env::set_var("TAVERN_ROOT", &tmp_root);
        std::env::set_var("TAVERN_DATA_DIR", tmp_root.join("isolated"));
        let mgr = ServiceManager::new().expect("ServiceManager");
        std::env::remove_var("TAVERN_ROOT");
        std::env::remove_var("TAVERN_DATA_DIR");

        // Simulate one tray hide before full shutdown, plus an external reused gateway and a portless managed helper.
        mgr.record_tray_hide();
        mgr.external_services.lock().unwrap().insert("gateway".into());
        mgr.external_services.lock().unwrap().insert("qq-external".into());
        mgr.shutdown();

        let last_exit: Value = serde_json::from_str(
            &fs::read_to_string(mgr.logs_dir.join("last-exit.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(last_exit["exitMode"], "full");
        assert_eq!(last_exit["externalPreserved"], 2);
        assert_eq!(last_exit["pendingWrites"], 0);
        let items = last_exit["items"].as_array().unwrap();
        let gw = items.iter().find(|v| v["name"] == "gateway").unwrap();
        assert_eq!(gw["managed"], false);
        assert_eq!(gw["outcome"], "external_preserved");
        assert_eq!(gw["portReleased"], "n/a");
        let qq_ext = items.iter().find(|v| v["name"] == "qq-external").unwrap();
        assert_eq!(qq_ext["port"], "n/a");
        assert_eq!(qq_ext["portReleased"], "n/a");

        let boot_metrics: Value = serde_json::from_str(
            &fs::read_to_string(mgr.logs_dir.join(format!("boot-metrics-{}.json", mgr.run_id))).unwrap(),
        )
        .unwrap();
        assert_eq!(boot_metrics["trayHideCount"], 1);
        assert_eq!(boot_metrics["exitSummary"]["exitMode"], "full");
        assert_eq!(boot_metrics["exitSummary"]["externalPreserved"], 2);
        let _ = fs::remove_dir_all(&tmp_root);
    }

    #[test]
    fn csprng_tokens_are_unique_and_safe_launcher_rejects_shells_and_temp() {
        let a = generate_random_token();
        let b = generate_random_token();
        assert_eq!(a.len(), 64);
        assert_eq!(b.len(), 64);
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));

        assert!(is_safe_launcher_exe(Path::new(r"C:\Apps\LuckyLilliaBot\llbot.exe")));
        assert!(!is_safe_launcher_exe(Path::new(r"C:\Windows\System32\cmd.exe")));
        assert!(!is_safe_launcher_exe(Path::new(r"C:\Program Files\PowerShell\7\pwsh.exe")));
        assert!(!is_safe_launcher_exe(Path::new(r"C:\Users\alice\AppData\Local\Temp\evil.exe")));
        assert!(!is_safe_launcher_exe(Path::new(r"C:\Apps\script.bat")));
    }
}
