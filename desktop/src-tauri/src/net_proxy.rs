use reqwest::{Client, ClientBuilder, RequestBuilder, Response};
use std::{
    net::IpAddr,
    sync::{Arc, Mutex},
    time::Duration,
};
use url::Url;

#[derive(Default, Clone, PartialEq, Eq)]
pub struct ProxyConfig {
    pub http_proxy: Option<String>,
    pub https_proxy: Option<String>,
    pub all_proxy: Option<String>,
    pub no_proxy_rules: Vec<String>,
}

fn endpoint(raw: &str, socks: bool) -> Option<String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let (scheme, address) = raw
        .split_once("://")
        .unwrap_or((if socks { "socks5h" } else { "http" }, raw));
    let scheme = match scheme.to_ascii_lowercase().as_str() {
        "socks" | "socks5" | "socks5h" => "socks5h",
        "http" if !socks => "http",
        "https" if !socks => "https",
        _ => return None,
    };
    let url = Url::parse(&format!("{scheme}://{address}")).ok()?;
    url.host_str()?;
    Some(url.as_str().trim_end_matches('/').to_owned())
}

impl ProxyConfig {
    fn from_settings(
        enabled: bool,
        server: &str,
        overrides: &str,
        env: impl Fn(&str) -> Option<String>,
    ) -> Self {
        let mut cfg = Self::default();
        let use_windows = enabled && !server.trim().is_empty();
        let rules = if use_windows {
            if server.split(';').any(|s| {
                s.split_once('=')
                    .is_some_and(|(k, _)| k.trim().chars().all(|c| c.is_ascii_alphabetic()))
            }) {
                for mapping in server.split(';') {
                    let Some((key, value)) = mapping.split_once('=') else {
                        continue;
                    };
                    match key.trim().to_ascii_lowercase().as_str() {
                        "http" => cfg.http_proxy = endpoint(value, false),
                        "https" => cfg.https_proxy = endpoint(value, false),
                        "socks" => cfg.all_proxy = endpoint(value, true),
                        _ => {}
                    }
                }
            } else {
                cfg.all_proxy = endpoint(server, false);
            }
            overrides.to_string()
        } else {
            let var = |k: &str| {
                env(k)
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| env(&k.to_ascii_lowercase()))
            };
            cfg.http_proxy = var("HTTP_PROXY").and_then(|v| endpoint(&v, false));
            cfg.https_proxy = var("HTTPS_PROXY").and_then(|v| endpoint(&v, false));
            cfg.all_proxy = var("ALL_PROXY").and_then(|v| endpoint(&v, false));
            var("NO_PROXY").unwrap_or_default()
        };
        cfg.no_proxy_rules = rules
            .split([',', ';'])
            .map(str::trim)
            // ProxyOverride uses exact names and globs, never IP networks.
            .filter(|s| !s.is_empty() && (!use_windows || !s.contains('/')))
            .map(|s| {
                let rule = s.to_ascii_lowercase();
                // Normalize NO_PROXY bare domains to our existing suffix notation.
                // Preserve the optional port and keep IP literals and globs exact.
                let host = rule.split_once(':').map_or(rule.as_str(), |(h, _)| h);
                if !use_windows
                    && !host.is_empty()
                    && !host.starts_with('.')
                    && !rule.contains(['*', '/', '[', '<'])
                    && rule.matches(':').count() <= 1
                    && host.trim_end_matches('.').parse::<IpAddr>().is_err()
                {
                    format!(".{rule}")
                } else {
                    rule
                }
            })
            .collect();
        cfg
    }

    fn system() -> Self {
        #[cfg(windows)]
        let settings = windows::settings();
        #[cfg(not(windows))]
        let settings: Option<(String, String)> = None;
        let enabled = settings.is_some();
        let (server, overrides) = settings.unwrap_or_default();
        Self::from_settings(enabled, &server, &overrides, |k| std::env::var(k).ok())
    }

    fn proxy_for(&self, url: &Url) -> Option<&str> {
        if should_bypass_proxy(url, &self.no_proxy_rules) {
            return None;
        }
        match url.scheme() {
            "http" => self.http_proxy.as_ref(),
            "https" => self.https_proxy.as_ref(),
            _ => return None,
        }
        .or(self.all_proxy.as_ref())
        .map(String::as_str)
    }
}

