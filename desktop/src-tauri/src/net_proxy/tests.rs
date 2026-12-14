use super::*;
use axum::{
    body::{Body, Bytes},
    extract::Request,
    response::Response as AxumResponse,
    Router,
};
use std::net::SocketAddr;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Mutex,
};
use std::time::Duration;
use tokio::net::TcpListener;

#[test]
fn registry_precedence_and_scheme_specific_routes() {
    let env = |key: &str| (key == "ALL_PROXY").then(|| "socks://env:4".into());
    let cfg = ProxyConfig::from_settings(
        true,
        "http=one:1;https=https://two:2;socks=three:3",
        "<local>;*.lan",
        env,
    );
    assert_eq!(cfg.http_proxy.as_deref(), Some("http://one:1"));
    assert_eq!(cfg.https_proxy.as_deref(), Some("https://two:2"));
    assert_eq!(cfg.all_proxy.as_deref(), Some("socks5h://three:3"));
    assert_eq!(cfg.no_proxy_rules, ["<local>", "*.lan"]);
    for (enabled, server) in [(false, "ignored:1"), (true, " ")] {
        let cfg = ProxyConfig::from_settings(enabled, server, "ignored", env);
        assert_eq!(cfg.all_proxy.as_deref(), Some("socks5h://env:4"));
        assert!(cfg.no_proxy_rules.is_empty());
    }
    let cfg = ProxyConfig::from_settings(true, "https=secure:9", "", env);
    assert_eq!(
        cfg.proxy_for(&Url::parse("http://external.test").unwrap()),
        None
    );
    assert_eq!(
        cfg.proxy_for(&Url::parse("https://external.test").unwrap()),
        Some("http://secure:9")
    );
    assert_eq!(
        ProxyConfig::from_settings(true, "socks5://proxy:123", "", env)
            .all_proxy
            .as_deref(),
        Some("socks5h://proxy:123")
    );
}

#[test]
fn env_upper_lower_and_no_proxy_boundaries() {
    let cfg = ProxyConfig::from_settings(false, "", "", |k| {
        match k {
            "HTTPS_PROXY" => Some("one:1"),
            "https_proxy" => Some("ignored:9"),
            "http_proxy" => Some("two:2"),
            "all_proxy" => Some("socks://three:3"),
            "no_proxy" => {
                Some("<local>, *.Example.org, .test.net,127.*, example.com:443,[2001:db8::2]:80")
            }
            _ => None,
        }
        .map(str::to_owned)
    });
    assert_eq!(cfg.https_proxy.as_deref(), Some("http://one:1"));
    assert_eq!(cfg.http_proxy.as_deref(), Some("http://two:2"));
    assert_eq!(cfg.all_proxy.as_deref(), Some("socks5h://three:3"));
    for (raw, bypass) in [
        ("http://localhost", true),
        ("https://127.0.0.1", true),
        ("http://[::1]", true),
        ("http://printer", true),
        ("http://127.2.3.4", true),
        ("http://cdn.example.org", true),
        ("http://badexample.org", false),
        ("https://test.net", true),
        ("https://a.test.net", true),
        ("https://example.com", true),
        ("http://example.com", false),
        ("https://example.com:444", false),
        ("http://[2001:db8::2]", true),
        ("https://[2001:db8::3]", false),
    ] {
        assert_eq!(
            cfg.proxy_for(&Url::parse(raw).unwrap()).is_none(),
            bypass,
            "{raw}"
        );
    }
    for host in ["localhost", "127.0.0.1", "[::1]"] {
        assert!(should_bypass_proxy(
            &Url::parse(&format!("http://{host}")).unwrap(),
            &[]
        ));
    }
}

