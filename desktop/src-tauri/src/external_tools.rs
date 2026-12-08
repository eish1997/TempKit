//! External programs are downloaded on demand, never loaded as host code.
use crate::tool_registry::{ToolId, ToolRecord};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::{Read, Write}, os::windows::fs::MetadataExt, path::{Path, PathBuf}, sync::Mutex};
use tauri::{Emitter, Manager};
use windows::{core::{w, PCWSTR}, Win32::Networking::WinHttp::*};

pub const VERSION: &str = "0.9.2";
pub const SHA: &str = "45c3c691097b19d10ca8ad8a061ae51372ec66e45b00d6d0a9d6257923115497";
const MAX_BYTES: u64 = 128 * 1024 * 1024;
static OPERATION: Mutex<()> = Mutex::new(());
static PROGRESS: Mutex<Option<Value>> = Mutex::new(None);

pub fn progress() -> Result<Value, String> {
    Ok(PROGRESS.lock().map_err(|e|e.to_string())?.clone().unwrap_or(json!({"phase":"idle"})))
}
fn report(phase: &str, bytes: u64, error: Option<&str>) {
    if let Ok(mut state)=PROGRESS.lock(){*state=Some(json!({"phase":phase,"bytes":bytes,"error":error}));}
}
fn directory(path: &Path) -> Result<(),String> {
    match fs::create_dir(path){Ok(())=>(),Err(e) if e.kind()==std::io::ErrorKind::AlreadyExists=>(),Err(e)=>return Err(e.to_string())}
    let meta=fs::symlink_metadata(path).map_err(|e|e.to_string())?;
    if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {return Err("外部工具目录无效".into())}
    Ok(())
}
fn executable(root: &Path) -> Result<PathBuf,String> {
    let tools=root.join("external-tools"); directory(&tools)?;
    let arke=tools.join("arke"); directory(&arke)?;
    Ok(arke.join("arke.exe"))
}
fn regular(path: &Path) -> Result<(),String> {
    let meta=fs::symlink_metadata(path).map_err(|_|"Arke 程序不存在，请在资产库工具详情中重新添加")?;
    if !meta.is_file() || meta.file_attributes() & 0x400 != 0 || meta.len()>MAX_BYTES {return Err("Arke 程序文件无效".into())}
    Ok(())
}
fn verify(path: &Path, expected: &str) -> Result<(),String> {
    regular(path)?;
    let mut file=fs::File::open(path).map_err(|e|e.to_string())?;
    let mut hash=Sha256::new(); let mut buffer=[0u8;65536]; let mut total=0u64;
    loop {let n=file.read(&mut buffer).map_err(|e|e.to_string())?; if n==0{break} total+=n as u64;
        if total>MAX_BYTES{return Err("Arke 下载超出大小限制".into())} hash.update(&buffer[..n]);}
    if format!("{:x}",hash.finalize())!=expected{return Err("Arke 完整性校验失败，请重试下载".into())} Ok(())
}
struct Handle(*mut std::ffi::c_void);
impl Handle {fn new(value:*mut std::ffi::c_void)->Result<Self,String>{if value.is_null(){Err("无法连接官方下载服务".into())}else{Ok(Self(value))}}}
impl Drop for Handle {fn drop(&mut self){unsafe{let _=WinHttpCloseHandle(self.0);}}}
fn download(file:&mut fs::File)->Result<(),String>{
    let start=std::time::Instant::now();
    unsafe{
        let session=Handle::new(WinHttpOpen(w!("TempKit/0.1 ArkeInstaller"),WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,PCWSTR::null(),PCWSTR::null(),0))?;
        WinHttpSetTimeouts(session.0,10000,15000,15000,15000).map_err(|e|e.to_string())?;
        let connection=Handle::new(WinHttpConnect(session.0,w!("github.com"),443,0))?;
        let request=Handle::new(WinHttpOpenRequest(connection.0,w!("GET"),w!("/Koimsurai/Arke/releases/download/v0.9.2/arke-0.9.2.exe"),PCWSTR::null(),PCWSTR::null(),std::ptr::null(),WINHTTP_FLAG_SECURE))?;
        let disabled=(WINHTTP_DISABLE_COOKIES|WINHTTP_DISABLE_AUTHENTICATION).to_le_bytes();
        WinHttpSetOption(Some(request.0),WINHTTP_OPTION_DISABLE_FEATURE,Some(&disabled)).map_err(|e|e.to_string())?;
        // GitHub redirects assets to its CDN. WinHTTP disallows HTTPS -> HTTP by default;
        // the pinned digest is verified before the bytes become executable.
        WinHttpSendRequest(request.0,None,None,0,0,0).map_err(|_|"无法连接 Arke 官方下载地址，请检查网络后重试")?;
        WinHttpReceiveResponse(request.0,std::ptr::null_mut()).map_err(|_|"Arke 下载超时或中断，请重试")?;
        let mut status=0u32; let mut size=4;
        WinHttpQueryHeaders(request.0,WINHTTP_QUERY_STATUS_CODE|WINHTTP_QUERY_FLAG_NUMBER,PCWSTR::null(),Some((&mut status as *mut u32).cast()),&mut size,std::ptr::null_mut()).map_err(|e|e.to_string())?;
        if status!=200{return Err(format!("Arke 下载返回 HTTP {status}，请稍后重试"))}
        let mut total=0u64; let mut buffer=[0u8;65536]; let mut last=std::time::Instant::now();
        loop{
            if start.elapsed().as_secs()>600{return Err("Arke 下载超时，请重试".into())}
            let mut n=0; WinHttpReadData(request.0,buffer.as_mut_ptr().cast(),buffer.len() as u32,&mut n).map_err(|_|"Arke 下载中断，请重试")?;
            if n==0{break} total+=u64::from(n); if total>MAX_BYTES{return Err("Arke 下载超出大小限制".into())}
            file.write_all(&buffer[..n as usize]).map_err(|e|format!("Arke 写入失败：{e}"))?;
            if last.elapsed().as_millis()>200{report("downloading",total,None);last=std::time::Instant::now();}
        }
        file.sync_all().map_err(|e|e.to_string())?; report("verifying",total,None); Ok(())
    }
}
// Only a new, exclusively-created staging file is ever cleaned up. Existing programs
// (including upstream self-updated versions) are never replaced by this installer.
fn prepare(root:&Path, fetch:impl FnOnce(&mut fs::File)->Result<(),String>, expected:&str)->Result<PathBuf,String>{
    let exe=executable(root)?;
    if exe.try_exists().map_err(|e|e.to_string())?{verify(&exe,expected)?;return Ok(exe)}
    let nonce=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos();
    let temp=exe.with_file_name(format!("download-{}-{nonce}.part",std::process::id()));
    let mut file=fs::OpenOptions::new().write(true).create_new(true).open(&temp).map_err(|e|e.to_string())?;
    let fetched=fetch(&mut file).and_then(|_|file.sync_all().map_err(|e|e.to_string())); drop(file);
    let result=fetched.and_then(|_|verify(&temp,expected)).and_then(|_|fs::rename(&temp,&exe).map_err(|e|e.to_string()));
    if result.is_err(){let _=fs::remove_file(&temp);} result?; Ok(exe)
}
pub fn set_enabled(root:&Path,expected:u64,enabled:bool)->Result<ToolRecord,String>{
    let _lock=OPERATION.try_lock().map_err(|_|"Arke 正在准备，请稍候")?;
    if enabled{regular(&executable(root)?)?;}
    crate::storage::update_tool_dir(root,ToolId::Arke,expected,crate::tool_registry::Change::Enabled(enabled))
}
fn install(root:&Path,expected:u64)->Result<ToolRecord,String>{
    let _lock=OPERATION.try_lock().map_err(|_|"Arke 正在准备，请稍候")?;
    let record=crate::storage::tool_record_dir(root,ToolId::Arke)?;
    if record.revision!=expected{return Err("工具配置已改变，请重新读取".into())}
    report("downloading",0,None);
    let result=(||{
        if record.installed_version.is_some() && executable(root)?.try_exists().map_err(|e|e.to_string())?{regular(&executable(root)?)?;}
        else{prepare(root,download,SHA)?;}
        crate::storage::add_external_tool_dir(root,expected,VERSION,SHA)
    })();
    match &result{Ok(_)=>report("ready",0,None),Err(error)=>report("error",0,Some(error))} result
}
#[tauri::command]
pub async fn tools_add_arke(window:tauri::WebviewWindow,expected_revision:u64)->Result<ToolRecord,String>{
    if !matches!(window.label(),"manager"|"library"){return Err("仅资产库工具详情可以添加 Arke".into())}
    let app=window.app_handle().clone();let root=crate::runtime_paths::data(&app)?;
    let result=tauri::async_runtime::spawn_blocking(move||install(&root,expected_revision)).await.map_err(|e|e.to_string())?;
    let _=app.emit("config-changed","toolRegistry");result
}
#[tauri::command]
pub async fn tools_launch_arke(window:tauri::WebviewWindow)->Result<(),String>{
    if !matches!(window.label(),"main"|"manager"|"library"){return Err("仅主面板或资产库工具详情可以打开 Arke".into())}
    let root=crate::runtime_paths::data(window.app_handle())?;
    tauri::async_runtime::spawn_blocking(move||{
        let _lock=OPERATION.try_lock().map_err(|_|"Arke 正在准备，请稍候")?;
        if !crate::storage::tool_record_dir(&root,ToolId::Arke)?.enabled{return Err("请先添加或启用 Arke".into())}
        let exe=executable(&root)?;regular(&exe)?;
        let mut command=std::process::Command::new(&exe); command.current_dir(exe.parent().ok_or("Arke 路径无效")?);
        // Arke handles its existing resident instance. Do not modify its settings or
        // force it to quit when TempKit closes or this entry is removed.
        if crate::runtime_paths::isolated().is_some(){
            let profile=root.join("arke-test-profile");directory(&profile)?;
            command.env("APPDATA",&profile).env("LOCALAPPDATA",&profile)
                .env("ARKE_NO_FOLDER_HANDLER","1").env("ARKE_NO_TRAY","1").arg("--no-resident");
        }
        command.spawn().map_err(|e|format!("Arke 启动失败：{e}；请在资产库工具详情中核对安装"))?;Ok(())
    }).await.map_err(|e|e.to_string())?
}

