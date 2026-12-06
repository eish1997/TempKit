use crate::{online_tools, tool_install, tool_registry::{Change,ToolId,ToolRecord}};
use serde::{Deserialize,Serialize};
use sha2::{Digest,Sha256};
use std::{collections::{BTreeMap,HashSet}, fs, io::{self,Read,Write}, os::windows::fs::MetadataExt, path::{Path,PathBuf}};

pub const LIMIT:usize=256*1024*1024;
const EXPANDED:u64=1024*1024*1024;

#[derive(Serialize,Deserialize,PartialEq)]
#[serde(rename_all="camelCase",deny_unknown_fields)]
pub struct NativePackage{
    pub id:ToolId,pub version:String,pub min_host_version:String,pub bytes:usize,
    pub sha256:String,pub manifest_sha256:String,pub url:String,pub description:String,
}

impl NativePackage{
    pub fn entry(&self)->Result<&'static str,String>{
        match self.id{
            ToolId::Bookmarks=>Ok("plugins/TempKitBookmarks/TempKitBookmarks.exe"),
            _=>Err("此宿主未批准该原生工具入口".into())
        }
    }
    pub fn compatible(&self)->bool{
        self.entry().is_ok() && semver::Version::parse(&self.min_host_version)
            .is_ok_and(|v|v<=semver::Version::parse(env!("CARGO_PKG_VERSION")).unwrap())
    }
}

fn hex(bytes:&[u8])->String{format!("{:x}",Sha256::digest(bytes))}
fn err(e:impl std::fmt::Display)->String{e.to_string()}
fn safe_name(name:&str)->bool{
    name.len()<=220 && name.split('/').all(|s|{
        let stem=s.split('.').next().unwrap_or("").to_ascii_uppercase();
        !s.is_empty() && s!="." && s!=".." && !s.ends_with(['.',' '])
            && s.bytes().all(|b|b.is_ascii_alphanumeric() || b" ._+-()".contains(&b))
            && !matches!(stem.as_str(),"CON"|"PRN"|"AUX"|"NUL")
            && !(stem.len()==4 && (stem.starts_with("COM")||stem.starts_with("LPT")) && stem.as_bytes()[3].is_ascii_digit())
    })
}

fn manifest(files:BTreeMap<String,String>)->String{
    files.into_iter().map(|(name,digest)|format!("{digest}  {name}\n")).collect()
}

fn inspect(dir:&Path,base:&Path,files:&mut BTreeMap<String,String>)->Result<(),String>{
    tool_install::managed_directory(dir,false)?;
    for f in fs::read_dir(dir).map_err(err)?{
        let path=f.map_err(err)?.path();
        let meta=fs::symlink_metadata(&path).map_err(err)?;
        if meta.file_attributes() & 0x400!=0{return Err("工具目录含重解析点".into())}
        if meta.is_dir(){inspect(&path,base,files)?;continue}
        if !meta.is_file(){return Err("无效工具文件".into())}
        let name=path.strip_prefix(base).map_err(err)?.to_str().ok_or("文件名无效")?.replace('\\',"/");
        let mut digest=Sha256::new();
        io::copy(&mut fs::File::open(path).map_err(err)?,&mut digest).map_err(err)?;
        files.insert(name,format!("{:x}",digest.finalize()));
    }
    Ok(())
}

fn checked(dir:&Path,p:&NativePackage)->Result<PathBuf,String>{
    tool_install::managed_directory(dir,false)?;
    let payload=dir.join("payload");
    let mut files=BTreeMap::new();
    inspect(&payload,&payload,&mut files)?;
    if !files.contains_key(p.entry()?) || hex(manifest(files).as_bytes())!=p.manifest_sha256{
        return Err("原生工具文件校验失败，请重新安装".into())
    }
    Ok(payload.join(p.entry()?))
}

pub fn executable(root:&Path,id:ToolId,record:&ToolRecord)->Result<Option<PathBuf>,String>{
    let Some(hash)=record.installed_sha256.as_deref() else{return Ok(None)};
    // A manually registered companion uses its EXE hash and has no managed package.
    let parent=root.join("tool-packages");
    if !parent.join(id.key()).join(hash).try_exists().map_err(err)?{return Ok(None)}
    let dir=tool_install::version_dir(root,id,hash,false)?;
    tool_install::managed_directory(&dir,false)?;
    let auth=online_tools::read_bounded(&dir.join("authorization.json"),online_tools::MAX_CATALOG)?;
    let catalog=online_tools::verify_catalog(&auth)?;
    let p=catalog.native_packages.iter().find(|p|p.id==id && p.sha256==hash && Some(&p.version)==record.installed_version.as_ref() && p.compatible()).ok_or("原生工具授权不匹配")?;
    checked(&dir,p).map(Some)
}

