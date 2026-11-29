//! Thread-owned hotkeys. Configuration is committed only after registration succeeds.
use serde::{Deserialize,Serialize};
use std::{collections::BTreeMap,sync::Mutex};
use tauri::Manager;
use windows::Win32::UI::Input::KeyboardAndMouse::{RegisterHotKey,UnregisterHotKey,HOT_KEY_MODIFIERS,MOD_NOREPEAT};
pub const ACTIONS:[&str;7]=["note","board","ink","gray","white","black","preview"];
#[derive(Clone,Debug,PartialEq,Eq,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Binding{pub modifiers:u32,pub key:u32}
pub type Bindings=BTreeMap<String,Binding>;
pub fn defaults()->Bindings{ACTIONS.into_iter().zip([83,81,87,49,50,51,192]).map(|(a,key)|(a.into(),Binding{modifiers:1,key})).collect()}
pub fn validate(value:&Bindings)->Result<(),String>{
 if value.len()!=ACTIONS.len()||ACTIONS.iter().any(|a|!value.contains_key(*a)){return Err("快捷键项目不完整".into())}
 let mut seen=std::collections::BTreeSet::new();
 for b in value.values(){if b.modifiers==0||b.modifiers&!7!=0||!((48..=90).contains(&b.key)||(112..=123).contains(&b.key)||b.key==192){return Err("请使用 Alt / Ctrl / Shift 与字母、数字、F1–F12 或 · 组合".into())}if !seen.insert((b.modifiers,b.key)){return Err("快捷键重复，请使用不同组合".into())}}
 Ok(())
}
pub fn configured(config:&serde_json::Value)->Result<Bindings,String>{match config.get("shortcuts"){None=>Ok(defaults()),Some(v)=>{let b=serde_json::from_value(v.clone()).map_err(|_|"快捷键配置无效".to_string())?;validate(&b)?;Ok(b)}}}
fn native_keys_enabled()->bool{
 crate::runtime_paths::isolated().is_none() || std::env::args_os().any(|arg|arg=="--isolated-global-shortcuts")
}
struct Change{value:Bindings,expected:Bindings,reply:std::sync::mpsc::Sender<Result<Bindings,String>>}
#[derive(Default)]
pub struct Host{pending:Mutex<Vec<Change>>,errors:Mutex<Vec<String>>,capture:std::sync::atomic::AtomicBool}
pub fn release_capture(app:&tauri::AppHandle){app.state::<Host>().capture.store(false,std::sync::atomic::Ordering::Relaxed);}
#[tauri::command]
pub fn shortcuts_capture(window:tauri::WebviewWindow,active:bool)->Result<(),String>{if window.label()!="manager"{return Err("settings only".into())}window.state::<Host>().capture.store(active,std::sync::atomic::Ordering::Relaxed);Ok(())}
#[tauri::command]
pub fn shortcuts_read(window:tauri::WebviewWindow)->Result<serde_json::Value,String>{
 if !matches!(window.label(),"main"|"manager"){return Err("settings only".into())}
 let bindings=configured(&crate::storage::load_config(window.app_handle().clone())?)?;
 Ok(serde_json::json!({"bindings":bindings,"defaults":defaults(),"nativeKeysEnabled":native_keys_enabled(),"errors":window.state::<Host>().errors.lock().map_err(|e|e.to_string())?.clone()}))
}
#[tauri::command]
pub async fn shortcuts_save(window:tauri::WebviewWindow,value:Bindings,expected:Bindings)->Result<Bindings,String>{
 if window.label()!="manager"&&!(window.label()=="main"&&crate::runtime_paths::isolated().is_some()&&crate::board::diagnostic_mode()=="notes-rich-smoke"){return Err("settings only".into())}validate(&value)?;
 let(tx,rx)=std::sync::mpsc::channel();window.state::<Host>().pending.lock().map_err(|e|e.to_string())?.push(Change{value,expected,reply:tx});
 tauri::async_runtime::spawn_blocking(move||rx.recv().map_err(|_|"快捷键结果未确认，请重新读取".to_string())?).await.map_err(|e|e.to_string())?
}
pub struct Worker{bindings:Bindings,registered:BTreeMap<i32,Binding>,open:bool,native_keys:bool,capturing:bool,ink_enabled:bool,notes_enabled:bool}
impl Drop for Worker{fn drop(&mut self){self.clear();}}
impl Worker{
 pub fn new(app:&tauri::AppHandle)->Self{
  let loaded=crate::storage::load_config(app.clone()).and_then(|c|configured(&c));
  let mut state=Self{bindings:loaded.clone().unwrap_or_else(|_|defaults()),registered:BTreeMap::new(),open:false,native_keys:native_keys_enabled(),capturing:false,ink_enabled:app.state::<crate::tool_windows::Runtime>().ink_generation()!=0,notes_enabled:app.state::<crate::tool_windows::Runtime>().notes_generation()!=0};
  let errors=match loaded{Ok(_)=>state.register(false),Err(e)=>vec![e]};state.report(app,errors);state
 }
 fn report(&self,app:&tauri::AppHandle,errors:Vec<String>){if let Ok(mut current)=app.state::<Host>().errors.lock(){*current=errors;}}
 fn clear(&mut self){for id in self.registered.keys(){if self.native_keys{let _=unsafe{UnregisterHotKey(None,*id)};}}self.registered.clear();}
 fn register(&mut self,open:bool)->Vec<String>{
  let mut errors=vec![];
  for (i,action) in ACTIONS.iter().enumerate(){let id=0x5100+i as i32;if (i>=3&&!open)||(*action=="ink"&&!self.ink_enabled)||(*action=="note"&&!self.notes_enabled){if self.registered.remove(&id).is_some()&&self.native_keys{let _=unsafe{UnregisterHotKey(None,id)};}continue}
   if self.registered.contains_key(&id){continue}let binding=&self.bindings[*action];
   let result=if !self.native_keys{Ok(())}else{unsafe{RegisterHotKey(None,id,HOT_KEY_MODIFIERS(binding.modifiers)|MOD_NOREPEAT,binding.key)}.map_err(|e|e.to_string())};
   match result{Ok(())=>{self.registered.insert(id,binding.clone());},Err(e)=>errors.push(format!("{} 快捷键被占用或无法注册：{e}",action))}
  }errors
 }
 pub fn action(&self,id:i32)->Option<&'static str>{self.registered.get(&id)?;ACTIONS.get((id-0x5100) as usize).copied()}
 pub fn tick(&mut self,app:&tauri::AppHandle,open:bool){
  let capturing=app.state::<Host>().capture.load(std::sync::atomic::Ordering::Relaxed)&&app.get_webview_window("manager").is_some_and(|w|w.is_focused().unwrap_or(false));
  if capturing{if !self.capturing{self.clear();}self.capturing=true;return}
  let ink_enabled=app.state::<crate::tool_windows::Runtime>().ink_generation()!=0;
  let notes_enabled=app.state::<crate::tool_windows::Runtime>().notes_generation()!=0;
  if open!=self.open||self.capturing||ink_enabled!=self.ink_enabled||notes_enabled!=self.notes_enabled{self.notes_enabled=notes_enabled;self.ink_enabled=ink_enabled;self.capturing=false;self.open=open;let errors=self.register(open);self.report(app,errors);}
  let pending=app.state::<Host>().pending.lock().map(|mut q|std::mem::take(&mut *q)).unwrap_or_default();
  for change in pending{
   if change.expected!=self.bindings{let _=change.reply.send(Err("快捷键配置已变化，请重新读取后修改".into()));continue}
   let previous=self.bindings.clone();self.clear();self.bindings=change.value.clone();
   // Probe scoped bindings as well, then release them while the board is closed.
   let errors=self.register(true);
   let result=if errors.is_empty(){crate::storage::save_shortcuts(app,&change.expected,&change.value)}else{Err(errors.join("\n"))};
   if result.is_err(){self.clear();self.bindings=previous;}
   let errors=self.register(open);self.report(app,errors);
   let _=change.reply.send(result.map(|_|self.bindings.clone()));
  }
 }
}
#[cfg(test)]mod tests{use super::*;
 #[test]
 fn disabling_ink_releases_only_its_real_key_and_reenable_respects_new_owner(){
  let bindings=ACTIONS.into_iter().enumerate().map(|(i,a)|(a.into(),Binding{modifiers:1+i as u32,key:134})).collect();
  let mut worker=Worker{bindings,registered:BTreeMap::new(),open:false,native_keys:true,capturing:false,ink_enabled:true,notes_enabled:true};
  assert!(worker.register(false).is_empty());
  worker.ink_enabled=false;
  assert!(worker.register(false).is_empty());
  assert_eq!(worker.action(0x5100),Some("note"));
  assert_eq!(worker.action(0x5101),Some("board"));
  assert_eq!(worker.action(0x5102),None);
  let (ready,wait)=std::sync::mpsc::channel();
  let (release,finish)=std::sync::mpsc::channel();
  let other=std::thread::spawn(move||{
   let registered=unsafe{RegisterHotKey(None,0x6222,HOT_KEY_MODIFIERS(3)|MOD_NOREPEAT,134)}.is_ok();
   ready.send(registered).unwrap();
   if registered{
    let _=finish.recv();
    unsafe{UnregisterHotKey(None,0x6222)}.unwrap();
   }
  });
  assert!(wait.recv().unwrap());
  worker.ink_enabled=true;
  assert_eq!(worker.register(false).len(),1);
  assert_eq!(worker.action(0x5102),None);
  release.send(()).unwrap();
  other.join().unwrap();
  assert!(worker.register(false).is_empty());
  assert_eq!(worker.action(0x5102),Some("ink"));
 }
 #[test]fn defaults_and_conflicts(){let mut b=defaults();assert!(validate(&b).is_ok());b.insert("board".into(),b["note"].clone());assert!(validate(&b).is_err());b=defaults();b.get_mut("note").unwrap().modifiers=0;assert!(validate(&b).is_err());}
 #[test]fn old_config_defaults_and_corrupt_explicit_error(){assert_eq!(configured(&serde_json::json!({})).unwrap(),defaults());assert!(configured(&serde_json::json!({"shortcuts":{}})).is_err());}
 #[test]fn native_registration_conflict_releases_only_own_keys(){
  // No input injection. F24 combinations never overlap the production defaults.
  let bindings=ACTIONS.into_iter().enumerate().map(|(i,a)|(a.into(),Binding{modifiers:1+(i as u32),key:135})).collect();
  let mut worker=Worker{bindings,registered:BTreeMap::new(),open:false,native_keys:true,capturing:false,ink_enabled:true,notes_enabled:true};
  assert!(worker.register(false).is_empty());assert_eq!(worker.registered.len(),3);assert!(worker.action(0x5103).is_none());
  assert!(std::thread::spawn(||unsafe{RegisterHotKey(None,0x6199,HOT_KEY_MODIFIERS(1)|MOD_NOREPEAT,135)}.is_err()).join().unwrap());
  assert!(worker.register(true).is_empty());assert_eq!(worker.registered.len(),7);assert!(worker.register(false).is_empty());assert_eq!(worker.registered.len(),3);
  drop(worker);assert!(std::thread::spawn(||{let ok=unsafe{RegisterHotKey(None,0x6199,HOT_KEY_MODIFIERS(1)|MOD_NOREPEAT,135)}.is_ok();if ok{let _=unsafe{UnregisterHotKey(None,0x6199)};}ok}).join().unwrap());
 }
}