#[test]
fn env_domains_and_cidrs_do_not_expand_windows_overrides() {
    let rules = "sayobot.cn,example.net:443,10.0.0.0/8,fd00::/8,192.0.2.0/33,2001:db8::/129";
    let env = ProxyConfig::from_settings(false, "", "", |key| match key {
        "ALL_PROXY" => Some("proxy:8080".into()),
        "NO_PROXY" => Some(rules.into()),
        _ => None,
    });
    let windows = ProxyConfig::from_settings(true, "proxy:8080", rules, |_| None);
    for (url, bypass) in [
        ("https://sayobot.cn", true),
        ("https://api.sayobot.cn", true),
        ("https://badsayobot.cn", false),
        ("https://a.example.net", true),
        ("http://a.example.net", false),
        ("https://10.255.255.255", true),
        ("https://11.0.0.0", false),
        ("https://[fdab::1]", true),
        ("https://[fc00::1]", false),
        ("https://192.0.2.1", false),
        ("https://[2001:db8::1]", false),
    ] {
        let parsed = Url::parse(url).unwrap();
        assert_eq!(env.proxy_for(&parsed).is_none(), bypass, "{url}");
        assert_eq!(
            windows.proxy_for(&parsed).is_none(),
            url == "https://sayobot.cn",
            "{url}"
        );
    }
}

async fn serve(app: Router) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    addr
}

fn pool(addr: SocketAddr, proxy: Arc<Mutex<Option<String>>>) -> ProxyAwareClientPool {
    ProxyAwareClientPool::with_snapshot_provider(
        Arc::new(move |b| {
            b.resolve("origin.test", addr)
                .timeout(Duration::from_secs(3))
                .redirect(reqwest::redirect::Policy::none())
        }),
        Arc::new(move || ProxyConfig {
            all_proxy: proxy.lock().unwrap().clone(),
            ..Default::default()
        }),
    )
}

#[tokio::test]
async fn live_tcp_proxy_forwards_then_switches_port_then_turns_off() {
    let origin = serve(Router::new().fallback(|| async { "upstream" })).await;
    let mut proxies = Vec::new();
    let entered = Arc::new(tokio::sync::Notify::new());
    let resume = Arc::new(tokio::sync::Notify::new());
    for marker in ["one", "two"] {
        let upstream = Client::builder().no_proxy().build().unwrap();
        let entered = entered.clone();
        let resume = resume.clone();
        let proxy = serve(Router::new().fallback(move |req: Request| {
            let entered = entered.clone();
            let resume = resume.clone();
            let upstream = upstream.clone();
            async move {
                assert_eq!(req.uri().host(), Some("origin.test"));
                if req.uri().path() == "/slow" {
                    entered.notify_one();
                    resume.notified().await;
                }
                let data = upstream
                    .get(format!("http://{origin}{}", req.uri().path()))
                    .send()
                    .await
                    .unwrap()
                    .text()
                    .await
                    .unwrap();
                format!("{marker}-{data}")
            }
        }))
        .await;
        proxies.push(format!("http://{proxy}"));
    }
    let current = Arc::new(Mutex::new(None));
    let pool = pool(origin, current.clone());
    *current.lock().unwrap() = Some(proxies[0].clone());
    let old_pool = pool.clone();
    let old = tokio::spawn(async move {
        old_pool
            .send(|c| c.get(format!("http://origin.test:{}/slow", origin.port())))
            .await
            .unwrap()
            .text()
            .await
            .unwrap()
    });
    tokio::time::timeout(Duration::from_secs(2), entered.notified())
        .await
        .unwrap();
    for (proxy, expected) in [
        (Some(proxies[1].clone()), "two-upstream"),
        (None, "upstream"),
    ] {
        *current.lock().unwrap() = proxy;
        let url = format!("http://origin.test:{}/file", origin.port());
        let body = pool
            .send(|c| c.get(url))
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert_eq!(body, expected);
    }
    resume.notify_one();
    assert_eq!(old.await.unwrap(), "one-upstream");
}

