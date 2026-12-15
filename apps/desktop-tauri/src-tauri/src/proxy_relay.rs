// Relay proxy lokal untuk login Muse di aplikasi desktop.
//
// Chromium tidak bisa mengautentikasi SOCKS5 user/pass, dan aturan
// --host-resolver-rules=MAP * ~NOTFOUND (anti bocor DNS) membuat
// Chromium gagal me-resolve hostname proxy upstream itu sendiri.
// Solusinya meniru bridge server: Chromium diarahkan ke relay
// SOCKS5 tanpa auth di 127.0.0.1 (IP literal, tidak butuh DNS),
// relay yang membuka koneksi upstream dan mengautentikasi:
// - upstream http  -> CONNECT + Proxy-Authorization Basic
// - upstream socks5 -> handshake SOCKS5 user/pass
// Nama host target diteruskan apa adanya ke upstream (ATYP domain
// pada SOCKS5, hostname pada CONNECT), jadi DNS target tidak pernah
// di-resolve resolver lokal. Kredensial hanya hidup di memori relay:
// tidak masuk argv browser dan tidak dicatat di log. Fail-closed:
// upstream gagal = koneksi ditolak, tidak ada jalur direct.
use std::io::{self, Read, Write};
use std::net::{IpAddr, Shutdown, TcpListener, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_CONNECT_HEAD: usize = 16_384;

#[derive(Debug, Clone)]
pub struct UpstreamProxy {
    pub protocol: String, // "http" | "socks5"
    pub host: String,
    pub port: u16,
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelayErrorKind {
    AuthFailed,
    Unreachable,
}

impl RelayErrorKind {
    pub fn message(&self) -> &'static str {
        match self {
            RelayErrorKind::AuthFailed => {
                "Autentikasi proxy ditolak (proxy_auth_failed). Periksa username/password profil proxy lalu coba lagi."
            }
            RelayErrorKind::Unreachable => {
                "Proxy tidak terjangkau (proxy_unreachable). Periksa host/port profil proxy lalu coba lagi."
            }
        }
    }
}

pub struct ProxyRelay {
    port: u16,
    upstream: UpstreamProxy,
    shutdown: Arc<AtomicBool>,
    last_error: Arc<Mutex<Option<RelayErrorKind>>>,
    accept_thread: Option<thread::JoinHandle<()>>,
}

impl ProxyRelay {
    /// Bind relay di 127.0.0.1 port acak dan mulai menerima koneksi.
    pub fn start(upstream: UpstreamProxy) -> Result<ProxyRelay, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .map_err(|_| "Relay proxy lokal gagal dibuka.".to_string())?;
        let port = listener
            .local_addr()
            .map_err(|_| "Relay proxy lokal gagal dibuka.".to_string())?
            .port();
        let shutdown = Arc::new(AtomicBool::new(false));
        let last_error = Arc::new(Mutex::new(None));
        let accept_shutdown = Arc::clone(&shutdown);
        let accept_error = Arc::clone(&last_error);
        let accept_upstream = upstream.clone();
        let accept_thread = thread::spawn(move || {
            for stream in listener.incoming() {
                if accept_shutdown.load(Ordering::SeqCst) {
                    break;
                }
                match stream {
                    Ok(client) => {
                        let upstream = accept_upstream.clone();
                        let last_error = Arc::clone(&accept_error);
                        thread::spawn(move || handle_client(client, &upstream, &last_error));
                    }
                    Err(_) => {
                        if accept_shutdown.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                }
            }
        });
        Ok(ProxyRelay {
            port,
            upstream,
            shutdown,
            last_error,
            accept_thread: Some(accept_thread),
        })
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// Bukti fail-closed sebelum browser dibuka: target harus bisa
    /// dicapai lewat upstream (handshake penuh, lalu ditutup).
    pub fn test_connect(&self, host: &str, port: u16) -> Result<(), RelayErrorKind> {
        let (stream, _leftover) = connect_upstream(&self.upstream, host, port)?;
        let _ = stream.shutdown(Shutdown::Both);
        Ok(())
    }

    pub fn last_error(&self) -> Option<RelayErrorKind> {
        self.last_error.lock().ok().and_then(|e| *e)
    }

    pub fn stop(mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        // Bangunkan accept loop yang sedang menunggu koneksi.
        let _ = TcpStream::connect(("127.0.0.1", self.port));
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for ProxyRelay {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        let _ = TcpStream::connect(("127.0.0.1", self.port));
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
    }
}

// ------------------------------------------------------------ upstream

fn connect_tcp(host: &str, port: u16) -> Result<TcpStream, RelayErrorKind> {
    let addrs: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|_| RelayErrorKind::Unreachable)?
        .collect();
    if addrs.is_empty() {
        return Err(RelayErrorKind::Unreachable);
    }
    let mut last_err = RelayErrorKind::Unreachable;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
            Ok(stream) => {
                let _ = stream.set_read_timeout(Some(HANDSHAKE_TIMEOUT));
                let _ = stream.set_write_timeout(Some(HANDSHAKE_TIMEOUT));
                let _ = stream.set_nodelay(true);
                return Ok(stream);
            }
            Err(_) => last_err = RelayErrorKind::Unreachable,
        }
    }
    Err(last_err)
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// CONNECT HTTP ke upstream; sisa byte sesudah header dikembalikan
/// agar tidak hilang saat splice dimulai.
fn connect_http_upstream(
    upstream: &UpstreamProxy,
    target_host: &str,
    target_port: u16,
) -> Result<(TcpStream, Vec<u8>), RelayErrorKind> {
    let mut stream = connect_tcp(&upstream.host, upstream.port)?;
    let authority = format!("{target_host}:{target_port}");
    let auth = if upstream.username.is_empty() {
        String::new()
    } else {
        let token =
            base64_encode(format!("{}:{}", upstream.username, upstream.password).as_bytes());
        format!("Proxy-Authorization: Basic {token}\r\n")
    };
    let request = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\n{auth}Proxy-Connection: keep-alive\r\n\r\n"
    );
    stream
        .write_all(request.as_bytes())
        .map_err(|_| RelayErrorKind::Unreachable)?;
    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 2048];
    let head_end = loop {
        if let Some(pos) = find_subslice(&buffer, b"\r\n\r\n") {
            break pos + 4;
        }
        if buffer.len() > MAX_CONNECT_HEAD {
            return Err(RelayErrorKind::Unreachable);
        }
        let read = stream
            .read(&mut chunk)
            .map_err(|_| RelayErrorKind::Unreachable)?;
        if read == 0 {
            return Err(RelayErrorKind::Unreachable);
        }
        buffer.extend_from_slice(&chunk[..read]);
    };
    let head = String::from_utf8_lossy(&buffer[..head_end]).to_string();
    let status: u32 = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    match status {
        200 => Ok((stream, buffer[head_end..].to_vec())),
        407 => Err(RelayErrorKind::AuthFailed),
        _ => Err(RelayErrorKind::Unreachable),
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn socks_address(target_host: &str, target_port: u16) -> Result<Vec<u8>, RelayErrorKind> {
    let mut out = Vec::new();
    match target_host.parse::<IpAddr>() {
        Ok(IpAddr::V4(ip)) => {
            out.push(1);
            out.extend_from_slice(&ip.octets());
        }
        Ok(IpAddr::V6(ip)) => {
            out.push(4);
            out.extend_from_slice(&ip.octets());
        }
        Err(_) => {
            let bytes = target_host.as_bytes();
            if bytes.is_empty() || bytes.len() > 255 {
                return Err(RelayErrorKind::Unreachable);
            }
            out.push(3);
            out.push(bytes.len() as u8);
            out.extend_from_slice(bytes);
        }
    }
    out.extend_from_slice(&target_port.to_be_bytes());
    Ok(out)
}

/// Handshake SOCKS5 ke upstream (auth user/pass bila ada), CONNECT
/// dengan nama host apa adanya agar DNS target di-resolve upstream.
fn connect_socks5_upstream(
    upstream: &UpstreamProxy,
    target_host: &str,
    target_port: u16,
) -> Result<(TcpStream, Vec<u8>), RelayErrorKind> {
    let mut stream = connect_tcp(&upstream.host, upstream.port)?;
    let has_auth = !upstream.username.is_empty();
    let greeting: &[u8] = if has_auth { &[5, 2, 0, 2] } else { &[5, 1, 0] };
    stream
        .write_all(greeting)
        .map_err(|_| RelayErrorKind::Unreachable)?;
    let mut reply = [0u8; 2];
    stream
        .read_exact(&mut reply)
        .map_err(|_| RelayErrorKind::Unreachable)?;
    if reply[0] != 5 {
        return Err(RelayErrorKind::Unreachable);
    }
    match reply[1] {
        0 => {}
        2 => {
            let user = upstream.username.as_bytes();
            let pass = upstream.password.as_bytes();
            if user.len() > 255 || pass.len() > 255 {
                return Err(RelayErrorKind::AuthFailed);
            }
            let mut auth = Vec::with_capacity(3 + user.len() + pass.len());
            auth.push(1);
            auth.push(user.len() as u8);
            auth.extend_from_slice(user);
            auth.push(pass.len() as u8);
            auth.extend_from_slice(pass);
            stream
                .write_all(&auth)
                .map_err(|_| RelayErrorKind::Unreachable)?;
            let mut auth_reply = [0u8; 2];
            stream
                .read_exact(&mut auth_reply)
                .map_err(|_| RelayErrorKind::Unreachable)?;
            if auth_reply[1] != 0 {
                return Err(RelayErrorKind::AuthFailed);
            }
        }
        _ => return Err(RelayErrorKind::AuthFailed),
    }
    let mut request = vec![5, 1, 0];
    request.extend_from_slice(&socks_address(target_host, target_port)?);
    stream
        .write_all(&request)
        .map_err(|_| RelayErrorKind::Unreachable)?;
    let mut head = [0u8; 4];
    stream
        .read_exact(&mut head)
        .map_err(|_| RelayErrorKind::Unreachable)?;
    if head[0] != 5 || head[1] != 0 {
        return Err(RelayErrorKind::Unreachable);
    }
    // Lewati BND.ADDR + BND.PORT sesuai ATYP.
    match head[3] {
        1 => {
            let mut rest = [0u8; 6];
            stream
                .read_exact(&mut rest)
                .map_err(|_| RelayErrorKind::Unreachable)?;
        }
        3 => {
            let mut len = [0u8; 1];
            stream
                .read_exact(&mut len)
                .map_err(|_| RelayErrorKind::Unreachable)?;
            let mut rest = vec![0u8; len[0] as usize + 2];
            stream
                .read_exact(&mut rest)
                .map_err(|_| RelayErrorKind::Unreachable)?;
        }
        4 => {
            let mut rest = [0u8; 18];
            stream
                .read_exact(&mut rest)
                .map_err(|_| RelayErrorKind::Unreachable)?;
        }
        _ => return Err(RelayErrorKind::Unreachable),
    }
    Ok((stream, Vec::new()))
}

fn connect_upstream(
    upstream: &UpstreamProxy,
    target_host: &str,
    target_port: u16,
) -> Result<(TcpStream, Vec<u8>), RelayErrorKind> {
    if upstream.protocol == "socks5" {
        connect_socks5_upstream(upstream, target_host, target_port)
    } else {
        connect_http_upstream(upstream, target_host, target_port)
    }
}

// -------------------------------------------------------- sisi Chromium

fn socks_reply(stream: &mut TcpStream, rep: u8) {
    let _ = stream.write_all(&[5, rep, 0, 1, 0, 0, 0, 0, 0, 0]);
    let _ = stream.flush();
}

fn read_target(stream: &mut TcpStream) -> Option<(String, u16)> {
    let mut head = [0u8; 4];
    stream.read_exact(&mut head).ok()?;
    if head[0] != 5 {
        return None;
    }
    if head[1] != 1 {
        socks_reply(stream, 7); // command not supported
        return None;
    }
    let host = match head[3] {
        1 => {
            let mut ip = [0u8; 4];
            stream.read_exact(&mut ip).ok()?;
            IpAddr::from(ip).to_string()
        }
        3 => {
            let mut len = [0u8; 1];
            stream.read_exact(&mut len).ok()?;
            let mut name = vec![0u8; len[0] as usize];
            stream.read_exact(&mut name).ok()?;
            String::from_utf8(name).ok()?
        }
        4 => {
            let mut ip = [0u8; 16];
            stream.read_exact(&mut ip).ok()?;
            IpAddr::from(ip).to_string()
        }
        _ => {
            socks_reply(stream, 8); // address type not supported
            return None;
        }
    };
    let mut port = [0u8; 2];
    stream.read_exact(&mut port).ok()?;
    Some((host, u16::from_be_bytes(port)))
}

fn splice(client: TcpStream, upstream: TcpStream) {
    let _ = client.set_read_timeout(None);
    let _ = client.set_write_timeout(None);
    let _ = upstream.set_read_timeout(None);
    let _ = upstream.set_write_timeout(None);
    let mut client_read = match client.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    };
    let mut upstream_write = match upstream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    };
    let upstream_shutdown = upstream_write.try_clone().ok();
    let up_thread = thread::spawn(move || {
        let _ = io::copy(&mut client_read, &mut upstream_write);
        let _ = upstream_write.shutdown(Shutdown::Write);
    });
    let mut upstream_read = upstream;
    let mut client_write = client;
    let _ = io::copy(&mut upstream_read, &mut client_write);
    let _ = client_write.shutdown(Shutdown::Both);
    if let Some(s) = upstream_shutdown {
        let _ = s.shutdown(Shutdown::Both);
    }
    let _ = up_thread.join();
}

