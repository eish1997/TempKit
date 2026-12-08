use tauri::Emitter;
use base64::Engine;
use serde_json::{Value,json};
use std::{sync::Mutex,fs,io::Write,path::PathBuf};
static LOCK:Mutex<()>=Mutex::new(());
fn directory(app:&tauri::AppHandle)->Result<PathBuf,String>{crate::runtime_paths::data(app)}
fn defaults()->Value{json!({"version":1,"toolRegistry":{"version":1,"tools":{}},"theme":"system","layout":{"edge":"top","fraction":0.5,"width":280,"height":220,"heightIndex":2},"abilities":[{"id":"clay","name":"白模转写实","prompt":"将白模场景转成写实效果","cover":""},{"id":"material","name":"材质替换","prompt":"修改物体材质与表面属性","cover":""}]})}
fn validate(section:&str,value:&Value)->Result<(),String>{
 match section{
 "theme"=>{if !["system","light","dark"].contains(&value.as_str().unwrap_or("")){return Err("Invalid theme".into())}},
 "ink"=>{serde_json::from_value::<quickgen_desktop::ink_session::Style>(value.clone()).map_err(|e|e.to_string())?.validate()?;},
 "layout"=>{if !["top","left","right"].contains(&value["edge"].as_str().unwrap_or("")) {return Err("Invalid edge".into())}
 for (key,min,max) in [("fraction",0.,1.),("width",120.,20000.),("height",120.,20000.),("heightIndex",0.,3.)] {let n=value[key].as_f64().ok_or("Invalid layout")?;if !n.is_finite()||n<min||n>max||(key=="heightIndex"&&n.fract()!=0.){return Err("Invalid layout range".into())}}
 },
 "abilities"=>{let entries=value.as_array().ok_or("Invalid abilities")?;let mut ids=std::collections::HashSet::new();for item in entries{
 if item.get("generationType").is_some() && !matches!(item["generationType"].as_str(),Some("image-to-image"|"text-to-image")){return Err("无效的预设类型".into())}
 if item["generationType"]=="text-to-image" && (item["referenceResourceId"].is_string() || item["referenceResourceIds"].as_array().is_some_and(|ids|!ids.is_empty())){return Err("文生图预设不接受参考图".into())}
 if let Some(binding)=item.get("imageBinding").filter(|v|!v.is_null()){
  if (item["generationType"]=="text-to-image")!=(binding["capability_id"]=="image-generate"){return Err("绑定能力与预设类型不匹配".into())}
 }
 for (key,max) in [("id",128),("name",24),("prompt",2000)] {let text=item[key].as_str().ok_or("Invalid ability")?;if text.trim().is_empty()||text.chars().count()>max{return Err("能力字段不能为空或超出长度".into())}}
 if !item["id"].as_str().unwrap().chars().all(|c|c.is_ascii_alphanumeric()||c=='-'){return Err("Invalid ability ID".into())}
 if let Some(file)=item["coverFile"].as_str(){if file.contains('/')||file.contains('\\')||file.contains("..") {return Err("Invalid cover file".into())}}
 if !ids.insert(item["id"].as_str().unwrap()){return Err("能力重复".into())}
 if let Some(cover)=item["cover"].as_str(){if cover.len()>7*1024*1024||(!cover.is_empty()&&!cover.starts_with("data:image/")){return Err("封面无效".into())}}
 }},_=>return Err("Invalid config section".into())}
;Ok(())
}
fn read_dir(dir:&std::path::Path)->Result<Value,String>{
 let file=dir.join("config.json");
 if !file.exists(){return Ok(defaults())}
 let bytes=fs::read(&file).map_err(|e|e.to_string())?;
 match serde_json::from_slice::<Value>(&bytes){Ok(v) if v["version"]==1 && validate("layout",&v["layout"]).is_ok() && validate("abilities",&v["abilities"]).is_ok()=>hydrate(dir,v),_=>{
 let stamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_millis();
 fs::rename(file,dir.join(format!("config.corrupt-{stamp}.json"))).map_err(|e|e.to_string())?;
 let mut v=defaults();v["recoveryWarning"]=json!("配置损坏，已保留原文件并恢复默认");Ok(v)
 }}
}
#[tauri::command]
pub fn load_config(app:tauri::AppHandle)->Result<Value,String>{let _guard=LOCK.lock().map_err(|e|e.to_string())?;read_dir(&directory(&app)?)}
pub(crate) fn save_tool_visibility(
    app: &tauri::AppHandle,
    id: crate::tool_registry::ToolId,
    expected_revision: u64,
    visible: bool,
) -> Result<crate::tool_registry::ToolRecord, String> {
    let item = update_tool_dir(&directory(app)?, id, expected_revision, crate::tool_registry::Change::Visibility(visible))?;
    app.emit("config-changed", "toolRegistry").map_err(|e| e.to_string())?;
    Ok(item)
}

pub(crate) fn update_tool_dir(
    dir: &std::path::Path, id: crate::tool_registry::ToolId, expected_revision: u64,
    change: crate::tool_registry::Change<'_>,
) -> Result<crate::tool_registry::ToolRecord, String> {
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    let mut config = read_dir(dir)?;
    let item = crate::tool_registry::change_record(&mut config, id, expected_revision, change)?;
    if item.revision != expected_revision {
        write_dir(dir, config)?;
    }
    Ok(item)
}