fn glob_match(host: &str, rule: &str) -> bool {
    let Some((prefix, rest)) = rule.split_once('*') else {
        return host == rule;
    };
    let Some(mut host) = host.strip_prefix(prefix) else {
        return false;
    };
    let mut parts = rest.split('*').peekable();
    while let Some(part) = parts.next() {
        if parts.peek().is_none() {
            return host.ends_with(part);
        }
        let Some((_, tail)) = host.split_once(part) else {
            return false;
        };
        host = tail;
    }
    true
}

fn cidr_contains(ip: IpAddr, network: &str, prefix: &str) -> bool {
    let (Ok(network), Ok(prefix)) = (network.parse::<IpAddr>(), prefix.parse::<u32>()) else {
        return false;
    };
    // Count matching high bits, including /0 and full-width prefixes without shifting.
    match (ip, network) {
        (IpAddr::V4(a), IpAddr::V4(b)) => (u32::from(a) ^ u32::from(b)).leading_zeros() >= prefix,
        (IpAddr::V6(a), IpAddr::V6(b)) => (u128::from(a) ^ u128::from(b)).leading_zeros() >= prefix,
        _ => false,
    }
}

pub fn should_bypass_proxy(url: &Url, rules: &[String]) -> bool {
    let Some(host) = url.host_str() else {
        return true;
    };
    let host = host.trim_matches(['[', ']']).trim_end_matches('.');
    let ip = host.parse::<IpAddr>().ok();
    if host.eq_ignore_ascii_case("localhost") || ip.is_some_and(|ip| ip.is_loopback()) {
        return true;
    }
    rules.iter().any(|raw| {
        let raw = raw.trim().to_ascii_lowercase();
        if raw == "<local>" {
            return ip.is_none() && !host.contains('.');
        }
        if let Some((network, prefix)) = raw.split_once('/') {
            return ip.is_some_and(|ip| cidr_contains(ip, network, prefix));
        }
        let (pattern, port) = if let Some(rest) = raw.strip_prefix('[') {
            let Some((addr, tail)) = rest.split_once(']') else {
                return false;
            };
            if tail.is_empty() {
                (addr, None)
            } else if let Some(p) = tail.strip_prefix(':') {
                (addr, Some(p))
            } else {
                return false;
            }
        } else if raw.matches(':').count() == 1 {
            let (h, p) = raw.split_once(':').unwrap();
            (h, Some(p))
        } else {
            (raw.as_str(), None)
        };
        if let Some(p) = port {
            if p.parse::<u16>()
                .ok()
                .filter(|&n| Some(n) == url.port_or_known_default())
                .is_none()
            {
                return false;
            }
        }
        let pattern = pattern.trim_end_matches('.');
        if let Some(domain) = pattern.strip_prefix('.') {
            return host == domain || (ip.is_none() && host.ends_with(pattern));
        }
        glob_match(host, pattern)
    })
}

type Configure = Arc<dyn Fn(ClientBuilder) -> ClientBuilder + Send + Sync>;
type Provider = Arc<dyn Fn() -> ProxyConfig + Send + Sync>;

struct PoolState {
    configure: Configure,
    snapshot: Provider,
    cached: Mutex<Option<Arc<Clients>>>,
}
struct Clients {
    config: ProxyConfig,
    primary: Client,
    fallback_direct: Option<Client>,
}

// Share a failed endpoint only within a task. A change of port, credentials or
// per-scheme route must go through the newly selected proxy.
type BypassedProxy = Arc<Mutex<Option<String>>>;

#[derive(Clone)]
pub struct ProxyAwareClientPool {
    state: Arc<PoolState>,
    bypass: Option<BypassedProxy>,
}

pub struct ResolvedHttpClient {
    clients: Arc<Clients>,
    pub using_proxy: bool,
    proxy_bypassed: BypassedProxy,
}

