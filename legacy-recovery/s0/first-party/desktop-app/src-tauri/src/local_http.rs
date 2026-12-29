use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::Value;

pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

/// Minimal loopback-only HTTP/1.1 client for 127.0.0.1 services.
/// Never reads system HTTP_PROXY variables and keeps binary size tiny.
pub fn request(
    port: u16,
    method: &str,
    path: &str,
    origin: Option<&str>,
    json_body: Option<&str>,
    timeout_ms: u64,
) -> Result<HttpResponse, String> {
    let mut headers = Vec::new();
    if let Some(org) = origin {
        headers.push(("Origin", org));
    }
    request_with_headers(port, method, path, &headers, json_body, timeout_ms)
}

pub fn request_with_headers(
    port: u16,
    method: &str,
    path: &str,
    extra_headers: &[(&str, &str)],
    json_body: Option<&str>,
    timeout_ms: u64,
) -> Result<HttpResponse, String> {
    let addr: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .map_err(|e| format!("invalid addr: {e}"))?;
    let connect_timeout = Duration::from_millis(timeout_ms.clamp(50, 350));
    let io_timeout = Duration::from_millis(timeout_ms.max(100));
    let mut stream = TcpStream::connect_timeout(&addr, connect_timeout)
        .map_err(|e| format!("connect 127.0.0.1:{port} failed: {e}"))?;
    let _ = stream.set_read_timeout(Some(io_timeout));
    let _ = stream.set_write_timeout(Some(io_timeout));

    let body_bytes = json_body.unwrap_or("").as_bytes();
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAccept: application/json, */*;q=0.1\r\n"
    );
    for (k, v) in extra_headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    if json_body.is_some() {
        req.push_str("Content-Type: application/json\r\n");
        req.push_str(&format!("Content-Length: {}\r\n", body_bytes.len()));
    }
    req.push_str("\r\n");

    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("write headers failed: {e}"))?;
    if !body_bytes.is_empty() {
        stream
            .write_all(body_bytes)
            .map_err(|e| format!("write body failed: {e}"))?;
    }
    let _ = stream.flush();

    // Cap response body to 2 MiB so a rogue server can never stall or OOM the supervisor.
    let mut raw = Vec::new();
    let mut limited = stream.take(2 * 1024 * 1024);
    let _ = limited.read_to_end(&mut raw);
    let text = String::from_utf8_lossy(&raw).to_string();
    let (head, body_raw) = match text.split_once("\r\n\r\n") {
        Some((h, b)) => (h, b),
        None => return Err("empty HTTP response".into()),
    };
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .unwrap_or(0);

    let is_chunked = head.lines().any(|l| {
        let low = l.to_ascii_lowercase();
        low.starts_with("transfer-encoding:") && low.contains("chunked")
    });
    let body = if is_chunked {
        decode_chunked(body_raw)
    } else {
        body_raw.to_string()
    };

    Ok(HttpResponse { status, body })
}

fn decode_chunked(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;
    while let Some((size_hex, after_size)) = rest.split_once("\r\n") {
        let trimmed = size_hex.split(';').next().unwrap_or("").trim();
        let Ok(len) = usize::from_str_radix(trimmed, 16) else { break };
        if len == 0 {
            break;
        }
        if after_size.len() < len {
            out.push_str(after_size);
            break;
        }
        out.push_str(&after_size[..len]);
        rest = after_size[len..].strip_prefix("\r\n").unwrap_or("");
    }
    out
}

pub fn head_or_get_ok(port: u16, path: &str, timeout_ms: u64) -> bool {
    request(port, "HEAD", path, None, None, timeout_ms)
        .map(|r| r.status >= 200 && r.status < 400)
        .unwrap_or_else(|_| {
            request(port, "GET", path, None, None, timeout_ms)
                .map(|r| r.status >= 200 && r.status < 400)
                .unwrap_or(false)
        })
}

pub fn probe_json(port: u16, path: &str, timeout_ms: u64) -> Option<Value> {
    let res = request(port, "GET", path, None, None, timeout_ms).ok()?;
    if res.status < 200 || res.status >= 300 {
        return None;
    }
    serde_json::from_str(&res.body).ok()
}

#[allow(dead_code)]
pub fn get_json(port: u16, path: &str, origin: &str, timeout_ms: u64) -> Result<Value, String> {
    get_json_with_token(port, path, origin, "", timeout_ms)
}

pub fn get_json_with_token(
    port: u16,
    path: &str,
    origin: &str,
    token: &str,
    timeout_ms: u64,
) -> Result<Value, String> {
    let mut headers = vec![("Origin", origin)];
    if !token.is_empty() {
        headers.push(("X-Tavern-Token", token));
    }
    let res = request_with_headers(port, "GET", path, &headers, None, timeout_ms)?;
    if res.status < 200 || res.status >= 300 {
        return Err(format!("HTTP {}: {}", res.status, res.body));
    }
    serde_json::from_str(&res.body).map_err(|e| format!("invalid json: {e}"))
}

#[allow(dead_code)]
pub fn post_json(
    port: u16,
    path: &str,
    origin: &str,
    payload: &Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    post_json_with_token(port, path, origin, "", payload, timeout_ms)
}

pub fn post_json_with_token(
    port: u16,
    path: &str,
    origin: &str,
    token: &str,
    payload: &Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    let body = serde_json::to_string(payload).map_err(|e| e.to_string())?;
    let mut headers = vec![("Origin", origin)];
    if !token.is_empty() {
        headers.push(("X-Tavern-Token", token));
    }
    let res = request_with_headers(port, "POST", path, &headers, Some(&body), timeout_ms)?;
    if res.status < 200 || res.status >= 300 {
        return Err(format!("HTTP {}: {}", res.status, res.body));
    }
    serde_json::from_str(&res.body).map_err(|e| format!("invalid json: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_chunked_body_cleanly() {
        let raw = "4\r\n{\"ok\r\n7\r\n\":true}\r\n0\r\n\r\n";
        assert_eq!(decode_chunked(raw), "{\"ok\":true}");
    }

    #[test]
    fn probe_json_fails_fast_on_unused_port() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let t0 = std::time::Instant::now();
        assert!(probe_json(port, "/health", 200).is_none());
        assert!(t0.elapsed() < Duration::from_secs(3));
    }
}
