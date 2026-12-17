// AstaMesh desktop (Tauri 2 / Rust).
//
// Shell ramping di atas webview sistem: UI adalah build apps/web yang sama,
// engine default jarak jauh (https://mesh.astastore.id). Mode engine lokal
// menjalankan engine AstaMesh sebagai sidecar (Node terpin + dist server)
// dan menunjuk UI ke http://127.0.0.1:<port>; bila sidecar gagal sehat,
// aplikasi jatuh ke engine jarak jauh dengan pemberitahuan jujur.
use serde::{Deserialize, Serialize};
use std::fs;
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

mod muse_login;
mod proxy_relay;
mod remote_input;

const REMOTE_ENGINE_URL: &str = "https://mesh.astastore.id";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum EngineMode {
    Remote,
    Local,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Settings {
    #[serde(default = "default_mode")]
    engine_mode: EngineMode,
}

fn default_mode() -> EngineMode {
    EngineMode::Remote
}

impl Default for Settings {
    fn default() -> Self {
        Self { engine_mode: EngineMode::Remote }
    }
}

struct EngineState {
    mode: EngineMode,
    engine_url: String,
    child: Option<CommandChild>,
    pending_token: Option<String>,
}

struct AppState {
    engine: Mutex<EngineState>,
}

fn settings_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("settings.json")
}

fn load_settings(app: &AppHandle) -> Settings {
    fs::read_to_string(settings_path(app))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, settings: &Settings) {
    let path = settings_path(app);
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if let Ok(raw) = serde_json::to_string_pretty(settings) {
        let _ = fs::write(path, raw);
    }
}

fn free_port() -> std::io::Result<u16> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    Ok(listener.local_addr()?.port())
}

fn load_or_create_passphrase(app: &AppHandle) -> String {
    let dir = app.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("."));
    let _ = fs::create_dir_all(&dir);
    let file = dir.join("engine-passphrase.txt");
    if let Ok(existing) = fs::read_to_string(&file) {
        let trimmed = existing.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }
    let pass = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let _ = fs::write(&file, &pass);
    pass
}

/// Path verbatim Windows (`\\?\C:\…`) dari resource_dir membuat Node gagal
/// me-resolve entry utama (EISDIR lstat 'C:'). Buang prefiksnya.
fn strip_verbatim(path: PathBuf) -> PathBuf {
    let raw = path.to_string_lossy().to_string();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path
}

fn engine_healthy(url: &str) -> bool {
    ureq::get(&format!("{url}/api/health"))
        .timeout(Duration::from_secs(2))
        .call()
        .map(|res| res.status() == 200)
        .unwrap_or(false)
}

/// Path browser Chromium untuk slot login Muse manual: hormati
/// ASTAMESH_MUSE_BROWSER_PATH bila disetel, selain itu deteksi instalasi
/// Chrome/Edge/Brave yang umum. Tanpa ini pengguna harus menyetel env var
/// sendiri, dan setx tidak terbaca aplikasi yang diluncurkan dari
/// Explorer/tray sampai logoff — login manual gagal di percobaan pertama.
pub(crate) fn detect_browser_path() -> Option<String> {
    if let Ok(path) = std::env::var("ASTAMESH_MUSE_BROWSER_PATH") {
        let trimmed = path.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    let candidates: &[&str] = if cfg!(windows) {
        &[
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
        ]
    } else {
        &[
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/brave-browser",
            "/usr/bin/microsoft-edge",
        ]
    };
    candidates
        .iter()
        .find(|path| PathBuf::from(path).exists())
        .map(|path| path.to_string())
}

/// Mulai sidecar engine lokal; kembalikan URL lokal bila sehat dalam 30 dtk.
fn start_local_engine(app: &AppHandle) -> Result<(String, CommandChild), String> {
    let resource_dir = strip_verbatim(app.path().resource_dir().map_err(|e| e.to_string())?);
    let server_entry = resource_dir.join("server").join("dist").join("main.js");
    if !server_entry.exists() {
        return Err(format!("engine lokal tidak ditemukan di {}", server_entry.display()));
    }
    let data_dir = strip_verbatim(app.path().app_data_dir().map_err(|e| e.to_string())?);
    fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let port = free_port().map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:{port}");

    let mut envs = vec![
        ("PORT".to_string(), port.to_string()),
        ("ASTAMESH_DB".to_string(), data_dir.join("astamesh.db").to_string_lossy().to_string()),
        ("ASTAMESH_PASSPHRASE".to_string(), load_or_create_passphrase(app)),
        ("ASTAMESH_WEB_DIST".to_string(), resource_dir.join("web-dist").to_string_lossy().to_string()),
        ("NODE_PATH".to_string(), resource_dir.join("server").join("node_modules").to_string_lossy().to_string()),
    ];
    // Slot login Muse manual aktif secara bawaan di engine lokal (listener
    // loopback + gerbang pemilik di server tetap berlaku). Pengguna dapat
    // mematikannya dengan ASTAMESH_MUSE_MANUAL_LOCAL=0.
    let manual_local = std::env::var("ASTAMESH_MUSE_MANUAL_LOCAL").unwrap_or_else(|_| "1".to_string());
    envs.push(("ASTAMESH_MUSE_MANUAL_LOCAL".to_string(), manual_local));
    if let Some(browser) = detect_browser_path() {
        envs.push(("ASTAMESH_MUSE_BROWSER_PATH".to_string(), browser));
    }

    let (mut rx, child) = app
        .shell()
        .sidecar("astamesh-node")
        .map_err(|e| e.to_string())?
        .args([server_entry.to_string_lossy().to_string()])
        .envs(envs)
        .spawn()
        .map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => println!("[engine] {}", String::from_utf8_lossy(&line).trim()),
                CommandEvent::Stderr(line) => eprintln!("[engine] {}", String::from_utf8_lossy(&line).trim()),
                _ => {}
            }
        }
    });

    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while std::time::Instant::now() < deadline {
        if engine_healthy(&url) {
            return Ok((url, child));
        }
        std::thread::sleep(Duration::from_millis(300));
    }
    let _ = child.kill();
    Err("engine lokal tidak kunjung sehat dalam 30 detik".to_string())
}

