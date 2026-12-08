use crate::tool_registry::{record, ToolId};
use serde_json::{json, Value};
use tauri::Manager;

const BUILTINS: [(&str, &str, &str); 6] = [
    ("clay","白模转写实","将白模场景转成写实效果"),
    ("material","材质替换","修改物体材质与表面属性"),
    ("character","角色精修","优化细节、质感与外观"),
    ("mood","场景氛围","调整灯光、天气与环境"),
    ("expand","图片扩展","扩展画面边界与构图"),
    ("style","风格迁移","转换视觉风格"),
];

fn directory(config: &Value) -> Result<Vec<Value>, String> {
    let cards = config["abilities"].as_array().ok_or("预设配置无效")?;
    let mut assets = Vec::new();
    let mut add = |card: &Value| {
        let kind=if card["generationType"]=="text-to-image"{"文生图"}else{"图生图"};
        assets.push(json!({"kind":"preset","presetType":kind,"id":card["id"],"name":card["name"],"card":card}));
    };
    for (id,name,prompt) in BUILTINS {
        if config["deletedPresets"].get(id).is_some_and(|v| v != false && !v.is_null()) {continue}
        if let Some(card) = cards.iter().find(|c| c["id"] == id) { add(card); }
        else { add(&json!({"id":id,"name":name,"prompt":prompt,"cover":"","panelHidden":true})); }
    }
    for card in cards {
        if !BUILTINS.iter().any(|(id,_,_)|card["id"] == *id) {add(card);}
    }
    let catalog = crate::official_tools::catalog_entries()?;
    for id in [ToolId::Notes,ToolId::Ink,ToolId::Arke,ToolId::Bookmarks] {
        let panel = &catalog[id.key()]["panel"];
        assets.push(json!({"kind":"tool","id":id.key(),"name":panel["label"],"icon":panel["icon"],"description":catalog[id.key()]["description"],"record":record(config,id)?}));
    }
    for asset in &mut assets {
        let key=format!("{}:{}",asset["kind"].as_str().unwrap(),asset["id"].as_str().unwrap());
        let entries=&config["assetTags"][&key];
        let labels:Vec<&Value>=entries.as_object().into_iter().flatten()
            .filter(|(_,v)|v["source"]!="removed").map(|(_,v)|&v["name"]).collect();
        asset["tags"]=json!(labels);
    }
    Ok(assets)
}

#[tauri::command]
pub fn asset_directory(window: tauri::WebviewWindow) -> Result<Vec<Value>, String> {
    if !matches!(window.label(),"manager"|"library") { return Err("仅资产库可以读取目录".into()); }
    directory(&crate::storage::load_config(window.app_handle().clone())?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_directory_preserves_identity_and_hidden_entries() {
        let assets = directory(&json!({"abilities":[{"id":"notes","name":"便签"}],"deletedPresets":{"clay":true}})).unwrap();
        assert_eq!(assets.len(),10);
        assert!(assets.iter().any(|a| a["kind"]=="tool" && a["id"]=="bookmarks"));
        assert_eq!(assets.iter().filter(|a|a["id"]=="notes").count(),2);
        assert!(assets.iter().all(|a|a["id"]!="clay"));
        assert_eq!(assets[0]["card"]["panelHidden"],true);
        let ink=assets.iter().find(|a|a["kind"]=="tool" && a["id"]=="ink").unwrap();
        assert_eq!(ink["tags"],json!([]));
        assert!(ink["description"].as_str().unwrap().contains("标注"));
    }
    #[test]
    fn equivalent_labels_merge_and_manual_removal_survives_late_suggestions() {
        let mut config=json!({"abilities":[]});
        let key="preset:clay";
        change_tag(&mut config,key,None,"  ＡＢＣ  ",true).unwrap();
        change_tag(&mut config,"tool:notes",None,"abc",true).unwrap();
        assert_eq!(config["assetTags"]["tool:notes"]["abc"]["name"],"ABC");
        change_tag(&mut config,key,None,"纹理",false).unwrap();
        change_tag(&mut config,key,Some("纹理"),"abc",false).unwrap();
        let clay=|c:&Value| directory(c).unwrap().into_iter().find(|asset|asset["id"]=="clay").unwrap();
        assert_eq!(clay(&config)["tags"],json!(["ABC"]));
        assert!(change_tag(&mut config,key,Some("纹理"),"迟到编辑",false).is_err());
        change_tag(&mut config,key,Some("ABC")," ",false).unwrap();
        change_tag(&mut config,key,None,"abc",true).unwrap();
        assert_eq!(clay(&config)["tags"],json!([]));
        assert_eq!(config["assetTags"][key]["abc"]["source"],"removed");
        change_tag(&mut config,key,None,"Abc",false).unwrap();
        assert_eq!(config["assetTags"][key]["abc"]["source"],"manual");
    }
}

pub(crate) fn exists(config:&Value,kind:&str,id:&str)->bool {
    match kind {
        "preset"=> config["deletedPresets"][id]!=true && (BUILTINS.iter().any(|(builtin,_,_)|*builtin==id)
            ||config["abilities"].as_array().is_some_and(|cards|cards.iter().any(|c|c["id"]==id))),
        "tool"=>matches!(id,"notes"|"ink"|"arke"),
        _=>false,
    }
}

pub(crate) fn change_tag(config:&mut Value,key:&str,previous:Option<&str>,value:&str,agent:bool)->Result<(),String>{
    let norm=icu_normalizer::ComposingNormalizer::new_nfkc();
    let normalized=norm.normalize(value);
    let name=normalized.trim();
    let identity=name.to_lowercase();
    if let Some(old)=previous {
        let old_key=old.to_lowercase();
        let entry=&config["assetTags"][key][&old_key];
        if entry["source"]=="removed" || entry["name"]!=old{return Err("标签已改变，请取消并重新编辑".into());}
        if old_key!=identity {config["assetTags"][key][old_key]["source"]=json!("removed");}
    }
    if name.is_empty(){return Ok(());}
    let prior=&config["assetTags"][key][&identity];
    if agent && !prior.is_null(){return Ok(());}
    let existing=config["assetTags"].as_object().into_iter().flatten()
        .filter_map(|(_,entries)|entries.get(&identity)).find(|e|e["source"]!="removed")
        .and_then(|e|e["name"].as_str());
    let display=if previous.is_some_and(|s|s.to_lowercase()==identity){name}else{existing.unwrap_or(name)};
    let entry=json!({"name":display,"source":if agent{"agent"}else{"manual"}});
    config["assetTags"][key][identity]=entry;
    Ok(())
}

#[tauri::command]
pub fn asset_double_click_ms()->u32{
    unsafe{windows::Win32::UI::Input::KeyboardAndMouse::GetDoubleClickTime()}
}