pub(crate) fn order_tools_dir(dir:&std::path::Path,order:impl AsRef<[crate::tool_registry::ToolId]>,revisions:impl AsRef<[u64]>)->Result<(),String>{
    let order=order.as_ref();let revisions=revisions.as_ref();
    if order.len()!=revisions.len() || !(2..=4).contains(&order.len()) || order.iter().collect::<std::collections::HashSet<_>>().len()!=order.len() {return Err("入口顺序无效或包含重复工具".into())}
    if (order.len()<4 && order.contains(&crate::tool_registry::ToolId::Bookmarks)) || (order.len()==2 && order.contains(&crate::tool_registry::ToolId::Arke)){return Err("请提供完整工具顺序".into())}
    let _guard=LOCK.lock().map_err(|e|e.to_string())?;
    let mut config=read_dir(dir)?;
    let mut changed=false;
    for (index,id) in order.iter().copied().enumerate(){
        let expected=revisions[index];
        let record=crate::tool_registry::change_record(&mut config,id,expected,crate::tool_registry::Change::Order(index as u32))?;
        changed|=record.revision!=expected;
    }
    if changed{write_dir(dir,config)?}
    Ok(())
}

pub(crate) fn add_external_tool_dir(dir:&std::path::Path,expected:u64,version:&str,hash:&str)->Result<crate::tool_registry::ToolRecord,String>{
    register_external_dir(dir,crate::tool_registry::ToolId::Arke,expected,version,hash)
}

pub(crate) fn register_external_dir(dir:&std::path::Path,id:crate::tool_registry::ToolId,expected:u64,version:&str,hash:&str)->Result<crate::tool_registry::ToolRecord,String>{
    use crate::tool_registry::{self,Change};
    let _guard=LOCK.lock().map_err(|e|e.to_string())?;
    let mut config=read_dir(dir)?;
    let current=tool_registry::record(&config,id)?;
    if current.revision!=expected{return Err("工具配置已改变，请重新读取".into())}
    let installed=if current.installed_version.is_none(){tool_registry::change_record(&mut config,id,expected,Change::Install(version,hash))?}else{current};
    let enabled=tool_registry::change_record(&mut config,id,installed.revision,Change::Enabled(true))?;
    let visible=tool_registry::change_record(&mut config,id,enabled.revision,Change::Visibility(true))?;
    write_dir(dir,config)?;Ok(visible)
}

