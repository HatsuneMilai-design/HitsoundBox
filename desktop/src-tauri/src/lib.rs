pub mod auth;
pub mod beatmap_download;
pub mod beatmap_index;
pub mod commands;
pub mod files;
pub mod frontend_ota;
pub mod local_save;
pub mod local_sound_cache;
pub mod midi_timbres;
pub mod net_proxy;
pub mod osu_db;
pub mod server;
pub mod settings;
pub mod skins;
pub mod startup_splash;
pub mod timing_anlyz;
pub mod user_sound_download;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex, RwLock};

use sha2::{Digest, Sha256};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use url::Url;

use crate::auth::{validate_api_origin_for_launch, AuthManager};
use crate::beatmap_download::BeatmapDownloadManager;
use crate::commands::{AppState, LaunchAction};
use crate::local_sound_cache::LocalSoundCache;
use crate::midi_timbres::{
    ensure_builtin_piano_installed, resolve_midi_timbres_root, MidiTimbreManager,
};
use crate::server::{start_local_server, AssetLookupFn, DEFAULT_PREFERRED_PORT};
use crate::settings::{load_or_migrate_settings, DisplayMode};
use crate::startup_splash::StartupSplashController;
use crate::user_sound_download::{resolve_hitsound_root_for, UserSoundDownloadManager};

struct CliOptions {
    data_dir: Option<PathBuf>,
    api_base: String,
    initial_page: Option<String>,
    open_files: Vec<String>,
}

fn parse_cli_args(args: &[String]) -> CliOptions {
    let mut data_dir = None;
    let mut api_base = "https://hitsoundbox.com".to_string();
    let mut initial_page = None;
    let mut open_files = Vec::new();

    let mut i = 1usize;
    while i < args.len() {
        let arg = &args[i];
        if arg == "--" {
            i += 1;
            while i < args.len() {
                open_files.push(args[i].clone());
                i += 1;
            }
            break;
        } else if arg == "--data-dir" && i + 1 < args.len() {
            data_dir = Some(PathBuf::from(&args[i + 1]));
            i += 2;
        } else if let Some(val) = arg.strip_prefix("--data-dir=") {
            data_dir = Some(PathBuf::from(val));
            i += 1;
        } else if arg == "--api-base" && i + 1 < args.len() {
            api_base = args[i + 1].clone();
            i += 2;
        } else if let Some(val) = arg.strip_prefix("--api-base=") {
            api_base = val.to_string();
            i += 1;
        } else if arg == "--page" && i + 1 < args.len() {
            initial_page = Some(args[i + 1].clone());
            i += 2;
        } else if let Some(val) = arg.strip_prefix("--page=") {
            initial_page = Some(val.to_string());
            i += 1;
        } else if !arg.starts_with('-') {
            open_files.push(arg.clone());
            i += 1;
        } else {
            i += 1;
        }
    }

    CliOptions {
        data_dir,
        api_base,
        initial_page: initial_page.map(|p| p.trim().to_ascii_lowercase()),
        open_files,
    }
}

fn initial_route(page: Option<&str>) -> &'static str {
    match page {
        Some("workshop") => "/workshop",
        Some("library" | "home") => "/",
        Some("community" | "profile" | "me") => "/me",
        Some("modqueue" | "mod-queue") => "/mod-queue",
        Some("admin") => "/admin",
        Some("changelog") => "/changelog",
        Some("beatmaps" | "local") => "/beatmaps",
        Some("settings") => "/settings",
        _ => "/editor",
    }
}

fn launch_actions(page: Option<String>, files: Vec<String>, cwd: &Path) -> Vec<LaunchAction> {
    page.into_iter()
        .map(|page| LaunchAction::ShowPage { page })
        .chain(files.into_iter().map(|file| LaunchAction::OpenFile {
            path: cwd.join(file).to_string_lossy().into_owned(),
        }))
        .collect()
}

fn default_data_root() -> PathBuf {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        if !local_app_data.trim().is_empty() {
            return PathBuf::from(local_app_data).join("HitsoundBox");
        }
    }
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("data")
}

fn resolve_resources_root(app: &tauri::App) -> PathBuf {
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidate = res_dir.join("resources");
        if candidate.join("official").is_dir() {
            return candidate;
        }
        if res_dir.join("official").is_dir() {
            return res_dir;
        }
    }
    // Development fallback: repository root resources/
    if let Ok(cwd) = std::env::current_dir() {
        let direct = cwd.join("resources");
        if direct.join("official").is_dir() {
            return direct;
        }
        if let Some(parent) = cwd.parent() {
            let up = parent.join("resources");
            if up.join("official").is_dir() {
                return up;
            }
        }
    }
    PathBuf::from("resources")
}