fn stop_local_engine(state: &AppState) {
    if let Ok(mut engine) = state.engine.lock() {
        if let Some(child) = engine.child.take() {
            let _ = child.kill();
        }
    }
}

/// Skrip penyuntik URL engine ke localStorage UI (token sesi dipertahankan).
fn engine_injection_script(engine_url: &str) -> String {
    format!(
        r#"try {{ var k = 'astamesh.connection'; var c = {{}}; try {{ c = JSON.parse(localStorage.getItem(k) || '{{}}'); }} catch (e) {{}} c.baseUrl = {url:?}; if (!c.token) c.token = ''; localStorage.setItem(k, JSON.stringify(c)); }} catch (e) {{}}"#,
        url = engine_url
    )
}

fn apply_engine_url(app: &AppHandle, engine_url: &str) {
    if let Some(window) = app.get_webview_window("main") {
        let script = format!("{}\nwindow.location.reload();", engine_injection_script(engine_url));
        let _ = window.eval(&script);
    }
}

fn app_index_url() -> Url {
    #[cfg(windows)]
    let raw = "http://tauri.localhost/index.html";
    #[cfg(not(windows))]
    let raw = "tauri://localhost/index.html";
    Url::parse(raw).expect("app url valid")
}

fn navigation_allowed(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => matches!(
            url.host_str(),
            Some("tauri.localhost" | "localhost" | "127.0.0.1" | "mesh.astastore.id" | "accounts.google.com" | "challenges.cloudflare.com")
        ),
        _ => false,
    }
}

/// Token sesi dari fragment callback Google (#token=ams_…), bila ada.
fn fragment_token(url: &Url) -> Option<String> {
    let fragment = url.fragment()?;
    for pair in fragment.split('&') {
        if let Some(token) = pair.strip_prefix("token=") {
            if token.starts_with("ams_") {
                return Some(token.to_string());
            }
        }
    }
    None
}

fn build_main_window(app: &AppHandle, engine_url: &str) -> tauri::Result<()> {
    let nav_app = app.clone();
    let load_app = app.clone();
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("AstaMesh")
        .inner_size(1440.0, 900.0)
        .min_inner_size(900.0, 600.0)
        .initialization_script(&engine_injection_script(engine_url))
        .on_navigation(move |url| {
            // Callback Google mendarat di origin mesh dengan #token=…:
            // ambil tokennya, kembali ke UI bundel, token disuntikkan
            // saat halaman selesai dimuat (on_page_load).
            if url.host_str() == Some("mesh.astastore.id") {
                if let Some(token) = fragment_token(url) {
                    if let Ok(mut engine) = nav_app.state::<AppState>().engine.lock() {
                        engine.pending_token = Some(token);
                    }
                    if let Some(w) = nav_app.get_webview_window("main") {
                        let _ = w.navigate(app_index_url());
                    }
                    return false;
                }
            }
            if navigation_allowed(url) {
                return true;
            }
            use tauri_plugin_opener::OpenerExt;
            let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
            false
        })
        .on_page_load(move |window, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            let pending = {
                let state = load_app.state::<AppState>();
                let mut engine = match state.engine.lock() {
                    Ok(e) => e,
                    Err(_) => return,
                };
                engine.pending_token.take().map(|t| (t, engine.engine_url.clone()))
            };
            if let Some((token, url)) = pending {
                let script = format!(
                    r#"try {{ var k = 'astamesh.connection'; localStorage.setItem(k, JSON.stringify({{ baseUrl: {url:?}, token: {token:?} }})); window.location.reload(); }} catch (e) {{}}"#
                );
                let _ = window.eval(&script);
            }
        })
        .build()?;

    let close_app = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            // Tutup jendela = sembunyi ke tray; keluar lewat menu tray.
            api.prevent_close();
            if let Some(w) = close_app.get_webview_window("main") {
                let _ = w.hide();
            }
        }
    });
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn set_engine_mode(app: &AppHandle, mode: EngineMode) {
    let state = app.state::<AppState>();
    let current = state.engine.lock().map(|e| e.mode).unwrap_or(EngineMode::Remote);
    if current == mode {
        return;
    }
    stop_local_engine(&state);
    let (url, child, fell_back) = match mode {
        EngineMode::Remote => (REMOTE_ENGINE_URL.to_string(), None, false),
        EngineMode::Local => match start_local_engine(app) {
            Ok((url, child)) => (url, Some(child), false),
            Err(err) => {
                app.dialog()
                    .message(format!(
                        "Engine lokal gagal dimulai ({err}). AstaMesh memakai engine jarak jauh {REMOTE_ENGINE_URL}."
                    ))
                    .title("Engine lokal gagal")
                    .show(|_| {});
                (REMOTE_ENGINE_URL.to_string(), None, true)
            }
        },
    };
    let effective_mode = if fell_back { EngineMode::Remote } else { mode };
    if let Ok(mut engine) = state.engine.lock() {
        engine.mode = effective_mode;
        engine.engine_url = url.clone();
        engine.child = child;
    }
    save_settings(app, &Settings { engine_mode: effective_mode });
    apply_engine_url(app, &url);
}

