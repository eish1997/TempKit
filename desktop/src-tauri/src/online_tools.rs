//! Signed official catalog; downloaded code never becomes trusted from its own hash.
use crate::{official_tools::{self, Approved, MAX_PACKAGE}, tool_registry::ToolId};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::{Read, Write}, path::Path, sync::Mutex};
use tauri::{Emitter, Manager};

pub const CATALOG_URL: &str = "https://github.com/eish1997/TempKit-Tools/releases/latest/download/catalog.json";
pub const MAX_CATALOG: usize = 256 * 1024;
static OPERATION: Mutex<()> = Mutex::new(());
static PROGRESS: Mutex<Option<Value>> = Mutex::new(None);
pub(crate) fn ensure_idle()->Result<(),String>{
    let _guard=OPERATION.try_lock().map_err(|_|"工具下载或安装尚未完成，请稍后重试退出")?;Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope { payload: String, signature: String }
#[derive(Deserialize, Serialize)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub(crate) struct Package {
    pub approved: Approved,
    pub min_host_version: String,
    pub url: String,
    pub bytes: usize,
    pub description: String,
}
impl Package {
    pub fn compatible(&self)->bool {
        official_tools::compatible_approval(&self.approved) &&
        semver::Version::parse(&self.min_host_version).is_ok_and(|v|v <= semver::Version::parse(env!("CARGO_PKG_VERSION")).unwrap())
    }
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Catalog { schema: u32, repository: String, sequence: u64, pub packages: Vec<Package>, #[serde(default)] pub native_packages: Vec<crate::native_packages::NativePackage> }

fn hash(bytes:&[u8])->String {format!("{:x}",Sha256::digest(bytes))}
fn stable_version(value:&str)->bool {semver::Version::parse(value).is_ok_and(|v|v.pre.is_empty()&&v.build.is_empty())}
fn trusted_url(value:&str)->bool { trusted_asset(value,".qgtool") }
fn trusted_asset(value:&str,extension:&str)->bool {
    let Ok(url)=url::Url::parse(value) else{return false};
    url.scheme()=="https" && url.host_str()==Some("github.com") && url.username().is_empty() && url.password().is_none() &&
    url.port().is_none() && url.query().is_none() && url.fragment().is_none() &&
    url.path().starts_with("/eish1997/TempKit-Tools/releases/download/") && url.path().ends_with(extension) &&
    url.path().bytes().all(|c|c.is_ascii_alphanumeric() || b"/-_.".contains(&c)) && !url.path().contains("..")
}
pub(crate) fn verify_catalog(bytes:&[u8])->Result<Catalog,String>{
    if bytes.len()>MAX_CATALOG{return Err("工具目录超出大小限制".into())}
    let signed:Envelope=serde_json::from_slice(bytes).map_err(|_|"在线工具目录格式无效")?;
    let config:Value=serde_json::from_str(include_str!("../tauri.conf.json")).map_err(|e|e.to_string())?;
    let key=STANDARD.decode(config["plugins"]["updater"]["pubkey"].as_str().ok_or("缺少发布公钥")?).map_err(|_|"发布公钥无效")?;
    let signature=STANDARD.decode(&signed.signature).map_err(|_|"工具目录签名无效")?;
    let key=minisign_verify::PublicKey::decode(std::str::from_utf8(&key).map_err(|_|"发布公钥无效")?).map_err(|_|"发布公钥无效")?;
    let signature=minisign_verify::Signature::decode(std::str::from_utf8(&signature).map_err(|_|"工具目录签名无效")?).map_err(|_|"工具目录签名无效")?;
    key.verify(signed.payload.as_bytes(),&signature,false).map_err(|_|"工具目录签名校验失败，未更改已安装工具")?;
    let catalog:Catalog=serde_json::from_str(&signed.payload).map_err(|_|"工具目录内容无效")?;
    validate_catalog(&catalog)?;Ok(catalog)
}
fn validate_catalog(catalog:&Catalog)->Result<(),String>{
    if !matches!(catalog.schema,1|2) || catalog.repository!="eish1997/TempKit-Tools" || catalog.sequence==0 || catalog.packages.len()+catalog.native_packages.len()>32 || catalog.schema==1 && !catalog.native_packages.is_empty() {return Err("不支持此工具目录".into())}
    let mut ids=std::collections::HashSet::new();
    for p in &catalog.packages {
        if !ids.insert(p.approved.id) || matches!(p.approved.id,ToolId::Arke|ToolId::Bookmarks) || !stable_version(&p.approved.version) || !stable_version(&p.min_host_version) ||
            !trusted_url(&p.url) || p.bytes==0 || p.bytes>MAX_PACKAGE || p.description.chars().count()>240 ||
            p.approved.sha256.len()!=64 || !p.approved.sha256.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)) {
            return Err("工具目录条目无效".into())
        }
    }
    for p in &catalog.native_packages{
        let valid_hash=|s:&str|s.len()==64 && s.bytes().all(|c|c.is_ascii_digit() || (b'a'..=b'f').contains(&c));
        if !ids.insert(p.id) || p.entry().is_err() || !stable_version(&p.version) || !stable_version(&p.min_host_version)
            || !trusted_asset(&p.url,".zip") || !valid_hash(&p.sha256) || !valid_hash(&p.manifest_sha256)
            || p.bytes==0 || p.bytes>crate::native_packages::LIMIT || p.description.chars().count()>240 {
            return Err("原生工具目录条目无效".into())
        }
    }
    Ok(())
}
pub(crate) fn read_bounded(path:&Path,limit:usize)->Result<Vec<u8>,String>{
    use std::os::windows::fs::MetadataExt;
    let meta=fs::symlink_metadata(path).map_err(|e|e.to_string())?;
    if !meta.is_file() || meta.file_attributes()&0x400!=0 || meta.len()>limit as u64{return Err("工具文件类型或大小无效".into())}
    let mut bytes=Vec::new();fs::File::open(path).map_err(|e|e.to_string())?.take(limit as u64+1).read_to_end(&mut bytes).map_err(|e|e.to_string())?;
    if bytes.len()>limit{return Err("工具文件超出大小限制".into())}Ok(bytes)
}
fn cached(root:&Path)->Result<Option<(Vec<u8>,Catalog)>,String>{
    let path=root.join("tool-catalog.json");
    if !path.try_exists().map_err(|e|e.to_string())?{return Ok(None)}
    let bytes=read_bounded(&path,MAX_CATALOG)?;let catalog=verify_catalog(&bytes)?;Ok(Some((bytes,catalog)))
}
fn report(id:Option<ToolId>,phase:&str,bytes:usize,error:Option<&str>){
    if let Ok(mut p)=PROGRESS.lock(){*p=Some(json!({"id":id,"phase":phase,"bytes":bytes,"error":error}));}
}
pub(crate) fn snapshot(root:&Path)->Value {
    let progress=PROGRESS.lock().ok().and_then(|p|p.clone()).unwrap_or(json!({"phase":"idle"}));
    match cached(root){
        Ok(Some((_,c)))=>json!({"available":true,"sequence":c.sequence,"progress":progress,"entries":c.packages.iter().map(|p|json!({
            "id":p.approved.id,"version":p.approved.version,"sha256":p.approved.sha256,"bytes":p.bytes,"description":p.description,
            "compatible":p.compatible(),"minHostVersion":p.min_host_version})).chain(c.native_packages.iter().map(|p|json!({
                "id":p.id,"version":p.version,"sha256":p.sha256,"bytes":p.bytes,"description":p.description,
                "compatible":p.compatible(),"minHostVersion":p.min_host_version}))).collect::<Vec<_>>()}),
        Ok(None)=>json!({"available":false,"entries":[],"progress":progress}),
        Err(e)=>json!({"available":false,"entries":[],"error":e,"progress":progress}),
    }
}
fn cache_catalog(root:&Path,bytes:&[u8])->Result<(),String>{
    let next=verify_catalog(bytes)?;
    match cached(root) {
        Ok(Some((old,previous)))=>successor(previous.sequence,next.sequence,&old,bytes)?,
        Ok(None)=>(),
        Err(_)=>{
            // A freshly verified directory can repair a damaged local cache. Preserve
            // the bounded regular file for diagnosis; never treat its sequence as trusted.
            let old=read_bounded(&root.join("tool-catalog.json"),MAX_CATALOG)?;
            let backup=root.join(format!("tool-catalog-corrupt-{}.json",std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos()));
            let mut f=fs::OpenOptions::new().write(true).create_new(true).open(backup).map_err(|e|e.to_string())?;
            f.write_all(&old).and_then(|_|f.sync_all()).map_err(|e|e.to_string())?;
        }
    }
    fs::create_dir_all(root).map_err(|e|e.to_string())?;
    let path=root.join(format!("tool-catalog-{}.tmp",std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos()));
    let mut f=fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e|e.to_string())?;
    f.write_all(bytes).and_then(|_|f.sync_all()).map_err(|e|e.to_string())?;drop(f);
    fs::rename(path,root.join("tool-catalog.json")).map_err(|e|e.to_string())
}
fn successor(previous:u64,next:u64,old:&[u8],new:&[u8])->Result<(),String>{
    if next<previous || (next==previous && old!=new){Err("在线目录版本倒退或同版内容改变，保留已验证目录".into())}else{Ok(())}
}