pub(crate) fn adopt_legacy_tools(dir:&std::path::Path,packages:&[crate::official_tools::PackageInfo;2])->Result<(),String>{
    use crate::tool_registry::{self,Change};
    let _guard=LOCK.lock().map_err(|e|e.to_string())?;
    let mut config=read_dir(dir)?;
    if !dir.join("config.json").exists() && config.get("recoveryWarning").is_none(){
        config.as_object_mut().ok_or("配置无效")?.remove("toolRegistry");
    }
    if config.get("toolRegistry").is_some(){return Err("此配置已登记工具".into())}
    for package in packages{
        let entry=tool_registry::change_record(&mut config,package.id,0,Change::Install(&package.version,&package.sha256))?;
        tool_registry::change_record(&mut config,package.id,entry.revision,Change::Enabled(true))?;
    }
    write_dir(dir,config)
}
pub(crate) fn tool_record_dir(dir: &std::path::Path, id: crate::tool_registry::ToolId)
    -> Result<crate::tool_registry::ToolRecord, String> {
    let _guard = LOCK.lock().map_err(|e| e.to_string())?;
    crate::tool_registry::record(&read_dir(dir)?, id)
}
pub(crate) fn save_shortcuts(app:&tauri::AppHandle,expected:&crate::shortcuts::Bindings,value:&crate::shortcuts::Bindings)->Result<(),String>{
 save_shortcuts_dir(&directory(app)?,expected,value)
}
fn save_shortcuts_dir(dir:&std::path::Path,expected:&crate::shortcuts::Bindings,value:&crate::shortcuts::Bindings)->Result<(),String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;crate::shortcuts::validate(value)?;
 let mut config=read_dir(dir)?;
 if crate::shortcuts::configured(&config)?!=*expected{return Err("快捷键配置已变化，请重新读取".into())}
 config["shortcuts"]=serde_json::to_value(value).map_err(|e|e.to_string())?;fs::create_dir_all(&dir).map_err(|e|e.to_string())?;write_dir(&dir,config)
}
pub(crate) fn image_configuration(card:&Value)->Value{json!({"imageBinding":card.get("imageBinding").filter(|v|!v.is_null()).cloned().unwrap_or(Value::Null),"imageParameters":card.get("imageParameters").filter(|v|!v.is_null()).cloned().unwrap_or(json!({}))})}
fn check_image_configuration(card:&Value,expected:&Value)->Result<(),String>{
 if image_configuration(card)!=*expected{return Err("模型配置冲突：已保存配置已改变，请重新核对后操作".into())}Ok(())
}
// Update only the selected card under the same lock as all other config writes.
pub(crate) fn bind_image_preset(app:&tauri::AppHandle,id:&str,capability:quickgen_desktop::contracts::CapabilityRef,parameters:quickgen_desktop::contracts::Parameters,expected:Value)->Result<(),String>{
 bind_image_preset_dir(&directory(app)?,id,capability,parameters,expected)?;
 app.emit("config-changed","abilities").map_err(|e|e.to_string())
}
fn bind_image_preset_dir(dir:&std::path::Path,id:&str,capability:quickgen_desktop::contracts::CapabilityRef,parameters:quickgen_desktop::contracts::Parameters,expected:Value)->Result<(),String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;
 let mut config=read_dir(dir)?;
 let card=config["abilities"].as_array_mut().ok_or("Invalid abilities")?.iter_mut().find(|card|card["id"].as_str()==Some(id)).ok_or("预设已不存在")?;
 check_image_configuration(card,&expected)?;
 card["imageBinding"]=serde_json::to_value(capability).map_err(|e|e.to_string())?;
 card["imageParameters"]=serde_json::to_value(parameters).map_err(|e|e.to_string())?;
 write_dir(dir,config)
}
pub(crate) fn unbind_image_preset(app:&tauri::AppHandle,id:&str,expected:Value)->Result<(),String>{
 unbind_image_preset_dir(&directory(app)?,id,expected)?;app.emit("config-changed","abilities").map_err(|e|e.to_string())
}
fn unbind_image_preset_dir(dir:&std::path::Path,id:&str,expected:Value)->Result<(),String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;let mut config=read_dir(dir)?;
 let card=config["abilities"].as_array_mut().ok_or("Invalid abilities")?.iter_mut().find(|card|card["id"].as_str()==Some(id)).ok_or("预设已不存在")?;
 check_image_configuration(card,&expected)?;
 let card=card.as_object_mut().ok_or("Invalid ability")?;card.remove("imageBinding");card.remove("imageParameters");write_dir(dir,config)
}
pub fn migration_backup(app:&tauri::AppHandle)->Result<Value,String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;let dir=directory(app)?;
 let config=if dir.join("config.json").exists(){serde_json::from_slice::<Value>(&fs::read(dir.join("config.json")).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?}else{defaults()};
 if config["version"]!=1{return Err("Unsupported config version".into())}
 validate("layout",&config["layout"])?;validate("abilities",&config["abilities"])?;
 let mut covers=serde_json::Map::new();
 for ability in config["abilities"].as_array().unwrap().iter().flat_map(|c|std::iter::once(c).chain(c["versions"].as_array().into_iter().flatten())){if let Some(name)=ability["coverFile"].as_str(){
  let base=dir.join("covers").canonicalize().map_err(|e|e.to_string())?;
  let path=base.join(name).canonicalize().map_err(|e|e.to_string())?;
  if path.parent()!=Some(base.as_path()){return Err("Cover backup path escapes covers".into())}
  let bytes=fs::read(path).map_err(|e|e.to_string())?;covers.insert(name.into(),json!(base64::engine::general_purpose::STANDARD.encode(bytes)));
 }}
 Ok(json!({"config":config,"covers":covers}))
}
// Keep the complete read/append/write transaction in the host, across webview reloads.
fn add_ability_dir(dir:&std::path::Path,ability:Value)->Result<bool,String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;
 validate("abilities",&json!([ability.clone()]))?;
 let mut config=read_dir(dir)?;
 if config["deletedPresets"].get(ability["id"].as_str().ok_or("无效预设")?)==Some(&Value::Bool(true)){return Err("预设已删除".into())}
 let entries=config["abilities"].as_array_mut().ok_or("Invalid abilities")?;
 if let Some(entry)=entries.iter_mut().find(|entry|entry["id"]==ability["id"]){
  if entry["panelHidden"]!=true{return Ok(false)}
  entry.as_object_mut().unwrap().remove("panelHidden");
 }else{entries.push(ability);}
 config.as_object_mut().unwrap().remove("recoveryWarning");
 write_dir(dir,config)?;Ok(true)
}
// Only editable fields belong to a version. Pinning and panel order belong to the card.
const VERSION_FIELDS: &[&str] = &["name","prompt","cover","coverPreset","imageBinding","imageParameters","panelAspect","outputCount","referenceResourceId","referenceResourceIds"];
fn editable(card:&Value)->Value {
 let mut data=json!({});
 for key in VERSION_FIELDS {if let Some(value)=card.get(*key){data[*key]=value.clone();}}
 data
}
fn snapshot(dir:&std::path::Path,card:&Value)->Result<Value,String>{
 use sha2::{Digest,Sha256};
 let mut data=editable(card);
 if let Some(cover)=data["cover"].as_str().filter(|s|!s.is_empty()){
  let (kind,encoded)=cover.split_once(',').ok_or("无效封面")?;
  let ext=match kind{"data:image/png;base64"=>"png","data:image/jpeg;base64"=>"jpg","data:image/webp;base64"=>"webp",_=>return Err("无效封面格式".into())};
  let bytes=base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_|"无效封面")?;
  if bytes.len()>5*1024*1024{return Err("封面超过 5 MB".into())}
  let file=format!("version-{:x}.{ext}",Sha256::digest(&bytes));
  let folder=dir.join("covers");fs::create_dir_all(&folder).map_err(|e|e.to_string())?;
  let path=folder.join(&file);
  if !path.exists(){let temp=folder.join("version.tmp");let mut f=fs::File::create(&temp).map_err(|e|e.to_string())?;f.write_all(&bytes).and_then(|_|f.sync_all()).map_err(|e|e.to_string())?;drop(f);fs::rename(temp,path).map_err(|e|e.to_string())?;}
  data["cover"]=json!("");data["coverFile"]=json!(file);
 }
 Ok(data)
}
fn init_versions(dir:&std::path::Path,card:&mut Value)->Result<(),String>{
 if card["versions"].is_null(){card["versions"]=json!([snapshot(dir,card)?]);card["activeVersion"]=json!(1);}
 Ok(())
}
pub(crate) fn edit_version(app:&tauri::AppHandle,expected:&Value,action:&str,draft:&Value,target:u64,new_id:&str)->Result<Value,String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;
 let dir=directory(app)?;let mut config=read_dir(&dir)?;
 let id=expected["id"].as_str().ok_or("缺少预设")?;
 if config["deletedPresets"][id]==true{return Err("预设已删除".into())}
 let entries=config["abilities"].as_array_mut().ok_or("无效预设库")?;
 let index=entries.iter().position(|c|c["id"]==id);
 let mut card=match index{Some(i)=>entries[i].clone(),None if ["clay","material","character","mood","expand","style"].contains(&id)=>{let mut card=editable(expected);card["id"]=json!(id);card["panelHidden"]=json!(true);card},None=>return Err("预设已不存在".into())};
 if editable(&card)!=editable(expected)||card["activeVersion"]!=expected["activeVersion"]||card["versions"]!=expected["versions"]{return Err("预设已改变，请重新打开后核对。".into())}
 if action=="deletePreset"{
  if let Some(i)=index{entries.remove(i);}
  config["deletedPresets"][id]=json!(true);
  if let Some(tags)=config["assetTags"].as_object_mut(){tags.remove(&format!("preset:{id}"));}
  write_dir(&dir,config)?;drop(_guard);let _=app.emit("config-changed","abilities");return Ok(Value::Null)
 }
 init_versions(&dir,&mut card)?;
 let mut selected=target;
 if action=="deleteVersion"{
  let active=card["activeVersion"].as_u64().ok_or("无效版本")?;
  if target!=active{return Err("当前版本已改变".into())}
  let versions=card["versions"].as_array_mut().ok_or("无效版本记录")?;
  selected=versions.iter().enumerate().rev().find(|(i,v)|*i as u64+1!=active && v.is_object()).map(|(i,_)|i as u64+1).ok_or("仅剩一个版本，可删除整张预设")?;
  *versions.get_mut(active.checked_sub(1).ok_or("无效版本")? as usize).ok_or("无效版本")?=Value::Null;
 }
 let versions=card["versions"].as_array().ok_or("无效版本记录")?;
 let mut value=match action{
  "switch"|"deleteVersion"=>versions.get(selected.checked_sub(1).ok_or("无效版本")? as usize).filter(|v|v.is_object()).ok_or("版本不存在")?.clone(),
  "save"|"copy"=>snapshot(&dir,draft)?,
  _=>return Err("无效编辑操作".into())
 };
 let copy=action=="copy";
 if copy && entries.iter().any(|c|c["id"]==new_id){return Err("副本标识已存在".into())}
 if action=="save"{card["versions"].as_array_mut().unwrap().push(value.clone());card["activeVersion"]=json!(card["versions"].as_array().unwrap().len());}
 if matches!(action,"switch"|"deleteVersion"){card["activeVersion"]=json!(selected);}
 if copy{let kind=card.get("generationType").cloned();card=json!({"id":new_id,"panelHidden":true,"versions":[value.clone()],"activeVersion":1});if let Some(kind)=kind{card["generationType"]=kind;}}
 let obj=card.as_object_mut().unwrap();
 for key in VERSION_FIELDS.iter().copied().chain(["coverFile","coverWarning"]){obj.remove(key);}
 obj.append(value.as_object_mut().ok_or("无效版本")?);
 if copy||index.is_none(){entries.push(card.clone());}else{entries[index.unwrap()]=card.clone();}
 validate("abilities",&config["abilities"])?;write_dir(&dir,config)?;
 drop(_guard);let _=app.emit("config-changed","abilities");
 Ok(card["id"].clone())
}
#[tauri::command]
pub fn update_panel_card(app:tauri::AppHandle,id:String,field:String,value:Value,expected_binding:Value,expected_version:Option<u64>)->Result<(),String>{
 let dir=directory(&app)?;
 let guard=LOCK.lock().map_err(|e|e.to_string())?;
 let mut config=read_dir(&dir)?;
 let card=config["abilities"].as_array_mut().ok_or("无效预设库")?.iter_mut().find(|c|c["id"]==id).ok_or("预设已不存在")?;
 if expected_version.is_some_and(|v|v!=card["activeVersion"].as_u64().unwrap_or(1)){return Err("预设版本已切换，请重新打开".into())}
 if card["imageBinding"]!=expected_binding{return Err("模型绑定已更改，请重新打开预设".into())}
 if field=="moveBefore"{
  let entries=config["abilities"].as_array_mut().unwrap();
  let from=entries.iter().position(|c|c["id"]==id).unwrap();
  let to=entries.iter().position(|c|c["id"]==value&&c["panelHidden"]!=true).ok_or("目标预设已改变")?;
  let item=entries.remove(from);entries.insert(to,item);
 }else{if field!="panelHidden"{init_versions(&dir,card)?;}match field.as_str(){
  "aspect" if value.is_null()||value.as_str().is_some_and(|s|s.len()<=32)=>card["panelAspect"]=value,
  "panelHidden" if value==true=>card["panelHidden"]=value,
  "outputCount" if matches!(value.as_u64(),Some(1|2|4|8|16))=>card["outputCount"]=value,
  "size" if value.is_null()||value.as_str().is_some_and(|s|s.len()<=256)=>{
   if let Some(params)=card["imageParameters"].as_object_mut(){params.remove("size");}
   if !value.is_null(){card["imageParameters"]["size"]=value;} card["panelAspect"]=json!("follow");
  },
  _=>return Err("无效预设选项".into())
 }}
 write_dir(&dir,config)?;
 drop(guard);
 if field=="panelHidden"||field=="moveBefore"{app.emit("config-changed","abilities").map_err(|e|e.to_string())?;}
 Ok(())
}
#[tauri::command]
pub fn add_ability(app:tauri::AppHandle,ability:Value)->Result<(),String>{
 if add_ability_dir(&directory(&app)?,ability)?{app.emit("config-changed","abilities").map_err(|e|e.to_string())?;}
 Ok(())
}
#[tauri::command]
pub fn save_config(app:tauri::AppHandle,section:String,value:Value)->Result<(),String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;
 validate(&section,&value)?;
 let mut config=read_dir(&directory(&app)?)?;config[&section]=value;config.as_object_mut().unwrap().remove("recoveryWarning");
 let dir=directory(&app)?;fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
 write_dir(&dir,config)?;
 app.emit("config-changed",section).map_err(|e|e.to_string())?;Ok(())
}