#[derive(Serialize)]
struct EngineInfo {
    mode: EngineMode,
    url: String,
    local_running: bool,
}

#[tauri::command]
fn get_engine_info(state: tauri::State<'_, AppState>) -> EngineInfo {
    let engine = state.engine.lock().expect("engine state");
    EngineInfo { mode: engine.mode, url: engine.engine_url.clone(), local_running: engine.child.is_some() }
}

#[tauri::command]
fn set_engine_mode_command(app: AppHandle, local: bool) {
    set_engine_mode(&app, if local { EngineMode::Local } else { EngineMode::Remote });
}

fn build_tray(app: &AppHandle, mode: EngineMode) -> tauri::Result<()> {
    let open_item = MenuItemBuilder::with_id("open", "Buka AstaMesh").build(app)?;
    let local_item = CheckMenuItemBuilder::with_id("engine-local", "Engine lokal")
        .checked(mode == EngineMode::Local)
        .build(app)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Keluar").build(app)?;
    let menu = Menu::with_items(app, &[&open_item, &local_item, &separator, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("AstaMesh")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main_window(app),
            "engine-local" => {
                let state = app.state::<AppState>();
                let current = state.engine.lock().map(|e| e.mode).unwrap_or(EngineMode::Remote);
                set_engine_mode(app, if current == EngineMode::Local { EngineMode::Remote } else { EngineMode::Local });
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }
    builder.build(app)?;
    Ok(())
}

#[derive(serde::Serialize)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

/// Cek pembaruan dari endpoint engine (manifest unduhan). None = sudah terbaru.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await {
        Ok(Some(update)) => Ok(Some(UpdateInfo {
            version: update.version.clone(),
            notes: update.body.clone(),
        })),
        Ok(None) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Unduh + pasang pembaruan lalu mulai ulang aplikasi (data dir sama,
/// sesi login tetap). Bila tidak ada pembaruan, tidak melakukan apa-apa.
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<bool, String> {
    use tauri_plugin_updater::UpdaterExt;
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await {
        Ok(Some(update)) => {
            update
                .download_and_install(|_, _| {}, || {})
                .await
                .map_err(|e| e.to_string())?;
            app.restart();
        }
        Ok(None) => Ok(false),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState {
            engine: Mutex::new(EngineState {
                mode: EngineMode::Remote,
                engine_url: REMOTE_ENGINE_URL.to_string(),
                child: None,
                pending_token: None,
            }),
        })
        .manage(muse_login::MuseLoginState::default())
        .manage(remote_input::RemoteControlState::default())
        .invoke_handler(tauri::generate_handler![
            get_engine_info,
            set_engine_mode_command,
            muse_login::muse_login_cookies,
            muse_login::muse_login_cancel,
            muse_login::muse_profile_sync,
            remote_input::set_remote_control,
            remote_input::remote_input,
            check_update,
            install_update
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let settings = load_settings(&handle);
            let (url, child, effective_mode) = match settings.engine_mode {
                EngineMode::Remote => (REMOTE_ENGINE_URL.to_string(), None, EngineMode::Remote),
                EngineMode::Local => match start_local_engine(&handle) {
                    Ok((url, child)) => (url, Some(child), EngineMode::Local),
                    Err(err) => {
                        handle
                            .dialog()
                            .message(format!(
                                "Engine lokal gagal dimulai ({err}). AstaMesh memakai engine jarak jauh {REMOTE_ENGINE_URL}."
                            ))
                            .title("Engine lokal gagal")
                            .show(|_| {});
                        (REMOTE_ENGINE_URL.to_string(), None, EngineMode::Remote)
                    }
                },
            };
            {
                let state = handle.state::<AppState>();
                let mut engine = state.engine.lock().expect("engine state");
                engine.mode = effective_mode;
                engine.engine_url = url.clone();
                engine.child = child;
            }
            build_main_window(&handle, &url)?;
            build_tray(&handle, effective_mode)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building AstaMesh")
        .run(|app, event| {
            if let RunEvent::ExitRequested { .. } = event {
                stop_local_engine(&app.state::<AppState>());
            }
        });
}
