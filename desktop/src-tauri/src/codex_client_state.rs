//! Adapter-local operation receipts. This database contains no board or gateway data.
use crate::credential_vault::CredentialVault;
use rusqlite::{params,OptionalExtension};
use sha2::{Digest,Sha256};
use std::{fs,os::windows::fs::OpenOptionsExt,path::Path};

pub struct ClientState {
    db:rusqlite::Connection,
    pub subject:String,
    _lock:fs::File,
    _directory:fs::File,
}
impl ClientState {
    pub fn open(path:&Path)->Result<Self,String>{
        if !path.is_absolute(){return Err("需要客户端专用绝对目录".into())}
        fs::create_dir_all(path).map_err(|_|"无法创建客户端目录")?;
        let directory=crate::resources::guard_export_directory(path)?;
        let lock=fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).share_mode(0)
            .open(path.join("tempkit-client.lock")).map_err(|_|"此客户端目录已被占用或不可写")?;
        let vault=CredentialVault::open(&path.join("identity"))?;
        let key="tempkit-codex-client-v1";
        if !vault.contains(key)? {
            let identity=unsafe{windows::Win32::System::Com::CoCreateGuid()}.map_err(|_|"无法创建配对身份")?;
            vault.save_new(key,format!("{identity:?}").as_bytes())?;
        }
        let subject=format!("{:x}",Sha256::digest(vault.load(key)?.bytes()));
        let db=rusqlite::Connection::open(path.join("tempkit-client-operations.sqlite")).map_err(|_|"无法打开操作记录")?;
        db.execute_batch("PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,digest TEXT NOT NULL)").map_err(|_|"无法初始化操作记录")?;
        Ok(Self{db,subject,_lock:lock,_directory:directory})
    }

    /// Commit before opening a pipe for the first submission.
    pub fn record(&mut self,id:&str,body:&serde_json::Value)->Result<bool,String>{
        if id.trim().is_empty()||id.len()>128||id.chars().any(char::is_control){return Err("操作号无效".into())}
        let digest=format!("{:x}",Sha256::digest(serde_json::to_vec(body).map_err(|_|"无效操作")?));
        let tx=self.db.transaction().map_err(|_|"操作记录不可写")?;
        let prior:Option<String>=tx.query_row("SELECT digest FROM operations WHERE id=?1",[id],|r|r.get(0)).optional().map_err(|_|"操作记录不可读")?;
        if let Some(saved)=prior {
            if saved!=digest{return Err("submission_conflict".into())}
            return Ok(false)
        }
        tx.execute("INSERT INTO operations VALUES(?1,?2)",params![id,digest]).map_err(|_|"操作记录不可写")?;
        tx.commit().map_err(|_|"操作记录保存失败")?;
        Ok(true)
    }
}
