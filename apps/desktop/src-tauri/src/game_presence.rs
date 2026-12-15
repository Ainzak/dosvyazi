use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::Path;
use std::time::{Duration, SystemTime};

#[derive(Deserialize, Serialize, Debug)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Details {
    mode: Option<String>,
    map: Option<String>,
    phase: Option<String>,
    party_size: Option<u8>,
    party_max: Option<u8>,
    started_at: Option<u64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    version: u8,
    details: Details,
}

fn parse(bytes: &[u8], now: u64) -> Option<Details> {
    let packet: Envelope = serde_json::from_slice(bytes).ok()?;
    let d = packet.details;
    if packet.version != 1
        || d.started_at
            .is_some_and(|start| start > now + 60 || start < now.saturating_sub(86400))
    {
        return None;
    }
    match (d.party_size, d.party_max) {
        (Some(size), Some(max)) if size > 0 && size <= max && max <= 100 => (),
        (None, None) if d.mode.is_some() || d.map.is_some() || d.phase.is_some() => (),
        _ => return None,
    }
    for label in [&d.mode, &d.map, &d.phase].into_iter().flatten() {
        if label.is_empty()
            || label.trim() != label
            || label.encode_utf16().count() > 48
            || !label
                .chars()
                .all(|c| c.len_utf16() == 1 && (c.is_alphanumeric() || " -_()+'#".contains(c)))
        {
            return None;
        }
    }
    Some(d)
}

fn read_snapshot(folder: &Path, pid: u32, born: SystemTime) -> Option<Details> {
    let path = folder.join(format!("{pid}.json"));
    for entry in [folder.parent()?, folder, path.as_path()] {
        if std::fs::symlink_metadata(entry)
            .ok()?
            .file_type()
            .is_symlink()
        {
            return None;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if std::fs::symlink_metadata(entry).ok()?.file_attributes() & 0x400 != 0 {
                return None;
            }
        }
    }
    let file = std::fs::File::open(path).ok()?;
    let meta = file.metadata().ok()?;
    let modified = meta.modified().ok()?;
    let now = SystemTime::now();
    if !meta.is_file()
        || meta.len() > 2048
        || modified < born
        || now.duration_since(modified).ok()? > Duration::from_secs(30)
    {
        return None;
    }
    let mut bytes = vec![];
    file.take(2049).read_to_end(&mut bytes).ok()?;
    if bytes.len() > 2048 {
        return None;
    }
    parse(
        &bytes,
        now.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_secs(),
    )
}

#[cfg(windows)]
fn process_start(pid: u32) -> Option<SystemTime> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME};
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut times: [FILETIME; 4] = std::mem::zeroed();
        let [start, exit, kernel, user] = &mut times;
        let ok = GetProcessTimes(handle, start, exit, kernel, user);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        let ticks = ((start.dwHighDateTime as u64) << 32) | start.dwLowDateTime as u64;
        Some(
            SystemTime::UNIX_EPOCH
                + Duration::from_micros((ticks / 10).checked_sub(11644473600000000)?),
        )
    }
}

#[tauri::command]
pub async fn windows_game_presence_v1(matches: Vec<String>) -> Option<Details> {
    if matches.is_empty()
        || matches.len() > 200
        || matches
            .iter()
            .any(|name| !crate::game_detection::valid(name))
    {
        return None;
    }
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || {
        let dir = std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA")?)
            .join("Dosvyazi")
            .join("Presence");
        crate::game_detection::windows::processes()
            .ok()?
            .into_iter()
            .filter(|(_, name)| matches.contains(name))
            .find_map(|(pid, _)| read_snapshot(&dir, pid, process_start(pid)?))
    })
    .await
    .ok()
    .flatten();
    #[cfg(not(windows))]
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_structured_game_details_are_accepted() {
        assert!(
            parse(
                br#"{"version":1,"details":{"map":"Harbor","partySize":2,"partyMax":4}}"#,
                200000
            )
            .is_some()
        );
        for packet in [
            r#"{"version":2,"details":{"map":"Harbor"}}"#,
            r#"{"version":1,"details":{"mode":"https://example.org"}}"#,
            r#"{"version":1,"details":{"mode":"Test","startedAt":1}}"#,
            r#"{"version":1,"details":{"partySize":4,"partyMax":2}}"#,
            r#"{"version":1,"details":{"token":"secret"}}"#,
            r#"{"version":1,"details":{}}"#,
        ] {
            assert!(parse(packet.as_bytes(), 200000).is_none());
        }
    }

    #[cfg(windows)]
    #[test]
    fn reads_node_companion_sample() {
        let pid = std::process::id();
        let root = std::env::temp_dir().join(format!("dosvyazi-node-{pid}"));
        let sample = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../scripts/examples/game-presence.mjs");
        let run = |operation: &str| {
            std::process::Command::new("node")
                .env("LOCALAPPDATA", &root)
                .args(["--input-type=module", "-e",
                    "import {pathToFileURL} from 'node:url'; const {gamePresence}=await import(pathToFileURL(process.argv[4])); const sender=gamePresence(Number(process.argv[2])); sender[process.argv[3]]({map:'Harbor'});"])
                .arg("test-runner").arg(pid.to_string()).arg(operation).arg(&sample).status().unwrap().success()
        };
        let folder = root.join("Dosvyazi/Presence");
        assert!(run("update"));
        let born = process_start(pid).unwrap();
        assert_eq!(
            read_snapshot(&folder, pid, born).unwrap().map.as_deref(),
            Some("Harbor")
        );
        assert!(run("clear"));
        assert!(read_snapshot(&folder, pid, born).is_none());
        std::fs::remove_dir(&folder).unwrap();
        std::fs::remove_dir(root.join("Dosvyazi")).unwrap();
        std::fs::remove_dir(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn binds_snapshot_to_process_lifetime() {
        let pid = std::process::id();
        let folder = std::env::temp_dir().join(format!("dosvyazi-test-{pid}"));
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join(format!("{pid}.json"));
        std::fs::write(&path, br#"{"version":1,"details":{"mode":"Ranked"}}"#).unwrap();
        assert!(read_snapshot(&folder, pid, process_start(pid).unwrap()).is_some());
        assert!(read_snapshot(&folder, pid, SystemTime::now() + Duration::from_secs(2)).is_none());
        let file = std::fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(32))
            .unwrap();
        drop(file);
        assert!(read_snapshot(&folder, pid, SystemTime::UNIX_EPOCH).is_none());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }
}