fn hydrate(dir:&std::path::Path,mut config:Value)->Result<Value,String>{
 if validate("theme",&config["theme"]).is_err(){config["theme"]=json!("system")}
 if validate("ink",&config["ink"]).is_err(){config["ink"]=serde_json::to_value(quickgen_desktop::ink_session::Style::default()).map_err(|e|e.to_string())?;}
 for item in config["abilities"].as_array_mut().unwrap(){
  if let Some(name)=item["coverFile"].as_str(){let path=dir.join("covers").join(name);match fs::read(path){Ok(bytes)=>{let mime=if name.ends_with(".png"){"image/png"}else if name.ends_with(".webp"){"image/webp"}else{"image/jpeg"};item["cover"]=json!(format!("data:{};base64,{}",mime,base64::engine::general_purpose::STANDARD.encode(bytes)));},Err(_)=>{item["cover"]=json!("");item["coverWarning"]=json!("封面副本缺失");}}}
 }Ok(config)
}

/// Receipt and card commit together under the configuration lock. A later card
/// deletion preserves the receipt, including when the original response was lost.
pub(crate) fn save_trial_card(app:&tauri::AppHandle,subject:&str,key:&str,name:&str,task:&quickgen_desktop::contracts::Task,ready:bool,tags:&[String])->Result<Value,String>{
 use sha2::{Digest,Sha256};
 if name.trim().is_empty()||name.chars().count()>24{return Err("预设名称须为 1–24 个字符".into())}
 if key.trim().is_empty()||key.len()>128{return Err("存卡操作号无效".into())}
 if task.state!=quickgen_desktop::contracts::TaskState::Succeeded || task.request.preset_id!=quickgen_desktop::image_trials::TRIAL_SOURCE{return Err("仅能从成功试跑创建预设".into())}
 let identity=serde_json::to_vec(&(subject,key)).map_err(|_|"操作号无效")?;
 let id=format!("trial-card-{:x}",Sha256::digest(identity));
 let mut params=task.request.parameters.clone();
 let Some(quickgen_desktop::contracts::ParameterValue::Text(prompt))=params.remove("prompt")else{return Err("试跑快照缺少提示词".into())};
 let card=json!({"id":id,"name":name,"prompt":prompt,"cover":"","imageBinding":task.request.capability,"imageParameters":params});
 let receipt=json!({"cardId":id,"sourceTask":task.id,"name":name});
 let result=commit_trial_card(&directory(app)?,card,receipt,ready,tags)?;
 app.emit("config-changed","abilities").map_err(|e|e.to_string())?;
 Ok(result)
}