#[tokio::test]
async fn dead_port_replays_method_headers_and_body_once() {
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let origin = serve(Router::new().fallback(
        move |method: http::Method, headers: http::HeaderMap, body: Bytes| {
            count.fetch_add(1, Ordering::SeqCst);
            async move {
                assert_eq!(method, http::Method::POST);
                assert_eq!(headers["cookie"], "sid=test");
                assert_eq!(headers["x-example"], "value");
                body
            }
        },
    ))
    .await;
    let dead = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = dead.local_addr().unwrap();
    drop(dead);
    let current = Arc::new(Mutex::new(Some(format!("http://{addr}"))));
    let task = pool(origin, current.clone()).new_task_scope();
    let url = format!("http://origin.test:{}/submit", origin.port());
    let response = task
        .send(|c| {
            c.post(&url)
                .header("cookie", "sid=test")
                .header("x-example", "value")
                .body(vec![0, 255, 1])
        })
        .await
        .unwrap();
    assert_eq!(&response.bytes().await.unwrap()[..], &[0, 255, 1]);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    // Bring that same proxy back. Later workers from this task still use direct.
    let listener = TcpListener::bind(addr).await.unwrap();
    let job = tokio::spawn(async move {
        axum::serve(listener, Router::new().fallback(|| async { "proxy" }))
            .await
            .unwrap()
    });
    let mut workers = tokio::task::JoinSet::new();
    for _ in 0..3 {
        let worker = task.clone();
        let url = url.clone();
        workers.spawn(async move {
            worker
                .send(|c| {
                    c.post(url)
                        .header("cookie", "sid=test")
                        .header("x-example", "value")
                        .body("range")
                })
                .await
                .unwrap()
                .text()
                .await
                .unwrap()
        });
    }
    while let Some(result) = workers.join_next().await {
        assert_eq!(result.unwrap(), "range");
    }
    assert_eq!(
        task.new_task_scope()
            .send(|c| c.get(url))
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
        "proxy"
    );
    job.abort();
}

#[tokio::test]
async fn unreachable_proxy_does_not_bypass_a_different_proxy_in_the_same_task() {
    let origin = serve(Router::new().fallback(|| async { "direct" })).await;
    let denying = serve(Router::new().fallback(|| async { http::StatusCode::FORBIDDEN })).await;
    let dead = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let current = Arc::new(Mutex::new(Some(format!(
        "http://{}",
        dead.local_addr().unwrap()
    ))));
    drop(dead);
    let task = pool(origin, current.clone()).new_task_scope();
    let url = format!("http://origin.test:{}", origin.port());
    assert_eq!(task.send(|c| c.get(&url)).await.unwrap().status(), 200);
    *current.lock().unwrap() = Some(format!("http://{denying}"));
    assert_eq!(task.send(|c| c.get(&url)).await.unwrap().status(), 403);
}

#[tokio::test]
async fn status_body_errors_and_cross_host_redirect_do_not_trigger_fallback() {
    let origin = serve(Router::new().fallback(|| async { "direct" })).await;
    let proxy = serve(Router::new().fallback(move |req: Request| async move {
        let builder = AxumResponse::builder();
        match req.uri().path() {
            "/redirect" => builder
                .status(302)
                .header("location", format!("http://{origin}/target"))
                .body(Body::empty())
                .unwrap(),
            "/bad-body" => builder
                .header("content-encoding", "gzip")
                .body(Body::from("bad"))
                .unwrap(),
            "/forbidden" => builder.status(403).body(Body::empty()).unwrap(),
            _ => builder.status(503).body(Body::empty()).unwrap(),
        }
    }))
    .await;
    let task = pool(
        origin,
        Arc::new(Mutex::new(Some(format!("http://{proxy}")))),
    )
    .new_task_scope();
    let base = format!("http://origin.test:{}", origin.port());
    for (path, status) in [("forbidden", 403), ("outage", 503)] {
        assert_eq!(
            task.send(|c| c.get(format!("{base}/{path}")))
                .await
                .unwrap()
                .status()
                .as_u16(),
            status
        );
    }
    assert!(task
        .send(|c| c.get(format!("{base}/bad-body")))
        .await
        .unwrap()
        .bytes()
        .await
        .is_err());
    let res = task
        .send(|c| c.get(format!("{base}/redirect")))
        .await
        .unwrap();
    assert_eq!(res.status(), 302);
    let dest = res.headers()["location"].to_str().unwrap();
    assert_eq!(
        task.send(|c| c.get(dest))
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
        "direct"
    );
}