fn extract(bytes:&[u8],target:&Path)->Result<(),String>{
    let mut zip=zip::ZipArchive::new(io::Cursor::new(bytes)).map_err(err)?;
    if zip.len()>5000{return Err("工具包文件数量超限".into())}
    let mut seen=HashSet::new();
    let mut total=0u64;
    for i in 0..zip.len(){
        let file=zip.by_index(i).map_err(err)?;
        let member=file.name().map_err(err)?;
        let name=member.trim_end_matches('/');
        if !safe_name(name)||file.is_symlink()||!seen.insert(name.to_ascii_lowercase()){return Err("工具包路径或类型无效".into())}
        let path=target.join(name);
        if file.is_dir(){fs::create_dir_all(path).map_err(err)?;continue}
        let size=file.size();
        total=total.checked_add(size).filter(|n|*n<=EXPANDED).ok_or("解压大小超限")?;
        fs::create_dir_all(path.parent().unwrap()).map_err(err)?;
        let mut dest=fs::File::create_new(path).map_err(err)?;
        if io::copy(&mut file.take(size+1),&mut dest).map_err(err)?!=size{return Err("解压长度无效".into())}
        dest.flush().map_err(err)?;
    }
    Ok(())
}

pub fn install(root:&Path,p:&NativePackage,bytes:&[u8],auth:&[u8],expected:u64)->Result<ToolRecord,String>{
    let _lock=tool_install::INSTALL.lock().map_err(err)?;
    if !online_tools::verify_catalog(auth)?.native_packages.contains(p){return Err("签名目录未批准此原生工具".into())}
    if !p.compatible() || bytes.len()!=p.bytes || hex(bytes)!=p.sha256{return Err("原生工具下载校验失败".into())}
    let current=crate::storage::tool_record_dir(root,p.id)?;
    if current.revision!=expected||current.enabled||current.removal_pending{return Err("请停用工具并刷新后重试".into())}
    if let Some(old)=current.installed_version.as_deref(){
        let old=semver::Version::parse(old).map_err(err)?;
        let next=semver::Version::parse(&p.version).map_err(err)?;
        if next<old || next==old && current.installed_sha256.as_deref()!=Some(&p.sha256){return Err("不能降级或替换同版本工具".into())}
    }
    if crate::bookmarks::running(root)?{return Err("请先正常关闭正在运行的收藏条再更新".into())}
    let dir=tool_install::version_dir(root,p.id,&p.sha256,true)?;
    if !dir.try_exists().map_err(err)?{
        let stage=tempfile::Builder::new().prefix(".install-").tempdir_in(dir.parent().unwrap()).map_err(err)?;
        let payload=stage.path().join("payload");
        fs::create_dir(&payload).map_err(err)?;
        extract(bytes,&payload)?;
        checked(stage.path(),p)?;
        fs::write(stage.path().join("authorization.json"),auth).map_err(err)?;
        fs::rename(stage.path(),&dir).map_err(err)?;
    }else{
        checked(&dir,p)?;
        let prior=online_tools::read_bounded(&dir.join("authorization.json"),online_tools::MAX_CATALOG)?;
        let verified=online_tools::verify_catalog(&prior)?;
        if !verified.native_packages.iter().any(|a|a.id==p.id&&a.version==p.version&&a.sha256==p.sha256&&a.manifest_sha256==p.manifest_sha256){return Err("已缓存版本授权不符".into())}
    }
    crate::storage::update_tool_dir(root,p.id,expected,Change::Install(&p.version,&p.sha256))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zip_members_are_safe_windows_names() {
        for name in ["../escape.exe","c:/outside","/root","x\\other","x/file:stream","x/PRN.txt","x/end.","..","x//y"] {
            assert!(!safe_name(name),"{name}");
        }
        assert!(safe_name("plugins/TempKitBookmarks/_internal/a-1.0.dll"));
    }
    #[test]
    #[ignore="requires the isolated signed catalog and its released ZIP"]
    fn native_update_preserves_data_and_previous_registration() {
        let read=|name:&str|fs::read(std::env::var_os(name).unwrap()).unwrap();
        let auth=read("TEMPKIT_TRIAL_SIGNED_TOOL_CATALOG");
        let bytes=read("TEMPKIT_TRIAL_NATIVE_ZIP");
        let catalog=online_tools::verify_catalog(&auth).unwrap();
        let p=&catalog.native_packages[0];
        let tmp=tempfile::tempdir().unwrap();
        let root=tmp.path();
        let data=root.join("bookmarks");
        fs::create_dir(&data).unwrap();
        fs::write(data.join("bookmarks.sqlite"),b"preserve-existing-data").unwrap();
        let prior=crate::storage::update_tool_dir(root,p.id,0,Change::Install("0.0.9",&"a".repeat(64))).unwrap();
        fs::create_dir(root.join("config.tmp")).unwrap();
        assert!(install(root,p,&bytes,&auth,prior.revision).is_err());
        assert_eq!(crate::storage::tool_record_dir(root,p.id).unwrap(),prior);
        fs::remove_dir(root.join("config.tmp")).unwrap();
        let updated=install(root,p,&bytes,&auth,prior.revision).unwrap();
        assert_eq!(updated.installed_sha256.as_ref(),Some(&p.sha256));
        assert_eq!(fs::read(data.join("bookmarks.sqlite")).unwrap(),b"preserve-existing-data");
        let exe=executable(root,p.id,&updated).unwrap().unwrap();
        assert!(install(root,p,&bytes,&auth,prior.revision).is_err());
        assert!(install(root,p,&bytes[..bytes.len()-1],&auth,updated.revision).is_err());
        fs::write(exe.parent().unwrap().join("extra.dll"),b"unregistered").unwrap();
        assert!(executable(root,p.id,&updated).is_err());
    }
}