fn commit_trial_card(dir:&std::path::Path,card:Value,receipt:Value,ready:bool,tags:&[String])->Result<Value,String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;
 let id=card["id"].as_str().ok_or("无效卡片")?;
 let mut config=read_dir(dir)?;
 let exists=config["abilities"].as_array().ok_or("无效预设库")?.iter().any(|v|v["id"]==id);
 if let Some(prior)=config["codexCardReceipts"].get(id){
    if prior!=&receipt{return Err("存卡操作号已用于其他任务或名称".into())}
    return Ok(json!({"receipt":receipt,"present":exists}))
 }
 if exists{return Err("预设编号冲突".into())}
 if !ready{return Err("原模型连接不可用，请先修复原连接".into())}
 if !config["codexCardReceipts"].is_null()&&!config["codexCardReceipts"].is_object(){return Err("存卡记录损坏".into())}
 for label in tags {crate::asset_library::change_tag(&mut config,&format!("preset:{id}"),None,label,true)?;}
 config["codexCardReceipts"][id]=receipt.clone();
 config["abilities"].as_array_mut().ok_or("无效预设库")?.push(card);
 validate("abilities",&config["abilities"])?;
 write_dir(dir,config)?;
 Ok(json!({"receipt":receipt,"present":true}))
}
fn write_dir(dir:&std::path::Path,mut config:Value)->Result<(),String>{
 fs::create_dir_all(dir.join("covers")).map_err(|e|e.to_string())?;
 for item in config["abilities"].as_array_mut().unwrap(){
  let cover=item["cover"].as_str().unwrap_or("");if cover.is_empty(){continue}
  let (prefix,encoded)=cover.split_once(',').ok_or("Invalid cover data")?;
  let ext=match prefix{"data:image/png;base64"=>"png","data:image/jpeg;base64"=>"jpg","data:image/webp;base64"=>"webp",_=>return Err("Invalid cover type".into())};
  let data=base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_|"Invalid cover encoding")?;
  if data.len()>5*1024*1024{return Err("封面超过 5 MB".into())}
  let name=format!("{}.{}",item["id"].as_str().unwrap(),ext);
  let target=dir.join("covers").join(&name);let temp=target.with_extension("tmp");
  let mut out=fs::File::create(&temp).map_err(|e|e.to_string())?;out.write_all(&data).map_err(|e|e.to_string())?;out.sync_all().map_err(|e|e.to_string())?;drop(out);fs::rename(temp,target).map_err(|e|e.to_string())?;
  item["coverFile"]=json!(name);item["cover"]=json!("");
 }
 let temp=dir.join("config.tmp");let mut file=fs::File::create(&temp).map_err(|e|e.to_string())?;
 file.write_all(&serde_json::to_vec_pretty(&config).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;file.sync_all().map_err(|e|e.to_string())?;drop(file);
 fs::rename(temp,dir.join("config.json")).map_err(|e|e.to_string())
}
#[cfg(test)] mod tests{
 use super::*;
 #[test]
 fn trial_card_receipt_survives_write_failure_lost_ack_and_deletion(){
  let dir=temp();
  let original=defaults();write_dir(&dir,original.clone()).unwrap();
  let card=json!({"id":"trial-card-test","name":"纹理","prompt":"指令一","cover":"","imageBinding":{"connection_id":"local","capability_id":"model","revision":"one"},"imageParameters":{"quality":"first"}});
  let receipt=json!({"cardId":card["id"],"sourceTask":"first","name":"纹理"});
  fs::create_dir(dir.join("config.tmp")).unwrap();
  assert!(commit_trial_card(&dir,card.clone(),receipt.clone(),true,&["用途".into()]).is_err());
  let after=read_dir(&dir).unwrap();
  assert_eq!(after["abilities"],original["abilities"]);assert!(after["codexCardReceipts"].is_null());
  fs::remove_dir(dir.join("config.tmp")).unwrap();
  assert_eq!(commit_trial_card(&dir,card.clone(),receipt.clone(),true,&["用途".into()]).unwrap()["present"],true);
  assert_eq!(commit_trial_card(&dir,card.clone(),receipt.clone(),false,&["用途".into()]).unwrap()["present"],true);
  let mut changed=read_dir(&dir).unwrap();
  assert_eq!(changed["abilities"].as_array().unwrap().len(),3);
  changed["abilities"].as_array_mut().unwrap().retain(|value|value["id"]!=card["id"]);
  write_dir(&dir,changed).unwrap();
  assert_eq!(commit_trial_card(&dir,card.clone(),receipt.clone(),true,&["用途".into()]).unwrap()["present"],false);
  let mut other=receipt;other["sourceTask"]="last".into();
  assert!(commit_trial_card(&dir,card,other,true,&["用途".into()]).is_err());
  assert_eq!(read_dir(&dir).unwrap()["abilities"],original["abilities"]);
 }
 #[test]
 fn tool_order_writes_both_or_neither(){
  use crate::tool_registry::ToolId::{Notes,Ink};
  let dir=temp();
  let before=read_dir(&dir).unwrap();
  assert!(order_tools_dir(&dir,[Ink,Notes],[0,1]).is_err());
  assert_eq!(read_dir(&dir).unwrap(),before);
  assert!(order_tools_dir(&dir,[Ink,Ink],[0,0]).is_err());
  order_tools_dir(&dir,[Ink,Notes],[0,0]).unwrap();
  assert_eq!(tool_record_dir(&dir,Ink).unwrap().order,0);
  assert_eq!(tool_record_dir(&dir,Notes).unwrap().order,1);
  assert!(order_tools_dir(&dir,[Notes,Ink],[0,0]).is_err());
  let ordered=read_dir(&dir).unwrap();
  fs::create_dir(dir.join("config.tmp")).unwrap();
  assert!(order_tools_dir(&dir,[Notes,Ink],[1,1]).is_err());
  assert_eq!(read_dir(&dir).unwrap(),ordered);
 }
 fn save_tool_visibility_dir(dir:&std::path::Path,id:crate::tool_registry::ToolId,expected:u64,visible:bool)->Result<crate::tool_registry::ToolRecord,String>{
    update_tool_dir(dir,id,expected,crate::tool_registry::Change::Visibility(visible))
 }
 #[test]
 fn tool_registry_visibility_uses_per_tool_revision_and_preserves_future_fields() {
    use crate::tool_registry::{record, ToolId};
    let dir = temp();
    let mut config = defaults();
    let old = record(&config, ToolId::Ink).unwrap();
    assert!(!old.enabled && old.entry_visible && old.installed_version.is_none());
    config["toolRegistry"] = json!({"version":1, "future":"keep", "tools":{
        "ink":{"installedVersion":"1.0","enabled":true,"futureSetting":42},
        "notes":{"installedVersion":"1.0","revision":8},
        "future":{"unknown":true}
    }});
    write_dir(&dir, config.clone()).unwrap();
    let ink = save_tool_visibility_dir(&dir, ToolId::Ink, 0, false).unwrap();
    assert!(ink.enabled && !ink.entry_visible && ink.revision == 1);
    let notes = save_tool_visibility_dir(&dir, ToolId::Notes, 8, false).unwrap();
    assert_eq!(notes.revision, 9);
    let saved = read_dir(&dir).unwrap();
    assert_eq!(saved["toolRegistry"]["tools"]["ink"]["futureSetting"], 42);
    assert_eq!(saved["toolRegistry"]["tools"]["future"], json!({"unknown":true}));
    assert_eq!(saved["toolRegistry"]["future"], "keep");
    assert_eq!(saved["abilities"], config["abilities"]);
    assert!(save_tool_visibility_dir(&dir, ToolId::Ink, 0, true).is_err());
    fs::create_dir(dir.join("config.tmp")).unwrap();
    assert_eq!(save_tool_visibility_dir(&dir, ToolId::Ink, 1, false).unwrap(), ink);
    assert!(save_tool_visibility_dir(&dir, ToolId::Ink, 1, true).is_err());
    assert_eq!(read_dir(&dir).unwrap(), saved);
 }
 #[test]fn shortcut_save_is_scoped_durable_and_rejects_stale_or_failed_write(){
  let dir=temp();write_dir(&dir,defaults()).unwrap();let baseline=crate::shortcuts::defaults();let mut changed=baseline.clone();changed.get_mut("note").unwrap().key=88;
  let before=read_dir(&dir).unwrap();save_shortcuts_dir(&dir,&baseline,&changed).unwrap();let saved=read_dir(&dir).unwrap();assert_eq!(crate::shortcuts::configured(&saved).unwrap(),changed);assert_eq!(saved["abilities"],before["abilities"]);assert_eq!(saved["layout"],before["layout"]);
  assert!(save_shortcuts_dir(&dir,&baseline,&baseline).is_err());assert_eq!(read_dir(&dir).unwrap(),saved);
  fs::create_dir(dir.join("config.tmp")).unwrap();assert!(save_shortcuts_dir(&dir,&changed,&baseline).is_err());assert_eq!(read_dir(&dir).unwrap(),saved);
 }
 #[test]fn image_binding_updates_only_selected_card_and_preserves_other_settings(){
  let dir=temp();let mut config=defaults();config["theme"]=json!("dark");config["abilities"][0]["cover"]=json!("data:image/png;base64,AQID");write_dir(&dir,config).unwrap();let before=read_dir(&dir).unwrap();
  let capability=quickgen_desktop::contracts::CapabilityRef{connection_id:"fixture".into(),capability_id:"image-edit".into(),revision:"v1".into()};
  let options=std::collections::BTreeMap::from([("size".into(),quickgen_desktop::contracts::ParameterValue::Text("fixture-size".into()))]);
  bind_image_preset_dir(&dir,"clay",capability.clone(),options.clone(),image_configuration(&before["abilities"][0])).unwrap();let after=read_dir(&dir).unwrap();
  assert_eq!(after["theme"],before["theme"]);assert_eq!(after["layout"],before["layout"]);assert_eq!(after["abilities"][1],before["abilities"][1]);
  for key in ["name","prompt","cover","coverFile"]{assert_eq!(after["abilities"][0][key],before["abilities"][0][key]);}
  assert_eq!(after["abilities"][0]["imageParameters"]["size"],"fixture-size");assert_eq!(after["abilities"][0]["imageBinding"]["connection_id"],"fixture");
  assert!(bind_image_preset_dir(&dir,"missing",capability.clone(),options,image_configuration(&after["abilities"][0])).is_err());assert_eq!(read_dir(&dir).unwrap(),after);
  let mut stale=capability.clone();stale.revision="old".into();assert!(unbind_image_preset_dir(&dir,"clay",json!({"imageBinding":stale,"imageParameters":{}})).is_err());assert_eq!(read_dir(&dir).unwrap(),after);
  unbind_image_preset_dir(&dir,"clay",image_configuration(&after["abilities"][0])).unwrap();assert_eq!(read_dir(&dir).unwrap(),before);
 }

 #[test]fn image_configuration_compare_and_swap_rejects_stale_bind_unbind_and_parameters(){
  let dir=temp();write_dir(&dir,defaults()).unwrap();let original=read_dir(&dir).unwrap();let empty=image_configuration(&original["abilities"][0]);
  let reference=quickgen_desktop::contracts::CapabilityRef{connection_id:"fixture".into(),capability_id:"image-edit".into(),revision:"v1".into()};
  let params=std::collections::BTreeMap::new();
  bind_image_preset_dir(&dir,"clay",reference.clone(),params.clone(),empty.clone()).unwrap();
  let bound=read_dir(&dir).unwrap();let baseline=image_configuration(&bound["abilities"][0]);
  assert!(bind_image_preset_dir(&dir,"clay",reference.clone(),params.clone(),empty).unwrap_err().contains("冲突"));
  let changed=std::collections::BTreeMap::from([("size".into(),quickgen_desktop::contracts::ParameterValue::Text("new-size".into()))]);
  bind_image_preset_dir(&dir,"clay",reference.clone(),changed.clone(),baseline.clone()).unwrap();let latest=read_dir(&dir).unwrap();
  assert!(unbind_image_preset_dir(&dir,"clay",baseline.clone()).is_err());
  let mut rebind=reference.clone();rebind.revision="v2".into();
  assert!(bind_image_preset_dir(&dir,"clay",rebind.clone(),params.clone(),baseline).is_err());assert_eq!(read_dir(&dir).unwrap(),latest);
  let expected=image_configuration(&latest["abilities"][0]);let mut unrelated=latest.clone();unrelated["abilities"][1]["imageBinding"]=json!(rebind);unrelated["abilities"][0]["name"]=json!("新名称");write_dir(&dir,unrelated.clone()).unwrap();
  bind_image_preset_dir(&dir,"clay",rebind,changed,expected.clone()).unwrap();let rebound=read_dir(&dir).unwrap();assert_eq!(rebound["abilities"][1],unrelated["abilities"][1]);assert_eq!(rebound["abilities"][0]["name"],"新名称");
  assert!(unbind_image_preset_dir(&dir,"clay",expected).is_err());
  unbind_image_preset_dir(&dir,"clay",image_configuration(&rebound["abilities"][0])).unwrap();
  assert!(bind_image_preset_dir(&dir,"clay",reference,params,image_configuration(&rebound["abilities"][0])).is_err());
 }
 fn temp()->PathBuf{let dir=std::env::temp_dir().join(format!("quickgen-test-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));fs::create_dir_all(&dir).unwrap();dir}
 #[test]fn theme_roundtrip_and_legacy_config(){
  let dir=temp();let mut cfg=defaults();cfg["theme"]=json!("dark");write_dir(&dir,cfg).unwrap();assert_eq!(read_dir(&dir).unwrap()["theme"],"dark");
  let mut old=defaults();old.as_object_mut().unwrap().remove("theme");write_dir(&dir,old).unwrap();let restored=read_dir(&dir).unwrap();assert_eq!(restored["theme"],"system");assert!(restored.get("recoveryWarning").is_none());
  assert!(validate("theme",&json!("blue")).is_err());assert!(validate("theme",&json!("light")).is_ok());
 }
 #[test]fn semantic_corruption_is_preserved(){let dir=temp();let mut cfg=defaults();cfg["layout"]["heightIndex"]=json!(9);fs::write(dir.join("config.json"),cfg.to_string()).unwrap();let restored=read_dir(&dir).unwrap();assert_eq!(restored["layout"]["heightIndex"],2);assert!(restored["recoveryWarning"].is_string());assert!(fs::read_dir(&dir).unwrap().any(|e|e.unwrap().file_name().to_string_lossy().starts_with("config.corrupt-")));}
 #[test]fn truncated_json_is_preserved_byte_for_byte_and_next_save_recovers(){
  let dir=temp();let damaged=b"{\"version\":1,\"abilities\":[";
  fs::write(dir.join("config.json"),damaged).unwrap();
  let recovered=read_dir(&dir).unwrap();
  assert_eq!(recovered["layout"],defaults()["layout"]);
  assert_eq!(recovered["abilities"],defaults()["abilities"]);
  assert!(recovered["recoveryWarning"].as_str().unwrap().contains("配置损坏"));
  let backups:Vec<_>=fs::read_dir(&dir).unwrap().map(|e|e.unwrap().path()).filter(|p|p.file_name().unwrap().to_string_lossy().starts_with("config.corrupt-")).collect();
  assert_eq!(backups.len(),1);assert_eq!(fs::read(&backups[0]).unwrap(),damaged);
  assert!(add_ability_dir(&dir,json!({"id":"after-recovery","name":"恢复后新增","prompt":"处理","cover":""})).unwrap());
  let saved=read_dir(&dir).unwrap();assert_eq!(saved["abilities"].as_array().unwrap().len(),3);
  assert!(saved.get("recoveryWarning").is_none());assert_eq!(fs::read(&backups[0]).unwrap(),damaged);
 }
 #[test]fn layout_and_cover_survive_disk_roundtrip(){let dir=temp();let mut cfg=defaults();cfg["layout"]["width"]=json!(120);cfg["abilities"][0]["cover"]=json!("data:image/png;base64,AQID");write_dir(&dir,cfg).unwrap();let disk:Value=serde_json::from_slice(&fs::read(dir.join("config.json")).unwrap()).unwrap();assert_eq!(disk["abilities"][0]["cover"],"");assert!(dir.join("covers/clay.png").exists());let restored=read_dir(&dir).unwrap();assert_eq!(restored["layout"]["width"],120);assert_eq!(restored["abilities"][0]["cover"],"data:image/png;base64,AQID");}
 #[test]fn traversal_and_duplicate_ids_rejected(){let mut cfg=defaults();cfg["abilities"][0]["coverFile"]=json!("../outside.png");assert!(validate("abilities",&cfg["abilities"]).is_err());cfg=defaults();cfg["abilities"][1]["id"]=json!("clay");assert!(validate("abilities",&cfg["abilities"]).is_err());}
 #[test]fn write_failure_does_not_erase_previous_config(){let dir=temp();write_dir(&dir,defaults()).unwrap();let old=fs::read(dir.join("config.json")).unwrap();fs::create_dir(dir.join("config.tmp")).unwrap();assert!(write_dir(&dir,defaults()).is_err());assert_eq!(fs::read(dir.join("config.json")).unwrap(),old);}
 #[test]fn concurrent_additions_survive_reload(){
  let dir=temp();write_dir(&dir,defaults()).unwrap();
  let barrier=std::sync::Arc::new(std::sync::Barrier::new(8));
  let jobs:Vec<_>=(0..8).map(|i|{let dir=dir.clone();let barrier=barrier.clone();std::thread::spawn(move||{
   barrier.wait();add_ability_dir(&dir,json!({"id":format!("new-{i}"),"name":"测试","prompt":"处理","cover":""})).unwrap()
  })}).collect();
  for job in jobs{assert!(job.join().unwrap())}
  let restored=read_dir(&dir).unwrap();let entries=restored["abilities"].as_array().unwrap();assert_eq!(entries.len(),10);
  for i in 0..8{assert!(entries.iter().any(|a|a["id"]==format!("new-{i}")))}
 }
 #[test]fn duplicate_addition_preserves_existing_fields(){
  let dir=temp();write_dir(&dir,defaults()).unwrap();
  assert!(!add_ability_dir(&dir,json!({"id":"clay","name":"覆盖","prompt":"替换","cover":""})).unwrap());
  assert_eq!(read_dir(&dir).unwrap()["abilities"][0]["name"],"白模转写实");
 }
 #[test]fn failed_addition_preserves_config_and_can_retry(){
  let dir=temp();write_dir(&dir,defaults()).unwrap();let before=fs::read(dir.join("config.json")).unwrap();
  fs::create_dir(dir.join("config.tmp")).unwrap();let ability=json!({"id":"new","name":"新增","prompt":"处理","cover":""});
  assert!(add_ability_dir(&dir,ability.clone()).is_err());assert_eq!(fs::read(dir.join("config.json")).unwrap(),before);
  fs::remove_dir(dir.join("config.tmp")).unwrap();assert!(add_ability_dir(&dir,ability).unwrap());assert_eq!(read_dir(&dir).unwrap()["abilities"].as_array().unwrap().len(),3);
 }
}