fn handle_client(
    mut client: TcpStream,
    upstream: &UpstreamProxy,
    last_error: &Arc<Mutex<Option<RelayErrorKind>>>,
) {
    let _ = client.set_read_timeout(Some(HANDSHAKE_TIMEOUT));
    let _ = client.set_write_timeout(Some(HANDSHAKE_TIMEOUT));
    let _ = client.set_nodelay(true);
    // Greeting SOCKS5: relay lokal selalu tanpa auth.
    let mut greeting = [0u8; 2];
    if client.read_exact(&mut greeting).is_err() || greeting[0] != 5 {
        return;
    }
    let mut methods = vec![0u8; greeting[1] as usize];
    if client.read_exact(&mut methods).is_err() {
        return;
    }
    if client.write_all(&[5, 0]).is_err() {
        return;
    }
    let (target_host, target_port) = match read_target(&mut client) {
        Some(target) => target,
        None => return,
    };
    match connect_upstream(upstream, &target_host, target_port) {
        Ok((upstream_stream, leftover)) => {
            socks_reply(&mut client, 0);
            if !leftover.is_empty() && client.write_all(&leftover).is_err() {
                return;
            }
            // Sisa byte dari Chromium tidak mungkin ada sebelum reply
            // SOCKS, jadi splice langsung aman.
            let _ = upstream_stream.set_nodelay(true);
            splice(client, upstream_stream);
        }
        Err(kind) => {
            if let Ok(mut slot) = last_error.lock() {
                *slot = Some(kind);
            }
            // Fail-closed: tolak koneksi, Chromium tidak punya jalur lain.
            socks_reply(&mut client, 5);
        }
    }
}