/// Purge WebView2 HTTP disk cache & JS bytecode cache ONLY when the embedded frontend
/// bundle digest changes (i.e., after an app upgrade/rebuild). Preserves IndexedDB,
/// Local Storage, Session Storage, Cookies, DPAPI auth, and all user data.
fn purge_stale_webview_http_cache(wv2_dir: &Path, index_html_bytes: &[u8]) {
    let mut hasher = Sha256::new();
    hasher.update(index_html_bytes);
    let digest = format!("{:x}", hasher.finalize());

    let marker_path = wv2_dir.join(".hsb-frontend-rev");
    if let Ok(existing) = std::fs::read_to_string(&marker_path) {
        if existing.trim() == digest {
            return;
        }
    }

    let profile_dir = wv2_dir.join("EBWebView").join("Default");
    let _ = std::fs::remove_dir_all(profile_dir.join("Cache"));
    let _ = std::fs::remove_dir_all(profile_dir.join("Code Cache"));
    let _ = std::fs::write(&marker_path, &digest);
}

// Disabling DirectComposition / MPO overlays prevents Windows DWM Independent Flip from
// freezing CSS `cursor: url(...)` hardware cursors in borderless fullscreen while keeping
// ANGLE/D3D11 hardware acceleration; disabling CustomCursorViewportContainment prevents
// Chromium from reverting custom cursors to the OS pointer near the 4 viewport edges;
// preserve wry's default feature and autoplay flags.
#[cfg(any(windows, test))]
const WINDOWS_WEBVIEW2_BROWSER_ARGS: &str = concat!(
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,DCompPresenter,CustomCursorViewportContainment",
    " --autoplay-policy=no-user-gesture-required",
    " --disable-direct-composition",
    " --disable-direct-composition-video-overlays",
);

#[cfg(any(windows, test))]
const WINDOWS_WEBVIEW2_BROWSER_ARGS_WITH_DCOMP: &str = concat!(
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CustomCursorViewportContainment",
    " --autoplay-policy=no-user-gesture-required",
);

#[cfg(any(windows, test))]
fn resolve_windows_webview2_browser_args(enable_dcomp: bool) -> &'static str {
    if enable_dcomp {
        WINDOWS_WEBVIEW2_BROWSER_ARGS_WITH_DCOMP
    } else {
        WINDOWS_WEBVIEW2_BROWSER_ARGS
    }
}

#[cfg(windows)]
#[cfg_attr(debug_assertions, allow(dead_code))]
fn disable_webview2_browser_accelerators(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows_core::Interface;

    let _ = window.with_webview(|platform_webview| unsafe {
        if let Ok(webview) = platform_webview.controller().CoreWebView2() {
            if let Ok(settings) = webview.Settings() {
                let _ = settings.SetIsZoomControlEnabled(false);
                if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                    let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
                }
            }
        }
    });
}

#[cfg(windows)]
fn hold_installer_mutex() {
    use windows_sys::Win32::System::Threading::CreateMutexW;
    // Keep handle alive for process lifetime so Windows installers detect a running instance.
    let name: Vec<u16> = "Local\\HitsoundBox.NativeClient.Running"
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let _ = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
    }
}

fn record_startup_event(data_root: &Path, event: &str) -> std::io::Result<()> {
    use std::io::Write;
    let path = data_root.join("startup.log");
    if path
        .metadata()
        .is_ok_and(|metadata| metadata.len() >= 64 * 1024)
    {
        let _ = std::fs::remove_file(data_root.join("startup.previous.log"));
        std::fs::rename(&path, data_root.join("startup.previous.log"))?;
    }
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    writeln!(file, "{time} {event}")
}

fn init_frontend_ota(
    data_root: &Path,
    shell_version: &str,
    origin: &str,
    pubkey: Option<&str>,
) -> frontend_ota::FrontendOtaManager {
    pubkey
        .filter(|key| !key.trim().is_empty())
        .ok_or_else(|| "缺少更新签名公钥".to_owned())
        .and_then(|key| {
            frontend_ota::FrontendOtaManager::new(data_root, shell_version, origin, key)
        })
        .unwrap_or_else(|_| {
            let _ = record_startup_event(data_root, "frontend_ota_init_failed");
            frontend_ota::FrontendOtaManager::embedded_fallback(data_root, shell_version)
        })
}

// A second launch can arrive inside WebView creation's nested message loop.
// Never enter Tauri with this mutex held or show a half-built window.
#[derive(Default)]
struct StartupSlot {
    controller: Option<Arc<StartupSplashController>>,
    wake_pending: bool,
}