impl ProxyAwareClientPool {
    pub fn new(configure: Configure) -> Self {
        Self::with_snapshot_provider(configure, Arc::new(ProxyConfig::system))
    }

    pub fn with_snapshot_provider(configure: Configure, snapshot: Provider) -> Self {
        Self {
            state: Arc::new(PoolState {
                configure,
                snapshot,
                cached: Mutex::new(None),
            }),
            bypass: None,
        }
    }

    pub fn new_task_scope(&self) -> Self {
        Self {
            state: self.state.clone(),
            bypass: Some(BypassedProxy::default()),
        }
    }

    pub fn resolve(&self) -> Result<ResolvedHttpClient, String> {
        // Snapshot and publish under one lock. An older concurrent read cannot replace a newer generation.
        let mut cached = self.state.cached.lock().map_err(|_| "HTTP 客户端锁异常")?;
        let config = (self.state.snapshot)();
        if cached.as_ref().is_none_or(|c| c.config != config) {
            let builder = || (self.state.configure)(Client::builder()).no_proxy();
            let direct = builder().build().map_err(|e| e.to_string())?;
            let (primary, fallback_direct) = if config.http_proxy.is_some()
                || config.https_proxy.is_some()
                || config.all_proxy.is_some()
            {
                let routes = config.clone();
                let proxy =
                    reqwest::Proxy::custom(move |url| routes.proxy_for(url).map(str::to_owned));
                // Leave room for the direct attempt inside the shortest (8s) first-byte deadline.
                let primary = builder()
                    .proxy(proxy)
                    .connect_timeout(Duration::from_secs(4))
                    .build()
                    .map_err(|e| e.to_string())?;
                (primary, Some(direct))
            } else {
                (direct, None)
            };
            *cached = Some(Arc::new(Clients {
                config,
                primary,
                fallback_direct,
            }));
        }
        let clients = cached.as_ref().unwrap().clone();
        Ok(ResolvedHttpClient {
            using_proxy: clients.fallback_direct.is_some(),
            clients,
            proxy_bypassed: self.bypass.clone().unwrap_or_default(),
        })
    }

    pub async fn send(
        &self,
        build: impl FnOnce(&Client) -> RequestBuilder,
    ) -> Result<Response, String> {
        self.resolve()?.send(build).await.map_err(|e| e.to_string())
    }
}

// reqwest's is_connect also covers TLS, tunnel negotiation and the entire connector's
// deadline. Only accept failures attributable to opening the proxy TCP connection.
pub fn is_proxy_connect_error(error: &reqwest::Error) -> bool {
    use std::{error::Error, io};
    if !error.is_connect() {
        return false;
    }
    let mut cause = error.source();
    while let Some(err) = cause {
        // hyper-util's private ConnectError identifies the phase. A reset during
        // CONNECT or TLS can also be an io::Error, but lacks this TCP parent.
        match err.to_string().as_str() {
            "tcp connect error" => {
                return err
                    .source()
                    .and_then(|e| e.downcast_ref::<io::Error>())
                    .is_some_and(|e| {
                        matches!(
                            e.kind(),
                            io::ErrorKind::ConnectionRefused
                                | io::ErrorKind::ConnectionReset
                                | io::ErrorKind::HostUnreachable
                                | io::ErrorKind::NetworkUnreachable
                                | io::ErrorKind::AddrNotAvailable
                                | io::ErrorKind::TimedOut
                        )
                    });
            }
            // SocksError::Inner does not expose its source in hyper-util 0.1.
            // This variant occurs before sending the SOCKS greeting.
            "SOCKS error: failed to create underlying connection" => return true,
            _ => cause = err.source(),
        }
    }
    false
}

impl ResolvedHttpClient {
    pub async fn send(
        &self,
        build: impl FnOnce(&Client) -> RequestBuilder,
    ) -> Result<Response, reqwest::Error> {
        self.send_with_retry_guard(build(&self.clients.primary), || true)
            .await
    }

    pub(crate) fn request(&self, method: reqwest::Method, url: Url) -> RequestBuilder {
        self.clients.primary.request(method, url)
    }