// ------------------------------------------------------------------ tes

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn spawn_echo() -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            for stream in listener.incoming() {
                if let Ok(mut s) = stream {
                    thread::spawn(move || {
                        let mut buf = [0u8; 1024];
                        loop {
                            match s.read(&mut buf) {
                                Ok(0) | Err(_) => break,
                                Ok(n) => {
                                    if s.write_all(&buf[..n]).is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                    });
                }
            }
        });
        port
    }

    /// Fixture proxy HTTP yang mewajibkan Proxy-Authorization benar.
    /// Mengembalikan (port, penerima baris CONNECT pertama).
    fn spawn_http_proxy(user: &str, pass: &str) -> (u16, mpsc::Receiver<String>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let expected = format!(
            "Basic {}",
            base64_encode(format!("{user}:{pass}").as_bytes())
        );
        let (tx, rx) = mpsc::channel::<String>();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut client) = stream else { continue };
                let expected = expected.clone();
                let tx = tx.clone();
                thread::spawn(move || {
                    let mut buffer: Vec<u8> = Vec::new();
                    let mut chunk = [0u8; 1024];
                    let head_end = loop {
                        if let Some(pos) = find_subslice(&buffer, b"\r\n\r\n") {
                            break pos + 4;
                        }
                        match client.read(&mut chunk) {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buffer.extend_from_slice(&chunk[..n]),
                        }
                    };
                    let head = String::from_utf8_lossy(&buffer[..head_end]).to_string();
                    let first_line = head.lines().next().unwrap_or("").to_string();
                    let _ = tx.send(first_line.clone());
                    let authed = head.lines().any(|l| {
                        l.to_lowercase().starts_with("proxy-authorization:")
                            && l.contains(&expected)
                    });
                    if !authed {
                        let _ = client.write_all(b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\nContent-Length: 0\r\n\r\n");
                        return;
                    }
                    // CONNECT host:port HTTP/1.1
                    let authority = first_line.split_whitespace().nth(1).unwrap_or("");
                    let (host, port) = match authority.rsplit_once(':') {
                        Some((h, p)) => (h.to_string(), p.parse::<u16>().unwrap_or(0)),
                        None => return,
                    };
                    let Ok(mut target) = TcpStream::connect((host.as_str(), port)) else {
                        return;
                    };
                    if client
                        .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                        .is_err()
                    {
                        return;
                    }
                    if buffer.len() > head_end {
                        let _ = target.write_all(&buffer[head_end..]);
                    }
                    let mut c2 = client.try_clone().unwrap();
                    let mut t2 = target.try_clone().unwrap();
                    thread::spawn(move || {
                        let _ = io::copy(&mut c2, &mut t2);
                        let _ = t2.shutdown(Shutdown::Write);
                    });
                    let _ = io::copy(&mut target, &mut client);
                });
            }
        });
        (port, rx)
    }

    /// Fixture proxy SOCKS5 yang mewajibkan auth user/pass benar.
    fn spawn_socks5_proxy(user: &str, pass: &str) -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let user = user.to_string();
        let pass = pass.to_string();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut client) = stream else { continue };
                let user = user.clone();
                let pass = pass.clone();
                thread::spawn(move || {
                    let mut greeting = [0u8; 2];
                    if client.read_exact(&mut greeting).is_err() {
                        return;
                    }
                    let mut methods = vec![0u8; greeting[1] as usize];
                    if client.read_exact(&mut methods).is_err() {
                        return;
                    }
                    if !methods.contains(&2) {
                        let _ = client.write_all(&[5, 0xFF]);
                        return;
                    }
                    if client.write_all(&[5, 2]).is_err() {
                        return;
                    }
                    let mut auth_head = [0u8; 2];
                    if client.read_exact(&mut auth_head).is_err() {
                        return;
                    }
                    let mut name = vec![0u8; auth_head[1] as usize];
                    if client.read_exact(&mut name).is_err() {
                        return;
                    }
                    let mut plen = [0u8; 1];
                    if client.read_exact(&mut plen).is_err() {
                        return;
                    }
                    let mut secret = vec![0u8; plen[0] as usize];
                    if client.read_exact(&mut secret).is_err() {
                        return;
                    }
                    if name != user.as_bytes() || secret != pass.as_bytes() {
                        let _ = client.write_all(&[1, 1]);
                        return;
                    }
                    if client.write_all(&[1, 0]).is_err() {
                        return;
                    }
                    let (host, port) = match read_target(&mut client) {
                        Some(t) => t,
                        None => return,
                    };
                    let Ok(mut target) = TcpStream::connect((host.as_str(), port)) else {
                        socks_reply(&mut client, 5);
                        return;
                    };
                    socks_reply(&mut client, 0);
                    let mut c2 = client.try_clone().unwrap();
                    let mut t2 = target.try_clone().unwrap();
                    thread::spawn(move || {
                        let _ = io::copy(&mut c2, &mut t2);
                        let _ = t2.shutdown(Shutdown::Write);
                    });
                    let _ = io::copy(&mut target, &mut client);
                });
            }
        });
        port
    }

    /// Klien SOCKS5 minimal meniru Chromium ke relay.
    fn socks_connect(relay_port: u16, host: &str, port: u16) -> io::Result<TcpStream> {
        let mut stream = TcpStream::connect(("127.0.0.1", relay_port))?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        stream.write_all(&[5, 1, 0])?;
        let mut reply = [0u8; 2];
        stream.read_exact(&mut reply)?;
        assert_eq!(reply, [5, 0], "relay harus memilih no-auth");
        let mut request = vec![5, 1, 0];
        request.extend_from_slice(&socks_address(host, port).unwrap());
        stream.write_all(&request)?;
        let mut head = [0u8; 4];
        stream.read_exact(&mut head)?;
        assert_eq!(head[0], 5);
        if head[1] != 0 {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionRefused,
                format!("REP {}", head[1]),
            ));
        }
        match head[3] {
            1 => {
                let mut rest = [0u8; 6];
                stream.read_exact(&mut rest)?;
            }
            3 => {
                let mut len = [0u8; 1];
                stream.read_exact(&mut len)?;
                let mut rest = vec![0u8; len[0] as usize + 2];
                stream.read_exact(&mut rest)?;
            }
            4 => {
                let mut rest = [0u8; 18];
                stream.read_exact(&mut rest)?;
            }
            _ => return Err(io::Error::new(io::ErrorKind::InvalidData, "ATYP balasan")),
        }
        Ok(stream)
    }

    fn echo_roundtrip(relay_port: u16, host: &str, echo_port: u16) {
        let mut stream = socks_connect(relay_port, host, echo_port).expect("koneksi relay");
        stream.write_all(b"ping-astamesh").unwrap();
        let mut buf = [0u8; 13];
        stream.read_exact(&mut buf).unwrap();
        assert_eq!(&buf, b"ping-astamesh");
    }

    #[test]
    fn base64_benar() {
        assert_eq!(base64_encode(b"user:pass"), "dXNlcjpwYXNz");
        assert_eq!(base64_encode(b"u:p"), "dTpw");
        assert_eq!(base64_encode(b""), "");
    }

    #[test]
    fn relay_http_auth_benar_meneruskan_hostname() {
        let echo = spawn_echo();
        let (proxy_port, connect_rx) = spawn_http_proxy("rotator", "rahasia");
        let relay = ProxyRelay::start(UpstreamProxy {
            protocol: "http".to_string(),
            host: "127.0.0.1".to_string(),
            port: proxy_port,
            username: "rotator".to_string(),
            password: "rahasia".to_string(),
        })
        .unwrap();
        relay
            .test_connect("localhost", echo)
            .expect("pre-flight harus lolos");
        echo_roundtrip(relay.port(), "localhost", echo);
        // Hostname diteruskan ke upstream (bukan hasil resolve lokal).
        let first = connect_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(
            first.starts_with(&format!("CONNECT localhost:{echo}")),
            "CONNECT: {first}"
        );
        relay.stop();
    }

    #[test]
    fn relay_http_auth_salah_fail_closed() {
        let echo = spawn_echo();
        let (proxy_port, _rx) = spawn_http_proxy("rotator", "rahasia");
        let relay = ProxyRelay::start(UpstreamProxy {
            protocol: "http".to_string(),
            host: "127.0.0.1".to_string(),
            port: proxy_port,
            username: "rotator".to_string(),
            password: "salah".to_string(),
        })
        .unwrap();
        assert_eq!(
            relay.test_connect("localhost", echo),
            Err(RelayErrorKind::AuthFailed)
        );
        assert!(socks_connect(relay.port(), "localhost", echo).is_err());
        assert_eq!(relay.last_error(), Some(RelayErrorKind::AuthFailed));
        relay.stop();
    }

    #[test]
    fn relay_socks5_auth_benar_dan_salah() {
        let echo = spawn_echo();
        let proxy_port = spawn_socks5_proxy("rotator", "rahasia");
        let relay = ProxyRelay::start(UpstreamProxy {
            protocol: "socks5".to_string(),
            host: "127.0.0.1".to_string(),
            port: proxy_port,
            username: "rotator".to_string(),
            password: "rahasia".to_string(),
        })
        .unwrap();
        relay
            .test_connect("localhost", echo)
            .expect("pre-flight socks5 lolos");
        echo_roundtrip(relay.port(), "localhost", echo);
        relay.stop();

        let relay = ProxyRelay::start(UpstreamProxy {
            protocol: "socks5".to_string(),
            host: "127.0.0.1".to_string(),
            port: proxy_port,
            username: "rotator".to_string(),
            password: "salah".to_string(),
        })
        .unwrap();
        assert_eq!(
            relay.test_connect("localhost", echo),
            Err(RelayErrorKind::AuthFailed)
        );
        assert!(socks_connect(relay.port(), "localhost", echo).is_err());
        relay.stop();
    }

    #[test]
    fn relay_upstream_mati_unreachable() {
        // Port 1 hampir pasti tidak ada listener.
        let relay = ProxyRelay::start(UpstreamProxy {
            protocol: "http".to_string(),
            host: "127.0.0.1".to_string(),
            port: 1,
            username: String::new(),
            password: String::new(),
        })
        .unwrap();
        assert_eq!(
            relay.test_connect("localhost", 443),
            Err(RelayErrorKind::Unreachable)
        );
        relay.stop();
    }
}
