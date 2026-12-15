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

// ---------- proxy akun (diambil aplikasi langsung dari engine) ----------

#[derive(Debug, Clone)]
pub struct NativeProxy {
    pub protocol: String,
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

/// Argumen browser untuk login ber-proxy. Chromium hanya bicara ke
/// relay SOCKS5 lokal tanpa auth (127.0.0.1 = IP literal, tidak
/// butuh DNS); relay yang mengautentikasi ke upstream http/socks5.
/// Aturan MAP * ~NOTFOUND tetap aman: hostname target diteruskan
/// Chromium ke relay sebagai ATYP domain dan di-resolve upstream,
/// bukan resolver lokal. Kredensial tidak pernah masuk argv.
fn proxy_browser_args(relay_port: u16) -> Vec<String> {
    vec![
        format!("--proxy-server=socks5://127.0.0.1:{relay_port}"),
        "--proxy-bypass-list=localhost,127.0.0.1,::1".to_string(),
        "--disable-quic".to_string(),
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp".to_string(),
        "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1".to_string(),
    ]
}

/// Nyalakan relay + buktikan upstream bisa mencapai muse.ai
/// sebelum browser dibuka (fail-closed: gagal = login tidak dibuka).
fn start_proxy_relay(proxy: &NativeProxy) -> Result<crate::proxy_relay::ProxyRelay, String> {
    let relay = crate::proxy_relay::ProxyRelay::start(crate::proxy_relay::UpstreamProxy {
        protocol: proxy.protocol.clone(),
        host: proxy.host.clone(),
        port: proxy.port,
        username: proxy.username.clone(),
        password: proxy.password.clone(),
    })?;
    if let Err(kind) = relay.test_connect("muse.ai", 443) {
        relay.stop();
        return Err(kind.message().to_string());
    }
    Ok(relay)
}

fn parse_native_proxy(body: &str) -> Result<Option<NativeProxy>, String> {
    let value: serde_json::Value =
        serde_json::from_str(body).map_err(|_| "Respons proxy engine tidak valid.".to_string())?;
    let mode = value.get("mode").and_then(|v| v.as_str()).unwrap_or("");
    if mode != "proxy" {
        return Ok(None);
    }
    let proxy = value
        .get("proxy")
        .filter(|p| !p.is_null())
        .ok_or_else(|| "Proxy akun belum terkonfigurasi (proxy_unreachable). Atur profil proxy di halaman Agent.".to_string())?;
    let protocol = proxy.get("protocol").and_then(|v| v.as_str()).unwrap_or("http").to_string();
    if protocol != "http" && protocol != "socks5" {
        return Err("Protokol proxy tidak didukung.".to_string());
    }
    let host = proxy.get("host").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let port = proxy.get("port").and_then(|v| v.as_u64()).unwrap_or(0);
    if host.is_empty() || port == 0 || port > 65535 {
        return Err("Proxy akun tidak valid (proxy_unreachable).".to_string());
    }
    Ok(Some(NativeProxy {
        protocol,
        host,
        port: port as u16,
        username: proxy.get("username").and_then(|v| v.as_str()).unwrap_or("").to_string(),
        password: proxy.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string(),
    }))
}

/// Ambil proxy teresolusi akun dari engine dengan token sesi pemilik.
/// Gagal = fail-closed: login tidak dibuka tanpa proxy.
fn fetch_native_proxy(engine_url: &str, token: &str, account_id: &str) -> Result<Option<NativeProxy>, String> {
    let url = format!(
        "{}/api/muse-accounts/{}/proxy-for-native",
        engine_url.trim_end_matches('/'),
        account_id
    );
    let response = ureq::get(&url)
        .timeout(Duration::from_secs(15))
        .set("Authorization", &format!("Bearer {token}"))
        .call();
    match response {
        Ok(res) => {
            let body = res.into_string().map_err(|_| "Respons proxy engine tidak valid.".to_string())?;
            parse_native_proxy(&body)
        }
        Err(ureq::Error::Status(_, res)) => {
            let body = res.into_string().unwrap_or_default();
            let message = serde_json::from_str::<serde_json::Value>(&body)
                .ok()
                .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(|s| s.to_string()))
                .unwrap_or_else(|| "Proxy akun tidak bisa diambil dari engine.".to_string());
            Err(message)
        }
        Err(_) => Err("Proxy akun tidak bisa diambil dari engine (proxy_unreachable).".to_string()),
    }
}