impl StartupSlot {
    fn wake(&mut self) -> Option<Arc<StartupSplashController>> {
        self.wake_pending = self.controller.is_none();
        self.controller.clone()
    }

    fn publish(&mut self, controller: Arc<StartupSplashController>) -> bool {
        self.controller = Some(controller);
        std::mem::take(&mut self.wake_pending)
    }
}

fn approve_pending_launch_actions(
    actions: &[LaunchAction],
    approved_launch_files: &Mutex<commands::BoundedApprovalSet>,
) {
    if let Ok(mut guard) = approved_launch_files.lock() {
        for action in actions {
            if let LaunchAction::OpenFile { path } = action {
                if let Some(key) = commands::normalize_approval_key(Path::new(path)) {
                    guard.insert_pending(key);
                }
            }
        }
    }
}

pub fn run() {
    #[cfg(windows)]
    hold_installer_mutex();

    let raw_args: Vec<String> = std::env::args().collect();
    let cli = parse_cli_args(&raw_args);
    let has_custom_data_dir = cli.data_dir.is_some();
    let launch_cwd = std::env::current_dir().unwrap_or_default();
    let data_root = cli
        .data_dir
        .map(|dir| launch_cwd.join(dir))
        .unwrap_or_else(default_data_root);
    let _ = std::fs::create_dir_all(&data_root);
    let _ = record_startup_event(&data_root, "startup");
    let startup_log_root = data_root.clone();

    let allow_custom_origin = cfg!(debug_assertions) || has_custom_data_dir;
    let origin = validate_api_origin_for_launch(&cli.api_base, allow_custom_origin)
        .unwrap_or_else(|_| Url::parse("https://hitsoundbox.com").unwrap());

    let initial_route = initial_route(cli.initial_page.as_deref());
    let initial_actions = launch_actions(cli.initial_page, cli.open_files, &launch_cwd);
    let approved_launch_files = Arc::new(Mutex::new(commands::BoundedApprovalSet::new(256)));
    approve_pending_launch_actions(&initial_actions, &approved_launch_files);
    let pending_launch = Arc::new(Mutex::new(initial_actions));

    let mut builder = tauri::Builder::default();
    let startup_slot = Arc::new(Mutex::new(StartupSlot::default()));

    if !has_custom_data_dir {
        let slot = startup_slot.clone();
        let pending = Arc::clone(&pending_launch);
        let approved_files = Arc::clone(&approved_launch_files);
        builder = builder.plugin(tauri_plugin_single_instance::init(move |app, argv, cwd| {
            let parsed = parse_cli_args(&argv);
            let batch = launch_actions(parsed.initial_page, parsed.open_files, Path::new(&cwd));
            if !batch.is_empty() {
                approve_pending_launch_actions(&batch, &approved_files);
                pending
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .extend(batch);
                let _ = app.emit("hsb://launch-action", ());
            }
            let controller = slot.lock().unwrap_or_else(|e| e.into_inner()).wake();
            let Some(controller) = controller else { return };
            let starting = controller.active();
            controller.abort_and_reveal(app);
            if starting {
                return;
            }
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }));
    }

    #[cfg(debug_assertions)]
    let backend_port = std::env::var("HSB_LOCAL_PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .filter(|port| *port != 0)
        .unwrap_or(DEFAULT_PREFERRED_PORT);
    #[cfg(not(debug_assertions))]
    let backend_port = DEFAULT_PREFERRED_PORT;
    let approved_files_for_state = Arc::clone(&approved_launch_files);
    let result = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            let resources_root = resolve_resources_root(app);
            let settings = load_or_migrate_settings(&data_root);
            let default_saved_songs_root =
                commands::resolve_default_saved_songs_root(&data_root, has_custom_data_dir);
            let recovery = commands::checked_saved_songs_root(
                &data_root,
                &default_saved_songs_root,
                &settings.local_saved_songs_folder,
            )
            .and_then(|root| {
                local_save::recover_pending_saves(&root).map_err(|error| error.to_string())
            });
            let source_recovery = local_save::recover_source_saves(&data_root);
            let save_recovery_failed = recovery.is_err() || source_recovery.is_err();
            if let Err(error) = source_recovery {
                let _ = record_startup_event(&data_root, "source_save_recovery_failed");
                eprintln!("恢复原始谱面保存失败：{error}");
            }
            if let Err(error) = recovery {
                let _ = record_startup_event(&data_root, "save_recovery_failed");
                eprintln!("恢复上次保存失败：{error}");
            }
            let auth = AuthManager::new(data_root.clone(), origin.clone())
                .map_err(std::io::Error::other)?;

            let pubkey = app
                .config()
                .plugins
                .0
                .get("updater")
                .and_then(|v| v["pubkey"].as_str());
            let frontend_ota = Arc::new(init_frontend_ota(
                &data_root,
                env!("CARGO_PKG_VERSION"),
                origin.as_str(),
                pubkey,
            ));
            let index_html_bytes = app
                .asset_resolver()
                .get("index.html".to_string())
                .map(|a| a.bytes);
            let app_handle_for_assets = app.handle().clone();
            let index_bytes_for_lookup = index_html_bytes.clone();
            let active_index_bytes = frontend_ota
                .lookup_asset("index.html")
                .map(|(bytes, _)| bytes)
                .or(index_html_bytes);
            let ota_for_assets = frontend_ota.clone();
            let ota_for_doc = frontend_ota.clone();
            let app_handle_for_doc = app.handle().clone();
            let approved_for_doc = Arc::clone(&approved_files_for_state);
            let asset_lookup: AssetLookupFn = Arc::new(move |rel_path: &str| {
                ota_for_assets.resolve_asset(rel_path, || {
                    let asset = app_handle_for_assets
                        .asset_resolver()
                        .get(rel_path.to_string())?;
                    // Tauri's AssetResolver::get() falls back to index.html bytes even for unknown
                    // asset paths (while guessing mime_type from the requested extension). Detect
                    // fallback by comparing bytes against index.html so missing assets return None.
                    if rel_path != "index.html" {
                        if let Some(ref idx) = index_bytes_for_lookup {
                            if asset.bytes == *idx {
                                return None;
                            }
                        }
                    }
                    Some((asset.bytes, asset.mime_type))
                })
            });
            let document_lookup: AssetLookupFn = Arc::new(move |_rel_path: &str| {
                if let Ok(mut guard) = approved_for_doc.lock() {
                    guard.purge_drained_pending();
                }
                let (bytes, mime, _, _) = ota_for_doc.resolve_document_index(|| {
                    let asset = app_handle_for_doc
                        .asset_resolver()
                        .get("index.html".to_string())?;
                    Some((asset.bytes, asset.mime_type))
                })?;
                Some((bytes, mime))
            });

            let app_handle_for_auth = app.handle().clone();
            let auth_for_cb = auth.clone();
            let on_auth_changed = Arc::new(move || {
                let snap = auth_for_cb.snapshot();
                let _ = app_handle_for_auth.emit("hsb://auth-changed", &snap);
            });

            let safe_songs_folder = if !settings.local_songs_folder.is_empty()
                && commands::is_safe_songs_root(Path::new(&settings.local_songs_folder), &data_root)
            {
                settings.local_songs_folder.clone()
            } else {
                String::new()
            };
            let safe_saved_songs_folder = commands::checked_saved_songs_root(
                &data_root,
                &default_saved_songs_root,
                &settings.local_saved_songs_folder,
            )
            .map(|p| p.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();
            let safe_skins_folder = if !settings.local_skins_folder.is_empty()
                && commands::is_safe_skins_root(Path::new(&settings.local_skins_folder), &data_root)
            {
                settings.local_skins_folder.clone()
            } else {
                String::new()
            };

            let hitsound_root = resolve_hitsound_root_for(&data_root, has_custom_data_dir);
            let local_sound_cache = Arc::new(LocalSoundCache::load(
                data_root.join("local_sound_cache.json"),
                hitsound_root.clone(),
            ));
            let midi_timbres_root = resolve_midi_timbres_root(&data_root);
            if let Err(err) = ensure_builtin_piano_installed(&resources_root, &midi_timbres_root) {
                eprintln!("初始化内置 MIDI 钢琴音色失败：{err}");
            }
            let midi_timbres = Arc::new(MidiTimbreManager::new(
                midi_timbres_root.clone(),
                resources_root.clone(),
                origin.clone(),
            )?);

            let server = tauri::async_runtime::block_on(start_local_server(
                backend_port,
                resources_root.clone(),
                midi_timbres_root,
                data_root.join("thumb_cache"),
                auth.clone(),
                safe_songs_folder.clone(),
                safe_saved_songs_folder,
                safe_skins_folder.clone(),
                Arc::clone(&local_sound_cache),
                asset_lookup,
                on_auth_changed,
            ))
            .map_err(std::io::Error::other)?;
            server.set_document_lookup(document_lookup);

            let beatmap_downloads = BeatmapDownloadManager::new();
            let user_sound_downloads = Arc::new(UserSoundDownloadManager::new());

            let approved_settings_roots = Mutex::new(HashSet::new());
            if let Ok(mut guard) = approved_settings_roots.lock() {
                for p in [safe_songs_folder.as_str(), safe_skins_folder.as_str()] {
                    if !p.is_empty() {
                        if let Some(key) = commands::normalize_approval_key(Path::new(p)) {
                            guard.insert(key);
                        }
                    }
                }
                if !settings.local_saved_songs_folder.is_empty() {
                    if let Ok(saved_root) = commands::checked_saved_songs_root(
                        &data_root,
                        &default_saved_songs_root,
                        &settings.local_saved_songs_folder,
                    ) {
                        if let Some(key) = commands::normalize_approval_key(&saved_root) {
                            guard.insert(key);
                        }
                    }
                }
            }

            let use_splash = startup_splash::should_play_for_settings(&settings);
            let splash = if use_splash {
                StartupSplashController::pending(settings.display_mode)
            } else {
                StartupSplashController::disabled()
            };
            let state = Arc::new(AppState {
                save_recovery_failed,
                startup_splash: splash.clone(),
                frontend_ota,
                data_root: data_root.clone(),
                default_saved_songs_root,
                hitsound_root,
                resources_root,
                auth: auth.clone(),
                beatmap_downloads,
                user_sound_downloads,
                midi_timbres,
                local_sound_cache,
                server: server.clone(),
                settings: RwLock::new(settings.clone()),
                index_io: Mutex::new(()),
                scan_cancel: Mutex::new(None),
                beatmap_catalogs: RwLock::new([None, None]),
                beatmap_revision: AtomicU64::new(0),
                pending_launch,
                approved_launch_files: approved_files_for_state,
                approved_settings_roots,
                approved_beatmap_sources: Mutex::default(),
                approved_beatmap_source_gen: AtomicU64::new(0),
                approved_analyzers: Mutex::new(HashSet::new()),
                loaded_beatmap_audio: Mutex::new(HashSet::new()),
            });
            app.manage(state.clone());

            // Quietly pre-hydrate local beatmap SQLite catalog after initial paint so opening
            // the Local Beatmap Library is instantaneous (<5ms) on warm sessions.
            let state_prewarm = state.clone();
            let prewarm_songs = settings.local_songs_folder.trim().replace('\\', "/");
            if !prewarm_songs.is_empty() {
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(900)).await;
                    let _ = tokio::task::spawn_blocking(move || {
                        let _ = state_prewarm.warm_load_beatmap_catalog(&prewarm_songs);
                    })
                    .await;
                });
            }

            // Retry offline logout jobs even while signed out or using another account.
            let revoker = auth.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let _ = revoker.retry_revocations().await;
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                }
            });

            // Refresh stored user session in background right after startup.
            let auth_bg = auth.clone();
            let app_bg = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                if auth_bg.has_stored_session() {
                    if let Ok(snap) = auth_bg.refresh_user().await {
                        let _ = app_bg.emit("hsb://auth-changed", &snap);
                    }
                }
            });

            // Build frameless main window pointing WebView2 UserDataFolder to legacy-compatible webview2/
            let wv2_dir = data_root.join("webview2");
            let _ = std::fs::create_dir_all(&wv2_dir);

            if let Some(ref bytes) = active_index_bytes {
                purge_stale_webview_http_cache(&wv2_dir, bytes);
            }

            #[cfg(debug_assertions)]
            let start_url = {
                let dev_url = Url::parse(&format!("http://127.0.0.1:1420{initial_route}"))
                    .map_err(|e| format!("启动地址无效：{e}"))?;
                WebviewUrl::External(dev_url)
            };

            #[cfg(not(debug_assertions))]
            let start_url = {
                let boot = server.bootstrap_url(initial_route);
                WebviewUrl::External(Url::parse(&boot).map_err(|e| format!("启动地址无效：{e}"))?)
            };

            let allowed_port = server.port;
            let win_builder = WebviewWindowBuilder::new(app, "main", start_url)
                .title("HitsoundBox")
                .visible(!use_splash)
                .inner_size(settings.width as f64, settings.height as f64)
                .min_inner_size(900.0, 600.0)
                .decorations(false)
                .resizable(true)
                .center()
                .disable_drag_drop_handler()
                .zoom_hotkeys_enabled(false)
                .data_directory(wv2_dir)
                .on_navigation(move |url| {
                    url.scheme() == "http"
                        && url.host_str() == Some("127.0.0.1")
                        && is_app_document_path(url.path())
                        && (url.port() == Some(allowed_port)
                            || (cfg!(debug_assertions) && url.port() == Some(1420)))
                });

            #[cfg(windows)]
            let win_builder = {
                let enable_dcomp = std::env::var("HSB_WEBVIEW2_ENABLE_DCOMP")
                    .is_ok_and(|value| value == "1" || value.eq_ignore_ascii_case("true"));
                win_builder
                    .additional_browser_args(resolve_windows_webview2_browser_args(enable_dcomp))
            };

            let window = win_builder.build()?;
            #[cfg(all(windows, not(debug_assertions)))]
            disable_webview2_browser_accelerators(&window);
            #[cfg(windows)]
            {
                use std::sync::atomic::{AtomicBool, Ordering};
                let shadow_enabled = Arc::new(AtomicBool::new(
                    settings.display_mode != DisplayMode::BorderlessFullscreen,
                ));
                let window_for_events = window.clone();
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::Resized(_)) {
                        let win = window_for_events.clone();
                        let shadow_state = Arc::clone(&shadow_enabled);
                        tauri::async_runtime::spawn(async move {
                            if let Ok(is_fullscreen) = win.is_fullscreen() {
                                let want_shadow = !is_fullscreen;
                                if shadow_state.swap(want_shadow, Ordering::Relaxed) != want_shadow
                                {
                                    let _ = win.set_shadow(want_shadow);
                                }
                            }
                        });
                    }
                });
            }
            let _ = record_startup_event(&data_root, "webview_window_created");

            let wake = startup_slot
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .publish(splash.clone());
            if !use_splash {
                startup_splash::apply_display_mode(&window, settings.display_mode);
                if wake {
                    let _ = window.set_focus();
                }
            } else if wake {
                splash.abort_and_reveal(app.handle());
            } else {
                let target = startup_splash::resolve_target(&window, settings.display_mode);
                splash.launch(app.handle().clone(), target);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_frontend_ota_status,
            commands::check_frontend_ota,
            commands::apply_pending_frontend_ota,
            commands::confirm_frontend_boot_ok,
            commands::get_bootstrap_info,
            commands::get_settings,
            commands::pick_local_folder_cmd,
            commands::detect_timing_analyzer_exe_cmd,
            commands::pick_timing_analyzer_exe_cmd,
            commands::run_external_timing_analyzer_cmd,
            commands::save_settings,
            commands::auth_get_state,
            commands::auth_refresh_user,
            commands::auth_start_login,
            commands::auth_cancel_login,
            commands::auth_logout,
            commands::detect_osu_songs_folder_cmd,
            commands::detect_osu_skins_folder_cmd,
            commands::cancel_beatmap_scan,
            commands::scan_local_beatmaps_cmd,
            commands::query_local_beatmaps_cmd,
            commands::query_local_beatmap_page_cmd,
            commands::query_local_beatmap_summary_page_cmd,
            commands::query_local_beatmap_difficulty_page_cmd,
            commands::open_local_beatmap_in_editor,
            commands::import_local_file_path,
            commands::save_local_beatmap_folder_cmd,
            commands::get_saved_songs_folder_cmd,
            commands::open_local_folder_cmd,
            commands::take_pending_launch_actions,
            commands::download_beatmap_archive_cmd,
            commands::cancel_beatmap_download_cmd,
            commands::download_user_sounds_cmd,
            commands::cancel_user_sounds_download_cmd,
            commands::get_local_sound_cache_state_cmd,
            commands::reconcile_local_user_sounds_cmd,
            commands::midi_timbre_status_cmd,
            commands::midi_timbre_download_cmd,
            commands::midi_timbre_delete_cmd,
        ])
        .run(tauri::generate_context!());
    if let Err(error) = result {
        let _ = record_startup_event(&startup_log_root, "startup_failed");
        eprintln!("{error}");
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR};
            let title: Vec<_> = "HitsoundBox".encode_utf16().chain(Some(0)).collect();
            let message: Vec<_> = format!("无法启动 HitsoundBox。\n{error}")
                .encode_utf16()
                .chain(Some(0))
                .collect();
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    message.as_ptr(),
                    title.as_ptr(),
                    MB_ICONERROR,
                );
            }
        }
        std::process::exit(1);
    }
}

