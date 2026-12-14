// Login Muse lokal di aplikasi desktop.
//
// Browser login hidup di perangkat user: aplikasi membuka Chrome/Edge
// sistem dengan direktori profil khusus per akun dan membaca cookie
// sesi lewat DevTools Protocol (Network.getAllCookies). Cookie hanya
// diserahkan ke UI untuk diimpor ke engine (session-import) — tidak
// pernah dicatat atau ditampilkan. Bila cookie ditolak server,
// profil browser yang sama dapat disinkronkan (profile-sync) sebagai
// cadangan. Tanpa Chrome/Edge, jendela webview Tauri dipakai untuk
// login (cookie terbaca, tetapi profilnya tidak portabel).
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

const LOGIN_URL: &str = "https://muse.ai/";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const POLL_INTERVAL: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCookie {
    pub name: String,
    pub value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub domain: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub http_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secure: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub same_site: Option<String>,
}

#[derive(Default)]
pub struct MuseLoginState {
    children: Mutex<HashMap<String, Child>>,
    cancelled: Mutex<HashSet<String>>,
}

fn validate_account_id(account_id: &str) -> Result<(), String> {
    if account_id.is_empty()
        || account_id.len() > 64
        || !account_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("ID akun tidak valid.".to_string());
    }
    Ok(())
}

fn profile_dir(app: &AppHandle, account_id: &str) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(base.join("muse-login").join(account_id))
}

fn has_hatch_session(cookies: &[NativeCookie]) -> bool {
    cookies.iter().any(|c| c.name == "hatch_sess" && !c.value.is_empty())
}

fn is_muse_domain(domain: &str) -> bool {
    let d = domain.trim_start_matches('.').to_lowercase();
    d == "muse.ai" || d.ends_with(".muse.ai") || d.ends_with("meta.com") || d.ends_with("facebook.com")
}

// ---------- jalur utama: Chrome/Edge sistem + CDP ----------

fn read_devtools_port(profile: &Path) -> Option<u16> {
    let raw = fs::read_to_string(profile.join("DevToolsActivePort")).ok()?;
    raw.lines().next()?.trim().parse().ok()
}

fn cdp_page_ws_url(port: u16) -> Option<String> {
    let body = ureq::get(&format!("http://127.0.0.1:{port}/json/list"))
        .timeout(Duration::from_secs(3))
        .call()
        .ok()?
        .into_string()
        .ok()?;
    let targets: serde_json::Value = serde_json::from_str(&body).ok()?;
    for target in targets.as_array()? {
        if target.get("type").and_then(|v| v.as_str()) == Some("page") {
            if let Some(url) = target.get("webSocketDebuggerUrl").and_then(|v| v.as_str()) {
                return Some(url.to_string());
            }
        }
    }
    None
}

fn cdp_all_cookies(ws_url: &str) -> Option<Vec<NativeCookie>> {
    let (mut socket, _) = tungstenite::connect(ws_url).ok()?;
    socket
        .send(tungstenite::Message::Text(
            r#"{"id":1,"method":"Network.getAllCookies"}"#.to_string().into(),
        ))
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        let msg = socket.read().ok()?;
        let text = match msg {
            tungstenite::Message::Text(t) => t.to_string(),
            _ => continue,
        };
        let value: serde_json::Value = serde_json::from_str(&text).ok()?;
        if value.get("id").and_then(|v| v.as_i64()) != Some(1) {
            continue;
        }
        let cookies = value
            .get("result")?
            .get("cookies")?
            .as_array()?
            .iter()
            .filter_map(|c| {
                let name = c.get("name")?.as_str()?.to_string();
                let value = c.get("value")?.as_str()?.to_string();
                let domain = c.get("domain").and_then(|v| v.as_str()).map(|s| s.to_string());
                if let Some(d) = &domain {
                    if !is_muse_domain(d) {
                        return None;
                    }
                }
                Some(NativeCookie {
                    name,
                    value,
                    domain,
                    path: c.get("path").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    expires: c.get("expires").and_then(|v| v.as_f64()).filter(|e| *e > 0.0),
                    http_only: c.get("httpOnly").and_then(|v| v.as_bool()),
                    secure: c.get("secure").and_then(|v| v.as_bool()),
                    same_site: c.get("sameSite").and_then(|v| v.as_str()).map(|s| s.to_string()),
                })
            })
            .collect::<Vec<_>>();
        return Some(cookies);
    }
    None
}

