use crate::tool_registry::{ToolId, ToolRecord};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use tauri::{Emitter, Manager};

pub(crate) fn executable() -> Result<PathBuf,String> {
    let host=std::env::current_exe().map_err(|e|e.to_string())?;
    let plugin=host.parent().ok_or("找不到宿主目录")?.join("plugins/TempKitBookmarks/TempKitBookmarks.exe");
    if !plugin.is_file(){return Err("桌面收藏组件缺失，请将插件目录解压到 TempKit 旁的 plugins 文件夹。".into())}
    Ok(plugin)
}

pub(crate) fn running(root:&std::path::Path)->Result<bool,String>{
    use std::os::windows::fs::OpenOptionsExt;
    let lock=root.join("bookmarks/bar.lock");
    match std::fs::OpenOptions::new().read(true).write(true).share_mode(0).open(lock){
        Ok(_)=>Ok(false),
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(false),
        Err(e) if matches!(e.raw_os_error(),Some(32|33))=>Ok(true),
        Err(e)=>Err(e.to_string()),
    }
}

pub(crate) fn for_record(root:&std::path::Path,record:&ToolRecord)->Result<PathBuf,String>{
    if let Some(path)=crate::native_packages::executable(root,ToolId::Bookmarks,record)?{return Ok(path)}
    let path=executable()?;
    if let Some(expected)=record.installed_sha256.as_deref(){
        let bytes=std::fs::read(&path).map_err(|e|e.to_string())?;
        if format!("{:x}",Sha256::digest(bytes))!=expected{return Err("手动安装的收藏条与登记版本不符".into())}
    }
    Ok(path)
}
#[tauri::command]
pub async fn tools_add_bookmarks(window:tauri::WebviewWindow,expected_revision:u64)->Result<ToolRecord,String>{
    if !matches!(window.label(),"manager"|"library"){return Err("请从资产库工具详情添加桌面收藏".into())}
    let root=crate::runtime_paths::data(window.app_handle())?;
    let record=tauri::async_runtime::spawn_blocking(move||{
        let _guard=crate::tool_install::INSTALL.lock().map_err(|e|e.to_string())?;
        let current=crate::storage::tool_record_dir(&root,ToolId::Bookmarks)?;
        if current.installed_version.is_some(){
            for_record(&root,&current)?;
            return crate::storage::register_external_dir(&root,ToolId::Bookmarks,expected_revision,current.installed_version.as_deref().unwrap(),current.installed_sha256.as_deref().unwrap_or(""))
        }
        let bytes=std::fs::read(executable()?).map_err(|e|e.to_string())?;
        crate::storage::register_external_dir(&root,ToolId::Bookmarks,expected_revision,"0.1.0",&format!("{:x}",Sha256::digest(bytes)))
    }).await.map_err(|e|e.to_string())??;
    window.emit("config-changed","toolRegistry").map_err(|e|e.to_string())?;
    Ok(record)
}

#[tauri::command]
pub async fn tools_launch_bookmarks(window:tauri::WebviewWindow)->Result<(),String>{
    if !matches!(window.label(),"main"|"manager"|"library"){return Err("请从面板或设置打开桌面收藏".into())}
    let app=window.app_handle();
    let root=crate::runtime_paths::data(app)?;
    let cfg=crate::storage::load_config(app.clone())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard=crate::tool_install::INSTALL.lock().map_err(|e|e.to_string())?;
        let record=crate::storage::tool_record_dir(&root,ToolId::Bookmarks)?;
        if !record.enabled{return Err("请先添加桌面收藏".into())}
        std::process::Command::new(for_record(&root,&record)?).arg("--data-dir").arg(root.join("bookmarks"))
            .arg("--theme").arg(cfg["theme"].as_str().unwrap_or("system")).spawn().map_err(|e|e.to_string())?;
        Ok(())
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn tools_bookmark_panel(window: tauri::WebviewWindow, action: String, id: Option<i64>) -> Result<serde_json::Value,String> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    static OPERATION: std::sync::Mutex<()> = std::sync::Mutex::new(());
    if window.label() != "main" || !matches!(action.as_str(), "list" | "pin" | "jump") ||
        (action == "jump" && !id.is_some_and(|v| v > 0)) {
        return Err("无效的收藏操作".into());
    }
    let root = crate::runtime_paths::data(window.app_handle())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _operation = if action == "list" { None } else {
            Some(OPERATION.try_lock().map_err(|_| "上一次收藏操作仍在进行")?)
        };
        let record = crate::storage::tool_record_dir(&root, ToolId::Bookmarks)?;
        if !record.enabled { return Err("桌面收藏尚未启用".into()); }
        let mut command = Command::new(for_record(&root, &record)?);
        command.arg("--data-dir").arg(root.join("bookmarks")).arg("--panel-action").arg(&action);
        if let Some(key) = id { command.arg("--mark-id").arg(key.to_string()); }
        let child = command.creation_flags(0x08000000).stdin(Stdio::null()).stdout(Stdio::piped())
            .stderr(Stdio::null()).spawn().map_err(|e| e.to_string())?;
        unsafe { let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(child.id()); }
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if !output.status.success() { return Err("收藏组件未能执行此操作，请检查是否已安装支持图钉的版本。".into()); }
        let reply: serde_json::Value = serde_json::from_slice(&output.stdout).map_err(|_| "收藏组件未返回结果")?;
        if reply["ok"] != true { return Err(reply["message"].as_str().unwrap_or("收藏未完成").to_owned()); }
        Ok(reply)
    }).await.map_err(|e| e.to_string())?
}