    pub(crate) async fn send_with_retry_guard(
        &self,
        builder: RequestBuilder,
        may_retry: impl FnOnce() -> bool,
    ) -> Result<Response, reqwest::Error> {
        let clients = &self.clients;
        let req = builder.build()?;
        let Some(direct) = &clients.fallback_direct else {
            return clients.primary.execute(req).await;
        };
        let Some(proxy) = clients.config.proxy_for(req.url()) else {
            return direct.execute(req).await;
        };
        if self
            .proxy_bypassed
            .lock()
            .is_ok_and(|failed| failed.as_deref() == Some(proxy))
        {
            return direct.execute(req).await;
        }
        // try_clone shares buffered Bytes, preserving method, duplicate headers, body and timeout.
        let replay = req.try_clone();
        match clients.primary.execute(req).await {
            Err(error) if is_proxy_connect_error(&error) && may_retry() => {
                let Some(req) = replay else { return Err(error) };
                if let Ok(mut failed) = self.proxy_bypassed.lock() {
                    *failed = Some(proxy.to_owned());
                }
                direct.execute(req).await
            }
            result => result,
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::System::Registry::*;

    struct Key(HKEY);
    impl Drop for Key {
        fn drop(&mut self) {
            unsafe {
                RegCloseKey(self.0);
            }
        }
    }
    impl Key {
        fn value(&self, name: &str) -> Option<(u32, Vec<u8>)> {
            let name: Vec<_> = name.encode_utf16().chain(Some(0)).collect();
            let (mut kind, mut bytes) = (0, 0);
            unsafe {
                if RegQueryValueExW(
                    self.0,
                    name.as_ptr(),
                    null(),
                    &mut kind,
                    null_mut(),
                    &mut bytes,
                ) != 0
                    || bytes == 0
                {
                    return None;
                }
                let mut data = vec![0; bytes as usize];
                if RegQueryValueExW(
                    self.0,
                    name.as_ptr(),
                    null(),
                    &mut kind,
                    data.as_mut_ptr(),
                    &mut bytes,
                ) != 0
                {
                    return None;
                }
                data.truncate(bytes as usize);
                Some((kind, data))
            }
        }
        fn string(&self, name: &str) -> Option<String> {
            let (kind, data) = self.value(name)?;
            if !matches!(kind, REG_SZ | REG_EXPAND_SZ) || data.len() % 2 != 0 {
                return None;
            }
            let wide: Vec<_> = data
                .as_chunks::<2>()
                .0
                .iter()
                .copied()
                .map(u16::from_le_bytes)
                .take_while(|&v| v != 0)
                .collect();
            let text = String::from_utf16(&wide).ok()?;
            if kind != REG_EXPAND_SZ {
                return Some(text);
            }
            let mut rest = text.as_str();
            let mut expanded = String::new();
            while let Some((head, tail)) = rest.split_once('%') {
                let Some((var, next)) = tail.split_once('%') else {
                    break;
                };
                expanded.push_str(head);
                expanded.push_str(&std::env::var(var).unwrap_or_else(|_| format!("%{var}%")));
                rest = next;
            }
            expanded.push_str(rest);
            Some(expanded)
        }
    }
    pub(super) fn settings() -> Option<(String, String)> {
        let path: Vec<_> = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings"
            .encode_utf16()
            .chain(Some(0))
            .collect();
        let mut handle = null_mut();
        if unsafe {
            RegOpenKeyExW(
                HKEY_CURRENT_USER,
                path.as_ptr(),
                0,
                KEY_QUERY_VALUE,
                &mut handle,
            )
        } != 0
        {
            return None;
        }
        let key = Key(handle);
        let (kind, bytes) = key.value("ProxyEnable")?;
        if kind != REG_DWORD || u32::from_le_bytes(bytes.try_into().ok()?) == 0 {
            return None;
        }
        Some((
            key.string("ProxyServer")?,
            key.string("ProxyOverride").unwrap_or_default(),
        ))
    }
}

#[cfg(test)]
mod tests;