#[cfg(test)]
mod tests{
    use super::*;
    fn root()->PathBuf{let p=std::env::temp_dir().join(format!("quickgen-arke-{}",std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));fs::create_dir(&p).unwrap();p}
    #[test] fn failed_or_corrupt_download_never_publishes_and_retry_works(){
        let root=root();let bytes=b"isolated executable fixture";let sha=format!("{:x}",Sha256::digest(bytes));
        assert!(prepare(&root,|f|{f.write_all(b"partial").unwrap();Err("interrupted".into())},&sha).is_err());
        assert!(!executable(&root).unwrap().exists());
        assert!(prepare(&root,|f|f.write_all(b"corrupt").map_err(|e|e.to_string()),&sha).is_err());
        let exe=prepare(&root,|f|f.write_all(bytes).map_err(|e|e.to_string()),&sha).unwrap();
        prepare(&root,|_|panic!("must reuse verified staged download"),&sha).unwrap();
        fs::write(&exe,b"upstream updated").unwrap();
        assert!(prepare(&root,|_|panic!("must not overwrite"),&sha).is_err());
        assert_eq!(fs::read(exe).unwrap(),b"upstream updated");fs::remove_dir_all(root).unwrap();
    }
    #[test] fn registration_is_atomic_scoped_and_rejects_stale_revision(){
        let root=root(); let item=crate::storage::add_external_tool_dir(&root,0,VERSION,SHA).unwrap();
        assert!(item.enabled && item.entry_visible);assert!(crate::storage::add_external_tool_dir(&root,0,VERSION,SHA).is_err());
        let other=crate::storage::tool_record_dir(&root,ToolId::Notes).unwrap();assert_eq!(other.revision,0);
        fs::remove_dir_all(root).unwrap();
    }
}
