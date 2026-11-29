use sha2::{Digest,Sha256};
use std::{env,fs,path::PathBuf,collections::BTreeMap};

fn main() {
    let assets: BTreeMap<String,Vec<String>>=serde_json::from_str(include_str!("frontend-assets.json")).unwrap();
    let out=PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let mut files=BTreeMap::new();
    let mut digest=Sha256::new();
    for (group,names) in assets {
        if group=="diagnostics" && env::var_os("CARGO_FEATURE_DESKTOP_DIAGNOSTICS").is_none(){continue}
        for name in names {
            let source=PathBuf::from("../ui").join(&name);
            println!("cargo:rerun-if-changed={}",source.display());
            let bytes=fs::read(&source).unwrap_or_else(|err|panic!("{}: {err}",source.display()));
            digest.update(name.as_bytes());
            digest.update(Sha256::digest(&bytes));
            assert!(files.insert(name,bytes).is_none(),"duplicate frontend asset");
        }
    }
    let dist=out.join(format!("frontend-{:x}",digest.finalize()));
    for (name,bytes) in &files {
        let path=dist.join(name);
        if fs::read(&path).ok().as_ref()==Some(bytes){continue}
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path,bytes).unwrap();
    }
    let inventory:Vec<_>=files.iter().map(|(name,bytes)|serde_json::json!({
        "path":name,"bytes":bytes.len(),"sha256":format!("{:x}",Sha256::digest(bytes))
    })).collect();
    fs::write(out.join("frontend-inventory.json"),serde_json::to_vec_pretty(&inventory).unwrap()).unwrap();
    let mut config:serde_json::Value=serde_json::from_str(&env::var("TAURI_CONFIG").unwrap_or_else(|_|"{}".into())).unwrap();
    let manifest_dir=PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap()).canonicalize().unwrap();
    let dist=dist.canonicalize().unwrap();
    // A Windows drive-letter string can deserialize as an external URL.
    let asset_directory=dist.strip_prefix(&manifest_dir).unwrap_or(&dist);
    config["build"]["frontendDist"]=serde_json::json!(asset_directory);
    env::set_var("TAURI_CONFIG",config.to_string());
    tauri_build::try_build(tauri_build::Attributes::new().codegen(tauri_build::CodegenContext::new())).unwrap();
}
