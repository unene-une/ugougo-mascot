use crate::AppError;

#[derive(serde::Serialize, serde::Deserialize, Debug, Clone)]
pub struct TaskbarRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

pub fn get_taskbar_rect() -> Result<TaskbarRect, AppError> {
    unsafe {
        use windows::core::PCWSTR;
        use windows::Win32::Foundation::{HWND, RECT};
        use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindowRect};

        let class_name: Vec<u16> = "Shell_TrayWnd"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let mut hwnd = FindWindowW(PCWSTR(class_name.as_ptr()), PCWSTR::null())
            .unwrap_or(HWND(std::ptr::null_mut()));

        if hwnd.0.is_null() {
            // パスが見つからない場合はサブモニターのタスクバーを探す
            let sec_class_name: Vec<u16> = "Shell_SecondaryTrayWnd"
                .encode_utf16()
                .chain(std::iter::once(0))
                .collect();
            hwnd = FindWindowW(PCWSTR(sec_class_name.as_ptr()), PCWSTR::null())
                .unwrap_or(HWND(std::ptr::null_mut()));
        }

        if hwnd.0.is_null() {
            return Err(AppError::TaskbarNotFound);
        }

        let mut rect = RECT::default();
        if GetWindowRect(hwnd, &mut rect).is_err() {
            return Err(AppError::GetTaskbarRectFailed);
        }

        Ok(TaskbarRect {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
        })
    }
}

pub fn get_window_monitor_handle(hwnd: *mut std::ffi::c_void) -> isize {
    unsafe {
        use windows::Win32::Graphics::Gdi::{MonitorFromWindow, MONITOR_DEFAULTTONEAREST};
        let h_hwnd = windows::Win32::Foundation::HWND(hwnd);
        MonitorFromWindow(h_hwnd, MONITOR_DEFAULTTONEAREST).0 as isize
    }
}

pub fn setup_mascot_window(hwnd: *mut std::ffi::c_void) {
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowLongW, SetWindowLongW, GWL_EXSTYLE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
        };
        // HWND に復元
        let h_hwnd = windows::Win32::Foundation::HWND(hwnd);
        let ex_style = GetWindowLongW(h_hwnd, GWL_EXSTYLE);
        // WS_EX_NOACTIVATE: フォーカスを奪わない
        // WS_EX_TOOLWINDOW: タスクバーやAlt-Tabに出さない
        let new_style = ex_style | WS_EX_NOACTIVATE.0 as i32 | WS_EX_TOOLWINDOW.0 as i32;
        let _ = SetWindowLongW(h_hwnd, GWL_EXSTYLE, new_style);

        // オーナー（親関係）を解除してメインアプリとの連動を遮断
        #[cfg(target_pointer_width = "32")]
        {
            use windows::Win32::UI::WindowsAndMessaging::GWL_HWNDPARENT;
            let _ = SetWindowLongW(h_hwnd, GWL_HWNDPARENT, 0);
        }

        #[cfg(target_pointer_width = "64")]
        {
            use windows::Win32::UI::WindowsAndMessaging::{SetWindowLongPtrW, GWLP_HWNDPARENT};
            let _ = SetWindowLongPtrW(h_hwnd, GWLP_HWNDPARENT, 0);
        }
    }
}

pub fn is_foreground_fullscreen() -> (isize, bool) {
    unsafe {
        use windows::Win32::Foundation::RECT;
        use windows::Win32::Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromWindow, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST,
        };
        use windows::Win32::UI::Shell::SHQueryUserNotificationState;
        use windows::Win32::UI::WindowsAndMessaging::{
            FindWindowW, GetClassNameW, GetForegroundWindow, GetWindowRect, IsWindowVisible,
        };

        let query_state =
            SHQueryUserNotificationState().unwrap_or(windows::Win32::UI::Shell::QUNS_NOT_PRESENT);

        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return (0, false);
        }

        // 除外クラス
        let mut class_name = [0u16; 256];
        let len = GetClassNameW(hwnd, &mut class_name);
        if len > 0 {
            let name = String::from_utf16_lossy(&class_name[..len as usize]);
            if name == "Shell_TrayWnd"
                || name == "Shell_SecondaryTrayWnd"
                || name == "Progman"
                || name == "WorkerW"
                || name == "Tauri Window"
                || name == "ApplicationFrameWindow"
            {
                return (0, false);
            }
        }

        let mut window_rect = RECT::default();
        if GetWindowRect(hwnd, &mut window_rect).is_err() {
            return (0, false);
        }

        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut monitor_info = MONITORINFOEXW::default();
        monitor_info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;

        if GetMonitorInfoW(monitor, &mut monitor_info.monitorInfo).as_bool() {
            let m_rect = monitor_info.monitorInfo.rcMonitor;

            use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW, GWL_STYLE, WS_MAXIMIZE};
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            let is_maximized_style = (style & WS_MAXIMIZE.0) != 0;

            const ALLOWANCE_PX: i32 = 20;

            let is_fs_rect = window_rect.left <= m_rect.left + ALLOWANCE_PX
                && window_rect.top <= m_rect.top + ALLOWANCE_PX
                && window_rect.right >= m_rect.right - ALLOWANCE_PX
                && window_rect.bottom >= m_rect.bottom - ALLOWANCE_PX;

            // タスクバーの有無
            let mut has_visible_taskbar = false;

            if let Ok(tray) = FindWindowW(windows::core::w!("Shell_TrayWnd"), None) {
                if !tray.0.is_null() && IsWindowVisible(tray).as_bool() {
                    if MonitorFromWindow(tray, MONITOR_DEFAULTTONEAREST) == monitor {
                        has_visible_taskbar = true;
                    }
                }
            }
            if !has_visible_taskbar {
                if let Ok(sec_tray) = FindWindowW(windows::core::w!("Shell_SecondaryTrayWnd"), None)
                {
                    if !sec_tray.0.is_null() && IsWindowVisible(sec_tray).as_bool() {
                        if MonitorFromWindow(sec_tray, MONITOR_DEFAULTTONEAREST) == monitor {
                            has_visible_taskbar = true;
                        }
                    }
                }
            }

            let is_fullscreen_base = is_fs_rect && (!is_maximized_style || !has_visible_taskbar);
            let state_val = query_state.0;
            let is_d3d_fs = state_val == windows::Win32::UI::Shell::QUNS_RUNNING_D3D_FULL_SCREEN.0;
            let is_fullscreen = is_fullscreen_base || is_d3d_fs;

            if is_fullscreen {
                return (monitor.0 as isize, true);
            }
            return (monitor.0 as isize, false);
        }
    }
    (0, false)
}
