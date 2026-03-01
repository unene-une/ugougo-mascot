use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use thiserror::Error;
use walkdir::WalkDir;

// カスタムエラー型の定義
#[derive(Debug, Error)]
pub enum AppError {
    #[error("Base path does not exist")]
    BasePathNotFound,
    #[error("Taskbar not found")]
    TaskbarNotFound,
    #[error("Failed to get taskbar rect")]
    GetTaskbarRectFailed,
}

// エラーをフロントエンドに文字列として渡すための変換
impl serde::Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::ser::Serializer,
    {
        serializer.serialize_str(&self.to_string())
    }
}

mod win_api;

// 全画面時にマスコットを隠すかどうかのグローバルフラグ
static HIDE_ON_FS: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AnimationFrame {
    pub path: String,
    pub index: u32,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct AnimationGroup {
    pub prefix: String,
    pub frames: Vec<AnimationFrame>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CharacterMetadata {
    pub name: String,
    pub animations: HashMap<String, Vec<String>>, // prefix -> list of paths
    pub projectiles: HashMap<String, Vec<String>>, // prefix -> flight paths (_b_)
    pub projectiles_impact: HashMap<String, Vec<String>>, // prefix -> impact paths (_bb_)
}

/// WindowsのUNCプレフィックス（\\?\）を削除し、一貫したパス形式を返します。
fn normalize_path(path: &Path) -> String {
    let mut s = path.to_string_lossy().to_string();
    if s.starts_with(r"\\?\") {
        s = s.replace(r"\\?\", "");
    }
    s.replace('\\', "/")
}

#[tauri::command]
fn get_characters(base_path: String) -> Result<Vec<CharacterMetadata>, AppError> {
    let mut characters = Vec::new();
    let base = Path::new(&base_path);

    if !base.exists() {
        return Err(AppError::BasePathNotFound);
    }

    static RE_ANIM: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static RE_PROJ_B: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    static RE_PROJ_BB: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();

    let re_anim = RE_ANIM.get_or_init(|| Regex::new(r"^([a-zA-Z]+)_(\d+)\.png$").unwrap());
    let re_proj_b = RE_PROJ_B.get_or_init(|| Regex::new(r"^([a-zA-Z]+)_b_(\d+)\.png$").unwrap());
    let re_proj_bb = RE_PROJ_BB.get_or_init(|| Regex::new(r"^([a-zA-Z]+)_bb_(\d+)\.png$").unwrap());

    for entry in WalkDir::new(base)
        .max_depth(1)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if entry.file_type().is_dir() && entry.path() != base {
            let char_name = entry.file_name().to_string_lossy().to_string();
            let mut animations: HashMap<String, Vec<String>> = HashMap::new();
            let mut projectiles: HashMap<String, Vec<String>> = HashMap::new();
            let mut projectiles_impact: HashMap<String, Vec<String>> = HashMap::new();

            for img_entry in WalkDir::new(entry.path())
                .max_depth(1)
                .into_iter()
                .filter_map(|e| e.ok())
            {
                if let Some(file_name) = img_entry.file_name().to_str() {
                    let path = normalize_path(img_entry.path());

                    if let Some(caps) = re_anim.captures(file_name) {
                        let prefix = caps.get(1).unwrap().as_str().to_string();
                        animations.entry(prefix).or_insert_with(Vec::new).push(path);
                    } else if let Some(caps) = re_proj_b.captures(file_name) {
                        let prefix = caps.get(1).unwrap().as_str().to_string();
                        projectiles
                            .entry(prefix)
                            .or_insert_with(Vec::new)
                            .push(path);
                    } else if let Some(caps) = re_proj_bb.captures(file_name) {
                        let prefix = caps.get(1).unwrap().as_str().to_string();
                        projectiles_impact
                            .entry(prefix)
                            .or_insert_with(Vec::new)
                            .push(path);
                    }
                }
            }

            // ソート
            for frames in animations.values_mut() {
                frames.sort();
            }
            for paths in projectiles.values_mut() {
                paths.sort();
            }
            for paths in projectiles_impact.values_mut() {
                paths.sort();
            }

            characters.push(CharacterMetadata {
                name: char_name,
                animations,
                projectiles,
                projectiles_impact,
            });
        }
    }

    Ok(characters)
}

#[tauri::command]
fn get_taskbar_rect() -> Result<win_api::TaskbarRect, AppError> {
    win_api::get_taskbar_rect()
}

#[tauri::command]
fn check_fullscreen() -> (String, bool) {
    let (h_mon, is_fs) = win_api::is_foreground_fullscreen();
    (format!("0x{:x}", h_mon), is_fs)
}

#[tauri::command]
fn get_window_monitor_handle(window: tauri::Window) -> isize {
    if let Ok(hwnd) = window.hwnd() {
        win_api::get_window_monitor_handle(hwnd.0 as *mut _)
    } else {
        0
    }
}

#[tauri::command]
fn setup_mascot_window(window: tauri::Window) {
    if let Ok(hwnd) = window.hwnd() {
        win_api::setup_mascot_window(hwnd.0 as *mut _);
    }
}

#[tauri::command]
fn set_hide_on_fs(hide: bool) {
    HIDE_ON_FS.store(hide, Ordering::Relaxed);
}

#[tauri::command]
fn open_help_manual(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    use tauri_plugin_opener::OpenerExt;

    let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let path = resource_dir.join("help_manual.html");

    let mut path_str = path.to_string_lossy().to_string();
    if path_str.starts_with(r"\\?\") {
        path_str = path_str.replace(r"\\?\", ""); // UNCプレフィックスを削除
    }

    app.opener()
        .open_path(path_str, None::<&str>)
        .map_err(|e| e.to_string())?;

    Ok(())
}

#[tauri::command]
fn get_default_asset_path(app: tauri::AppHandle) -> Result<String, String> {
    use tauri::Manager;
    let resource_dir = app.path().resource_dir().map_err(|e| e.to_string())?;
    let path = resource_dir.join("assets").join("default_character");
    Ok(normalize_path(&path))
}

/// マスコット起動時に呼ばれる初期化コマンド。
/// JS の win.show() の代わりに Rust 側から安全に表示する。
#[tauri::command]
fn init_mascot_window(window: tauri::Window) {
    let (_, is_fs) = win_api::is_foreground_fullscreen();
    let hide_on_fs = HIDE_ON_FS.load(Ordering::Relaxed);
    let should_hide = hide_on_fs && is_fs;

    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE};
        if let Ok(hwnd) = window.hwnd() {
            let h = windows::Win32::Foundation::HWND(hwnd.0 as *mut _);
            if should_hide {
                let _ = ShowWindow(h, SW_HIDE);
            } else {
                let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri::Emitter;

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            get_characters,
            get_taskbar_rect,
            check_fullscreen,
            get_window_monitor_handle,
            setup_mascot_window,
            set_hide_on_fs,
            init_mascot_window,
            open_help_manual,
            get_default_asset_path
        ])
        .setup(|app| {
            use tauri::Manager;
            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut last_state = false;
                loop {
                    let (_, is_fs) = win_api::is_foreground_fullscreen();
                    let hide_on_fs = HIDE_ON_FS.load(Ordering::Relaxed);

                    if is_fs != last_state {
                        last_state = is_fs;
                        let _ = app_handle.emit("fullscreen-changed", is_fs);

                        if hide_on_fs {
                            let windows = app_handle.webview_windows();
                            for (label, win) in &windows {
                                if label.starts_with("mascot-") {
                                    if let Ok(hwnd) = win.hwnd() {
                                        let hwnd_ptr = hwnd.0 as *mut _;
                                        let hwnd_usize = hwnd_ptr as usize;

                                        let _ = app_handle.run_on_main_thread(move || {
                                            use windows::Win32::Foundation::HWND;
                                            use windows::Win32::UI::WindowsAndMessaging::{
                                                IsWindow, ShowWindow, SW_HIDE, SW_SHOWNOACTIVATE,
                                            };
                                            let h = HWND(hwnd_usize as *mut _);
                                            // クローズ済みのウィンドウのHWNDを操作しないよう事前確認
                                            unsafe {
                                                if !IsWindow(h).as_bool() {
                                                    return;
                                                }
                                                if is_fs {
                                                    let _ = ShowWindow(h, SW_HIDE);
                                                } else {
                                                    let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
                                                }
                                            }
                                        });
                                    }
                                }
                            }
                        }
                    }

                    std::thread::sleep(std::time::Duration::from_millis(500));
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                if window.label() == "main" {
                    use tauri::Manager;
                    window.app_handle().exit(0);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
