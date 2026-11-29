//! Official signed updater. Only the host may install, after the existing exit barrier.
use std::{fs, path::PathBuf, sync::{Mutex, atomic::{AtomicBool, Ordering}}, time::Duration};
use serde::Serialize;
use tauri::{Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Clone, Serialize)]
#[serde(rename_all="camelCase")]
pub struct Status {
    current_version: String, phase: String, version: Option<String>, notes: Option<String>,
    bytes: u64, total: Option<u64>, error: Option<String>, installed: bool, automatic: bool, has_ink:bool,
}
impl Default for Status {
    fn default()->Self {Self {current_version:env!("CARGO_PKG_VERSION").into(),phase:"idle".into(),
        version:None,notes:None,bytes:0,total:None,error:None,installed:false,automatic:true,has_ink:false}}
}
struct Prepared { update:Update, path:PathBuf }
#[derive(Default)]
pub struct Host { status:Mutex<Status>, prepared:Mutex<Option<Prepared>>, busy:AtomicBool, install_requested:AtomicBool, started:AtomicBool }
fn allowed(window:&tauri::WebviewWindow)->Result<(),String>{
    if matches!(window.label(),"main"|"manager"){Ok(())}else{Err("仅主面板和设置可以管理更新".into())}
}
fn installed()->bool {
    crate::runtime_paths::isolated().is_none() && std::env::current_exe().ok()
        .and_then(|p|p.parent().map(|d|d.join("uninstall.exe").is_file())).unwrap_or(false)
}
fn report(app:&tauri::AppHandle, change:impl FnOnce(&mut Status)) {
    if let Ok(mut status)=app.state::<Host>().status.lock(){change(&mut status);let _=app.emit("update-status",status.clone());}
}
#[tauri::command]
pub fn updates_read(window:tauri::WebviewWindow)->Result<Status,String>{
    allowed(&window)?;
    let app=window.app_handle();let cfg=crate::storage::load_config(app.clone())?;
    let mut status=app.state::<Host>().status.lock().map_err(|e|e.to_string())?.clone();
    status.has_ink=!app.state::<crate::ink_windows::InkHost>().session.lock().map_err(|e|e.to_string())?.snapshot().objects.is_empty();status.installed=installed();status.automatic=cfg.get("automaticUpdates").and_then(|v|v.as_bool()).unwrap_or(true);Ok(status)
}
#[tauri::command]
pub fn updates_preference(window:tauri::WebviewWindow,expected:bool,automatic:bool)->Result<Status,String>{
    if window.label()!="manager"{return Err("仅设置可以修改更新偏好".into())}
    crate::storage::save_update_preference(window.app_handle(),expected,automatic)?;
    report(window.app_handle(),|s|s.automatic=automatic);updates_read(window)
}
fn download_allowed(update:&Update)->bool {
    trusted_url(&update.download_url)
}
fn trusted_url(url:&url::Url)->bool {
    url.scheme()=="https" && url.host_str()==Some("github.com") && url.username().is_empty()
        && url.password().is_none() && url.path().starts_with("/eish1997/TempKit/releases/download/")
        && url.path().ends_with(".exe")
}
async fn check(app:tauri::AppHandle)->Result<(),String>{
    let host=app.state::<Host>();
    if crate::runtime_paths::isolated().is_some(){return Err("隔离实例不连接正式更新源".into())}
    if !installed(){return Err("安装版支持自动更新；当前运行的是便携程序".into())}
    if host.busy.compare_exchange(false,true,Ordering::SeqCst,Ordering::SeqCst).is_err(){return Ok(())}
    struct Busy<'a>(&'a AtomicBool);impl Drop for Busy<'_>{fn drop(&mut self){self.0.store(false,Ordering::SeqCst);}}
    let _busy=Busy(&host.busy);
    if host.prepared.lock().map_err(|e|e.to_string())?.is_some(){return Ok(())}
    report(&app,|s|{s.phase="checking".into();s.error=None;s.bytes=0;s.total=None;s.installed=true;});
    let result:Result<(),String>=async {
        let updater=app.updater_builder().timeout(Duration::from_secs(30)).build().map_err(|e|e.to_string())?;
        let Some(mut update)=updater.check().await.map_err(|e|format!("无法检查更新：{e}"))? else {
            report(&app,|s|{s.phase="current".into();s.version=None;s.notes=None;});return Ok(())
        };
        if !download_allowed(&update){return Err("更新下载地址不属于 QuickGen 官方发布源".into())}
        update.timeout=Some(Duration::from_secs(300));
        let directory=crate::runtime_paths::data(&app)?.join("update-cache");
        let _parent_guard=quickgen_desktop::resources::guard_export_directory(directory.parent().ok_or("无效更新目录")?)?;
        match fs::create_dir(&directory){Ok(())=>(),Err(e) if e.kind()==std::io::ErrorKind::AlreadyExists=>(),Err(e)=>return Err(e.to_string())}
        let _guard=quickgen_desktop::resources::guard_export_directory(&directory)?;
        let prefix=format!("verified-{}-",update.version);
        for entry in fs::read_dir(&directory).map_err(|e|e.to_string())?.take(128).flatten(){
            if !entry.file_name().to_string_lossy().starts_with(&prefix){continue}
            if let Ok(bytes)=package_bytes(&entry.path()){
                if update.verify(&bytes).is_ok(){
                    let version=update.version.clone();let notes=update.body.clone();
                    *host.prepared.lock().map_err(|e|e.to_string())?=Some(Prepared{update,path:entry.path()});
                    report(&app,|s|{s.phase="ready".into();s.version=Some(version);s.notes=notes;s.bytes=bytes.len() as u64;});return Ok(())
                }
            }
        }
        report(&app,|s|{s.phase="downloading".into();s.version=Some(update.version.clone());s.notes=update.body.clone();});
        let mut received=0u64;
        let bytes=update.download(|count,total|{received+=count as u64;report(&app,|s|{s.bytes=received;s.total=total;});},||{}).await.map_err(|e|format!("下载或签名校验失败：{e}"))?;
        let nonce=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos();
        let path=directory.join(format!("{prefix}{}-{nonce}.exe",std::process::id()));
        use std::io::Write;
        let mut file=fs::OpenOptions::new().create_new(true).write(true).open(&path).map_err(|e|format!("保存更新包失败：{e}"))?;
        file.write_all(&bytes).and_then(|_|file.sync_all()).map_err(|e|format!("保存更新包失败：{e}"))?;
        *host.prepared.lock().map_err(|e|e.to_string())?=Some(Prepared{update,path});
        report(&app,|s|s.phase="ready".into());Ok(())
    }.await;
    if let Err(error)=&result{report(&app,|s|{s.phase="error".into();s.error=Some(error.clone());});}
    result
}
#[tauri::command]
pub async fn updates_check(window:tauri::WebviewWindow)->Result<(),String>{allowed(&window)?;check(window.app_handle().clone()).await}
#[tauri::command]
pub fn updates_restart(window:tauri::WebviewWindow)->Result<(),String>{
    allowed(&window)?;let app=window.app_handle();let host=app.state::<Host>();
    if !installed(){return Err("请从安装版启动后更新".into())}
    if host.prepared.lock().map_err(|e|e.to_string())?.is_none(){return Err("更新包尚未下载并验证完成".into())}
    if host.install_requested.swap(true,Ordering::SeqCst){return Ok(())}
    report(app,|s|{s.phase="saving".into();s.error=None;});
    if let Err(error)=crate::board::request_update_quit(app){failed(app,&error);return Err(error)}Ok(())
}
pub fn requested(app:&tauri::AppHandle)->bool{app.state::<Host>().install_requested.load(Ordering::SeqCst)}
pub fn failed(app:&tauri::AppHandle,error:&str){
    app.state::<Host>().install_requested.store(false,Ordering::SeqCst);
    let ready=app.state::<Host>().prepared.lock().map(|p|p.is_some()).unwrap_or(false);
    report(app,|s|{s.phase=if ready{"ready"}else{"error"}.into();s.error=Some(error.into());});
}
#[tauri::command]
pub fn updates_save_failed(window:tauri::WebviewWindow,error:String)->Result<(),String>{
    if window.label()!="main"{return Err("main only".into())}
    crate::board::cancel_update_quit(window.app_handle());
    if requested(window.app_handle()){
        failed(window.app_handle(),&format!("更新前保存失败，已留在当前版本：{error}"));
    }Ok(())
}
// Called only after board, note, tool and task flushes have succeeded. Never expose
// the plugin's install command directly to a WebView or an optional tool.
pub fn install_after_save(app:&tauri::AppHandle)->Result<(),String>{
    let host=app.state::<Host>();
    let (update,path)={let prepared=host.prepared.lock().map_err(|e|e.to_string())?;
        let prepared=prepared.as_ref().ok_or("已验证更新包丢失，请重新检查")?;
        (prepared.update.clone(),prepared.path.clone())};
    let _guard=quickgen_desktop::resources::guard_export_directory(path.parent().ok_or("无效更新目录")?)?;
    let bytes=match package_bytes(&path).and_then(|bytes|update.verify(&bytes).map(|_|bytes).map_err(|e|format!("更新包校验失败：{e}"))){
        Ok(bytes)=>bytes,Err(error)=>{*host.prepared.lock().map_err(|e|e.to_string())?=None;return Err(error)}
    };
    // Keep a runnable copy of the old host alongside the already completed data export.
    let current=std::env::current_exe().map_err(|e|e.to_string())?;
    backup_executable(&current,path.parent().ok_or("无效更新目录")?)?;
    report(app,|s|s.phase="installing".into());
    update.install(bytes).map_err(|e|format!("无法启动安装程序：{e}"))
}
fn backup_executable(current:&std::path::Path,directory:&std::path::Path)->Result<PathBuf,String>{
    use std::io::Write;
    let old=fs::read(current).map_err(|e|e.to_string())?;
    let nonce=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos();
    let backup=directory.join(format!("previous-{}-{}-{nonce}.exe",env!("CARGO_PKG_VERSION"),std::process::id()));
    let mut file=fs::OpenOptions::new().write(true).create_new(true).open(&backup).map_err(|e|e.to_string())?;
    file.write_all(&old).and_then(|_|file.sync_all()).map_err(|e|e.to_string())?;
    if fs::read(&backup).map_err(|e|e.to_string())?!=old{return Err("更新前程序备份校验失败".into())}Ok(backup)
}
fn package_bytes(path:&std::path::Path)->Result<Vec<u8>,String>{
    use std::os::windows::fs::MetadataExt;
    let meta=fs::symlink_metadata(path).map_err(|e|e.to_string())?;
    if !meta.is_file()||meta.file_attributes()&0x400!=0||meta.len()>192*1024*1024{return Err("更新包文件无效或超限".into())}
    fs::read(path).map_err(|e|e.to_string())
}
pub fn start(app:&tauri::AppHandle){
    if !installed()||app.state::<Host>().started.swap(true,Ordering::SeqCst){return}
    let handle=app.clone();
    std::thread::spawn(move||{
        std::thread::sleep(Duration::from_secs(30));
        loop{
            let automatic=crate::storage::load_config(handle.clone()).map(|c|c.get("automaticUpdates").and_then(|v|v.as_bool()).unwrap_or(true)).unwrap_or(false);
            if automatic{let _=tauri::async_runtime::block_on(check(handle.clone()));}
            std::thread::sleep(Duration::from_secs(6*60*60));
        }
    });
}