// WinHTTP uses system proxy/TLS. No cookies or authentication; only signed/pinned bytes are accepted.
fn fetch(url:&str,limit:usize,id:Option<ToolId>)->Result<Vec<u8>,String>{
    use windows::{core::{HSTRING,PCWSTR,w},Win32::Networking::WinHttp::*};
    struct Handle(*mut std::ffi::c_void);
    impl Handle {fn new(p:*mut std::ffi::c_void)->Result<Self,String>{if p.is_null(){Err("无法连接官方工具库，请重试".into())}else{Ok(Self(p))}}}
    impl Drop for Handle {fn drop(&mut self){unsafe{let _=WinHttpCloseHandle(self.0);}}}
    if url!=CATALOG_URL && !trusted_url(url) && !trusted_asset(url,".zip"){return Err("不允许此下载来源".into())}
    let url=url::Url::parse(url).map_err(|_|"下载地址无效")?;
    unsafe {
        let s=Handle::new(WinHttpOpen(w!("TempKit OfficialTools"),WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,PCWSTR::null(),PCWSTR::null(),0))?;
        WinHttpSetTimeouts(s.0,10000,15000,15000,15000).map_err(|e|e.to_string())?;
        let c=Handle::new(WinHttpConnect(s.0,&HSTRING::from(url.host_str().ok_or("下载地址无效")?),443,0))?;
        let r=Handle::new(WinHttpOpenRequest(c.0,w!("GET"),&HSTRING::from(url.path()),PCWSTR::null(),PCWSTR::null(),std::ptr::null(),WINHTTP_FLAG_SECURE))?;
        WinHttpSetOption(Some(r.0),WINHTTP_OPTION_DISABLE_FEATURE,Some(&(WINHTTP_DISABLE_COOKIES|WINHTTP_DISABLE_AUTHENTICATION).to_le_bytes())).map_err(|e|e.to_string())?;
        WinHttpSendRequest(r.0,None,None,0,0,0).map_err(|_|"连接工具库失败，请检查网络后重试")?;
        WinHttpReceiveResponse(r.0,std::ptr::null_mut()).map_err(|_|"工具下载中断，请重试")?;
        let mut status=0u32;let mut size=4;
        WinHttpQueryHeaders(r.0,WINHTTP_QUERY_STATUS_CODE|WINHTTP_QUERY_FLAG_NUMBER,PCWSTR::null(),Some((&mut status as *mut u32).cast()),&mut size,std::ptr::null_mut()).map_err(|e|e.to_string())?;
        if status!=200{return Err(format!("工具库返回 HTTP {status}，请稍后重试"))}
        let mut bytes=Vec::new();let mut buf=[0u8;32768];let start=std::time::Instant::now();
        loop {
            if start.elapsed().as_secs()>if limit>MAX_PACKAGE {900}else{90}{return Err("工具下载超时，请重试".into())}
            let mut n=0;WinHttpReadData(r.0,buf.as_mut_ptr().cast(),buf.len() as u32,&mut n).map_err(|_|"工具下载中断，请重试")?;
            if n==0{break}if bytes.len()+n as usize>limit{return Err("下载文件超出大小限制".into())}
            bytes.extend_from_slice(&buf[..n as usize]);report(id,if id.is_some(){"downloading"}else{"checking"},bytes.len(),None);
        }Ok(bytes)
    }
}
#[tauri::command]
pub async fn tools_refresh_catalog(window:tauri::WebviewWindow)->Result<(),String>{
    if !matches!(window.label(),"manager"|"library"){return Err("仅资产库工具详情可以检查更新".into())}
    let app=window.app_handle().clone();let root=crate::runtime_paths::data(&app)?;
    tauri::async_runtime::spawn_blocking(move||{
        let _guard=OPERATION.try_lock().map_err(|_|"正在处理工具请求，请稍候")?;
        if crate::board::is_quitting(&app){return Err("正在保存退出，请稍后重试".into())}
        report(None,"checking",0,None);
        let trial=crate::runtime_paths::isolated().and_then(|_|std::env::var_os("TEMPKIT_TRIAL_SIGNED_TOOL_CATALOG"));
        let source=match trial{Some(path)=>read_bounded(Path::new(&path),MAX_CATALOG),None=>fetch(CATALOG_URL,MAX_CATALOG,None)};
        let result=source.and_then(|b|cache_catalog(&root,&b));
        match &result{Ok(_)=>report(None,"ready",0,None),Err(e)=>report(None,"error",0,Some(e))}result
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn tools_download_install(window:tauri::WebviewWindow,id:ToolId,sha256:String,expected_revision:u64)->Result<crate::tool_registry::ToolRecord,String>{
    if !matches!(window.label(),"manager"|"library"){return Err("仅资产库工具详情可以安装在线工具".into())}
    let app=window.app_handle().clone();let root=crate::runtime_paths::data(&app)?;
    let work_app=app.clone();
    let result=tauri::async_runtime::spawn_blocking(move||{
        let _guard=OPERATION.try_lock().map_err(|_|"正在处理工具请求，请稍候")?;
        if crate::board::is_quitting(&work_app){return Err("正在保存退出，请稍后重试".into())}
        report(Some(id),"downloading",0,None);
        let result=(||{
            let (authorization,catalog)=cached(&root)?.ok_or("请先检查在线工具目录")?;
            if let Some(p)=catalog.native_packages.iter().find(|p|p.id==id&&p.sha256==sha256){
                if !p.compatible(){return Err("请先更新 TempKit，再安装此工具版本".into())}
                let current=crate::storage::tool_record_dir(&root,id)?;
                if current.revision!=expected_revision || current.enabled || current.removal_pending{return Err("请停用工具并刷新后重试".into())}
                if crate::bookmarks::running(&root)?{return Err("请先正常关闭正在运行的收藏条再更新".into())}
                let bytes=fetch(&p.url,p.bytes,Some(id))?;
                report(Some(id),"installing",bytes.len(),None);
                return crate::native_packages::install(&root,p,&bytes,&authorization,expected_revision)
            }
            let p=catalog.packages.iter().find(|p|p.approved.id==id&&p.approved.sha256==sha256).ok_or("在线目录已变化，请重新读取")?;
            if !p.compatible(){return Err("请先更新 TempKit，再安装此工具版本".into())}
            let current=crate::storage::tool_record_dir(&root,id)?;
            if current.revision!=expected_revision{return Err("工具配置已改变，请重新读取".into())}
            if current.enabled{return Err("请先停用工具，完成保存后再更新".into())}
            let bytes=fetch(&p.url,p.bytes,Some(id))?;
            if bytes.len()!=p.bytes || hash(&bytes)!=sha256{return Err("工具下载校验失败，原版本保持不变".into())}
            report(Some(id),"installing",bytes.len(),None);
            crate::tool_install::install_authorized(&root,&bytes,expected_revision,Some(&authorization))
        })();
        match &result{Ok(_)=>report(Some(id),"ready",0,None),Err(e)=>report(Some(id),"error",0,Some(e))}result
    }).await.map_err(|e|e.to_string())?;
    let _=app.emit("config-changed","toolRegistry");result
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn download_sources_are_narrow_and_signatures_required(){
        assert!(trusted_url("https://github.com/eish1997/TempKit-Tools/releases/download/catalog-1/ink-1.0.5.qgtool"));
        for url in ["http://github.com/eish1997/TempKit-Tools/releases/download/v1/x.qgtool","https://github.com/other/TempKit-Tools/releases/download/v1/x.qgtool","https://x@github.com/eish1997/TempKit-Tools/releases/download/v1/x.qgtool","https://github.com/eish1997/TempKit-Tools/releases/download/v1/x.qgtool?x=y"]{assert!(!trusted_url(url));}
        assert!(verify_catalog(br#"{"payload":"{}","signature":"invalid"}"#).is_err());
        assert!(!stable_version("../evil"));assert!(!stable_version("1.0.0-beta"));
        assert!(successor(2,1,b"old",b"new").is_err());assert!(successor(1,1,b"old",b"new").is_err());
        assert!(successor(1,1,b"old",b"old").is_ok());assert!(successor(1,2,b"old",b"new").is_ok());
        let _busy=OPERATION.lock().unwrap();assert!(ensure_idle().is_err());
    }
    #[test] #[ignore="requires TEMPKIT_SIGNED_CATALOG; isolated signed release fixture"]
    fn signed_catalog_tampering_cache_and_offline_package(){
        let path=std::path::PathBuf::from(std::env::var("TEMPKIT_SIGNED_CATALOG").unwrap());
        let bytes=fs::read(&path).unwrap();let c=verify_catalog(&bytes).unwrap();
        let root=std::env::temp_dir().join(format!("tempkit-catalog-{}",std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir(&root).unwrap();cache_catalog(&root,&bytes).unwrap();cache_catalog(&root,&bytes).unwrap();
        let mut corrupt:Value=serde_json::from_slice(&bytes).unwrap();corrupt["payload"]=json!(format!("{} ",corrupt["payload"].as_str().unwrap()));
        assert!(cache_catalog(&root,&serde_json::to_vec(&corrupt).unwrap()).is_err());assert_eq!(cached(&root).unwrap().unwrap().0,bytes);
        fs::write(root.join("tool-catalog.json"),b"damaged cache").unwrap();
        assert!(snapshot(&root)["error"].is_string());cache_catalog(&root,&bytes).unwrap();
        assert!(fs::read_dir(&root).unwrap().any(|p|p.unwrap().file_name().to_string_lossy().starts_with("tool-catalog-corrupt-")));
        for p in c.packages {
            let file=url::Url::parse(&p.url).unwrap().path_segments().unwrap().last().unwrap().to_owned();let data=fs::read(path.parent().unwrap().join(file)).unwrap();
            let saved=crate::tool_install::install_authorized(&root,&data,0,Some(&bytes)).unwrap();
            assert!(crate::tool_install::installed(&root,p.approved.id,&saved).is_ok());
            assert!(crate::tool_install::install_authorized(&root,&data,0,Some(&bytes)).is_err());
            if p.approved.id==ToolId::Ink {
                assert!(official_tools::verify(&data).is_err(),"new online version is not in the baked-in catalog");
                let authorization=root.join("tool-packages/ink").join(&p.approved.sha256).join("authorization.json");
                fs::write(&authorization,b"corrupt").unwrap();
                assert!(crate::tool_install::installed(&root,p.approved.id,&saved).is_err());
                fs::write(authorization,&bytes).unwrap();
            }
        }
        fs::remove_file(root.join("tool-catalog.json")).unwrap();
        for id in [ToolId::Ink,ToolId::Notes]{let r=crate::storage::tool_record_dir(&root,id).unwrap();assert!(crate::tool_install::installed(&root,id,&r).is_ok());}
    }
    #[test] #[ignore="requires TEMPKIT_SIGNED_CATALOG and generated offline baseline"]
    fn update_failure_preserves_old_version_and_rejects_downgrade(){
        let path=std::path::PathBuf::from(std::env::var("TEMPKIT_SIGNED_CATALOG").unwrap());
        let auth=fs::read(&path).unwrap();let catalog=verify_catalog(&auth).unwrap();
        let entry=catalog.packages.iter().find(|p|p.approved.id==ToolId::Ink).unwrap();
        let filename=url::Url::parse(&entry.url).unwrap().path_segments().unwrap().last().unwrap().to_owned();
        let new=fs::read(path.parent().unwrap().join(filename)).unwrap();
        let root=std::env::temp_dir().join(format!("tempkit-tool-update-{}",std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let output=root.join("baseline");
        assert!(std::process::Command::new("node").arg(Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/build-official-tools.mjs")).arg(&output).status().unwrap().success());
        let old=fs::read(fs::read_dir(output).unwrap().map(|p|p.unwrap().path()).find(|p|p.file_name().unwrap().to_str().unwrap().starts_with("ink-")).unwrap()).unwrap();
        let saved=crate::tool_install::install_authorized(&root,&old,0,None).unwrap();
        let enabled=crate::storage::update_tool_dir(&root,ToolId::Ink,saved.revision,crate::tool_registry::Change::Enabled(true)).unwrap();
        assert!(crate::tool_install::install_authorized(&root,&new,enabled.revision,Some(&auth)).is_err());
        let saved=crate::storage::update_tool_dir(&root,ToolId::Ink,enabled.revision,crate::tool_registry::Change::Enabled(false)).unwrap();
        fs::create_dir(root.join("config.tmp")).unwrap();
        assert!(crate::tool_install::install_authorized(&root,&new,saved.revision,Some(&auth)).is_err());
        assert_eq!(crate::storage::tool_record_dir(&root,ToolId::Ink).unwrap(),saved);
        assert_eq!(crate::tool_install::installed(&root,ToolId::Ink,&saved).unwrap().info.version,"1.0.5");
        fs::remove_dir(root.join("config.tmp")).unwrap();
        let updated=crate::tool_install::install_authorized(&root,&new,saved.revision,Some(&auth)).unwrap();
        assert_eq!(updated.installed_version.as_deref(),Some("1.0.6"));
        assert!(crate::tool_install::install_authorized(&root,&old,updated.revision,None).is_err());
        assert!(crate::tool_install::installed(&root,ToolId::Ink,&updated).is_ok());
    }
}