fn resolve_native_proxy(
    engine_url: Option<&str>,
    token: Option<&str>,
    account_id: &str,
) -> Result<Option<NativeProxy>, String> {
    match (engine_url, token) {
        (Some(url), Some(tok)) if !url.is_empty() && !tok.is_empty() => {
            fetch_native_proxy(url, tok, account_id)
        }
        _ => Ok(None),
    }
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

fn parse_cookies_value(value: &serde_json::Value) -> Option<Vec<NativeCookie>> {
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
    Some(cookies)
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
        return parse_cookies_value(&value);
    }
    None
}

fn cdp_send(socket: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>, id: i64, method: &str, params: serde_json::Value) -> Result<(), String> {
    let payload = serde_json::json!({ "id": id, "method": method, "params": params });
    socket
        .send(tungstenite::Message::Text(payload.to_string().into()))
        .map_err(|_| "Koneksi DevTools terputus.".to_string())
}

/// Sesi CDP persisten untuk login ber-proxy: navigasi dimulai sesudah
/// Fetch aktif, cookie dipoll pada koneksi yang sama. Autentikasi
/// upstream ditangani relay lokal, jadi Fetch.authRequired sumber
/// Proxy seharusnya tidak muncul; handler dipertahankan sebagai
/// pertahanan berlapis.
fn cdp_proxy_login_session(
    ws_url: &str,
    proxy: &NativeProxy,
    cancelled: &dyn Fn() -> bool,
    child_gone: &dyn Fn() -> bool,
    deadline: Instant,
) -> Result<Vec<NativeCookie>, String> {
    let (mut socket, _) = tungstenite::connect(ws_url).map_err(|_| "Koneksi DevTools gagal.".to_string())?;
    if let tungstenite::stream::MaybeTlsStream::Plain(stream) = socket.get_mut() {
        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    }
    let mut next_id: i64 = 10;
    let mut send = |socket: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>, method: &str, params: serde_json::Value| -> Result<i64, String> {
        next_id += 1;
        cdp_send(socket, next_id, method, params)?;
        Ok(next_id)
    };
    send(&mut socket, "Fetch.enable", serde_json::json!({ "handleAuthRequests": true }))?;
    send(&mut socket, "Page.enable", serde_json::json!({}))?;
    send(&mut socket, "Page.navigate", serde_json::json!({ "url": LOGIN_URL }))?;

    let mut auth_attempts: HashMap<String, u32> = HashMap::new();
    let mut cookie_request: Option<i64> = None;
    let mut last_cookie_poll = Instant::now() - POLL_INTERVAL;
    loop {
        if cancelled() {
            return Err("Login Muse dibatalkan.".to_string());
        }
        if child_gone() {
            return Err("Jendela login ditutup sebelum selesai.".to_string());
        }
        if Instant::now() > deadline {
            return Err("Login belum selesai dalam 10 menit. Coba lagi.".to_string());
        }
        if cookie_request.is_none() && last_cookie_poll.elapsed() >= POLL_INTERVAL {
            last_cookie_poll = Instant::now();
            cookie_request = Some(send(&mut socket, "Network.getAllCookies", serde_json::json!({}))?);
        }
        let msg = match socket.read() {
            Ok(m) => m,
            Err(tungstenite::Error::Io(e))
                if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return Err("Koneksi DevTools terputus.".to_string()),
        };
        let text = match msg {
            tungstenite::Message::Text(t) => t.to_string(),
            tungstenite::Message::Ping(p) => {
                let _ = socket.send(tungstenite::Message::Pong(p));
                continue;
            }
            _ => continue,
        };
        let value: serde_json::Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if let Some(id) = value.get("id").and_then(|v| v.as_i64()) {
            if cookie_request == Some(id) {
                cookie_request = None;
                if let Some(cookies) = parse_cookies_value(&value) {
                    if has_hatch_session(&cookies) {
                        return Ok(cookies);
                    }
                }
            }
            continue;
        }
        match value.get("method").and_then(|v| v.as_str()) {
            Some("Fetch.authRequired") => {
                let params = value.get("params").cloned().unwrap_or(serde_json::Value::Null);
                let request_id = params.get("requestId").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let source = params
                    .get("authChallenge")
                    .and_then(|c| c.get("source"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if source == "Proxy" {
                    let attempts = auth_attempts.entry(request_id.clone()).or_insert(0);
                    *attempts += 1;
                    if *attempts > 3 {
                        return Err("Autentikasi proxy ditolak (proxy_auth_failed). Periksa profil proxy lalu coba lagi.".to_string());
                    }
                    send(&mut socket, "Fetch.continueWithAuth", serde_json::json!({
                        "requestId": request_id,
                        "authChallengeResponse": {
                            "response": "ProvideCredentials",
                            "username": proxy.username,
                            "password": proxy.password,
                        }
                    }))?;
                } else {
                    send(&mut socket, "Fetch.continueWithAuth", serde_json::json!({
                        "requestId": request_id,
                        "authChallengeResponse": { "response": "Default" }
                    }))?;
                }
            }
            Some("Fetch.requestPaused") => {
                let request_id = value
                    .get("params")
                    .and_then(|p| p.get("requestId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                send(&mut socket, "Fetch.continueRequest", serde_json::json!({ "requestId": request_id }))?;
            }
            _ => {}
        }
    }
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
    proxy: Option<&NativeProxy>,
) -> Result<Vec<NativeCookie>, String> {
    let profile = profile_dir(app, account_id)?;
    fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(profile.join("DevToolsActivePort"));
    kill_child(state, account_id);

    // Relay lokal dinyalakan (dan upstream dibuktikan) sebelum
    // browser dibuka; relay hidup selama sesi login lalu dimatikan.
    let relay = match proxy {
        Some(proxy) => Some(start_proxy_relay(proxy)?),
        None => None,
    };

    let mut command = Command::new(browser);
    command
        .arg(format!("--user-data-dir={}", profile.to_string_lossy()))
        .arg("--remote-debugging-port=0")
        .arg("--no-first-run")
        .arg("--no-default-browser-check");
    if let Some(relay) = &relay {
        // Navigasi dimulai dari about:blank agar sesi CDP aktif
        // sebelum halaman muse.ai dimuat lewat relay.
        for arg in proxy_browser_args(relay.port()) {
            command.arg(arg);
        }
        command.arg("about:blank");
    } else {
        command.arg(LOGIN_URL);
    }
    let child = command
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
    let cancelled = || state.cancelled.lock().map(|c| c.contains(account_id)).unwrap_or(false);
    let result = (|| -> Result<Vec<NativeCookie>, String> {
        if let Some(proxy) = proxy {
            // Tunggu endpoint DevTools siap, lalu satu sesi CDP persisten.
            loop {
                if cancelled() {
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
                        return cdp_proxy_login_session(
                            &ws_url,
                            proxy,
                            &cancelled,
                            &|| child_exited(state, account_id),
                            deadline,
                        );
                    }
                }
                std::thread::sleep(POLL_INTERVAL);
            }
        }
        loop {
            if cancelled() {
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
    // Upstream gagal di tengah sesi: pesan relay lebih jujur daripada
    // "jendela ditutup" (user menutup halaman error proxy).
    let result = match (result, relay.as_ref().and_then(|r| r.last_error())) {
        (Err(_), Some(kind)) => Err(kind.message().to_string()),
        (result, _) => result,
    };
    if let Some(relay) = relay {
        relay.stop();
    }
    if let Ok(mut cancelled) = state.cancelled.lock() {
        cancelled.remove(account_id);
    }
    result
}

// ---------- cadangan tanpa Chrome/Edge: jendela webview Tauri ----------

fn login_via_webview(app: &AppHandle, account_id: &str, proxy: Option<&NativeProxy>) -> Result<Vec<NativeCookie>, String> {
    let label = format!("muse-login-{account_id}");
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("muse-login-webview")
        .join(account_id);
    // Jalur cadangan webview juga lewat relay lokal yang sama:
    // WebView2 tidak bisa auth SOCKS5 dan aturan anti-bocor DNS
    // memblokir hostname upstream, persis seperti Chrome sistem.
    let relay = match proxy {
        Some(proxy) => Some(start_proxy_relay(proxy)?),
        None => None,
    };
    let proxy_args = relay.as_ref().map(|r| proxy_browser_args(r.port()).join(" "));

    let build_app = app.clone();
    let build_label = label.clone();
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    app.run_on_main_thread(move || {
        let mut builder = WebviewWindowBuilder::new(
            &build_app,
            &build_label,
            WebviewUrl::External(Url::parse(LOGIN_URL).expect("url login valid")),
        )
        .title("Login Muse")
        .inner_size(1100.0, 800.0)
        .data_directory(data_dir);
        if let Some(args) = proxy_args {
            builder = builder.additional_browser_args(&args);
        }
        let result = builder.build().map(|_| ()).map_err(|e| e.to_string());
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    let opened = rx
        .recv_timeout(Duration::from_secs(15))
        .map_err(|_| "Jendela login gagal dibuka.".to_string())
        .and_then(|r| r);
    if let Err(err) = opened {
        if let Some(relay) = relay {
            relay.stop();
        }
        return Err(err);
    }

    let url = Url::parse(LOGIN_URL).expect("url login valid");
    let deadline = Instant::now() + LOGIN_TIMEOUT;
    let result = (|| -> Result<Vec<NativeCookie>, String> {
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
    })();
    if let Some(relay) = relay {
        relay.stop();
    }
    result
}

// ---------- perintah Tauri ----------

#[tauri::command]
pub async fn muse_login_cookies(
    app: AppHandle,
    _state: tauri::State<'_, MuseLoginState>,
    account_id: String,
    engine_url: Option<String>,
    token: Option<String>,
) -> Result<Vec<NativeCookie>, String> {
    validate_account_id(&account_id)?;
    let app_clone = app.clone();
    // State tidak bisa dipindah ke blocking thread; ambil referensi
    // lewat AppHandle di dalam closure.
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<MuseLoginState>();
        // Proxy akun diambil aplikasi langsung dari engine (fail-closed:
        // gagal mengambil = login tidak dibuka tanpa proxy).
        let proxy = resolve_native_proxy(engine_url.as_deref(), token.as_deref(), &account_id)?;
        if let Some(browser) = crate::detect_browser_path() {
            login_via_system_browser(&app_clone, &state, &account_id, &browser, proxy.as_ref())
        } else {
            login_via_webview(&app_clone, &account_id, proxy.as_ref())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argumen_browser_menunjuk_relay_lokal() {
        // Chromium hanya bicara ke relay 127.0.0.1 tanpa auth; host
        // upstream dan kredensial tidak pernah masuk argv, jadi
        // aturan MAP * ~NOTFOUND tidak lagi memblokir proxy.
        let args = proxy_browser_args(43123);
        assert_eq!(args[0], "--proxy-server=socks5://127.0.0.1:43123");
        assert!(args.iter().any(|a| a == "--proxy-bypass-list=localhost,127.0.0.1,::1"));
        assert!(args.iter().any(|a| a == "--disable-quic"));
        assert!(args
            .iter()
            .any(|a| a == "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"));
        assert!(args.iter().any(|a| a
            == "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"));
        for arg in &args {
            assert!(!arg.contains("proxies.example.com"), "host upstream bocor ke argv: {arg}");
            assert!(!arg.contains("rahasia"), "password bocor ke argv: {arg}");
            assert!(!arg.contains("rotator"), "username bocor ke argv: {arg}");
        }
    }

    #[test]
    fn parse_proxy_native() {
        let direct = parse_native_proxy(r#"{"mode":"direct","proxy":null}"#).unwrap();
        assert!(direct.is_none());
        let ok = parse_native_proxy(
            r#"{"mode":"proxy","proxy":{"protocol":"http","host":"127.0.0.1","port":8443,"username":"u","password":"p"}}"#,
        )
        .unwrap()
        .unwrap();
        assert_eq!(ok.port, 8443);
        assert_eq!(ok.username, "u");
        // Mode proxy tanpa konfigurasi = fail-closed.
        assert!(parse_native_proxy(r#"{"mode":"proxy","proxy":null}"#).is_err());
        assert!(parse_native_proxy("bukan json").is_err());
    }
}