fn kill_child(state: &MuseLoginState, account_id: &str) {
    if let Ok(mut children) = state.children.lock() {
        if let Some(mut child) = children.remove(account_id) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn child_exited(state: &MuseLoginState, account_id: &str) -> bool {
    if let Ok(mut children) = state.children.lock() {
        if let Some(child) = children.get_mut(account_id) {
            return matches!(child.try_wait(), Ok(Some(_)));
        }
    }
    true
}

fn login_via_system_browser(
    app: &AppHandle,
    state: &MuseLoginState,
    account_id: &str,
    browser: &str,
) -> Result<Vec<NativeCookie>, String> {
    let profile = profile_dir(app, account_id)?;
    fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(profile.join("DevToolsActivePort"));
    kill_child(state, account_id);

    let child = Command::new(browser)
        .arg(format!("--user-data-dir={}", profile.to_string_lossy()))
        .arg("--remote-debugging-port=0")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg(LOGIN_URL)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Browser login gagal dibuka: {e}"))?;
    state
        .children
        .lock()
        .map_err(|_| "status login rusak".to_string())?
        .insert(account_id.to_string(), child);

    let deadline = Instant::now() + LOGIN_TIMEOUT;
    let result = (|| -> Result<Vec<NativeCookie>, String> {
        loop {
            if state.cancelled.lock().map(|c| c.contains(account_id)).unwrap_or(false) {
                return Err("Login Muse dibatalkan.".to_string());
            }
            if child_exited(state, account_id) {
                return Err("Jendela login ditutup sebelum selesai.".to_string());
            }
            if Instant::now() > deadline {
                return Err("Login belum selesai dalam 10 menit. Coba lagi.".to_string());
            }
            if let Some(port) = read_devtools_port(&profile) {
                if let Some(ws_url) = cdp_page_ws_url(port) {
                    if let Some(cookies) = cdp_all_cookies(&ws_url) {
                        if has_hatch_session(&cookies) {
                            return Ok(cookies);
                        }
                    }
                }
            }
            std::thread::sleep(POLL_INTERVAL);
        }
    })();

    // Sukses: tutup browser agar profil bersih untuk sinkron cadangan.
    // Gagal/batal: browser juga ditutup — sesi parsial tetap di profil.
    kill_child(state, account_id);
    if let Ok(mut cancelled) = state.cancelled.lock() {
        cancelled.remove(account_id);
    }
    result
}

// ---------- cadangan tanpa Chrome/Edge: jendela webview Tauri ----------

fn login_via_webview(app: &AppHandle, account_id: &str) -> Result<Vec<NativeCookie>, String> {
    let label = format!("muse-login-{account_id}");
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("muse-login-webview")
        .join(account_id);
    let build_app = app.clone();
    let build_label = label.clone();
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    app.run_on_main_thread(move || {
        let result = WebviewWindowBuilder::new(
            &build_app,
            &build_label,
            WebviewUrl::External(Url::parse(LOGIN_URL).expect("url login valid")),
        )
        .title("Login Muse")
        .inner_size(1100.0, 800.0)
        .data_directory(data_dir)
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string());
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(15))
        .map_err(|_| "Jendela login gagal dibuka.".to_string())??;

    let url = Url::parse(LOGIN_URL).expect("url login valid");
    let deadline = Instant::now() + LOGIN_TIMEOUT;
    loop {
        let window = match app.get_webview_window(&label) {
            Some(w) => w,
            None => return Err("Jendela login ditutup sebelum selesai.".to_string()),
        };
        if Instant::now() > deadline {
            let _ = window.close();
            return Err("Login belum selesai dalam 10 menit. Coba lagi.".to_string());
        }
        if let Ok(cookies) = window.cookies_for_url(url.clone()) {
            let mapped: Vec<NativeCookie> = cookies
                .iter()
                .filter(|c| c.domain().map(is_muse_domain).unwrap_or(true))
                .map(|c| NativeCookie {
                    name: c.name().to_string(),
                    value: c.value().to_string(),
                    domain: c.domain().map(|d| d.to_string()),
                    path: c.path().map(|p| p.to_string()),
                    expires: match c.expires() {
                        Some(tauri::webview::cookie::Expiration::DateTime(dt)) => {
                            Some(dt.unix_timestamp() as f64)
                        }
                        _ => None,
                    },
                    http_only: c.http_only(),
                    secure: c.secure(),
                    same_site: c.same_site().map(|s| format!("{s:?}")),
                })
                .collect();
            if has_hatch_session(&mapped) {
                let _ = window.close();
                return Ok(mapped);
            }
        }
        std::thread::sleep(POLL_INTERVAL);
    }
}

// ---------- perintah Tauri ----------

#[tauri::command]
pub async fn muse_login_cookies(
    app: AppHandle,
    _state: tauri::State<'_, MuseLoginState>,
    account_id: String,
) -> Result<Vec<NativeCookie>, String> {
    validate_account_id(&account_id)?;
    let app_clone = app.clone();
    // State tidak bisa dipindah ke blocking thread; ambil referensi
    // lewat AppHandle di dalam closure.
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<MuseLoginState>();
        if let Some(browser) = crate::detect_browser_path() {
            login_via_system_browser(&app_clone, &state, &account_id, &browser)
        } else {
            login_via_webview(&app_clone, &account_id)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn muse_login_cancel(state: tauri::State<'_, MuseLoginState>, account_id: String) {
    if validate_account_id(&account_id).is_err() {
        return;
    }
    if let Ok(mut cancelled) = state.cancelled.lock() {
        cancelled.insert(account_id.clone());
    }
    kill_child(&state, &account_id);
}

const SKIP_DIRS: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "Crashpad",
    "ShaderCache",
    "GrShaderCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "component_crx_cache",
    "extensions_crx_cache",
];
const SKIP_FILES: &[&str] = &[
    "SingletonLock",
    "SingletonCookie",
    "SingletonSocket",
    "lockfile",
    "DevToolsActivePort",
];

fn append_profile_dir(
    builder: &mut tar::Builder<flate2::write::GzEncoder<fs::File>>,
    root: &Path,
    dir: &Path,
) -> Result<(), String> {
    let entries = fs::read_dir(dir).map_err(|e| e.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let rel = path.strip_prefix(root).map_err(|e| e.to_string())?.to_path_buf();
        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            builder.append_dir(&rel, &path).map_err(|e| e.to_string())?;
            append_profile_dir(builder, root, &path)?;
        } else if file_type.is_file() {
            if SKIP_FILES.contains(&name.as_str()) {
                continue;
            }
            builder.append_path_with_name(&path, &rel).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn muse_profile_sync(
    app: AppHandle,
    account_id: String,
    engine_url: String,
    token: String,
) -> Result<String, String> {
    validate_account_id(&account_id)?;
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<MuseLoginState>();
        kill_child(&state, &account_id);
        std::thread::sleep(Duration::from_millis(800));
        let profile = profile_dir(&app_clone, &account_id)?;
        if !profile.join("Default").exists() && !profile.join("Local State").exists() {
            return Err("Profil login aplikasi belum ada. Login dulu lewat tombol Login Muse.".to_string());
        }
        let archive_path = std::env::temp_dir().join(format!("astamesh-profile-{account_id}.tar.gz"));
        let file = fs::File::create(&archive_path).map_err(|e| e.to_string())?;
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::fast());
        let mut builder = tar::Builder::new(encoder);
        append_profile_dir(&mut builder, &profile, &profile)?;
        let encoder = builder.into_inner().map_err(|e| e.to_string())?;
        encoder.finish().map_err(|e| e.to_string())?;

        let url = format!(
            "{}/api/muse-accounts/{}/profile-sync",
            engine_url.trim_end_matches('/'),
            account_id
        );
        let mut reader = fs::File::open(&archive_path).map_err(|e| e.to_string())?;
        let response = ureq::post(&url)
            .timeout(Duration::from_secs(180))
            .set("Authorization", &format!("Bearer {token}"))
            .set("Content-Type", "application/gzip")
            .send(&mut reader);
        let _ = fs::remove_file(&archive_path);
        match response {
            Ok(res) => {
                let mut body = String::new();
                let _ = res.into_reader().read_to_string(&mut body);
                Ok(body)
            }
            Err(ureq::Error::Status(_, res)) => {
                let mut body = String::new();
                let _ = res.into_reader().read_to_string(&mut body);
                let message = serde_json::from_str::<serde_json::Value>(&body)
                    .ok()
                    .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(|s| s.to_string()))
                    .unwrap_or_else(|| "Sinkron profil ditolak server.".to_string());
                Err(message)
            }
            Err(err) => Err(format!("Sinkron profil gagal: {err}")),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
