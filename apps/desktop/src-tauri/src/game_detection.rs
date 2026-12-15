use std::collections::BTreeSet;

#[cfg(windows)]
pub(crate) mod windows {
    use super::*;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE, ERROR_NO_MORE_FILES, GetLastError};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;

    struct Snapshot(HANDLE);
    impl Drop for Snapshot {
        fn drop(&mut self) { unsafe { CloseHandle(self.0) }; }
    }

    pub fn executables() -> Result<BTreeSet<String>, String> {
        Ok(processes()?.into_iter().map(|(_, name)| name).collect())
    }

    pub fn processes() -> Result<BTreeSet<(u32, String)>, String> {
        unsafe {
            let mut session = 0;
            if ProcessIdToSessionId(GetCurrentProcessId(), &mut session) == 0 {
                return Err("Process discovery unavailable".into());
            }
            let handle = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if handle == INVALID_HANDLE_VALUE {
                return Err("Process discovery unavailable".into());
            }
            let snapshot = Snapshot(handle);
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snapshot.0, &mut entry) == 0 {
                return Err("Process discovery unavailable".into());
            }
            let mut names = BTreeSet::new();
            loop {
                let mut owner_session = 0;
                if ProcessIdToSessionId(entry.th32ProcessID, &mut owner_session) != 0 && owner_session == session {
                    let length = entry.szExeFile.iter().position(|&x| x == 0).unwrap_or(entry.szExeFile.len());
                    let name = String::from_utf16_lossy(&entry.szExeFile[..length]).to_lowercase();
                    if valid(&name) { names.insert((entry.th32ProcessID, name)); }
                }
                if Process32NextW(snapshot.0, &mut entry) == 0 {
                    return if GetLastError() == ERROR_NO_MORE_FILES { Ok(names) } else { Err("Process discovery unavailable".into()) };
                }
            }
        }
    }
}

pub(crate) fn valid(name: &str) -> bool {
    name.len() <= 260 && name.ends_with(".exe") && !name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
}

#[tauri::command]
pub fn game_detection_available() -> bool { cfg!(windows) }

#[tauri::command]
pub async fn windows_game_processes(matches: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let matches = matches.map(|items| items.into_iter().map(|name| name.to_lowercase()).collect::<BTreeSet<_>>());
    if matches.as_ref().is_some_and(|items| items.len() > 200 || items.iter().any(|name| !valid(name))) {
        return Err("Invalid game detection rules".into());
    }
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || {
        if matches.as_ref().is_some_and(BTreeSet::is_empty) { return Ok(Vec::new()); }
        let names = windows::executables()?;
        Ok(names.into_iter().filter(|name| matches.as_ref().is_none_or(|items| items.contains(name))).collect())
    }).await.map_err(|_| "Process discovery unavailable".to_string())?;
    #[cfg(not(windows))]
    Err("Game detection is available on Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_rules_accept_names_and_reject_paths() {
        assert!(valid("league of legends.exe"));
        assert!(!valid("c:\\games\\game.exe"));
        assert!(!valid("../game.exe"));
        assert!(!valid("game.exe\n"));
    }

    #[cfg(windows)]
    #[test]
    fn sees_running_test_program_on_windows() {
        let current = std::env::current_exe().unwrap();
        let current = current.file_name().unwrap().to_string_lossy().to_lowercase();
        assert!(windows::executables().unwrap().contains(&current));
    }
}
