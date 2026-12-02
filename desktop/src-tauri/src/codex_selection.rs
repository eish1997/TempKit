use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager};

#[derive(Default)]
pub struct SelectionHost(Mutex<Pending>);

#[derive(Default)]
struct Pending {
    sequence: u64,
    reply: Option<mpsc::SyncSender<Vec<SelectedItem>>>,
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SelectedItem {
    pub scene_item_id: String,
    pub resource_id: String,
    pub name: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

/// Called on the IPC worker after authenticating the paired client.
pub fn snapshot(app: &tauri::AppHandle) -> Result<Vec<SelectedItem>, String> {
    let host = app.state::<SelectionHost>();
    let (tx, rx) = mpsc::sync_channel(1);
    let sequence = {
        let mut pending = host.0.lock().map_err(|_| "选区服务不可用")?;
        if pending.reply.is_some() { return Err("正在读取选区".into()); }
        pending.sequence = pending.sequence.checked_add(1).ok_or("选区请求序号已耗尽")?;
        pending.reply = Some(tx);
        pending.sequence
    };
    let result = app.emit_to("main", "codex-read-selection", sequence.to_string())
        .map_err(|_| "画板未连接".to_string())
        .and_then(|_| rx.recv_timeout(Duration::from_secs(3)).map_err(|_| "画板未响应，请重开画板".to_string()));
    let mut pending = host.0.lock().map_err(|_| "选区服务不可用")?;
    if pending.sequence == sequence { pending.reply = None; }
    result
}

#[tauri::command]
pub fn codex_selection_reply(window: tauri::WebviewWindow, sequence: String, items: Vec<SelectedItem>) -> Result<(), String> {
    if window.label() != "main" { return Err("仅画板可交接选区".into()); }
    let sequence: u64 = sequence.parse().map_err(|_| "选区请求序号无效")?;
    let host = window.state::<SelectionHost>();
    let mut pending = host.0.lock().map_err(|_| "选区服务不可用")?;
    if pending.sequence == sequence {
        if let Some(reply) = pending.reply.take() {
            let _ = reply.try_send(items);
        }
    }
    Ok(())
}