#[test]
fn concurrent_resolves_reuse_one_generation_and_refresh_after_change() {
    let builds = Arc::new(AtomicUsize::new(0));
    let count = builds.clone();
    let cfg = Arc::new(Mutex::new(ProxyConfig::default()));
    let live = cfg.clone();
    let pool = ProxyAwareClientPool::with_snapshot_provider(
        Arc::new(move |b| {
            count.fetch_add(1, Ordering::SeqCst);
            b
        }),
        Arc::new(move || live.lock().unwrap().clone()),
    );
    std::thread::scope(|scope| {
        for _ in 0..12 {
            scope.spawn(|| {
                pool.resolve().unwrap();
            });
        }
    });
    let baseline = builds.load(Ordering::SeqCst);
    assert_eq!(baseline, 1);
    cfg.lock().unwrap().all_proxy = Some("http://127.0.0.1:7890".into());
    let active = pool.resolve().unwrap();
    assert!(active.using_proxy);
    let changed = builds.load(Ordering::SeqCst);
    assert!(changed > baseline);
    pool.resolve().unwrap();
    assert_eq!(builds.load(Ordering::SeqCst), changed);
    cfg.lock().unwrap().all_proxy = None;
    assert!(!pool.resolve().unwrap().using_proxy);
    assert!(active.using_proxy);
}

#[tokio::test]
async fn https_connect_rejection_and_tls_failure_never_contact_origin() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    for status in [407, 403, 502, 200] {
        let origin = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = origin.local_addr().unwrap();
        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", proxy.local_addr().unwrap());
        let exchange = tokio::spawn(async move {
            let (socket, _) = proxy.accept().await.unwrap();
            let mut stream = BufReader::new(socket);
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            assert!(line.starts_with("CONNECT origin.test:"));
            loop {
                line.clear();
                assert_ne!(stream.read_line(&mut line).await.unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
            }
            let reply = format!("HTTP/1.1 {status} Test\r\n\r\n");
            stream.write_all(reply.as_bytes()).await.unwrap();
            if status == 200 {
                // The tunnel is up, but the peer sends an invalid TLS record.
                stream.write_all(b"not TLS").await.unwrap();
            }
        });
        let task = pool(addr, Arc::new(Mutex::new(Some(endpoint)))).new_task_scope();
        let result = task
            .send(|c| {
                c.get(format!("https://origin.test:{}", addr.port()))
                    .timeout(Duration::from_millis(800))
            })
            .await;
        exchange.await.unwrap();
        assert!(result.is_err());
        assert!(
            task.bypass.as_ref().unwrap().lock().unwrap().is_none(),
            "{status}"
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(50), origin.accept())
                .await
                .is_err()
        );
    }
}

#[tokio::test]
async fn dead_socks_port_still_allows_direct() {
    let origin = serve(Router::new().fallback(|| async { "direct" })).await;
    let dead = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("socks5h://{}", dead.local_addr().unwrap());
    drop(dead);
    let task = pool(origin, Arc::new(Mutex::new(Some(endpoint))));
    let response = task
        .send(|c| c.get(format!("http://origin.test:{}", origin.port())))
        .await
        .unwrap();
    assert_eq!(response.text().await.unwrap(), "direct");
}

#[tokio::test]
async fn socks5_method_rejection_never_retries_direct() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let origin = serve(Router::new().fallback(|| async { "unexpected retry" })).await;
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("socks5h://{}", proxy.local_addr().unwrap());
    let exchange = tokio::spawn(async move {
        let (mut socket, _) = proxy.accept().await.unwrap();
        assert_eq!(socket.read_u8().await.unwrap(), 5);
        let n = socket.read_u8().await.unwrap();
        socket.read_exact(&mut vec![0; n as usize]).await.unwrap();
        socket.write_all(&[5, 255]).await.unwrap();
    });
    let task = pool(origin, Arc::new(Mutex::new(Some(endpoint)))).new_task_scope();
    let result = task
        .send(|c| c.get(format!("http://origin.test:{}", origin.port())))
        .await;
    exchange.await.unwrap();
    assert!(result.is_err());
    assert!(task.bypass.as_ref().unwrap().lock().unwrap().is_none());
}

