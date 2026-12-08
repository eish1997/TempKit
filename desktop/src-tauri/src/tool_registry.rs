use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const HOST_API_VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
pub enum ToolId {
    Ink,
    Notes,
    Arke,
    Bookmarks,
}

impl ToolId {
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Ink => "ink",
            Self::Notes => "notes",
            Self::Arke => "arke",
            Self::Bookmarks => "bookmarks",
        }
    }

    fn default_order(self) -> u32 {
        match self {
            Self::Ink => 1,
            Self::Notes => 0,
            Self::Arke => 2,
            Self::Bookmarks => 3,
        }
    }
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolRecord {
    pub installed_version: Option<String>,
    pub installed_sha256: Option<String>,
    pub enabled: bool,
    pub entry_visible: bool,
    pub order: u32,
    pub revision: u64,
    pub removal_pending: bool,
}

fn invalid() -> String {
    "工具登记无效，请从恢复副本核对配置".into()
}

pub fn record(config: &Value, id: ToolId) -> Result<ToolRecord, String> {
    let mut fields = json!({
        "installedVersion": null, "installedSha256":null, "enabled": false, "entryVisible": true,
        "order": id.default_order(), "revision": 0, "removalPending":false
    });
    if let Some(registry) = config.get("toolRegistry") {
        if registry.get("version").and_then(Value::as_u64) != Some(1) {
            return Err("不支持此工具登记版本".into());
        }
        let tools = registry["tools"].as_object().ok_or_else(invalid)?;
        if let Some(stored) = tools.get(id.key()) {
            for (name, value) in stored.as_object().ok_or_else(invalid)? {
                if let Some(field) = fields.get_mut(name) {
                    *field = value.clone();
                }
            }
        }
    }
    let item: ToolRecord = serde_json::from_value(fields).map_err(|_| invalid())?;
    if let Some(hash)=&item.installed_sha256{
        if item.installed_version.is_none()||hash.len()!=64||!hash.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)){return Err(invalid())}
    }
    if (item.removal_pending && (item.enabled || item.installed_version.is_none())) || (item.enabled && item.installed_version.is_none())
        || item.installed_version.as_deref().is_some_and(str::is_empty)
    {
        return Err(invalid());
    }
    Ok(item)
}

pub(crate) enum Change<'a> {
    Install(&'a str,&'a str),
    Visibility(bool),
    Enabled(bool),
    Order(u32),
    BeginRemoval,
    FinishRemoval,
}

pub(crate) fn change_record(
    config: &mut Value,
    id: ToolId,
    expected_revision: u64,
    change: Change<'_>,
) -> Result<ToolRecord, String> {
    let mut item = record(config, id)?;
    if item.revision != expected_revision {
        return Err("工具配置已改变，请重新读取".into());
    }
    let (field, value) = match change {
        Change::BeginRemoval if item.removal_pending=>return Ok(item),
        Change::FinishRemoval if item.removal_pending=>{
            item.removal_pending=false;
            item.installed_version=None;
            item.installed_sha256=None;
            config["toolRegistry"]["tools"][id.key()]["installedSha256"]=Value::Null;
            config["toolRegistry"]["tools"][id.key()]["removalPending"]=json!(false);
            ("installedVersion",Value::Null)
        }
        _ if item.removal_pending=>return Err("卸载尚未完成，请重试卸载".into()),
        Change::FinishRemoval=>return Err("没有待完成的卸载".into()),
        Change::BeginRemoval=>{
            if item.installed_version.is_none()||item.enabled{return Err("请先停用已安装的工具".into())}
            item.removal_pending=true;
            ("removalPending",json!(true))
        }
        Change::Install(version,hash) => {
            if item.installed_version.as_deref() == Some(version) && item.installed_sha256.as_deref()==Some(hash) { return Ok(item); }
            if item.enabled { return Err("请先停用工具再更新".into()); }
            item.installed_sha256=Some(hash.into());
            item.installed_version = Some(version.into());
            ("installedVersion", json!(version))
        }
        Change::Order(order) => {
            if item.order==order{return Ok(item)}
            item.order=order;
            ("order",json!(order))
        }
        _ if item.installed_version.is_none() => return Err("请先安装此工具".into()),
        Change::Visibility(visible) => {
            if item.entry_visible == visible { return Ok(item); }
            item.entry_visible = visible;
            ("entryVisible", json!(visible))
        }
        Change::Enabled(enabled) => {
            if item.enabled == enabled { return Ok(item); }
            item.enabled = enabled;
            ("enabled", json!(enabled))
        }
    };
    item.revision = item.revision.checked_add(1).ok_or_else(invalid)?;
    if config.get("toolRegistry").is_none() {
        config["toolRegistry"] = json!({"version":1, "tools":{}});
    }
    let target = &mut config["toolRegistry"]["tools"][id.key()];
    if field=="installedVersion"{target["installedSha256"]=json!(item.installed_sha256);}
    target["revision"] = json!(item.revision);
    target[field] = value;
    Ok(item)
}

#[tauri::command]
pub fn tools_read(window: tauri::WebviewWindow) -> Result<Value, String> {
    if !matches!(window.label(), "main" | "manager" | "library") {
        return Err("仅主面板和设置可以读取工具列表".into());
    }
    let config = crate::storage::load_config(window.app_handle().clone())?;
    Ok(json!({
        "hostApiVersion": HOST_API_VERSION,
        "externalProgress": {"arke":crate::external_tools::progress()?},
        "catalog": crate::official_tools::catalog_entries()?,
        "online": crate::online_tools::snapshot(&crate::runtime_paths::data(window.app_handle())?),
        "runtime": {"ink":window.state::<crate::tool_windows::Runtime>().state(ToolId::Ink)?,
                    "notes":window.state::<crate::tool_windows::Runtime>().state(ToolId::Notes)?},
        "inkDisable": crate::ink_windows::disable_status(window.app_handle())?,
        "tools": {"ink": record(&config, ToolId::Ink)?, "notes": record(&config, ToolId::Notes)?, "arke":record(&config,ToolId::Arke)?, "bookmarks":record(&config,ToolId::Bookmarks)?}
    }))
}

#[tauri::command]
pub fn tools_set_entry_visible(
    window: tauri::WebviewWindow,
    id: ToolId,
    expected_revision: u64,
    visible: bool,
) -> Result<ToolRecord, String> {
    if !matches!(window.label(),"manager"|"library") {
        return Err("仅设置可以修改工具入口".into());
    }
    crate::storage::save_tool_visibility(window.app_handle(), id, expected_revision, visible)
}

use tauri::Manager;

#[tauri::command]
pub fn tools_order(window:tauri::WebviewWindow,order:Vec<ToolId>,revisions:Vec<u64>)->Result<(),String>{
    use tauri::Emitter;
    if !matches!(window.label(),"manager"|"library"|"main"){return Err("仅工具详情或主面板可以调整入口顺序".into())}
    let app=window.app_handle();
    crate::storage::order_tools_dir(&crate::runtime_paths::data(app)?,order,revisions)?;
    app.emit("config-changed","toolRegistry").map_err(|e|e.to_string())
}
