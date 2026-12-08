use crate::official_tools::{self, VerifiedPackage, MAX_PACKAGE};
use crate::tool_registry::{Change, ToolId, ToolRecord};
use std::{fs, io::{Read, Write}, os::windows::fs::MetadataExt, path::{Path, PathBuf}};
use std::sync::{Mutex, atomic::{AtomicU64, Ordering}};
use tauri::{Emitter, Manager};

pub(crate) static INSTALL: Mutex<()> = Mutex::new(());
static NEXT: AtomicU64 = AtomicU64::new(0);

pub(crate) fn managed_directory(path: &Path, create: bool) -> Result<(), String> {
    if create {
        match fs::create_dir(path) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error.to_string()),
        }
    }
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
        return Err("工具目录类型无效".into());
    }
    Ok(())
}

pub(crate) fn version_dir(root: &Path, id: ToolId, hash: &str, create: bool) -> Result<PathBuf, String> {
    let packages = root.join("tool-packages");
    managed_directory(&packages, create)?;
    let tool = packages.join(id.key());
    managed_directory(&tool, create)?;
    Ok(tool.join(hash))
}

fn read_bytes(path: &Path) -> Result<Vec<u8>, String> {
    managed_directory(path, false)?;
    let file = path.join("official.qgtool");
    let meta = fs::symlink_metadata(&file).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.file_attributes() & 0x400 != 0 || meta.len() > MAX_PACKAGE as u64 {
        return Err("工具包文件类型或大小无效".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(file).map_err(|e| e.to_string())?.take(MAX_PACKAGE as u64 + 1)
        .read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}
fn read_version(path: &Path) -> Result<VerifiedPackage, String> {
    let bytes=read_bytes(path)?;
    let authorization=read_authorization(path)?;
    let package = official_tools::verify_authorized(&bytes,authorization.as_deref())?;
    if path.file_name().and_then(|s| s.to_str()) != Some(package.info.sha256.as_str()) {
        return Err("工具版本目录与包身份不符".into());
    }
    Ok(package)
}

fn read_authorization(path:&Path)->Result<Option<Vec<u8>>,String>{
    let file=path.join("authorization.json");
    if !file.try_exists().map_err(|e|e.to_string())?{return Ok(None)}
    Ok(Some(crate::online_tools::read_bounded(&file,crate::online_tools::MAX_CATALOG)?))
}

pub fn installed(root: &Path, id: ToolId, record: &ToolRecord) -> Result<VerifiedPackage, String> {
    let version = record.installed_version.as_deref().ok_or("工具未安装")?;
    let hash = match &record.installed_sha256 {Some(h)=>h.clone(),None=>official_tools::approved_digest(id,version)?};
    let package=read_version(&version_dir(root, id, &hash, false)?)?;
    if package.info.id!=id || package.info.version!=version{return Err("已登记工具与版本目录不符".into())}Ok(package)
}

pub fn recovery_config(app:&tauri::AppHandle)->Result<serde_json::Value,String>{
    use base64::{engine::general_purpose::STANDARD,Engine};
    use serde_json::json;
    let root=crate::runtime_paths::data(app)?;
    let mut backup=crate::storage::migration_backup(app)?;
    let mut packages=serde_json::Map::new();
    for id in [ToolId::Ink,ToolId::Notes]{
        let record=match crate::tool_registry::record(&backup["config"],id){
            Ok(record)=>record,
            Err(error)=>{packages.insert(id.key().into(),json!({"unavailable":error}));continue}
        };
        let Some(version)=record.installed_version.as_deref() else{continue};
        let result=(||{
            let info=installed(&root,id,&record)?.info;
            let hash=info.sha256.clone();
            let dir=version_dir(&root,id,&hash,false)?;
            let bytes=read_bytes(&dir)?;
            if info.id!=id||info.sha256!=hash||record.installed_sha256.as_ref().is_some_and(|saved|*saved!=hash){return Err("工具包身份不符".into())}
            Ok(json!({"version":version,"sha256":hash,"data":STANDARD.encode(bytes),"authorization":read_authorization(&dir)?.map(|b|STANDARD.encode(b))}))
        })();
        packages.insert(id.key().into(),result.unwrap_or_else(|e:String|json!({"version":version,"unavailable":e})));
    }
    let latest=crate::storage::load_config(app.clone())?;
    if backup["config"]["toolRegistry"]!=latest["toolRegistry"]{return Err("导出期间工具配置已改变，请重试".into())}
    backup["officialPackages"]=packages.into();Ok(backup)
}

fn install(root: &Path, bytes: &[u8], expected: u64) -> Result<ToolRecord, String> {
    install_authorized(root,bytes,expected,None)
}

// Local development switches build identities, never release versions. The normal
// installer and signed online catalog deliberately do not call this entry point.
fn replace_local_build(root:&Path,bytes:&[u8],expected:u64,expected_sha256:&str)->Result<ToolRecord,String>{
    let verified=official_tools::verify(bytes)?; // Pinned by this host, not arbitrary local code.
    let info=&verified.info;
    let _guard=INSTALL.lock().map_err(|e|e.to_string())?;
    let current=crate::storage::tool_record_dir(root,info.id)?;
    if current.revision!=expected||current.installed_sha256.as_deref()!=Some(expected_sha256){return Err("本机工具构建已改变，请重新读取".into())}
    if current.removal_pending||current.enabled{return Err("请先完成保存并停用工具，再替换本机构建".into())}
    if current.installed_version.as_deref()!=Some(info.version.as_str()){return Err("本机构建替换不能改变版本号，请使用正式升级".into())}
    let previous=installed(root,info.id,&current)?;
    if previous.info.sha256!=expected_sha256{return Err("原构建校验失败".into())}
    if info.sha256==expected_sha256{return Ok(current)}
    // Preserve the verified old package and its exact registry record before
    // staging or changing the active pointer. A failed backup aborts activation.
    let backups=root.join("tool-build-backups");managed_directory(&backups,true)?;
    let backups=backups.join(info.id.key());managed_directory(&backups,true)?;
    let backup=backups.join(format!("{}-{}-{expected}.json",expected_sha256,info.sha256));
    let record=serde_json::to_vec_pretty(&serde_json::json!({"format":1,"before":current,"nextSha256":info.sha256})).map_err(|e|e.to_string())?;
    match fs::OpenOptions::new().write(true).create_new(true).open(&backup){
        Ok(mut file)=>file.write_all(&record).and_then(|_|file.sync_all()).map_err(|e|e.to_string())?,
        Err(e) if e.kind()==std::io::ErrorKind::AlreadyExists=>{let meta=fs::symlink_metadata(&backup).map_err(|e|e.to_string())?;if !meta.is_file()||meta.file_attributes()&0x400!=0||meta.len()!=record.len() as u64||fs::read(&backup).map_err(|e|e.to_string())?!=record{return Err("已有构建备份不匹配，请保留现场检查".into())}},
        Err(e)=>return Err(e.to_string()),
    }
    stage(root,bytes,info)?;
    crate::storage::update_tool_dir(root,info.id,expected,Change::Install(&info.version,&info.sha256))
}

fn local_build_access(label:&str,enabled:bool)->Result<(),String>{
    if label!="manager"||!enabled{return Err("本机构建替换仅供显式开发交付会话使用".into())}Ok(())
}

#[tauri::command]
pub async fn tools_replace_local_build(window:tauri::WebviewWindow,bytes:Vec<u8>,expected_revision:u64,expected_sha256:String)->Result<ToolRecord,String>{
    local_build_access(window.label(),crate::runtime_paths::isolated().is_some()||std::env::args().any(|a|a=="--local-tool-builds"))?;
    let app=window.app_handle().clone();let root=crate::runtime_paths::data(&app)?;
    let result=tauri::async_runtime::spawn_blocking(move||replace_local_build(&root,&bytes,expected_revision,&expected_sha256)).await.map_err(|e|e.to_string())?;
    app.emit("config-changed","toolRegistry").map_err(|e|e.to_string())?;result
}

pub(crate) fn install_authorized(root: &Path, bytes: &[u8], expected: u64, authorization:Option<&[u8]>) -> Result<ToolRecord, String> {
    let verified = official_tools::verify_authorized(bytes,authorization)?;
    let info = &verified.info;
    let _guard = INSTALL.lock().map_err(|e| e.to_string())?;
    let current = crate::storage::tool_record_dir(root, info.id)?;
    if current.revision != expected { return Err("工具配置已改变，请重新读取".into()); }
    if current.removal_pending{return Err("请先重试完成卸载".into())}
    if let Some(version)=&current.installed_version {
        let old=semver::Version::parse(version).map_err(|_|"现有工具版本无效")?;
        let new=semver::Version::parse(&info.version).map_err(|_|"工具包版本无效")?;
        if new<old || (new==old && current.installed_sha256.as_ref().is_some_and(|h|h!=&info.sha256)){return Err("拒绝降级或同版本替换工具，请核对版本".into())}
    }
    if current.enabled && current.installed_version.as_deref() != Some(&info.version) {
        return Err("请先停用工具再更新".into());
    }
    stage_authorized(root,bytes,info,authorization)?;
    crate::storage::update_tool_dir(root, info.id, expected, Change::Install(&info.version,&info.sha256))
}

fn stage(root:&Path,bytes:&[u8],info:&crate::official_tools::PackageInfo)->Result<(),String>{
    stage_authorized(root,bytes,info,None)
}
fn stage_authorized(root:&Path,bytes:&[u8],info:&crate::official_tools::PackageInfo,authorization:Option<&[u8]>)->Result<(),String>{
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let version = version_dir(root, info.id, &info.sha256, true)?;
    match fs::symlink_metadata(&version) {
        Ok(_) => { read_version(&version)?; }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let stage = version.with_file_name(format!("stage-{}-{}-{}", std::process::id(),
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos(),
                NEXT.fetch_add(1, Ordering::Relaxed)));
            fs::create_dir(&stage).map_err(|e| e.to_string())?;
            if let Some(bytes)=authorization {
                let mut auth=fs::OpenOptions::new().write(true).create_new(true).open(stage.join("authorization.json")).map_err(|e|e.to_string())?;
                auth.write_all(bytes).and_then(|_|auth.sync_all()).map_err(|e|e.to_string())?;
            }
            let mut file = fs::OpenOptions::new().write(true).create_new(true)
                .open(stage.join("official.qgtool")).map_err(|e| e.to_string())?;
            file.write_all(bytes).and_then(|_| file.sync_all()).map_err(|e| e.to_string())?;
            drop(file);
            fs::rename(stage, &version).map_err(|e| e.to_string())?;
            read_version(&version)?;
        }
        Err(error) => return Err(error.to_string()),
    }
    Ok(())
}

pub fn adopt_legacy_copy(root:&Path,first:&Path,second:&Path)->Result<(),String>{
    fn load(path:&Path)->Result<(Vec<u8>,crate::official_tools::PackageInfo),String>{
        let mut bytes=Vec::new();
        fs::File::open(path).map_err(|e|e.to_string())?.take(MAX_PACKAGE as u64+1).read_to_end(&mut bytes).map_err(|e|e.to_string())?;
        let info=official_tools::verify(&bytes)?.info;
        Ok((bytes,info))
    }
    let (a,one)=load(first)?;let (b,two)=load(second)?;
    if one.id==two.id{return Err("需要各一份已批准的便签与画笔工具包".into())}
    let _store=quickgen_desktop::resources::lock_existing_store(&root.join("resource-store"))?;
    let _guard=INSTALL.lock().map_err(|e|e.to_string())?;
    for (bytes,info) in [(&a,&one),(&b,&two)]{stage(root,bytes,info)?;}
    crate::storage::adopt_legacy_tools(root,&[one,two])
}

#[tauri::command]
pub async fn tools_install_package(window: tauri::WebviewWindow, bytes: Vec<u8>, expected_revision: u64) -> Result<ToolRecord, String> {
    if !matches!(window.label(),"manager"|"library") { return Err("仅工具详情可以安装工具".into()); }
    let app = window.app_handle().clone();
    let root = crate::runtime_paths::data(&app)?;
    let record = tauri::async_runtime::spawn_blocking(move || install(&root, &bytes, expected_revision))
        .await.map_err(|e| e.to_string())??;
    app.emit("config-changed", "toolRegistry").map_err(|e| e.to_string())?;
    Ok(record)
}

#[tauri::command]
pub async fn tools_uninstall(window:tauri::WebviewWindow,id:ToolId,expected_revision:u64)->Result<ToolRecord,String>{
    if !matches!(window.label(),"manager"|"library"){return Err("仅工具详情可以卸载工具".into())}
    let app=window.app_handle().clone();
    let root=crate::runtime_paths::data(&app)?;
    let result=tauri::async_runtime::spawn_blocking(move||uninstall(&root,id,expected_revision)).await.map_err(|e|e.to_string())?;
    let notification=app.emit("config-changed","toolRegistry").map_err(|e|e.to_string());
    let record=result?;notification?;Ok(record)
}

fn uninstall(root:&Path,id:ToolId,expected:u64)->Result<ToolRecord,String>{
    if matches!(id,ToolId::Arke|ToolId::Bookmarks){return Err("外部工具请使用移除入口；程序与数据保留".into())}
    let _operation=INSTALL.lock().map_err(|e|e.to_string())?;
    let record=crate::storage::update_tool_dir(root,id,expected,Change::BeginRemoval)?;
    let hash=match record.installed_sha256{
        Some(hash)=>hash,
        None=>official_tools::approved_digest(id,record.installed_version.as_deref().ok_or("工具未安装")?)?
    };
    let mut dir=root.to_owned();
    for segment in ["tool-packages",id.key()]{
        dir.push(segment);
        match fs::symlink_metadata(&dir){
            Ok(_)=>managed_directory(&dir,false)?,
            Err(e) if e.kind()==std::io::ErrorKind::NotFound=>return crate::storage::update_tool_dir(root,id,record.revision,Change::FinishRemoval),
            Err(e)=>return Err(e.to_string())
        }
    }
    let dir=dir.join(hash);
    match fs::symlink_metadata(&dir){
        Ok(_)=>{
            managed_directory(&dir,false)?;
            let authorization=dir.join("authorization.json");
            match fs::symlink_metadata(&authorization){
                Ok(meta) if meta.is_file() && meta.file_attributes() & 0x400 == 0=>fs::remove_file(authorization).map_err(|e|e.to_string())?,
                Ok(_)=>return Err("工具授权文件类型无效".into()),
                Err(e) if e.kind()==std::io::ErrorKind::NotFound=>(),
                Err(e)=>return Err(e.to_string())
            }
            let file=dir.join("official.qgtool");
            match fs::symlink_metadata(&file){
                Ok(meta) if meta.is_file() && meta.file_attributes() & 0x400 == 0=>fs::remove_file(file).map_err(|e|e.to_string())?,
                Ok(_)=>return Err("工具包路径类型无效".into()),
                Err(e) if e.kind()==std::io::ErrorKind::NotFound=>(),
                Err(e)=>return Err(e.to_string())
            }
            fs::remove_dir(dir).map_err(|e|e.to_string())?;
        }
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>(),
        Err(e)=>return Err(e.to_string())
    }
    crate::storage::update_tool_dir(root,id,record.revision,Change::FinishRemoval)
}

#[tauri::command]
pub async fn tools_set_enabled(window: tauri::WebviewWindow, id: ToolId, enabled: bool,
    expected_revision: u64, clear_revision: Option<u64>) -> Result<ToolRecord,String> {
    if !matches!(window.label(),"manager"|"library") {return Err("仅工具详情可以启停工具".into())}
    let app=window.app_handle().clone();
    let root=crate::runtime_paths::data(&app)?;
    let work_app=app.clone();
    let result=tauri::async_runtime::spawn_blocking(move || {
        let _operation=INSTALL.lock().map_err(|e|e.to_string())?;
        let current=crate::storage::tool_record_dir(&root,id)?;
        if current.revision!=expected_revision{return Err("工具配置已改变，请重新读取".into())}
        if id==ToolId::Arke{return crate::external_tools::set_enabled(&root,expected_revision,enabled)}
        if id==ToolId::Bookmarks{if enabled{crate::bookmarks::for_record(&root,&current)?;}return crate::storage::update_tool_dir(&root,id,expected_revision,Change::Enabled(enabled))}
        if !enabled{return match id {
            ToolId::Arke|ToolId::Bookmarks=>unreachable!(),
            ToolId::Ink=>crate::ink_windows::disable_plugin(&work_app,&root,expected_revision,clear_revision),
            ToolId::Notes=>crate::note_windows::disable_plugin(&work_app,&root,expected_revision)
        }}
        let package=installed(&root,id,&current)?;
        let record=crate::storage::update_tool_dir(&root,id,expected_revision,Change::Enabled(true))?;
        work_app.state::<crate::tool_windows::Runtime>().activate(package)?;
        Ok(record)
    }).await.map_err(|e|e.to_string())?;
    app.emit("config-changed","toolRegistry").map_err(|e|e.to_string())?;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_build_replacement_keeps_release_rules_backup_cas_and_rollback(){
        let nonce=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root=std::env::temp_dir().join(format!("tempkit-local-build-{}-{nonce}",std::process::id()));
        let source=Path::new(env!("CARGO_MANIFEST_DIR")).join("..");let packages=root.join("packages");
        assert!(std::process::Command::new("node").arg(source.join("scripts/build-official-tools.mjs")).arg(&packages).status().unwrap().success());
        let filename=fs::read_dir(packages).unwrap().map(|e|e.unwrap().path()).find(|p|p.file_name().unwrap().to_str().unwrap().starts_with("ink-")).unwrap();
        let bytes=fs::read(filename).unwrap();let new=official_tools::verify(&bytes).unwrap().info;
        // Immutable deployed fixture: subsequent source edits must not rewrite the old build.
        let old_bytes=include_bytes!("../tests/fixtures/ink-local-build-1.0.7.qgtool").to_vec();
        let old=official_tools::verify(&old_bytes).unwrap().info;assert_ne!(old.sha256,new.sha256);assert_eq!(old.version,new.version);
        let data=root.join("data");fs::create_dir(&data).unwrap();let saved=install(&data,&old_bytes,0).unwrap();
        assert!(install(&data,&bytes,saved.revision).is_err());
        assert!(replace_local_build(&data,&bytes,saved.revision,"stale").is_err());
        assert!(replace_local_build(&data,&bytes,saved.revision+1,&old.sha256).is_err());
        let active=crate::storage::update_tool_dir(&data,ToolId::Ink,saved.revision,Change::Enabled(true)).unwrap();
        assert!(replace_local_build(&data,&bytes,active.revision,&old.sha256).is_err());
        let saved=crate::storage::update_tool_dir(&data,ToolId::Ink,active.revision,Change::Enabled(false)).unwrap();
        fs::write(data.join("tool-build-backups"),b"blocked").unwrap();
        assert!(replace_local_build(&data,&bytes,saved.revision,&old.sha256).is_err());assert_eq!(installed(&data,ToolId::Ink,&saved).unwrap().info.sha256,old.sha256);
        fs::remove_file(data.join("tool-build-backups")).unwrap();fs::create_dir(data.join("config.tmp")).unwrap();
        assert!(replace_local_build(&data,&bytes,saved.revision,&old.sha256).is_err());assert_eq!(crate::storage::tool_record_dir(&data,ToolId::Ink).unwrap(),saved);
        fs::remove_dir(data.join("config.tmp")).unwrap();let switched=replace_local_build(&data,&bytes,saved.revision,&old.sha256).unwrap();
        assert_eq!(switched.installed_version,saved.installed_version);assert_eq!(switched.order,saved.order);assert_eq!(switched.entry_visible,saved.entry_visible);assert!(!switched.enabled);
        assert!(replace_local_build(&data,&bytes,saved.revision,&old.sha256).is_err()); // Lost reply: reconcile, do not repeat.
        assert_eq!(replace_local_build(&data,&bytes,switched.revision,&new.sha256).unwrap(),switched);
        assert_eq!(fs::read(version_dir(&data,ToolId::Ink,&old.sha256,false).unwrap().join("official.qgtool")).unwrap(),old_bytes);
        assert!(data.join("tool-build-backups/ink").read_dir().unwrap().next().is_some());
        assert!(install(&data,&old_bytes,switched.revision).is_err());
        let restored=replace_local_build(&data,&old_bytes,switched.revision,&new.sha256).unwrap();assert_eq!(restored.installed_sha256,Some(old.sha256));
        assert!(local_build_access("main",true).is_err());assert!(local_build_access("manager",false).is_err());assert!(local_build_access("manager",true).is_ok());
    }

    #[test]
    fn package_activation_failure_retains_only_an_inactive_verified_version() {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("quickgen-install-{}-{nonce}", std::process::id()));
        let catalog = root.join("source");
        let generator = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/build-official-tools.mjs");
        assert!(std::process::Command::new("node").arg(generator).arg(&catalog).status().unwrap().success());
        let path = fs::read_dir(catalog).unwrap().map(|entry| entry.unwrap().path())
            .find(|p| p.file_name().unwrap().to_str().unwrap().starts_with("ink-")).unwrap();
        let bytes = fs::read(path).unwrap();
        let data = root.join("isolated");
        fs::create_dir(&data).unwrap();
        let fresh = crate::storage::tool_record_dir(&data, ToolId::Ink).unwrap();
        assert!(install(&data, b"invalid", 0).is_err());
        assert!(install(&data, &bytes, 1).is_err());
        assert!(!data.join("tool-packages").exists());
        fs::create_dir(data.join("config.tmp")).unwrap();
        assert!(install(&data, &bytes, 0).is_err());
        assert_eq!(crate::storage::tool_record_dir(&data, ToolId::Ink).unwrap(), fresh);
        assert!(installed(&data, ToolId::Ink, &fresh).is_err());
        fs::remove_dir(data.join("config.tmp")).unwrap();
        let saved = install(&data, &bytes, 0).unwrap();
        assert_eq!(saved.revision, 1);
        assert!(!saved.enabled);
        assert_eq!(install(&data, &bytes, 1).unwrap(), saved);
        assert!(install(&data, &bytes, 0).is_err());
        let bundle = installed(&data, ToolId::Ink, &saved).unwrap();
        let path = version_dir(&data, ToolId::Ink, &bundle.info.sha256, false).unwrap().join("official.qgtool");
        fs::write(path, b"corrupt").unwrap();
        assert!(installed(&data, ToolId::Ink, &saved).is_err());
        let dir=version_dir(&data,ToolId::Ink,&bundle.info.sha256,false).unwrap();
        let unrelated=dir.join("retained-test-file");
        fs::write(&unrelated,b"retained").unwrap();
        assert!(uninstall(&data,ToolId::Ink,saved.revision).is_err());
        let pending=crate::storage::tool_record_dir(&data,ToolId::Ink).unwrap();
        assert!(pending.removal_pending && !pending.enabled);
        assert_eq!(fs::read(&unrelated).unwrap(),b"retained");
        assert!(install(&data,&bytes,pending.revision).is_err());
        fs::remove_file(unrelated).unwrap();
        let removed=uninstall(&data,ToolId::Ink,pending.revision).unwrap();
        assert!(removed.installed_version.is_none()&&!removed.removal_pending);
        assert!(!dir.exists());
        let restored=install(&data,&bytes,removed.revision).unwrap();
        assert!(!restored.enabled);
        assert!(installed(&data,ToolId::Ink,&restored).is_ok());
    }
}