pub(crate) fn save_update_preference(app:&tauri::AppHandle,expected:bool,value:bool)->Result<(),String>{
 let _guard=LOCK.lock().map_err(|e|e.to_string())?;
 let dir=directory(app)?;let mut config=read_dir(&dir)?;
 let current=config.get("automaticUpdates").and_then(|v|v.as_bool()).unwrap_or(true);
 if current!=expected{return Err("更新偏好已变化，请刷新后再修改".into())}
 config["automaticUpdates"]=serde_json::json!(value);write_dir(&dir,config)
}

#[tauri::command]
pub fn asset_edit_tag(window:tauri::WebviewWindow,kind:String,id:String,previous:Option<String>,value:String)->Result<(),String>{
 use tauri::Manager;
 if !matches!(window.label(),"manager"|"library"){return Err("仅资产库可以编辑标签".into())}
 let app=window.app_handle();
 let dir=directory(app)?;
 {
    let _guard=LOCK.lock().map_err(|e|e.to_string())?;
    let mut config=read_dir(&dir)?;
    if !crate::asset_library::exists(&config,&kind,&id){return Err("资产已删除".into())}
    crate::asset_library::change_tag(&mut config,&format!("{kind}:{id}"),previous.as_deref(),&value,false)?;
    write_dir(&dir,config)?;
 }
 app.emit("config-changed","assetTags").map_err(|e|e.to_string())
}