#[tokio::test]
async fn socks5_password_rejection_never_retries_direct() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let origin = serve(Router::new().fallback(|| async { "unexpected retry" })).await;
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("socks5h://alice:secret@{}", proxy.local_addr().unwrap());
    let exchange = tokio::spawn(async move {
        let (mut socket, _) = proxy.accept().await.unwrap();
        assert_eq!(socket.read_u8().await.unwrap(), 5);
        let mut methods = vec![0; socket.read_u8().await.unwrap() as usize];
        socket.read_exact(&mut methods).await.unwrap();
        assert!(methods.contains(&2));
        socket.write_all(&[5, 2]).await.unwrap();
        assert_eq!(socket.read_u8().await.unwrap(), 1);
        for value in ["alice", "secret"] {
            let mut bytes = vec![0; socket.read_u8().await.unwrap() as usize];
            socket.read_exact(&mut bytes).await.unwrap();
            assert_eq!(bytes, value.as_bytes());
        }
        socket.write_all(&[1, 1]).await.unwrap();
    });
    let task = pool(origin, Arc::new(Mutex::new(Some(endpoint))));
    let result = task
        .send(|c| c.get(format!("http://origin.test:{}", origin.port())))
        .await;
    exchange.await.unwrap();
    assert!(result.is_err());
}

#[tokio::test]
async fn socks5h_uses_remote_hostname_and_rules_denial_never_retries_direct() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let origin = serve(Router::new().fallback(|| async { "fallback" })).await;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy = listener.local_addr().unwrap();
    let exchange = tokio::spawn(async move {
        let (mut s, _) = listener.accept().await.unwrap();
        assert_eq!(s.read_u8().await.unwrap(), 5);
        let n = s.read_u8().await.unwrap();
        s.read_exact(&mut vec![0; n as usize]).await.unwrap();
        s.write_all(&[5, 0]).await.unwrap();
        let mut hdr = [0; 4];
        s.read_exact(&mut hdr).await.unwrap();
        assert_eq!(hdr, [5, 1, 0, 3]);
        let mut host = vec![0; s.read_u8().await.unwrap() as usize];
        s.read_exact(&mut host).await.unwrap();
        assert_eq!(host, b"origin.test");
        assert_eq!(s.read_u16().await.unwrap(), origin.port());
        s.write_all(&[5, 2, 0, 1, 0, 0, 0, 0, 0, 0]).await.unwrap();
    });
    let pool = pool(
        origin,
        Arc::new(Mutex::new(Some(format!("socks5h://{proxy}")))),
    );
    let res = pool
        .send(|c| c.get(format!("http://origin.test:{}", origin.port())))
        .await;
    assert!(res.is_err());
    tokio::time::timeout(Duration::from_secs(1), exchange)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn slow_http_response_to_post_is_never_replayed() {
    let origin = serve(Router::new().fallback(|| async { "unexpected retry" })).await;
    let accepted = Arc::new(AtomicUsize::new(0));
    let count = accepted.clone();
    let proxy = serve(Router::new().fallback(move || {
        count.fetch_add(1, Ordering::SeqCst);
        async {
            tokio::time::sleep(Duration::from_secs(2)).await;
            "slow"
        }
    }))
    .await;
    let task = pool(
        origin,
        Arc::new(Mutex::new(Some(format!("http://{proxy}")))),
    );
    assert!(task
        .send(|c| c
            .post(format!("http://origin.test:{}", origin.port()))
            .timeout(Duration::from_millis(300))
            .body("submitted"))
        .await
        .is_err());
    assert_eq!(accepted.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn stalled_socks_handshake_times_out_without_direct_retry() {
    use tokio::io::AsyncReadExt;
    let origin = serve(Router::new().fallback(|| async { "direct" })).await;
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("socks5h://{}", proxy.local_addr().unwrap());
    let stalled = tokio::spawn(async move {
        let (mut socket, _) = proxy.accept().await.unwrap();
        let mut handshake = Vec::new();
        socket.read_to_end(&mut handshake).await.unwrap();
        handshake
    });
    let pool = ProxyAwareClientPool::with_snapshot_provider(
        Arc::new(move |b| b.resolve("origin.test", origin)),
        Arc::new(move || ProxyConfig {
            all_proxy: Some(endpoint.clone()),
            ..Default::default()
        }),
    );
    let url = format!("http://origin.test:{}", origin.port());
    let resp = tokio::time::timeout(
        crate::beatmap_download::BEATMAP_FIRST_BYTE_TIMEOUT,
        pool.send(|c| c.get(url)),
    )
    .await
    .unwrap();
    assert!(resp.is_err());
    assert_eq!(stalled.await.unwrap()[0], 5);
}