fn is_app_document_path(path: &str) -> bool {
    let path = path.trim_end_matches('/').to_ascii_lowercase();
    if matches!(
        path.as_str(),
        "" | "/editor"
            | "/me"
            | "/workshop"
            | "/settings"
            | "/beatmaps"
            | "/changelog"
            | "/admin"
            | "/mod-queue"
            | "/events"
            | "/newcomer-event"
            | "/__desktop/bootstrap"
    ) {
        return true;
    }
    let Some((page, key)) = path.strip_prefix('/').and_then(|path| path.split_once('/')) else {
        return false;
    };
    !key.is_empty()
        && match page {
            "events" => {
                (4..=64).contains(&key.len())
                    && key
                        .bytes()
                        .all(|ch| ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'-')
            }
            "user" | "mod-queue" => key.bytes().all(|ch| ch.is_ascii_digit()),
            "admin" => {
                !key.starts_with('-')
                    && !key.ends_with('-')
                    && !key.contains("..")
                    && key.bytes().all(|ch| ch.is_ascii_lowercase() || ch == b'-')
            }
            "l" => {
                (4..=12).contains(&key.len())
                    && key
                        .bytes()
                        .all(|ch| b"23456789abcdefghjkmnpqrstuvwxyz".contains(&ch))
            }
            _ => false,
        }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn direct_composition_requires_an_explicit_opt_in() {
        assert_eq!(
            resolve_windows_webview2_browser_args(false),
            WINDOWS_WEBVIEW2_BROWSER_ARGS
        );
        assert_eq!(
            resolve_windows_webview2_browser_args(true),
            WINDOWS_WEBVIEW2_BROWSER_ARGS
                .replace(",DCompPresenter", "")
                .replace(" --disable-direct-composition-video-overlays", "")
                .replace(" --disable-direct-composition", "")
        );
    }

    #[test]
    fn single_instance_wake_during_window_creation_is_replayed_once() {
        let mut slot = StartupSlot::default();
        assert!(slot.wake().is_none());
        assert!(slot.wake().is_none());
        let c = StartupSplashController::pending(DisplayMode::Maximized);
        assert!(slot.publish(c.clone()));
        assert!(!slot.wake_pending);
        assert!(Arc::ptr_eq(&slot.wake().unwrap(), &c));
        assert!(!slot.wake_pending);
        assert!(!StartupSplashController::disabled().active());
    }

    #[tokio::test]
    async fn frontend_ota_init_failure_serves_embedded_and_records_startup_event() {
        let dir = tempfile::tempdir().unwrap();
        let blocked = dir.path().join("web-bundles");
        std::fs::write(&blocked, "keep").unwrap();
        let ota = init_frontend_ota(dir.path(), "1.1.0", "http://127.0.0.1", Some("key"));
        assert!(!ota.has_active_bundle());
        assert_eq!(
            ota.resolve_asset("index.html", || Some((b"embedded".to_vec(), String::new())))
                .unwrap()
                .0,
            b"embedded"
        );
        assert!(ota.confirm_boot_ok(None, None).is_ok());
        assert!(ota.check_and_stage().await.is_err());
        assert_eq!(std::fs::read_to_string(blocked).unwrap(), "keep");
        assert!(std::fs::read_to_string(dir.path().join("startup.log"))
            .unwrap()
            .contains("frontend_ota_init_failed"));
    }

    #[cfg(windows)]
    #[test]
    fn frontend_ota_initial_persist_failure_and_missing_key_allow_boot() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let bundles = dir.path().join("web-bundles");
        std::fs::create_dir(&bundles).unwrap();
        let state = bundles.join("state.json");
        std::fs::write(&state, "{}").unwrap();
        // Permit reads and writes, but hold off atomic replacement until this handle closes.
        let _lock = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(&state)
            .unwrap();
        for key in [Some("key"), None] {
            let ota = init_frontend_ota(dir.path(), "1.1.0", "http://127.0.0.1", key);
            assert!(ota.confirm_boot_ok(None, None).is_ok());
            assert!(!ota.has_active_bundle());
        }
        assert_eq!(std::fs::read_to_string(state).unwrap(), "{}");
        assert_eq!(
            std::fs::read_to_string(dir.path().join("startup.log"))
                .unwrap()
                .matches("frontend_ota_init_failed")
                .count(),
            2
        );
    }

    #[test]
    fn event_document_routes() {
        for path in [
            "/events",
            "/events/newcomer-event",
            "/events/post_1234-ab",
            "/newcomer-event",
            "/admin/event-reviewers",
            "/admin/users",
        ] {
            assert!(is_app_document_path(path), "{path}");
        }
        for path in [
            "/events/ab",
            "/events/a/b",
            "/api/events/media/picture.png",
            "/admin/-bad",
            "/admin/bad-",
            "/admin/a..b",
            "/admin/bad_name",
            "/admin/a/b",
        ] {
            assert!(!is_app_document_path(path), "{path}");
        }
    }

    #[test]
    fn cli_routes_and_relative_files_use_the_launching_instance() {
        for (page, route) in [
            ("mod-queue", "/mod-queue"),
            (" ModQueue ", "/mod-queue"),
            ("me", "/me"),
            ("profile", "/me"),
            ("local", "/beatmaps"),
            ("home", "/"),
        ] {
            let args = ["hsb", "--page", page, "--", "sets/one.osz"].map(String::from);
            let cli = parse_cli_args(&args);
            assert_eq!(initial_route(cli.initial_page.as_deref()), route);
            let cwd = std::env::temp_dir().join("launch location");
            let actions = launch_actions(cli.initial_page, cli.open_files, &cwd);
            assert!(
                matches!(&actions[..], [LaunchAction::ShowPage { .. }, LaunchAction::OpenFile { path }]
                if Path::new(path) == cwd.join("sets/one.osz"))
            );
        }
    }

    #[test]
    fn purges_only_http_and_code_cache_when_frontend_digest_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let wv2_dir = tmp.path().join("webview2");
        let profile = wv2_dir.join("EBWebView").join("Default");
        std::fs::create_dir_all(profile.join("Cache").join("Cache_Data")).unwrap();
        std::fs::create_dir_all(profile.join("Code Cache").join("js")).unwrap();
        std::fs::create_dir_all(profile.join("IndexedDB")).unwrap();
        std::fs::create_dir_all(profile.join("Network")).unwrap();

        let stale_cache = profile.join("Cache").join("Cache_Data").join("data_1");
        let stale_code = profile.join("Code Cache").join("js").join("entry");
        let idb_file = profile.join("IndexedDB").join("projects.ldb");
        let cookies_file = profile.join("Network").join("Cookies");
        std::fs::write(&stale_cache, b"old-html").unwrap();
        std::fs::write(&stale_code, b"old-code").unwrap();
        std::fs::write(&idb_file, b"keep-projects").unwrap();
        std::fs::write(&cookies_file, b"keep-cookies").unwrap();

        // First launch with v1 HTML purges stale HTTP/code cache but preserves user storage
        purge_stale_webview_http_cache(&wv2_dir, b"<html>v1</html>");
        assert!(!stale_cache.exists());
        assert!(!stale_code.exists());
        assert_eq!(std::fs::read(&idb_file).unwrap(), b"keep-projects");
        assert_eq!(std::fs::read(&cookies_file).unwrap(), b"keep-cookies");

        // Warm cache created under v1 stays intact on repeat v1 launches
        std::fs::create_dir_all(profile.join("Cache").join("Cache_Data")).unwrap();
        std::fs::write(&stale_cache, b"warm-v1").unwrap();
        purge_stale_webview_http_cache(&wv2_dir, b"<html>v1</html>");
        assert!(stale_cache.exists());

        // Upgrading to v2 HTML purges the v1 cache again
        purge_stale_webview_http_cache(&wv2_dir, b"<html>v2</html>");
        assert!(!stale_cache.exists());
        assert!(idb_file.exists());
    }

    #[test]
    fn windows_webview2_args_preserve_defaults_and_disable_direct_composition() {
        for expected in [
            "msWebOOUI",
            "msPdfOOUI",
            "msSmartScreenProtection",
            "DCompPresenter",
            "CustomCursorViewportContainment",
            "--autoplay-policy=no-user-gesture-required",
            "--disable-direct-composition",
            "--disable-direct-composition-video-overlays",
        ] {
            assert!(
                WINDOWS_WEBVIEW2_BROWSER_ARGS.contains(expected),
                "missing expected WebView2 arg {expected} in {WINDOWS_WEBVIEW2_BROWSER_ARGS}"
            );
        }
    }

    #[test]
    fn cold_start_over_256_launch_files_keeps_first_file_authorized_until_consumed() {
        let dir = tempfile::tempdir().unwrap();
        let mut files = Vec::with_capacity(260);
        for i in 0..260 {
            let file = dir.path().join(format!("beatmap_{i}.osu"));
            std::fs::write(&file, b"osu file format v14").unwrap();
            files.push(file.to_string_lossy().into_owned());
        }
        let actions = launch_actions(None, files.clone(), dir.path());
        assert_eq!(actions.len(), 260);
        let approved = Mutex::new(commands::BoundedApprovalSet::new(256));
        approve_pending_launch_actions(&actions, &approved);

        // First file must still be authorized when consumed after all 260 files were queued.
        let first_key = commands::normalize_approval_key(Path::new(&files[0])).unwrap();
        {
            let mut guard = approved.lock().unwrap();
            assert!(guard.contains(&first_key));
            assert!(guard.consume(&first_key));
            for file in &files[1..] {
                let key = commands::normalize_approval_key(Path::new(file)).unwrap();
                assert!(guard.consume(&key), "missing authorization for {file}");
            }
            assert_eq!(guard.pending_len(), 0);
            assert_eq!(guard.len(), 256);
        }
    }
}
