use crate::tool_registry::{ToolId, HOST_API_VERSION};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

const CATALOG: &str = include_str!("../official-tools.json");
pub(crate) const MAX_PACKAGE: usize = 2 * 1024 * 1024;
const MAX_FILES: usize = 64;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Approved {
    pub id: ToolId,
    pub version: String,
    pub host_api: u32,
    entry: String,
    pub contributions: Contributions,
    pub sha256: String,
    files: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Archive<'a> {
    id: ToolId,
    version: &'a str,
    host_api: u32,
    entry: &'a str,
    contributions: Contributions,
    #[serde(borrow)]
    files: Vec<Member<'a>>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Contributions {
    panel: PanelEntry,
    actions: Vec<String>,
    pub services: Vec<String>,
    shortcut: DefaultShortcut,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PanelEntry {
    label: String,
    icon: String,
    action: String,
    context_action: String,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct DefaultShortcut {
    action: String,
    modifiers: u32,
    key: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Member<'a> {
    name: &'a str,
    data: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PackageInfo {
    pub id: ToolId,
    pub version: String,
    pub host_api: u32,
    pub entry: String,
    pub sha256: String,
    pub file_count: usize,
    pub contributions: Contributions,
    pub installed_bytes: usize,
}

pub struct VerifiedPackage {
    pub info: PackageInfo,
    pub files: BTreeMap<String, Vec<u8>>,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(crate) fn approved_digest(id: ToolId, version: &str) -> Result<String, String> {
    let catalog: Vec<Approved> = serde_json::from_str(CATALOG).map_err(|_| "官方工具目录无效")?;
    catalog.into_iter().find(|entry| entry.id == id && entry.version == version)
        .map(|entry| entry.sha256).ok_or_else(|| "当前宿主未批准此工具版本".into())
}

pub(crate) fn catalog_entries() -> Result<serde_json::Value, String> {
    let catalog: Vec<Approved> = serde_json::from_str(CATALOG).map_err(|_| "官方工具目录无效")?;
    let mut entries = serde_json::Map::new();
    for item in catalog {
        entries.insert(item.id.key().into(), serde_json::json!({
            "version":item.version, "panel":item.contributions.panel,
            "shortcut":item.contributions.shortcut
        }));
    }
    entries.insert("arke".into(),serde_json::json!({"version":crate::external_tools::VERSION,"kind":"external","panel":{"label":"Arke 文件管理","icon":"folder-open"}}));
    entries.insert("bookmarks".into(),serde_json::json!({"version":"0.1.0","kind":"companion","panel":{"label":"桌面收藏","icon":"bookmark"}}));
    let descriptions: BTreeMap<String,String> = serde_json::from_str(include_str!("../tool-descriptions.json"))
        .map_err(|_| "本地工具用途目录无效")?;
    for (id, entry) in &mut entries {
        entry["description"] = serde_json::json!(descriptions.get(id).ok_or("缺少本地工具用途")?);
    }
    Ok(entries.into())
}

fn safe_name(name: &str) -> bool {
    let Some((stem, extension)) = name.split_once('.') else { return false };
    let reserved = matches!(stem, "con" | "prn" | "aux" | "nul")
        || ((stem.starts_with("com") || stem.starts_with("lpt"))
            && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
    !reserved && !stem.is_empty() && !extension.is_empty() && name.len() <= 100
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'.')
        && !name.ends_with('.') && !name.contains("..")
}

pub fn verify(bytes: &[u8]) -> Result<VerifiedPackage, String> {
    verify_authorized(bytes, None)
}

pub(crate) fn verify_authorized(bytes: &[u8], authorization: Option<&[u8]>) -> Result<VerifiedPackage, String> {
    if bytes.len() > MAX_PACKAGE {
        return Err("工具包超出大小限制".into());
    }
    let hash = digest(bytes);
    let mut catalog: Vec<Approved> = serde_json::from_str(CATALOG).map_err(|_| "官方工具目录无效")?;
    if let Some(signed) = authorization {
        catalog.extend(crate::online_tools::verify_catalog(signed)?.packages.into_iter().filter(|p|p.compatible()).map(|p|p.approved));
    }
    let approved = catalog.into_iter().find(|item| item.sha256 == hash)
        .ok_or("此工具包未获当前宿主批准")?;
    let archive: Archive = serde_json::from_slice(bytes).map_err(|_| "工具包格式无效")?;
    if archive.id != approved.id || archive.version != approved.version
        || archive.host_api != HOST_API_VERSION || archive.host_api != approved.host_api
        || archive.entry != approved.entry || !approved.files.contains_key(archive.entry)
        || archive.contributions != approved.contributions
        || archive.files.len() != approved.files.len() || archive.files.len() > MAX_FILES
    {
        return Err("工具包声明与宿主目录不符".into());
    }
    let mut files = BTreeMap::new();
    let mut installed_bytes = 0;
    for member in archive.files {
        if !safe_name(member.name) || files.contains_key(member.name) {
            return Err("工具包文件名无效或重复".into());
        }
        let expected = approved.files.get(member.name).ok_or("工具包含未登记文件")?;
        let content = STANDARD.decode(member.data).map_err(|_| "工具包文件编码错误")?;
        if digest(&content) != *expected {
            return Err("工具文件校验失败".into());
        }
        installed_bytes += content.len();
        files.insert(member.name.to_owned(), content);
    }
    let info = PackageInfo {
        id: approved.id, version: approved.version, host_api: approved.host_api, entry: approved.entry,
        sha256: hash, file_count: files.len(), installed_bytes, contributions: approved.contributions,
    };
    Ok(VerifiedPackage { info, files })
}

pub(crate) fn compatible_approval(item: &Approved) -> bool {
    let Ok(catalog) = serde_json::from_str::<Vec<Approved>>(CATALOG) else { return false };
    item.host_api == HOST_API_VERSION && catalog.iter().any(|base|base.id == item.id && base.entry == item.entry && base.contributions == item.contributions)
}

#[tauri::command]
pub fn tools_inspect_package(window: tauri::WebviewWindow, bytes: Vec<u8>) -> Result<PackageInfo, String> {
    if !matches!(window.label(),"manager"|"library") {
        return Err("仅设置可以检查本地工具包".into());
    }
    Ok(verify(&bytes)?.info)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path, process::Command};

    #[test]
    fn official_tool_artifacts_match_host_catalog_and_reject_modified_bytes() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let output = std::env::temp_dir().join(format!("quickgen-tool-packages-{}-{nonce}", std::process::id()));
        let status = Command::new("node").arg(root.join("scripts/build-official-tools.mjs"))
            .arg(&output).status().unwrap();
        assert!(status.success());
        let generated: serde_json::Value = serde_json::from_slice(&fs::read(output.join("official-tools.json")).unwrap()).unwrap();
        let approved:serde_json::Value=serde_json::from_str(CATALOG).unwrap();
        for entry in generated.as_array().unwrap(){assert!(approved.as_array().unwrap().contains(entry),"generated current package must match its approved version exactly");}
        assert_eq!(generated.as_array().unwrap().len(),2);
        let mut checked = 0;
        for entry in fs::read_dir(output).unwrap() {
            let path = entry.unwrap().path();
            if path.extension().is_some_and(|ext| ext == "qgtool") {
                let mut bytes = fs::read(path).unwrap();
                let package = verify(&bytes).unwrap();
                assert!(package.files.contains_key(&package.info.entry));
                assert_eq!(package.files.values().map(Vec::len).sum::<usize>(), package.info.installed_bytes);
                bytes.push(b' ');
                assert!(verify(&bytes).is_err());
                checked += 1;
            }
        }
        assert_eq!(checked, 2);
    }

    #[test]
    fn official_tool_catalog_has_only_safe_flat_file_names() {
        let catalog: Vec<Approved> = serde_json::from_str(CATALOG).unwrap();
        assert_eq!(catalog.len(), 10);
        assert_eq!(catalog.iter().filter(|p| p.files.contains_key("panel-actions.json")).count(), 4);
        for package in catalog {
            assert!(package.files.contains_key(&package.entry));
            assert!(package.files.keys().all(|name| safe_name(name)));
        }
        for name in ["../ink.js", "/ink.js", "ink.js:stream", "Ink.js", "con.txt", "lpt1.js", "a."] {
            assert!(!safe_name(name), "{name}");
        }
        assert!(verify(br#"{"id":"ink","version":"1.0.0"}"#).is_err());
    }
}
impl Contributions { pub(crate) fn panel_context_action(&self) -> &str { &self.panel.context_action } }
