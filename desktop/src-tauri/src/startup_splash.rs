//! The WebView stays opaque. Only this temporary native window uses per-pixel alpha.
use crate::settings::{ClientSettings, DisplayMode};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SplashTargetRect {
    pub left: i32,
    pub top: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct SplashFrameState {
    pub rect: SplashTargetRect,
    pub corner_radius: f64,
    pub fill_rgb: [u8; 3],
    pub border_alpha: f64,
    pub bar_scale: [f64; 6],
    pub bar_alpha: [f64; 6],
    pub overlay_alpha: u8,
}

const BARS: [(u8, u8, u8); 6] = [
    (6, 14, 17),
    (10, 10, 21),
    (14, 7, 25),
    (18, 12, 19),
    (22, 9, 22),
    (26, 14, 17),
];
const REVEAL_MS: f64 = 680.;
const FADE_MS: f64 = 220.;

pub fn should_play_startup_splash(performance_mode: bool, system_animations_enabled: bool) -> bool {
    !performance_mode && system_animations_enabled
}

pub fn should_play_for_settings(settings: &ClientSettings) -> bool {
    #[cfg(windows)]
    let enabled = native::animations_enabled();
    #[cfg(not(windows))]
    let enabled = false;
    should_play_startup_splash(settings.performance_mode, enabled)
}

pub fn compute_frame_state(phase_elapsed_ms: f64, target: &SplashTargetRect) -> SplashFrameState {
    let t = ((phase_elapsed_ms - 240.) / 440.).clamp(0., 1.);
    let remain = (1. - t).powi(4);
    let scale = target.scale_factor;
    let axis = |origin: i32, size: u32| {
        let extent = (size as f64 + (128. * scale - size as f64) * remain).round() as u32;
        let offset = (i64::from(size) - i64::from(extent)) / 2;
        ((i64::from(origin) + offset) as i32, extent)
    };
    let (left, width) = axis(target.left, target.width);
    let (top, height) = axis(target.top, target.height);
    let bars =
        std::array::from_fn(|i| 1. - ((phase_elapsed_ms - i as f64 * 22.) / 150.).clamp(0., 1.));
    let fade = ((phase_elapsed_ms - REVEAL_MS) / FADE_MS).clamp(0., 1.);
    SplashFrameState {
        rect: SplashTargetRect {
            left,
            top,
            width,
            height,
            scale_factor: scale,
        },
        corner_radius: 32. * scale * remain,
        fill_rgb: std::array::from_fn(|i| {
            ([15., 14., 25.][i] + [10., 11., 6.][i] * remain).round() as u8
        }),
        border_alpha: 0.16 * (1. - t),
        bar_scale: bars,
        bar_alpha: bars,
        overlay_alpha: (255. * (1. - fade)).round() as u8,
    }
}

// Copy runs of opaque interior pixels in bulk, including in unoptimized builds.
fn solid(run: &mut [u8], bgra: [u8; 4]) {
    if run.is_empty() {
        return;
    }
    run[..4].copy_from_slice(&bgra);
    let mut n = 4;
    while n < run.len() {
        run.copy_within(..n.min(run.len() - n), n);
        n *= 2;
    }
}

fn edge(distance: f64, s: &SplashFrameState) -> [u8; 4] {
    let d = distance / s.rect.scale_factor;
    let cover = (0.5 - distance).clamp(0., 1.);
    let glow = s.border_alpha * (1. - d.abs() / 2.).max(0.).powi(2);
    let shadow = 0.26 * (1. - d.max(0.) / 16.).max(0.).powi(2);
    let body = cover * (1. - glow);
    let alpha = glow + body + (1. - cover) * (1. - glow) * shadow;
    let [r, g, b] = s.fill_rgb;
    let channel = |fill: u8, pink: f64| (fill as f64 * body + pink * glow).round() as u8;
    [
        channel(b, 171.),
        channel(g, 102.),
        channel(r, 255.),
        (alpha * 255.).round() as u8,
    ]
}

pub fn render_splash_frame(
    buf: &mut [u8],
    stride_px: u32,
    height_px: u32,
    state: &SplashFrameState,
    canvas_left: i32,
    canvas_top: i32,
) {
    let Some(stride) = (stride_px as usize).checked_mul(4) else {
        return;
    };
    let Some(len) = stride.checked_mul(height_px as usize) else {
        return;
    };
    let Some(buf) = buf.get_mut(..len) else {
        return;
    };
    if stride == 0 || height_px == 0 {
        return;
    }
    let rect = state.rect;
    let (hw, hh) = (rect.width as f64 / 2., rect.height as f64 / 2.);
    let cx = rect.left as f64 - canvas_left as f64 + hw;
    let cy = rect.top as f64 - canvas_top as f64 + hh;
    let r = state.corner_radius.min(hw).min(hh);
    let scale = rect.scale_factor;
    let clip = |x: f64| (x as usize).min(stride_px as usize);
    let left = clip((cx - hw - 16. * scale - 1.).floor()) * 4;
    let right = clip((cx + hw + 16. * scale + 1.).ceil()) * 4;
    // In the middle span the rounded-box signed distance is constant near
    // the horizontal edges. Leave a narrow vertical strip for the side glow.
    let inset = r + 2. * scale;
    let start = (clip((cx - hw + inset).ceil()) * 4).min(right);
    let end = (clip((cx + hw - inset).floor()) * 4).max(start);
    for (y, row) in buf.chunks_exact_mut(stride).enumerate() {
        let dy = (y as f64 + 0.5 - cy).abs() - hh + r;
        let shade = |x: f64| {
            let dx = (x - cx).abs() - hw + r;
            let dist = (dx.max(0.).powi(2) + dy.max(0.).powi(2)).sqrt() + dx.max(dy).min(0.) - r;
            edge(dist, state)
        };
        row[..left].fill(0);
        row[right..].fill(0);
        solid(&mut row[start..end], edge(dy - r, state));
        for range in [left..start, end..right] {
            for x in range.step_by(4) {
                row[x..x + 4].copy_from_slice(&shade((x / 4) as f64 + 0.5));
            }
        }
    }

    // The waveform keeps the icon's logical size during the 20ms overlap.
    let unit = 4. * scale;
    for (i, (x, a, b)) in BARS.iter().copied().enumerate() {
        if state.bar_alpha[i] == 0. {
            continue;
        }
        let x0 = cx + (x as f64 - 16.) * unit;
        let y0 = cy + ((a + b) as f64 / 2. - 16.) * unit;
        let half = (b - a) as f64 / 2. * unit * state.bar_scale[i];
        let extent = half + unit + 1.;
        for y in (y0 - extent) as usize..((y0 + extent).ceil() as usize).min(height_px as usize) {
            let dy = ((y as f64 + 0.5 - y0).abs() - half).max(0.);
            for x in clip(x0 - unit - 1.)..clip((x0 + unit + 1.).ceil()) {
                let dist = ((x as f64 + 0.5 - x0).powi(2) + dy * dy).sqrt();
                let alpha = (unit + 0.5 - dist).clamp(0., 1.) * state.bar_alpha[i];
                let pos = y * stride + x * 4;
                for (dst, src) in buf[pos..pos + 4].iter_mut().zip([171., 102., 255., 255.]) {
                    *dst = (*dst as f64 * (1. - alpha) + src * alpha).round() as u8;
                }
            }
        }
    }
}

pub struct StartupSplashController {
    mode: Option<DisplayMode>,
    ready: AtomicBool,
    // Only single_instance requests an abort. The queued UI callback must
    // see that request even if the animation has already claimed reveal.
    aborted: Arc<AtomicBool>,
    #[cfg(windows)]
    initial_foreground: Option<(usize, u32)>,
    worker_active: AtomicBool,
    claimed: AtomicBool,
    shown: Arc<AtomicBool>,
}

impl StartupSplashController {
    fn new(mode: Option<DisplayMode>) -> Arc<Self> {
        Arc::new(Self {
            mode,
            ready: AtomicBool::new(false),
            aborted: Arc::new(AtomicBool::new(false)),
            #[cfg(windows)]
            initial_foreground: native::foreground(),
            worker_active: AtomicBool::new(false),
            claimed: AtomicBool::new(false),
            shown: Arc::new(AtomicBool::new(false)),
        })
    }

    pub fn disabled() -> Arc<Self> {
        Self::new(None)
    }

    // Setup publishes the controller before WebView creation so even an early
    // boot confirmation reaches the same instance that will animate.
    pub(crate) fn pending(mode: DisplayMode) -> Arc<Self> {
        Self::new(Some(mode))
    }

    pub fn start(app: AppHandle, target: SplashTargetRect, display_mode: DisplayMode) -> Arc<Self> {
        let controller = Self::pending(display_mode);
        controller.launch(app, Some(target));
        controller
    }

    pub(crate) fn launch(self: &Arc<Self>, app: AppHandle, target: Option<SplashTargetRect>) {
        #[cfg(windows)]
        if let Some((target, owner)) = target.and_then(|rect| {
            let hwnd = app.get_webview_window("main")?.hwnd().ok()?;
            Some((rect, hwnd.0 as usize))
        }) {
            self.worker_active.store(true, Ordering::SeqCst);
            let controller = self.clone();
            let handle = app.clone();
            if std::thread::Builder::new()
                .name("startup-splash".into())
                .spawn(move || {
                    // A failed Win32 call or a dismissed splash must never strand main.
                    let _ = native::animate(&controller, &handle, target, owner);
                    controller.worker_active.store(false, Ordering::SeqCst);
                    controller.reveal(&handle);
                })
                .is_ok()
            {
                return;
            }
            self.worker_active.store(false, Ordering::SeqCst);
        }
        #[cfg(not(windows))]
        let _ = target;
        self.reveal(&app);
    }

    pub fn notify_frontend_ready(&self) {
        if self.mode.is_some() {
            self.ready.store(true, Ordering::Release);
        }
    }

    #[cfg(any(windows, test))]
    fn hold_done(&self, elapsed_ms: u128) -> bool {
        self.aborted.load(Ordering::Acquire)
            || elapsed_ms >= 2500
            || (elapsed_ms >= 180 && self.ready.load(Ordering::Acquire))
    }

    fn claim_reveal(&self) -> bool {
        self.mode.is_some() && !self.claimed.swap(true, Ordering::AcqRel)
    }

    fn reveal(&self, app: &AppHandle) {
        let Some(mode) = self.mode else { return };
        if !self.claim_reveal() {
            return;
        }
        let handle = app.clone();
        let shown = self.shown.clone();
        #[cfg(windows)]
        let (initial, wake) = (self.initial_foreground, self.aborted.clone());
        if app
            .run_on_main_thread(move || {
                if let Some(window) = handle.get_webview_window("main") {
                    #[cfg(not(windows))]
                    if window.is_visible().unwrap_or(false) {
                        shown.store(true, Ordering::Release);
                        return;
                    }
                    let show = || {
                        apply_display_mode(&window, mode);
                        window.show().is_ok() && window.is_visible().unwrap_or(false)
                    };
                    #[cfg(windows)]
                    let visible = if native::should_focus(initial, native::foreground(), &wake) {
                        show()
                    } else {
                        let Ok(hwnd) = window.hwnd() else { return };
                        native::show_in_background(hwnd.0.cast(), show)
                    };
                    #[cfg(not(windows))]
                    let visible = show();
                    if !visible {
                        return;
                    }
                    shown.store(true, Ordering::Release);
                    #[cfg(windows)]
                    if !native::should_focus(initial, native::foreground(), &wake) {
                        return;
                    }
                    let _ = window.set_focus();
                }
            })
            .is_err()
        {
            self.claimed.store(false, Ordering::Release);
        }
    }

    // Only the creating thread can destroy the overlay. Let it finish before showing
    // main, without joining from a re-entrant single-instance callback.
    fn request_abort(&self) -> bool {
        if self.mode.is_none() {
            return false;
        }
        self.aborted.store(true, Ordering::SeqCst);
        !self.worker_active.load(Ordering::SeqCst)
    }

    pub fn abort_and_reveal(&self, app: &AppHandle) {
        if self.request_abort() {
            self.reveal(app);
        }
    }

    pub(crate) fn active(&self) -> bool {
        self.mode.is_some() && !self.shown.load(Ordering::Acquire)
    }
}

pub(crate) fn apply_display_mode(window: &tauri::WebviewWindow, mode: DisplayMode) {
    match mode {
        DisplayMode::Windowed => {}
        DisplayMode::Maximized => {
            let _ = window.maximize();
        }
        DisplayMode::BorderlessFullscreen => {
            // Remove tao's shadow insets so WebView2 covers every monitor edge.
            let _ = window.set_shadow(false);
            let _ = window.set_fullscreen(true);
        }
    }
}

pub(crate) fn resolve_target(
    window: &tauri::WebviewWindow,
    mode: DisplayMode,
) -> Option<SplashTargetRect> {
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let rect = SplashTargetRect {
        left: pos.x,
        top: pos.y,
        width: size.width,
        height: size.height,
        scale_factor: window.scale_factor().ok()?,
    };
    #[cfg(windows)]
    if mode != DisplayMode::Windowed {
        return native::monitor_target(rect, mode);
    }
    #[cfg(not(windows))]
    let _ = mode;
    Some(rect)
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{
        mem::{size_of, zeroed},
        ptr::{null, null_mut},
        time::{Duration, Instant},
    };
    use windows_sys::Win32::{Foundation::*, Graphics::Gdi::*, UI::WindowsAndMessaging::*};

    // GetModuleHandleW is the only LibraryLoader API needed by this class.
    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> HINSTANCE;
    }

    pub(super) fn foreground() -> Option<(usize, u32)> {
        unsafe {
            let hwnd = GetForegroundWindow();
            let mut pid = 0;
            if hwnd.is_null() || GetWindowThreadProcessId(hwnd, &mut pid) == 0 {
                return None;
            }
            Some((hwnd as usize, pid))
        }
    }

    pub(super) fn should_focus(
        initial: Option<(usize, u32)>,
        current: Option<(usize, u32)>,
        wake: &AtomicBool,
    ) -> bool {
        wake.load(Ordering::SeqCst)
            || current.is_some_and(|(_, pid)| current == initial || pid == std::process::id())
    }

    // Tao's synchronous visibility and mode changes can each activate main
    // (SW_SHOW, SW_MAXIMIZE and fullscreen SetWindowPos). Keep Tao's state
    // in sync while vetoing activation on this UI thread only during reveal.
    pub(super) fn show_in_background(hwnd: HWND, show: impl FnOnce() -> bool) -> bool {
        unsafe extern "system" fn prevent_activation(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
            if code == HCBT_ACTIVATE as i32 {
                return 1;
            }
            CallNextHookEx(null_mut(), code, w, l)
        }
        struct ActivationGuard(HHOOK);
        impl Drop for ActivationGuard {
            fn drop(&mut self) {
                unsafe {
                    UnhookWindowsHookEx(self.0);
                }
            }
        }
        let hook = unsafe {
            SetWindowsHookExW(
                WH_CBT,
                Some(prevent_activation),
                null_mut(),
                windows_sys::Win32::System::Threading::GetCurrentThreadId(),
            )
        };
        if hook.is_null() {
            // Even if the thread hook is unavailable, don't strand a hidden main.
            unsafe {
                ShowWindow(hwnd, SW_SHOWNA);
                return IsWindowVisible(hwnd) != 0;
            }
        }
        let _guard = ActivationGuard(hook);
        show()
    }

    pub(super) fn animations_enabled() -> bool {
        let mut enabled: BOOL = 0;
        unsafe {
            SystemParametersInfoW(
                SPI_GETCLIENTAREAANIMATION,
                0,
                (&mut enabled as *mut BOOL).cast(),
                0,
            ) != 0
                && enabled != 0
        }
    }

    pub(super) fn monitor_target(
        window: SplashTargetRect,
        mode: DisplayMode,
    ) -> Option<SplashTargetRect> {
        let center = POINT {
            x: window.left.saturating_add((window.width / 2) as i32),
            y: window.top.saturating_add((window.height / 2) as i32),
        };
        unsafe {
            let monitor = MonitorFromPoint(center, MONITOR_DEFAULTTONEAREST);
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..zeroed()
            };
            if GetMonitorInfoW(monitor, &mut info) == 0 {
                return None;
            }
            select_rect(window, mode, info.rcWork, info.rcMonitor)
        }
    }

    pub(super) fn select_rect(
        window: SplashTargetRect,
        mode: DisplayMode,
        work: RECT,
        full: RECT,
    ) -> Option<SplashTargetRect> {
        let rect = match mode {
            DisplayMode::Windowed => return Some(window),
            DisplayMode::Maximized => work,
            DisplayMode::BorderlessFullscreen => full,
        };
        (rect.right > rect.left && rect.bottom > rect.top).then(|| SplashTargetRect {
            left: rect.left,
            top: rect.top,
            width: rect.right.abs_diff(rect.left),
            height: rect.bottom.abs_diff(rect.top),
            ..window
        })
    }

    // All handles belong to this thread. Drop also covers partial construction.
    struct Surface {
        class_name: Vec<u16>,
        instance: HINSTANCE,
        hwnd: HWND,
        dc: HDC,
        bitmap: HBITMAP,
        previous: HGDIOBJ,
        bits: *mut u8,
        width: u32,
        height: u32,
    }

    impl Drop for Surface {
        fn drop(&mut self) {
            unsafe {
                if !self.hwnd.is_null() {
                    DestroyWindow(self.hwnd);
                }
                if !self.previous.is_null() {
                    SelectObject(self.dc, self.previous);
                }
                if !self.dc.is_null() {
                    DeleteDC(self.dc);
                }
                if !self.bitmap.is_null() {
                    DeleteObject(self.bitmap);
                }
                UnregisterClassW(self.class_name.as_ptr(), self.instance);
            }
        }
    }

    impl Surface {
        fn create(owner: HWND, width: u32, height: u32) -> Option<Self> {
            let bytes = width.checked_mul(height)?.checked_mul(4)?;
            if owner.is_null() || bytes == 0 || bytes > isize::MAX as u32 {
                return None;
            }
            unsafe {
                let instance = GetModuleHandleW(null());
                if instance.is_null() {
                    return None;
                }
                let tid = windows_sys::Win32::System::Threading::GetCurrentThreadId();
                let class_name: Vec<u16> = format!("HitsoundBox.Startup.{tid}")
                    .encode_utf16()
                    .chain(Some(0))
                    .collect();
                let class = WNDCLASSW {
                    hInstance: instance,
                    lpszClassName: class_name.as_ptr(),
                    lpfnWndProc: Some(DefWindowProcW),
                    ..zeroed()
                };
                if RegisterClassW(&class) == 0 {
                    return None;
                }
                let mut s = Self {
                    class_name,
                    instance,
                    hwnd: null_mut(),
                    dc: null_mut(),
                    bitmap: null_mut(),
                    previous: null_mut(),
                    bits: null_mut(),
                    width,
                    height,
                };
                s.hwnd = CreateWindowExW(
                    WS_EX_LAYERED | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                    s.class_name.as_ptr(),
                    null(),
                    WS_POPUP,
                    0,
                    0,
                    1,
                    1,
                    owner,
                    null_mut(),
                    instance,
                    null(),
                );
                // Never publish a visible, unowned Process.MainWindowHandle candidate.
                if s.hwnd.is_null() || GetWindow(s.hwnd, GW_OWNER) != owner {
                    return None;
                }
                s.dc = CreateCompatibleDC(null_mut());
                if s.dc.is_null() {
                    return None;
                }
                let mut info: BITMAPINFO = zeroed();
                info.bmiHeader = BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: width as i32,
                    biHeight: -(height as i32),
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB,
                    ..zeroed()
                };
                let mut bits = null_mut();
                s.bitmap = CreateDIBSection(s.dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
                if s.bitmap.is_null() || bits.is_null() {
                    return None;
                }
                s.bits = bits.cast();
                let old = SelectObject(s.dc, s.bitmap);
                if old.is_null() || old as isize == -1 {
                    return None;
                }
                s.previous = old;
                Some(s)
            }
        }

        fn click_through(&self) -> Option<()> {
            unsafe {
                let style = GetWindowLongW(self.hwnd, GWL_EXSTYLE) as u32;
                (SetWindowLongW(self.hwnd, GWL_EXSTYLE, (style | WS_EX_TRANSPARENT) as i32) != 0)
                    .then_some(())
            }
        }

        fn present(&mut self, frame: &SplashFrameState, redraw: bool) -> Option<()> {
            let rect = frame.rect;
            let pad = padding(rect.scale_factor);
            let dst = POINT {
                x: rect.left.checked_sub(pad as i32)?,
                y: rect.top.checked_sub(pad as i32)?,
            };
            let width = rect.width.checked_add(pad * 2)?;
            let height = rect.height.checked_add(pad * 2)?;
            if width > self.width || height > self.height {
                return None;
            }
            let size = SIZE {
                cx: width as i32,
                cy: height as i32,
            };
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: frame.overlay_alpha,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            unsafe {
                if redraw {
                    // Only the active rows are touched. Creation checked the full
                    // 32-bit DIB byte count; GDI must finish before CPU writes.
                    GdiFlush();
                    let pixels = std::slice::from_raw_parts_mut(
                        self.bits,
                        (self.width * height * 4) as usize,
                    );
                    render_splash_frame(pixels, self.width, height, frame, dst.x, dst.y);
                }
                (UpdateLayeredWindow(
                    self.hwnd,
                    null_mut(),
                    &dst,
                    &size,
                    self.dc,
                    &POINT { x: 0, y: 0 },
                    0,
                    &blend,
                    ULW_ALPHA,
                ) != 0)
                    .then_some(())
            }
        }
    }

    fn padding(scale: f64) -> u32 {
        (16. * scale).ceil() as u32
    }

    fn pump(c: &StartupSplashController) -> Option<()> {
        unsafe {
            let mut msg: MSG = zeroed();
            while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                if matches!(msg.message, WM_QUIT | WM_CLOSE) {
                    return None;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        (!c.aborted.load(Ordering::SeqCst)).then_some(())
    }

    fn pace(start: Instant) {
        std::thread::sleep(Duration::from_nanos(16_666_667).saturating_sub(start.elapsed()));
    }

    pub(super) fn animate(
        c: &StartupSplashController,
        app: &AppHandle,
        target: SplashTargetRect,
        owner: usize,
    ) -> Option<()> {
        let scale = target.scale_factor;
        if !scale.is_finite() || scale <= 0. || target.width == 0 || target.height == 0 {
            return None;
        }
        let icon = (128. * scale).ceil() as u32;
        let extra = padding(scale).checked_mul(2)?;
        pump(c)?;
        let mut surface = Surface::create(
            owner as HWND,
            target.width.max(icon).checked_add(extra)?,
            target.height.max(icon).checked_add(extra)?,
        )?;
        surface.present(&compute_frame_state(0., &target), true)?;
        pump(c)?;
        unsafe {
            ShowWindow(surface.hwnd, SW_SHOWNOACTIVATE);
        }
        let hold = Instant::now();
        while !c.hold_done(hold.elapsed().as_millis()) {
            let tick = Instant::now();
            pump(c)?;
            pace(tick);
        }
        let phase = Instant::now();
        loop {
            let tick = Instant::now();
            pump(c)?;
            let ms = phase.elapsed().as_secs_f64() * 1000.;
            surface.present(&compute_frame_state(ms.min(REVEAL_MS), &target), true)?;
            if ms >= REVEAL_MS {
                break;
            }
            pace(tick);
        }
        prepare_fade(&surface, c, || c.reveal(app))?;
        let fade = Instant::now();
        loop {
            let tick = Instant::now();
            pump(c)?;
            let ms = fade.elapsed().as_secs_f64() * 1000.;
            surface.present(&compute_frame_state(REVEAL_MS + ms, &target), false)?;
            if ms >= FADE_MS {
                break;
            }
            pace(tick);
        }
        Some(())
    }

    fn prepare_fade(
        surface: &Surface,
        c: &StartupSplashController,
        reveal: impl FnOnce(),
    ) -> Option<()> {
        reveal();
        // A queued UI task may run later. Keep the opaque final frame until
        // show has completed, without blocking the UI thread.
        let queued = Instant::now();
        while !c.shown.load(Ordering::Acquire) {
            if queued.elapsed() >= Duration::from_millis(2500) {
                return None;
            }
            let tick = Instant::now();
            pump(c)?;
            pace(tick);
        }
        surface.click_through()
    }

    #[test]
    fn opaque_overlay_intercepts_clicks_until_show_is_confirmed() {
        let main = TestMain::new();
        for abort in [true, false] {
            let surface = Surface::create(main.0, 200, 200).unwrap();
            let c = StartupSplashController::pending(DisplayMode::Windowed);
            let transparent = || unsafe {
                GetWindowLongW(surface.hwnd, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT != 0
            };
            let result = prepare_fade(&surface, &c, || {
                assert!(!transparent(), "still waiting for main.show()");
                if abort {
                    c.request_abort();
                } else {
                    c.shown.store(true, Ordering::Release);
                }
            });
            assert_eq!(result.is_some(), !abort);
            assert_eq!(transparent(), !abort);
        }
    }

    #[cfg(test)]
    struct TestMain(HWND);

    #[cfg(test)]
    impl TestMain {
        fn new() -> Self {
            let hwnd = unsafe {
                CreateWindowExW(
                    0,
                    windows_sys::w!("STATIC"),
                    null(),
                    WS_OVERLAPPEDWINDOW,
                    -30000,
                    -30000,
                    200,
                    200,
                    null_mut(),
                    null_mut(),
                    GetModuleHandleW(null()),
                    null(),
                )
            };
            assert!(!hwnd.is_null());
            Self(hwnd)
        }
    }

    #[cfg(test)]
    impl Drop for TestMain {
        fn drop(&mut self) {
            unsafe {
                DestroyWindow(self.0);
            }
        }
    }

    #[test]
    fn delayed_reveal_respects_foreground_change_but_queued_wake_wins() {
        let c = StartupSplashController::pending(DisplayMode::Windowed);
        let initial = Some((10, 0));
        let other = Some((20, u32::MAX));
        assert!(c.claim_reveal());
        assert!(should_focus(initial, initial, &c.aborted));
        assert!(should_focus(
            initial,
            Some((30, std::process::id())),
            &c.aborted
        ));
        assert!(!should_focus(initial, other, &c.aborted));
        assert!(!should_focus(initial, Some((11, 0)), &c.aborted));
        assert!(!should_focus(initial, None, &c.aborted));
        assert!(!should_focus(None, other, &c.aborted));
        c.request_abort();
        assert!(!c.claim_reveal());
        assert!(should_focus(initial, other, &c.aborted));
        assert!(should_focus(initial, None, &c.aborted));
    }

    #[test]
    fn background_show_keeps_ui_thread_inactive() {
        for mode in [
            DisplayMode::Windowed,
            DisplayMode::Maximized,
            DisplayMode::BorderlessFullscreen,
        ] {
            let main = TestMain::new();
            unsafe {
                // Keep even the maximized test window visually empty.
                let region = CreateRectRgn(0, 0, 0, 0);
                assert!(!region.is_null());
                if SetWindowRgn(main.0, region, 0) == 0 {
                    DeleteObject(region);
                    panic!("could not set test window region");
                }
                assert!(show_in_background(main.0, || {
                    match mode {
                        DisplayMode::Windowed => {}
                        DisplayMode::Maximized => {
                            ShowWindow(main.0, SW_MAXIMIZE);
                        }
                        DisplayMode::BorderlessFullscreen => {
                            assert_ne!(
                                SetWindowPos(
                                    main.0,
                                    null_mut(),
                                    -30000,
                                    -30000,
                                    800,
                                    600,
                                    SWP_ASYNCWINDOWPOS | SWP_NOZORDER
                                ),
                                0
                            );
                        }
                    }
                    ShowWindow(main.0, SW_SHOW);
                    IsWindowVisible(main.0) != 0
                }));
                assert_eq!(IsZoomed(main.0) != 0, mode == DisplayMode::Maximized);
                let mut info: GUITHREADINFO = zeroed();
                info.cbSize = size_of::<GUITHREADINFO>() as u32;
                assert_ne!(
                    GetGUIThreadInfo(
                        windows_sys::Win32::System::Threading::GetCurrentThreadId(),
                        &mut info
                    ),
                    0
                );
                assert_ne!(info.hwndActive, main.0, "{mode:?}");
            }
        }
    }

    #[test]
    fn visible_popup_has_cross_thread_owner_and_releases_resources() {
        let main = TestMain::new();
        let owner = main.0 as usize;
        let worker = std::thread::spawn(move || unsafe {
            let owner = owner as HWND;
            let mut surface = Surface::create(owner, 200, 200).unwrap();
            let (hwnd, dc, bitmap) = (surface.hwnd, surface.dc, surface.bitmap);
            let target = SplashTargetRect {
                left: -30000,
                top: -30000,
                width: 160,
                height: 160,
                scale_factor: 1.,
            };
            surface
                .present(&compute_frame_state(0., &target), true)
                .unwrap();
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            assert_ne!(IsWindowVisible(hwnd), 0);
            assert_eq!(IsWindowVisible(owner), 0);
            assert_ne!(
                GetWindowThreadProcessId(hwnd, null_mut()),
                GetWindowThreadProcessId(owner, null_mut())
            );
            // Process.MainWindowHandle only considers visible, unowned windows.
            assert_eq!(GetWindow(hwnd, GW_OWNER), owner);
            drop(surface);
            GdiFlush();
            assert_eq!(IsWindow(hwnd), 0);
            assert_ne!(IsWindow(owner), 0);
            assert!(GetCurrentObject(dc, OBJ_BITMAP as u32).is_null());
            let mut dib: DIBSECTION = zeroed();
            assert_eq!(
                GetObjectW(
                    bitmap,
                    size_of::<DIBSECTION>() as i32,
                    (&mut dib as *mut DIBSECTION).cast()
                ),
                0
            );
        });
        // Keep dispatching owner messages, just as the Tauri UI thread does.
        let start = Instant::now();
        let c = StartupSplashController::disabled();
        while !worker.is_finished() {
            assert!(
                start.elapsed() < Duration::from_secs(5),
                "popup thread stalled"
            );
            pump(&c).unwrap();
            std::thread::sleep(Duration::from_millis(1));
        }
        worker.join().unwrap();
    }

    #[test]
    fn hidden_layered_window_releases_class_bitmap_and_dc_on_every_exit() {
        let main = TestMain::new();
        unsafe {
            for _ in 0..4 {
                let mut surface =
                    Surface::create(main.0, 200, 200).expect("create hidden layered window");
                let (hwnd, bitmap, dc) = (surface.hwnd, surface.bitmap, surface.dc);
                let name = surface.class_name.clone();
                let instance = surface.instance;
                assert_ne!(IsWindow(hwnd), 0);
                assert_eq!(IsWindowVisible(hwnd), 0);
                assert_eq!(GetCurrentObject(dc, OBJ_BITMAP as u32), bitmap);
                let mut dib: DIBSECTION = zeroed();
                assert_eq!(
                    GetObjectW(
                        bitmap,
                        size_of::<DIBSECTION>() as i32,
                        (&mut dib as *mut DIBSECTION).cast()
                    ),
                    size_of::<DIBSECTION>() as i32
                );
                // GetObjectW can report the absolute bitmap height. Check row
                // orientation through the selected DC, not the returned sign.
                assert_eq!(dib.dsBmih.biHeight.abs(), 200);
                assert_eq!(dib.dsBmih.biBitCount, 32);
                assert_eq!(dib.dsBm.bmBits, surface.bits.cast());
                surface.bits.cast::<u32>().write(0xffff0000);
                surface.bits.cast::<u32>().add(199 * 200).write(0xff0000ff);
                assert_eq!(GetPixel(dc, 0, 0), 0x0000ff);
                assert_eq!(GetPixel(dc, 0, 199), 0xff0000);
                let target = SplashTargetRect {
                    left: 40,
                    top: 40,
                    width: 160,
                    height: 160,
                    scale_factor: 1.,
                };
                surface
                    .present(&compute_frame_state(0., &target), true)
                    .unwrap();
                surface
                    .present(&compute_frame_state(680., &target), true)
                    .unwrap();
                surface
                    .present(&compute_frame_state(790., &target), false)
                    .unwrap();
                assert_eq!(GetCurrentObject(dc, OBJ_BITMAP as u32), bitmap);
                surface.click_through().unwrap();
                assert_ne!(
                    GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT,
                    0
                );
                assert_eq!(IsWindowVisible(hwnd), 0);
                let oversized = SplashTargetRect {
                    width: 201,
                    ..target
                };
                assert!(surface
                    .present(&compute_frame_state(680., &oversized), true)
                    .is_none());
                drop(surface);
                // Flush this thread's batched GDI deletes before inspecting handles.
                assert_ne!(GdiFlush(), 0);
                assert_eq!(IsWindow(hwnd), 0);
                // GetObjectType can still decode a stale handle's type. Read
                // the actual object and selection to verify both are gone.
                assert_eq!(
                    GetObjectW(
                        bitmap,
                        size_of::<DIBSECTION>() as i32,
                        (&mut dib as *mut DIBSECTION).cast()
                    ),
                    0
                );
                assert!(GetCurrentObject(dc, OBJ_BITMAP as u32).is_null());
                assert_eq!(GetClassInfoW(instance, name.as_ptr(), &mut zeroed()), 0);
            }
        }
    }

    #[test]
    fn rejects_invalid_or_overflowing_dib_before_allocation() {
        let main = TestMain::new();
        assert!(Surface::create(null_mut(), 200, 200).is_none());
        assert!(Surface::create(main.0, 0, 200).is_none());
        assert!(Surface::create(main.0, u32::MAX, 2).is_none());
        assert!(Surface::create(main.0, 65536, 65536).is_none());
    }

    #[test]
    fn abort_before_first_frame_or_during_hold_stops_the_pump() {
        let c = StartupSplashController::pending(DisplayMode::Windowed);
        assert!(pump(&c).is_some());
        assert!(c.request_abort());
        assert!(c.hold_done(0));
        assert!(pump(&c).is_none());
        assert!(pump(&c).is_none());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TARGET: SplashTargetRect = SplashTargetRect {
        left: -1800,
        top: -200,
        width: 1500,
        height: 900,
        scale_factor: 1.5,
    };

    #[test]
    fn motion_and_hold_gates() {
        assert!(should_play_startup_splash(false, true));
        for (performance, animations) in [(true, true), (true, false), (false, false)] {
            assert!(!should_play_startup_splash(performance, animations));
        }
        let c = StartupSplashController::pending(DisplayMode::Windowed);
        assert!(!c.hold_done(2499));
        assert!(c.hold_done(2500));
        c.notify_frontend_ready();
        c.notify_frontend_ready();
        assert!(!c.hold_done(179));
        assert!(c.hold_done(180));
        let disabled = StartupSplashController::disabled();
        disabled.notify_frontend_ready();
        assert!(!disabled.ready.load(Ordering::Acquire));
        assert!(!disabled.claim_reveal());
    }

    #[test]
    fn abort_delegates_to_owner_until_the_overlay_is_gone() {
        let c = StartupSplashController::pending(DisplayMode::Windowed);
        c.worker_active.store(true, Ordering::SeqCst);
        assert!(!c.request_abort());
        assert!(c.hold_done(0));
        assert!(!c.request_abort());
        c.worker_active.store(false, Ordering::SeqCst);
        assert!(c.request_abort());
        assert!(c.claim_reveal());
        assert!(!c.claim_reveal());
        assert!(!StartupSplashController::disabled().request_abort());
    }

    #[test]
    fn concurrent_abort_and_fade_claim_only_one_reveal() {
        let c = StartupSplashController::pending(DisplayMode::Maximized);
        let barrier = std::sync::Barrier::new(8);
        std::thread::scope(|s| {
            let workers: Vec<_> = (0..8)
                .map(|_| {
                    s.spawn(|| {
                        barrier.wait();
                        c.claim_reveal()
                    })
                })
                .collect();
            assert_eq!(
                workers
                    .into_iter()
                    .map(|w| w.join().unwrap() as usize)
                    .sum::<usize>(),
                1
            );
        });
    }

    #[test]
    #[cfg(windows)]
    fn negative_monitor_and_top_or_left_taskbar_are_not_rescaled() {
        use windows_sys::Win32::Foundation::RECT;
        let work = RECT {
            left: -1870,
            top: -320,
            right: 0,
            bottom: 720,
        };
        let full = RECT {
            left: -1920,
            top: -360,
            right: 0,
            bottom: 720,
        };
        for (mode, expected) in [
            (DisplayMode::Windowed, TARGET),
            (
                DisplayMode::Maximized,
                SplashTargetRect {
                    left: -1870,
                    top: -320,
                    width: 1870,
                    height: 1040,
                    ..TARGET
                },
            ),
            (
                DisplayMode::BorderlessFullscreen,
                SplashTargetRect {
                    left: -1920,
                    top: -360,
                    width: 1920,
                    height: 1080,
                    ..TARGET
                },
            ),
        ] {
            assert_eq!(
                native::select_rect(TARGET, mode, work, full),
                Some(expected)
            );
            assert_eq!(compute_frame_state(680., &expected).rect, expected);
        }
        assert_eq!(
            native::select_rect(
                TARGET,
                DisplayMode::Maximized,
                RECT {
                    right: -1870,
                    ..work
                },
                full
            ),
            None
        );
    }

    #[test]
    fn clipped_canvas_and_odd_dimensions_keep_final_edges_opaque() {
        let target = SplashTargetRect {
            width: 901,
            height: 601,
            scale_factor: 1.25,
            ..TARGET
        };
        let f = compute_frame_state(680., &target);
        assert_eq!(f.rect, target);
        let mut pixels = [1; 4 * 4 * 4];
        render_splash_frame(&mut pixels, 4, 4, &f, target.left - 1, target.top - 1);
        for (idx, p) in pixels.as_chunks::<4>().0.iter().copied().enumerate() {
            if idx >= 4 && idx % 4 != 0 {
                assert_eq!(p, [25, 14, 15, 255]);
            } else {
                assert!(p[3] < 255);
            }
        }
        render_splash_frame(&mut pixels, u32::MAX, u32::MAX, &f, 0, 0);
    }

    #[test]
    fn stagger_and_expansion_use_physical_pixels_once() {
        let f = compute_frame_state(0., &TARGET);
        assert_eq!(
            (f.rect.left, f.rect.top, f.rect.width, f.rect.height),
            (-1146, 154, 192, 192)
        );
        assert_eq!(f.corner_radius, 48.);
        assert_eq!(f.fill_rgb, [25, 25, 31]);
        assert_eq!(f.bar_scale, [1.; 6]);
        assert_eq!(f.bar_alpha, [1.; 6]);
        let f = compute_frame_state(110., &TARGET);
        assert!(f.bar_alpha[0] < f.bar_alpha[1]);
        assert_eq!(f.bar_scale[5], 1.);
        assert_eq!(compute_frame_state(150., &TARGET).bar_alpha[0], 0.);
        assert!(compute_frame_state(240., &TARGET).bar_alpha[5] > 0.);
        assert_eq!(compute_frame_state(260., &TARGET).bar_scale, [0.; 6]);
        let f = compute_frame_state(460., &TARGET);
        assert_eq!(f.rect.width, 1418);
        assert_eq!(f.corner_radius, 3.);
        let f = compute_frame_state(680., &TARGET);
        assert_eq!(f.rect, TARGET);
        assert_eq!(f.fill_rgb, [15, 14, 25]);
        assert_eq!(
            (f.corner_radius, f.border_alpha, f.overlay_alpha),
            (0., 0., 255)
        );
        assert_eq!(compute_frame_state(790., &TARGET).overlay_alpha, 128);
        assert_eq!(compute_frame_state(900., &TARGET).overlay_alpha, 0);
    }

    #[test]
    fn icon_matches_svg_and_clears_previous_pixels() {
        let mut buf = vec![255; 160 * 160 * 4];
        let mut draw = |t| {
            let f = compute_frame_state(
                t,
                &SplashTargetRect {
                    scale_factor: 1.,
                    ..TARGET
                },
            );
            render_splash_frame(&mut buf, 160, 160, &f, -1130, 170);
            buf.clone()
        };
        let pixels = draw(0.);
        let pixel = |x: usize, y: usize| &pixels[(y * 160 + x) * 4..][..4];
        assert_eq!(pixel(0, 0), [0; 4]);
        assert_eq!(pixel(80, 32), [31, 25, 25, 255]);
        for (x, a, b) in [
            (6, 14, 17),
            (10, 10, 21),
            (14, 7, 25),
            (18, 12, 19),
            (22, 9, 22),
            (26, 14, 17),
        ] {
            for y in 5..28 {
                assert_eq!(
                    pixel(16 + x * 4, 16 + y * 4) == [171, 102, 255, 255],
                    (a..=b).contains(&y),
                    "{x}, {y}"
                );
            }
        }
        assert!(pixels
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .all(|p| p[..3].iter().all(|v| *v <= p[3])));
        assert!(pixels
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .any(|p| p[3] > 0 && p[3] < 255));
        assert!(draw(680.)
            .as_chunks::<4>()
            .0
            .iter()
            .copied()
            .all(|p| p == [25, 14, 15, 255]));
    }
}