#[cfg(test)]mod tests{
 use super::*;
 #[test]
 #[ignore = "requires QUICKGEN_SIGNED_INSTALLER; verifies a real signed build without installing or networking"]
 fn signed_installer_rejects_tampering_and_version_relabeling(){
  let path=PathBuf::from(std::env::var("QUICKGEN_SIGNED_INSTALLER").expect("signed fixture path"));
  let config:serde_json::Value=serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
  let signature=fs::read_to_string(format!("{}.sig",path.display())).unwrap().trim().to_owned();
  let mut context=tauri::test::mock_context(tauri::test::noop_assets());
  context.package_info_mut().version="0.0.0".parse().unwrap();
  context.config_mut().plugins.0.insert("updater".into(),config["plugins"]["updater"].clone());
  let app=tauri::test::mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(context).unwrap();
  let updater=app.updater().unwrap();
  let mut release=serde_json::json!({"version":config["version"],"platforms":{"windows-x86_64":{"signature":signature,"url":format!("https://github.com/eish1997/TempKit/releases/download/v{}/test.exe",env!("CARGO_PKG_VERSION"))}}});
  let update=updater.restore_update(release.clone()).unwrap().unwrap();
  let mut bytes=package_bytes(&path).unwrap();assert!(update.verify(&bytes).is_ok());
  bytes[0]^=1;assert!(update.verify(&bytes).is_err());bytes[0]^=1;
  assert!(update.verify(&bytes[..bytes.len()/2]).is_err());
  release["version"]=serde_json::json!("999.0.0");
  assert!(updater.restore_update(release.clone()).unwrap().unwrap().verify(&bytes).is_err());
  release["version"]=serde_json::json!("0.0.0");assert!(updater.restore_update(release.clone()).unwrap().is_none());
  release["version"]=config["version"].clone();release["platforms"]["windows-x86_64"]["signature"]=serde_json::json!("invalid");
  assert!(updater.restore_update(release).unwrap().unwrap().verify(&bytes).is_err());
 }
 #[test]fn backup_retries_keep_each_verified_copy_and_reject_missing_source(){
  let nonce=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
  let root=std::env::temp_dir().join(format!("quickgen-update-test-{}-{nonce}",std::process::id()));fs::create_dir(&root).unwrap();
  let original=root.join("original.exe");fs::write(&original,b"old version fixture").unwrap();
  let first=backup_executable(&original,&root).unwrap();fs::write(&first,b"partial older attempt").unwrap();
  let second=backup_executable(&original,&root).unwrap();assert_ne!(first,second);
  assert_eq!(fs::read(second).unwrap(),fs::read(original).unwrap());assert!(backup_executable(&root.join("missing.exe"),&root).is_err());
  assert_eq!(fs::read(first).unwrap(),b"partial older attempt");
 }
 #[test]fn only_official_https_installer_is_accepted(){
  assert!(trusted_url(&url::Url::parse("https://github.com/eish1997/TempKit/releases/download/v0.2.1/QuickGen.exe").unwrap()));
  for input in ["http://github.com/eish1997/TempKit/releases/download/v1/x.exe","https://github.com/other/TempKit/releases/download/v1/x.exe","https://github.com.evil.test/eish1997/TempKit/releases/download/v1/x.exe","https://name@github.com/eish1997/TempKit/releases/download/v1/x.exe","https://github.com/eish1997/TempKit/releases/download/v1/x.zip"]{
   assert!(!trusted_url(&url::Url::parse(input).unwrap()),"{input}");
  }
 }
}
