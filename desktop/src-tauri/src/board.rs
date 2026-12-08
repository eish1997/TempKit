use crate::storage;

use std::sync::{Mutex,Arc,atomic::{AtomicBool,Ordering}};
use tauri::Manager;
use serde::{Deserialize,Serialize};
use serde_json::{Value,json};
use windows::Win32::{Foundation::POINT,Graphics::Gdi::{CreateRectRgn,CreateRoundRectRgn,CombineRgn,SetWindowRgn,DeleteObject,HGDIOBJ,RGN_OR},UI::WindowsAndMessaging::{GetCursorPos,PeekMessageW,MSG,PM_REMOVE,WM_HOTKEY,MessageBoxW,MB_OK,MB_ICONERROR}};
#[derive(Clone,Copy,Deserialize,Serialize,Default,PartialEq)]
struct Rect{x:f64,y:f64,width:f64,height:f64}
impl Rect{fn contains(&self,x:f64,y:f64)->bool{x>=self.x&&y>=self.y&&x<=self.x+self.width&&y<=self.y+self.height}}
#[derive(Clone,Deserialize,Serialize,PartialEq)]
struct HoverTarget{id:String,rect:Rect}
#[derive(Clone,Deserialize,Serialize,Default,PartialEq)]
#[serde(rename_all="camelCase")]
struct View{open:bool,#[serde(default)]board_open:bool,#[serde(default)]shortcuts_open:bool,passthrough:bool,pinned:bool,#[serde(default)]interacting:bool,rects:Vec<Rect>,#[serde(default)]ink_controls:Vec<Rect>,#[serde(default)]visuals:Vec<Rect>,#[serde(default)]hover_targets:Vec<HoverTarget>,panel:Rect}
#[derive(Default)]
struct State{view:Mutex<View>,bridge:Mutex<Option<tauri::ipc::Channel<Value>>>,display:Mutex<String>,manager_height:Mutex<f64>,preset_draft_open:AtomicBool,cover_picker_open:AtomicBool,cursor_space:Mutex<(i32,i32,f64)>,quit_requested:AtomicBool,recovery_request:Mutex<Option<(String,std::sync::mpsc::Sender<Result<Value,String>>)>>,recovery_result:Mutex<Option<Value>>,layer_busy:AtomicBool,layer_mode:Mutex<Option<u8>>}
fn layer_mode(view:&View)->u8{if !view.board_open{0}else if view.passthrough{2}else{1}}
pub(crate) fn note_top_level(app:&tauri::AppHandle,requested:bool)->bool{app.try_state::<State>().and_then(|s|s.view.lock().ok().map(|v|layer_mode(&v)!=1&&requested)).unwrap_or(requested)}
pub(crate) fn refresh_window_regions(app:&tauri::AppHandle)->Result<(),String>{
 refresh_layers(app)?;
 if app.try_state::<crate::tool_windows::Runtime>().is_some_and(|runtime|runtime.ink_generation()!=0){
  crate::ink_windows::refresh_surface_regions(app)?;
 }
 Ok(())
}
pub(crate) fn refresh_layers(app:&tauri::AppHandle)->Result<(),String>{
 use windows::Win32::UI::WindowsAndMessaging::*;
 let Some(state)=app.try_state::<State>()else{return Ok(())};if state.layer_busy.swap(true,Ordering::SeqCst){return Ok(())}
 let result=(||{
  let mode={let view=state.view.lock().map_err(|e|e.to_string())?;layer_mode(&view)};let previous=*state.layer_mode.lock().map_err(|e|e.to_string())?;
  let set_level=|w:&tauri::WebviewWindow,top:bool|->Result<(),String>{let hwnd=w.hwnd().map_err(|e|e.to_string())?;let actual=unsafe{GetWindowLongW(hwnd,GWL_EXSTYLE)}as u32&WS_EX_TOPMOST.0!=0;if actual!=top{unsafe{SetWindowPos(hwnd,Some(if top{HWND_TOPMOST}else{HWND_NOTOPMOST}),0,0,0,0,SWP_NOACTIVATE|SWP_NOMOVE|SWP_NOSIZE)}.map_err(|e|e.to_string())?;}Ok(())};
  let Some(main)=app.get_webview_window("main")else{return Ok(())};set_level(&main,mode!=1)?;
  let preferences=crate::note_windows::top_preferences(app)?;let mut notes=vec![];
  for(id,requested)in preferences{if let Some(note)=app.get_webview_window(&id){set_level(&note,mode!=1&&requested)?;notes.push(note.hwnd().map_err(|e|e.to_string())?);}}
  if mode==2{crate::ink_occlusion::ensure_above(main.hwnd().map_err(|e|e.to_string())?,&notes)?;}
  if mode==1&&previous!=Some(mode){for(id,w)in app.webview_windows(){if (id=="main"||id.starts_with("note-"))&&w.is_focused().unwrap_or(false){unsafe{SetWindowPos(w.hwnd().map_err(|e|e.to_string())?,Some(HWND_TOP),0,0,0,0,SWP_NOACTIVATE|SWP_NOMOVE|SWP_NOSIZE)}.map_err(|e|e.to_string())?;break}}}
  *state.layer_mode.lock().map_err(|e|e.to_string())?=Some(mode);Ok(())
 })();state.layer_busy.store(false,Ordering::SeqCst);result
}
fn send(app:&tauri::AppHandle,value:Value){if let Ok(bridge)=app.state::<State>().bridge.lock(){if let Some(channel)=bridge.as_ref(){let _=channel.send(value);}};}
pub(crate) fn annotation_exclusions(app:&tauri::AppHandle)->Result<Vec<crate::geometry::Rect>,String>{let Some(window)=app.get_webview_window("main")else{return Ok(vec![])};if !window.is_visible().map_err(|e|e.to_string())?{return Ok(vec![])}let position=window.outer_position().map_err(|e|e.to_string())?;let scale=window.scale_factor().map_err(|e|e.to_string())?;Ok(app.state::<State>().view.lock().map_err(|e|e.to_string())?.ink_controls.iter().map(|r|crate::geometry::Rect{x:position.x as f64+r.x*scale,y:position.y as f64+r.y*scale,width:r.width*scale,height:r.height*scale}).collect())}
#[tauri::command]
fn board_subscribe(app:tauri::AppHandle,channel:tauri::ipc::Channel<Value>)->Result<(),String>{*app.state::<State>().bridge.lock().map_err(|e|e.to_string())?=Some(channel);Ok(())}
#[tauri::command]
fn board_view(window:tauri::WebviewWindow,view:View)->Result<(),String>{
 if window.label()!="main"{return Err("Main only".into())}
 if view.ink_controls.len()>4||view.rects.len()>16||view.visuals.len()>16384||view.hover_targets.len()>16384||view.hover_targets.iter().any(|t|t.id.len()>256)||view.rects.iter().chain(view.ink_controls.iter()).chain(view.visuals.iter()).chain(view.hover_targets.iter().map(|t|&t.rect)).chain(std::iter::once(&view.panel)).any(|r|![r.x,r.y,r.width,r.height].iter().all(|n|n.is_finite())||r.width<0.||r.height<0.){return Err("Invalid view bounds".into())}
 let previous=window.state::<State>().view.lock().map_err(|e|e.to_string())?.clone();
 if previous==view{return Ok(())}
 let hwnd=window.hwnd().map_err(|e|e.to_string())?;let scale=window.scale_factor().map_err(|e|e.to_string())?;
 if previous.full_region()!=view.full_region()||(!view.full_region()&&(previous.rects!=view.rects||previous.visuals!=view.visuals)){unsafe{if view.full_region(){if SetWindowRgn(hwnd,None,true)==0{return Err("Cannot expand native region".into())}}
 else{let region=CreateRectRgn(0,0,0,0);if region.0.is_null(){return Err("Cannot create region".into())}
 for r in view.rects.iter().chain(view.visuals.iter()){let part=CreateRectRgn((r.x*scale).floor() as i32,(r.y*scale).floor() as i32,((r.x+r.width)*scale).ceil() as i32,((r.y+r.height)*scale).ceil() as i32);if part.0.is_null(){let _=DeleteObject(HGDIOBJ(region.0));return Err("Cannot create region".into())}CombineRgn(Some(region),Some(region),Some(part),RGN_OR);let _=DeleteObject(HGDIOBJ(part.0));}
 if SetWindowRgn(hwnd,Some(region),true)==0{let _=DeleteObject(HGDIOBJ(region.0));return Err("Cannot apply region".into())}}
 }
 }
 let was_passthrough=window.state::<State>().view.lock().map_err(|e|e.to_string())?.passthrough;
 if was_passthrough&&!view.passthrough&&!crate::resource_commands::drag_active(){let _=window.set_focus();}
 if !diagnostic_mode().is_empty(){if let Ok(path)=std::env::var("QUICKGEN_DIAGNOSTIC_STATUS"){let _=std::fs::write(path,json!({"mode":diagnostic_mode(),"open":view.open,"passthrough":view.passthrough,"visualCount":view.visuals.len()}).to_string());}}
 let panel_visible=view.panel.width>0.&&view.panel.height>0.;
 *window.state::<State>().view.lock().map_err(|e|e.to_string())?=view;
 if !crate::resource_commands::drag_active()&&!window.is_visible().map_err(|e|e.to_string())?{window.show().map_err(|e|e.to_string())?;}
 if panel_visible{if previous.panel!=window.state::<State>().view.lock().map_err(|e|e.to_string())?.panel{position_manager(window.app_handle())?}}else if !window.state::<State>().preset_draft_open.load(Ordering::SeqCst)&&!window.state::<State>().cover_picker_open.load(Ordering::SeqCst){if let Some(child)=window.app_handle().get_webview_window("manager"){child.hide().map_err(|e|e.to_string())?}}refresh_window_regions(window.app_handle())?;let normal_board={let state=window.state::<State>();let view=state.view.lock().map_err(|e|e.to_string())?;view.board_open&&!view.passthrough};if (!previous.board_open||previous.passthrough)&&normal_board{window.set_focus().map_err(|e|e.to_string())?;refresh_window_regions(window.app_handle())?;}Ok(())
}
#[tauri::command]
fn board_diagnostic()->String{diagnostic_mode().to_string()}
#[tauri::command]
fn board_layers_probe(window:tauri::WebviewWindow)->Result<Value,String>{
 if window.label()!="main"||crate::runtime_paths::isolated().is_none()||diagnostic_mode()!="notes-rich-smoke"{return Err("isolated layer diagnostic only".into())}
 use windows::Win32::UI::WindowsAndMessaging::*;
 let app=window.app_handle();refresh_window_regions(app)?;let mode={let state=window.state::<State>();let view=state.view.lock().map_err(|e|e.to_string())?;layer_mode(&view)};
 let main=window.hwnd().map_err(|e|e.to_string())?;let note=app.webview_windows().into_iter().filter(|(id,w)|id.starts_with("note-")&&w.is_visible().unwrap_or(false)).min_by_key(|(id,_)|id.clone()).map(|(_,w)|w).ok_or("no visible layer note")?;let note_hwnd=note.hwnd().map_err(|e|e.to_string())?;
 let top=|hwnd|unsafe{GetWindowLongW(hwnd,GWL_EXSTYLE)}as u32&WS_EX_TOPMOST.0!=0;
 let raise=|hwnd|unsafe{SetWindowPos(hwnd,Some(HWND_TOP),0,0,0,0,SWP_NOACTIVATE|SWP_NOMOVE|SWP_NOSIZE)}.map_err(|e|e.to_string());
 if mode==1{if top(main)||top(note_hwnd){return Err("normal board/notes are not peers".into())}raise(main)?;refresh_window_regions(app)?;if !crate::ink_occlusion::above_owned(main,&[note_hwnd])?{return Err("normal board cannot rise above note".into())}raise(note_hwnd)?;refresh_window_regions(app)?;if !crate::ink_occlusion::above_owned(note_hwnd,&[main])?{return Err("normal note cannot rise above board".into())}}
 else if mode==2{raise(note_hwnd)?;refresh_window_regions(app)?;if !top(main)||!crate::ink_occlusion::above_owned(main,&[note_hwnd])?{return Err("preview board is below note".into())}}
 else{return Err("layer probe requires open board".into())}
 let mut ink_count=0;for(id,w)in app.webview_windows(){if id.starts_with("ink-")&&w.is_visible().unwrap_or(false){ink_count+=1;if !crate::ink_occlusion::above_owned(w.hwnd().map_err(|e|e.to_string())?,&[main,note_hwnd])?{return Err("ink is below board or note".into())}}}
 Ok(json!({"mode":mode,"normalPeers":mode==1,"previewAboveNote":mode==2,"inkWindowsAbove":ink_count,"physicalFocusTest":false}))
}
#[tauri::command]
fn board_shortcut_probe(window:tauri::WebviewWindow,x:f64,y:f64)->Result<Value,String>{
 if window.label()!="main"||crate::runtime_paths::isolated().is_none()||diagnostic_mode()!="notes-rich-smoke"{return Err("isolated shortcut diagnostic only".into())}
 let state=window.state::<State>();let view=state.view.lock().map_err(|e|e.to_string())?;
 Ok(json!({"view":*view,"ignore":view.ignore_at(x,y),"full":view.full_region()}))
}
#[tauri::command]
fn board_smoke_finish(app:tauri::AppHandle,result:Value)->Result<(),String>{
 if !matches!(diagnostic_mode(),"tool-protocol"|"generation-recovery"|"reliable-base"|"reliable-capacity"|"reliable-rehearsal"|"reliable-review"|"notes-capacity"|"notes-fault"|"notes-restart"|"notes-rich-smoke"|"notes-rich-capacity"){return Err("diagnostic only".into())}
 let root=crate::runtime_paths::isolated().ok_or("isolation required")?;
 std::fs::write(root.join("board-smoke-result.json"),serde_json::to_vec_pretty(&result).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
 if result["ok"]==true&&result["flushExit"]==true{request_quit(&app)}else{app.exit(if result["ok"]==true{0}else{1})}Ok(())
}
#[tauri::command]
fn board_capacity_progress(result:Value)->Result<(),String>{
 if !matches!(diagnostic_mode(),"generation-recovery"|"reliable-capacity"|"notes-capacity"|"notes-fault"|"notes-restart"|"notes-rich-smoke"|"notes-rich-capacity"){return Err("diagnostic only".into())}
 let root=crate::runtime_paths::isolated().ok_or("isolation required")?;
 if diagnostic_mode()=="generation-recovery"{use std::io::Write;let mut f=std::fs::OpenOptions::new().append(true).create(true).open(root.join("generation-progress.jsonl")).map_err(|e|e.to_string())?;writeln!(f,"{}",result).map_err(|e|e.to_string())?;}
 std::fs::write(root.join("capacity-progress.json"),serde_json::to_vec_pretty(&result).map_err(|e|e.to_string())?).map_err(|e|e.to_string())
}
#[tauri::command]
fn board_probe(elapsed:f64){if elapsed.is_finite()&&elapsed>=0.{diagnostic_record(json!({"ipcRoundtripMs":elapsed}));}}
fn diagnostic_record(value:Value){if diagnostic_mode().is_empty(){return}if let Ok(path)=std::env::var("QUICKGEN_DIAGNOSTIC_STATUS"){use std::io::Write;if let Ok(mut f)=std::fs::OpenOptions::new().append(true).create(true).open(std::path::Path::new(&path).with_extension("timings.jsonl")){let _=writeln!(f,"{}",value);}}}
#[tauri::command]
fn board_quit(app:tauri::AppHandle){request_quit(&app)}
pub(crate) fn request_quit(app:&tauri::AppHandle){
 // A page that never subscribed cannot acknowledge a flush (e.g. a WebView error page).
 // Once subscribed, retain the full save barrier; never time out and discard edits.
 let subscribed=app.state::<State>().bridge.lock().map(|b|b.is_some()).unwrap_or(true);
 if !subscribed{app.exit(0);return}
 app.state::<State>().quit_requested.store(true,Ordering::Relaxed);send(app,json!({"type":"flush-and-quit"}));
}
pub(crate) fn request_update_quit(app:&tauri::AppHandle)->Result<(),String>{
 let state=app.state::<State>();
 if !state.bridge.lock().map_err(|e|e.to_string())?.is_some(){return Err("主面板尚未准备好保存，请稍后重试".into())}
 if state.quit_requested.compare_exchange(false,true,Ordering::SeqCst,Ordering::SeqCst).is_err(){return Err("已有退出请求，请等待保存完成".into())}
 send(app,json!({"type":"flush-and-quit"}));Ok(())
}
pub(crate) fn cancel_update_quit(app:&tauri::AppHandle){app.state::<State>().quit_requested.store(false,Ordering::SeqCst);}
pub(crate) fn is_quitting(app:&tauri::AppHandle)->bool{app.state::<State>().quit_requested.load(Ordering::SeqCst)}
#[tauri::command]
async fn board_quit_saved(window:tauri::WebviewWindow)->Result<(),String>{
 if window.label()!="main"||!window.state::<State>().quit_requested.load(Ordering::Relaxed){return Err("No pending main-board exit".into())}
 crate::online_tools::ensure_idle()?;
 crate::resource_commands::image_shutdown(window.clone()).await?;
 window.state::<State>().quit_requested.store(false,Ordering::Relaxed);
 if crate::updates::requested(window.app_handle()){
  let result=async {
   crate::resource_commands::recovery_export(window.clone()).await?;
   crate::updates::install_after_save(window.app_handle())
  }.await;
  if let Err(error)=result{
   let error=match crate::resource_commands::image_resume(window.clone()).await{Ok(_)=>error,Err(resume)=>format!("{error}；任务恢复失败：{resume}")};
   crate::updates::failed(window.app_handle(),&error);return Err(error)
  }
 }
 window.app_handle().exit(0);Ok(())
}
#[tauri::command]
fn board_drag_exports_open(window:tauri::WebviewWindow)->Result<(),String>{
 if !matches!(window.label(),"main"|"manager"){return Err("main or manager only".into())}
 let base=crate::runtime_paths::data(window.app_handle())?.join("resource-store");
 let _base_guard=quickgen_desktop::resources::guard_export_directory(&base)?;
 let path=base.join("drag-exports");let _guard=quickgen_desktop::resources::guard_export_directory(&path)?;
 std::process::Command::new("explorer.exe").arg(path).spawn().map_err(|e|e.to_string())?;Ok(())
}
#[tauri::command]
fn board_recovery_open(window:tauri::WebviewWindow,directory:String)->Result<(),String>{
 if !matches!(window.label(),"main"|"manager"){return Err("main or manager only".into())}
 let base=crate::runtime_paths::data(window.app_handle())?.join("resource-store").join("recovery-exports").canonicalize().map_err(|e|e.to_string())?;
 let path=std::path::PathBuf::from(directory).canonicalize().map_err(|e|e.to_string())?;
 if path.parent()!=Some(base.as_path())||!path.join("manifest.json").is_file(){return Err("not a completed recovery export".into())}
 std::process::Command::new("explorer.exe").arg(path).spawn().map_err(|e|e.to_string())?;Ok(())
}
#[tauri::command]
fn set_preset_draft_open(window:tauri::WebviewWindow,open:bool)->Result<(),String>{
 if window.label()=="library"{return Ok(())}
 if window.label()!="manager"{return Err("manager only".into())}
 window.state::<State>().preset_draft_open.store(open,Ordering::SeqCst);Ok(())
}
#[tauri::command]
fn set_cover_picker_open(window:tauri::WebviewWindow,open:bool)->Result<(),String>{
 if window.label()=="library"{if !open{window.set_focus().map_err(|e|e.to_string())?;}return Ok(())}
 if window.label()!="manager"{return Err("仅预设管理窗口可操作封面选择器".into())}
 let was_open=window.state::<State>().cover_picker_open.swap(open,Ordering::SeqCst);
 if open||was_open{
  if !window.is_visible().map_err(|e|e.to_string())?{window.show().map_err(|e|e.to_string())?;}
  if !open{window.set_focus().map_err(|e|e.to_string())?;}
 }
 Ok(())
}
#[tauri::command]
fn board_group_focused(app:tauri::AppHandle)->bool{app.state::<State>().cover_picker_open.load(Ordering::SeqCst)||app.webview_windows().iter().any(|(label,w)|(label=="main"||label=="manager"||label.starts_with("note-")||label.starts_with("ink-"))&&w.is_focused().unwrap_or(false))}
#[tauri::command]
async fn manager_recovery_request(window:tauri::WebviewWindow,request_id:String)->Result<Value,String>{
 if window.label()!="manager"||request_id.is_empty()||request_id.len()>128{return Err("invalid recovery request".into())}
 let (tx,rx)=std::sync::mpsc::channel();
 {
  let state=window.state::<State>();let mut pending=state.recovery_request.lock().map_err(|e|e.to_string())?;
  if pending.is_some(){return Err("恢复副本正在生成，请稍后再查看".into())}
  let bridge=state.bridge.lock().map_err(|e|e.to_string())?;let channel=bridge.as_ref().ok_or("主画板尚未就绪")?;
  *pending=Some((request_id.clone(),tx));
  if let Err(error)=channel.send(json!({"type":"recovery-export","requestId":request_id})){*pending=None;return Err(error.to_string())}
 }
 tauri::async_runtime::spawn_blocking(move||rx.recv().map_err(|_|"恢复结果通道已关闭".to_string())?).await.map_err(|e|e.to_string())?
}
#[tauri::command]
fn board_recovery_complete(window:tauri::WebviewWindow,request_id:String,result:Option<Value>,error:Option<String>)->Result<(),String>{
 if window.label()!="main"{return Err("main only".into())}
 let state=window.state::<State>();let mut pending=state.recovery_request.lock().map_err(|e|e.to_string())?;
 if pending.as_ref().map(|p|p.0.as_str())!=Some(request_id.as_str()){return Err("obsolete recovery response".into())}
 *state.recovery_result.lock().map_err(|e|e.to_string())?=Some(json!({"requestId":request_id,"result":result,"error":error}));
 complete_recovery(&mut pending,&request_id,result,error)
}
fn complete_recovery(pending:&mut Option<(String,std::sync::mpsc::Sender<Result<Value,String>>)>,request_id:&str,result:Option<Value>,error:Option<String>)->Result<(),String>{
 if pending.as_ref().map(|p|p.0.as_str())!=Some(request_id){return Err("obsolete recovery response".into())}
 if let Some((_,sender))=pending.take(){let response=match(error,result){(Some(error),_)=>Err(error),(None,Some(result))=>Ok(result),_=>Err("恢复未返回结果".into())};let _=sender.send(response);}Ok(())
}
#[tauri::command]
fn manager_recovery_status(window:tauri::WebviewWindow)->Result<Value,String>{
 if window.label()!="manager"{return Err("manager only".into())}
 let state=window.state::<State>();let pending=state.recovery_request.lock().map_err(|e|e.to_string())?;
 Ok(json!({"pending":pending.is_some(),"last":state.recovery_result.lock().map_err(|e|e.to_string())?.clone()}))
}
#[tauri::command]
fn manager_page_size(window:tauri::WebviewWindow,compact:bool)->Result<(),String>{
 if window.label()=="library"{return Ok(())}
 if window.label()!="manager"{return Err("manager only".into())}
 crate::shortcuts::release_capture(window.app_handle());
 *window.state::<State>().manager_height.lock().map_err(|e|e.to_string())?=if compact{344.}else{440.};position_manager(window.app_handle())
}
fn position_manager(app:&tauri::AppHandle)->Result<(),String>{
 let Some(child)=app.get_webview_window("manager")else{return Ok(())};let main=app.get_webview_window("main").ok_or("No main")?;let scale=main.scale_factor().map_err(|e|e.to_string())?;let origin=main.inner_position().map_err(|e|e.to_string())?;let size=main.inner_size().map_err(|e|e.to_string())?;let panel=app.state::<State>().view.lock().map_err(|e|e.to_string())?.panel;
 if panel.width<=0.||panel.height<=0.{return Ok(())}
 let desired=*app.state::<State>().manager_height.lock().map_err(|e|e.to_string())?;
 let settings=child.url().map_err(|e|e.to_string())?.query_pairs().any(|(k,v)|k=="mode"&&v=="settings");
 let placed=crate::geometry::adjacent(crate::geometry::Rect{x:0.,y:0.,width:size.width as f64/scale,height:size.height as f64/scale},crate::geometry::Rect{x:panel.x,y:panel.y,width:panel.width,height:panel.height},if settings{520.}else if desired>=440.{360.}else{308.},if desired>0.{desired}else{344.});
 child.set_size(tauri::LogicalSize::new(placed.width,placed.height)).map_err(|e|e.to_string())?;child.set_position(tauri::PhysicalPosition::new(origin.x+(placed.x*scale) as i32,origin.y+(placed.y*scale) as i32)).map_err(|e|e.to_string())?;
 unsafe{let region=CreateRoundRectRgn(0,0,(placed.width*scale).round() as i32+1,(placed.height*scale).round() as i32+1,(12.*scale).round() as i32,(12.*scale).round() as i32);if region.0.is_null(){return Err("Cannot create utility region".into())}if SetWindowRgn(child.hwnd().map_err(|e|e.to_string())?,Some(region),true)==0{let _=DeleteObject(HGDIOBJ(region.0));return Err("Cannot shape utility panel".into())}}Ok(())
}
#[tauri::command]
fn close_manager(app:tauri::AppHandle,window:tauri::WebviewWindow)->Result<(),String>{if window.label()=="library"{return window.hide().map_err(|e|e.to_string())}app.state::<State>().cover_picker_open.store(false,Ordering::SeqCst);if let Some(w)=app.get_webview_window("manager"){w.hide().map_err(|e|e.to_string())?}if let Some(w)=app.get_webview_window("main"){let _=w.set_focus();}Ok(())}
#[tauri::command]
fn show_manager(app:tauri::AppHandle)->Result<(),String>{position_manager(&app)?;let w=app.get_webview_window("manager").ok_or("No manager")?;w.show().map_err(|e|e.to_string())?;w.set_focus().map_err(|e|e.to_string())}
#[tauri::command]
fn library_drag_position(window:tauri::WebviewWindow)->Result<Option<(i32,i32)>,String>{
 use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState,VK_LBUTTON,VK_ESCAPE};
 if window.label()!="library"{return Err("仅资产库可检测拖放".into())}
 if unsafe{GetAsyncKeyState(i32::from(VK_LBUTTON.0))}>=0 || unsafe{GetAsyncKeyState(i32::from(VK_ESCAPE.0))}<0{return Ok(None)}
 let origin=window.inner_position().map_err(|e|e.to_string())?;
 let size=window.inner_size().map_err(|e|e.to_string())?;
 let mut cursor=POINT::default();unsafe{GetCursorPos(&mut cursor)}.map_err(|e|e.to_string())?;
 let (x,y)=(cursor.x-origin.x,cursor.y-origin.y);
 Ok((x<0||y<0||x>=size.width as i32||y>=size.height as i32).then_some((x,y)))
}
#[tauri::command]
fn library_place_preset(window:tauri::WebviewWindow,preset:String,x:f64,y:f64)->Result<(),String>{
 if window.label()!="library" || preset.is_empty() || !x.is_finite() || !y.is_finite(){return Err("无效的资产库拖放".into())}
 let board=window.app_handle().get_webview_window("main").ok_or("画板尚未就绪")?;
 let source=window.inner_position().map_err(|e|e.to_string())?;
 let origin=board.inner_position().map_err(|e|e.to_string())?;
 let state=window.state::<State>();
 let bridge=state.bridge.lock().map_err(|e|e.to_string())?;
 bridge.as_ref().ok_or("画板尚未就绪")?.send(json!({"type":"library-place-preset","preset":preset,"x":source.x as f64-origin.x as f64+x,"y":source.y as f64-origin.y as f64+y})).map_err(|e|e.to_string())
}
#[tauri::command]
async fn open_manager(app:tauri::AppHandle,mode:String,preset_id:Option<String>)->Result<(),String>{
 if mode=="library"{
  let w=if let Some(w)=app.get_webview_window("library"){w}else{
   let builder=tauri::WebviewWindowBuilder::new(&app,"library",tauri::WebviewUrl::App("manager.html?mode=library".into())).title("TempKit · 资产库").decorations(false).inner_size(880.,600.).min_inner_size(540.,360.).resizable(true).center();
   let builder=if let Some(root)=crate::runtime_paths::isolated(){builder.data_directory(root.join("webview"))}else{builder};
   builder.build().map_err(|e|e.to_string())?
  };
  w.unminimize().map_err(|e|e.to_string())?;w.show().map_err(|e|e.to_string())?;return w.set_focus().map_err(|e|e.to_string())
 }
 if app.state::<State>().preset_draft_open.load(Ordering::SeqCst){if let Some(w)=app.get_webview_window("manager"){w.show().map_err(|e|e.to_string())?;return w.set_focus().map_err(|e|e.to_string())}}
 app.state::<State>().cover_picker_open.store(false,Ordering::SeqCst);
 if !["add","gateway","settings","binding"].contains(&mode.as_str()){return Err("Invalid mode".into())}
 let suffix=if mode=="binding"{let id=preset_id.as_deref().filter(|id|!id.is_empty()&&id.len()<=256).ok_or("preset ID required")?;format!("&presetId={}",url::form_urlencoded::byte_serialize(id.as_bytes()).collect::<String>())}else{String::new()};
 *app.state::<State>().manager_height.lock().map_err(|e|e.to_string())?=if mode=="add"{368.}else{440.};
 if let Some(w)=app.get_webview_window("manager"){w.hide().map_err(|e|e.to_string())?;let url=w.url().map_err(|e|e.to_string())?.join(&format!("manager.html?mode={mode}{suffix}")).map_err(|e|e.to_string())?;w.navigate(url).map_err(|e|e.to_string())?;}
 else{let builder=tauri::WebviewWindowBuilder::new(&app,"manager",tauri::WebviewUrl::App(format!("manager.html?mode={mode}{suffix}").into())).title("TempKit · 能力管理");let builder=if let Some(root)=crate::runtime_paths::isolated(){builder.data_directory(root.join("webview"))}else{builder};builder.inner_size(308.,344.).decorations(false).transparent(true).shadow(false).resizable(false).always_on_top(true).skip_taskbar(true).visible(false).build().map_err(|e|e.to_string())?;}
 position_manager(&app)
}
fn display(app:&tauri::AppHandle)->Result<(),String>{let monitor=app.primary_monitor().map_err(|e|e.to_string())?.or_else(||app.available_monitors().ok()?.into_iter().next()).ok_or("No monitor")?;let area=monitor.work_area();let key=format!("{:?}|{}",area,monitor.scale_factor());let state=app.state::<State>();let mut old=state.display.lock().map_err(|e|e.to_string())?;if *old!=key{let w=app.get_webview_window("main").ok_or("No main")?;w.set_position(area.position).map_err(|e|e.to_string())?;w.set_size(area.size).map_err(|e|e.to_string())?;*state.cursor_space.lock().map_err(|e|e.to_string())?=(area.position.x,area.position.y,monitor.scale_factor());state.view.lock().map_err(|e|e.to_string())?.rects.clear();position_manager(app)?;send(app,json!({"type":"display"}));*old=key;}Ok(())}
fn show_from_tray(app:&tauri::AppHandle){
 // Only board_view may reveal the initial window, after applying its native region.
 // Revealing it earlier exposes an opaque, work-area-sized browser error page.
 if let Some(w)=app.get_webview_window("main"){if w.is_visible().unwrap_or(false){let _=w.set_focus();}}
 send(app,json!({"type":"show-panel"}));
}
fn setup_tray(app:&tauri::App)->tauri::Result<()>{
 use tauri::{menu::{Menu,MenuItem},tray::{TrayIconBuilder,TrayIconEvent,MouseButton,MouseButtonState}};
 let show=MenuItem::with_id(app,"show-panel","打开面板",true,None::<&str>)?;
 let quit=MenuItem::with_id(app,"quit","退出 TempKit",true,None::<&str>)?;
 let recovery=MenuItem::with_id(app,"recovery-export","保存恢复副本",true,None::<&str>)?;
 let menu=Menu::with_items(app,&[&show,&recovery,&quit])?;
 let mut builder=TrayIconBuilder::with_id("quickgen").tooltip("TempKit").menu(&menu).show_menu_on_left_click(false);
 if let Some(icon)=app.default_window_icon(){builder=builder.icon(icon.clone());}
 builder.on_menu_event(|app,event|match event.id.as_ref(){"show-panel"=>show_from_tray(app),"recovery-export"=>send(app,json!({"type":"recovery-export"})),"quit"=>request_quit(app),_=>{}})
 .on_tray_icon_event(|tray,event|{if matches!(event,TrayIconEvent::Click{button:MouseButton::Left,button_state:MouseButtonState::Up,..}){show_from_tray(tray.app_handle());}}).build(app)?;
 Ok(())
}
pub fn run(){let context=tauri::tauri_build_context!();let stop=Arc::new(AtomicBool::new(false));let worker_stop=stop.clone();
 let built=tauri::Builder::default().plugin(tauri_plugin_updater::Builder::new().build()).manage(crate::updates::Host::default()).manage(crate::tool_windows::Runtime::default()).register_uri_scheme_protocol("qgtool",crate::tool_windows::serve).register_uri_scheme_protocol("qgpanel",crate::tool_windows::serve_panel).manage(crate::ink_windows::InkHost::default()).manage(crate::note_windows::FlushState::default()).manage(State::default()).manage(crate::shortcuts::Host::default()).manage(crate::resource_commands::ResourceHost::default()).setup(move|app|{
 app.manage(crate::codex_pipe::CostProposal::default());
 app.manage(crate::codex_selection::SelectionHost::default());
 app.manage(crate::codex_pipe::Pairings::default());
 crate::codex_pipe::start(app.handle())?;
 for id in [crate::tool_registry::ToolId::Ink,crate::tool_registry::ToolId::Notes]{
  app.state::<crate::tool_windows::Runtime>().restore(app.handle(),id)?;
 }
 let builder=tauri::WebviewWindowBuilder::new(app,"main",tauri::WebviewUrl::App(if diagnostic_mode()=="static-webview"{"diagnostic-static.html"}else{"board.html"}.into())).title("TempKit");let builder=if let Some(root)=crate::runtime_paths::isolated(){builder.data_directory(root.join("webview"))}else{builder};builder.transparent(true).decorations(false).shadow(false).resizable(false).always_on_top(true).skip_taskbar(true).visible(false).build()?;
 quickgen_desktop::overlay_window::install(app.get_webview_window("main").ok_or("No main")?.hwnd()?)?;
 setup_tray(app)?;
 crate::updates::start(app.handle());
 display(app.handle())?;
 let handle=app.handle().clone();let(tx,rx)=std::sync::mpsc::sync_channel(1);
 std::thread::spawn(move||{let mut keys=crate::shortcuts::Worker::new(&handle);let _=tx.send(Ok::<(),String>(()));let mut tick=0;let mut ignored=false;let mut last_hover=None;
 while !worker_stop.load(Ordering::Relaxed){let mut msg=MSG::default();while unsafe{PeekMessageW(&mut msg,None,0,0,PM_REMOVE)}.as_bool(){if msg.message==WM_HOTKEY&&!crate::resource_commands::drag_active(){if let Some(action)=keys.action(msg.wParam.0 as i32){send(&handle,json!({"type":"shortcut","action":action}));}}}
 let view=handle.state::<State>().view.lock().map(|v|v.clone()).unwrap_or_default();
 keys.tick(&handle,view.shortcuts_open);
 if view.open&&view.passthrough||ignored {
  if let Some(w)=handle.get_webview_window("main"){let mut p=POINT::default();if unsafe{GetCursorPos(&mut p)}.is_ok(){
   let (ox,oy,scale)=*handle.state::<State>().cursor_space.lock().unwrap();
   if scale>0.{let x=(p.x-ox) as f64/scale;let y=(p.y-oy) as f64/scale;let ignore=if matches!(diagnostic_mode(),"fixed-pass"|"static-webview"){view.open&&view.passthrough}else{view.ignore_at(x,y)};
    if ignore!=ignored&&w.set_ignore_cursor_events(ignore).is_ok(){ignored=ignore;}
    if view.open&&view.passthrough&&!matches!(diagnostic_mode(),"no-hover"|"fixed-pass"|"static-webview"){let hits=view.hover_at(x,y);if hover_changed(&mut last_hover,&hits){send(&handle,json!({"type":"hover","ids":hits}));}}else{last_hover=None;}
   }
  }}
 }else{last_hover=None;}

 tick+=1;if tick%6==0&&tick<60&&handle.state::<crate::tool_windows::Runtime>().ink_generation()!=0{crate::ink_windows::queue_region_refresh(&handle);}if tick>=60{tick=0;let h=handle.clone();let queued=std::time::Instant::now();let _=handle.run_on_main_thread(move||{diagnostic_record(json!({"nativeQueueMs":queued.elapsed().as_secs_f64()*1000.}));if let Err(e)=display(&h){send(&h,json!({"type":"error","message":e}));}if let Err(e)=crate::ink_windows::refresh(&h){crate::ink_windows::emergency_stop(&h);send(&h,json!({"type":"error","message":e}));}});}
 std::thread::sleep(std::time::Duration::from_millis(16));}
 });rx.recv().map_err(|e|e.to_string())??;Ok(())
 }).on_window_event(|window,event|{if window.label()=="library"{if let tauri::WindowEvent::CloseRequested{api,..}=event{api.prevent_close();let _=window.hide();return;}}if (window.label().starts_with("qgtool-") || window.label().starts_with("ink-qgtool-")) && matches!(event,tauri::WindowEvent::Destroyed){let _=window.state::<crate::tool_windows::Runtime>().revoke(window.label());}if window.label().starts_with("ink-"){if let tauri::WindowEvent::CloseRequested{api,..}=event{api.prevent_close();crate::ink_windows::emergency_stop(window.app_handle());return;}if matches!(event,tauri::WindowEvent::Destroyed){crate::ink_windows::forget_window(window.app_handle(),window.label());}}if !window.label().starts_with("ink-")&&matches!(event,tauri::WindowEvent::Moved(_)|tauri::WindowEvent::Resized(_)|tauri::WindowEvent::ScaleFactorChanged{..}|tauri::WindowEvent::Focused(_)){if let Err(error)=refresh_window_regions(window.app_handle()){crate::ink_windows::emergency_stop(window.app_handle());send(window.app_handle(),json!({"type":"error","message":error}));}}if matches!(event,tauri::WindowEvent::Focused(false)){send(window.app_handle(),json!({"type":"group-blur","window":window.label()}));}if window.label()!="main"{return}if let tauri::WindowEvent::CloseRequested{api,..}=event{api.prevent_close();request_quit(window.app_handle());return}if let tauri::WindowEvent::DragDrop(event)=event{let payload=match event{tauri::DragDropEvent::Enter{paths,position}=>json!({"type":"enter","paths":paths,"position":position}),tauri::DragDropEvent::Over{position}=>json!({"type":"over","position":position}),tauri::DragDropEvent::Drop{paths,position}=>json!({"type":"drop","paths":paths,"position":position}),tauri::DragDropEvent::Leave=>json!({"type":"leave"}),_=>return};send(window.app_handle(),payload);}})
 .invoke_handler(crate::tool_windows::restricted(tauri::generate_handler![crate::tool_windows::tools_panel_styles,
  crate::tool_install::tools_uninstall,
  crate::online_tools::tools_refresh_catalog,
  crate::online_tools::tools_download_install,
  crate::tool_registry::tools_order,
  crate::bookmarks::tools_add_bookmarks,
  crate::bookmarks::tools_launch_bookmarks,
  crate::bookmarks::tools_bookmark_panel,
  crate::external_tools::tools_add_arke,
  crate::external_tools::tools_launch_arke,
  crate::tool_windows::tools_flush,
  crate::tool_install::tools_set_enabled,
  crate::tool_install::tools_install_package,
  crate::tool_install::tools_replace_local_build,
  crate::tool_windows::tool_theme,
  crate::tool_windows::tool_context,
  crate::official_tools::tools_inspect_package,
  crate::tool_registry::tools_read,
  crate::tool_registry::tools_set_entry_visible,
  crate::ink_windows::ink_color,
  crate::shortcuts::shortcuts_capture,
  crate::shortcuts::shortcuts_read,
  crate::shortcuts::shortcuts_save,
  crate::note_windows::note_focus_recent,
  crate::ink_windows::ink_clear,
  crate::ink_windows::ink_subscribe,
  crate::ink_windows::ink_report_error,
  crate::ink_windows::ink_snapshot,
  crate::ink_windows::ink_ready,
  crate::ink_windows::ink_mutate,
  crate::ink_windows::ink_style,
  crate::ink_windows::ink_flush_ack,
  crate::ink_windows::ink_set_active,
  manager_recovery_status,
  manager_recovery_request,
  board_recovery_complete,
  manager_page_size,
  crate::codex_pipe::codex_cost_proposal,
  crate::resource_commands::confirm_cost_rule,
  crate::resource_commands::image_budget,
  crate::resource_commands::image_storage,
  crate::resource_commands::gateway_image_binding,
  crate::resource_commands::gateway_unbind_preset,
  crate::resource_commands::gateway_bind_preset,
  crate::resource_commands::image_retry_save,
  crate::resource_commands::gateway_probe,
  crate::resource_commands::gateway_connections,
  crate::resource_commands::gateway_configure,
  crate::resource_commands::gateway_revoke,
  crate::resource_commands::gateway_rotate,
  crate::resource_commands::resource_copy_image,
  crate::resource_commands::preset_external_target,
  crate::resource_commands::preset_drag_out,
  crate::resource_commands::resource_drag_out,
  crate::note_windows::notes_rehome,
  crate::note_windows::note_drag,
  crate::note_windows::note_resize,
  crate::note_windows::note_set_tab_regions,
  crate::note_windows::notes_present,
  crate::note_windows::note_set_resident,
  crate::note_windows::note_report_error,
  crate::note_windows::note_delete,
  crate::note_windows::note_restore,
  crate::note_windows::note_set_top,
  crate::note_windows::note_save_geometry,
  crate::note_windows::notes_release,
  crate::note_windows::notes_flush,
  crate::note_windows::note_flush_ack,
  crate::note_windows::note_open,
  crate::note_windows::note_ready,
  crate::note_windows::note_hide,
  crate::resource_commands::notes_list,
  crate::resource_commands::note_create,
  crate::resource_commands::note_get,
  crate::resource_commands::note_patch,
  crate::resource_commands::recovery_export,
  crate::resource_commands::storage_status,
  crate::resource_commands::migration_activate,
  crate::resource_commands::resource_import,
  crate::resource_commands::preset_model_choices,
  crate::resource_commands::register_preset_binding,
  crate::resource_commands::preset_edit,
  crate::resource_commands::preset_reference_preview,
  crate::resource_commands::add_reference_preset,
  crate::resource_commands::scene_snapshot,
  crate::resource_commands::node_reference_preview,
  crate::resource_commands::scene_place_preset,
  crate::resource_commands::scene_save,
  crate::resource_commands::scene_place_output,
  crate::resource_commands::task_feed,
  crate::resource_commands::task_control,
  crate::resource_commands::task_submit,
  crate::resource_commands::task_snapshot,
  crate::resource_commands::migration_verify,
  crate::resource_commands::migration_prepare,
  crate::resource_commands::resource_read,
  crate::codex_selection::codex_selection_reply,
  crate::codex_pipe::codex_board_id,
  crate::codex_pipe::codex_pair_isolated,
  crate::codex_pipe::codex_pair,
  crate::codex_pipe::codex_connections,
  crate::codex_pipe::codex_disconnect,
  crate::updates::updates_read,crate::updates::updates_check,crate::updates::updates_restart,crate::updates::updates_preference,crate::updates::updates_save_failed,
  board_subscribe,
  board_view,
  board_diagnostic,
  board_quit,
  board_quit_saved,
  board_recovery_open,
  board_drag_exports_open,
  board_group_focused,
  set_cover_picker_open,
  set_preset_draft_open,
  crate::resource_commands::read_image,
  storage::load_config,
  crate::asset_library::asset_directory,
  crate::asset_library::asset_double_click_ms,
  storage::asset_edit_tag,
  storage::save_config,
  storage::add_ability,
  storage::update_panel_card,
  library_drag_position,
  library_place_preset,
  open_manager,
  show_manager,
  close_manager,
  #[cfg(feature="desktop-diagnostics")] crate::tool_windows::tools_protocol_probe,
  #[cfg(feature="desktop-diagnostics")] crate::ink_windows::ink_diagnostic,
  #[cfg(feature="desktop-diagnostics")] crate::ink_windows::ink_diagnostic_render,
  #[cfg(feature="desktop-diagnostics")] crate::resource_commands::generation_test,
  #[cfg(feature="desktop-diagnostics")] crate::resource_commands::notes_test_fault,
  #[cfg(feature="desktop-diagnostics")] crate::note_windows::notes_test_reload,
  #[cfg(feature="desktop-diagnostics")] crate::note_windows::note_capacity_subscribe,
  #[cfg(feature="desktop-diagnostics")] crate::note_windows::notes_capacity_edit,
  #[cfg(feature="desktop-diagnostics")] crate::note_windows::note_capacity_ack,
  #[cfg(feature="desktop-diagnostics")] crate::note_windows::notes_capacity_windows,
  #[cfg(feature="desktop-diagnostics")] crate::resource_commands::review_archive_fault,
  #[cfg(feature="desktop-diagnostics")] board_layers_probe,
  #[cfg(feature="desktop-diagnostics")] board_shortcut_probe,
  #[cfg(feature="desktop-diagnostics")] board_capacity_progress,
  #[cfg(feature="desktop-diagnostics")] board_smoke_finish,
  #[cfg(feature="desktop-diagnostics")] board_probe])).build(context);
 let app=match built{Ok(a)=>a,Err(e)=>{stop.store(true,Ordering::Relaxed);unsafe{let _=MessageBoxW(None,&windows::core::HSTRING::from(format!("画板未启动：{e}")),windows::core::w!("TempKit"),MB_OK|MB_ICONERROR);}return}};
 app.run(move|_,event|{if matches!(event,tauri::RunEvent::Exit){stop.store(true,Ordering::Relaxed)}});
}

#[cfg(feature="desktop-diagnostics")]
pub(crate) fn diagnostic_mode()->&'static str{static MODE:std::sync::OnceLock<String>=std::sync::OnceLock::new();MODE.get_or_init(||std::env::var("QUICKGEN_DIAGNOSTIC").unwrap_or_default()).as_str()}
#[cfg(not(feature="desktop-diagnostics"))]
pub(crate) fn diagnostic_mode()->&'static str{""}

fn hover_changed(last:&mut Option<Vec<String>>,hits:&[String])->bool{if last.as_deref()==Some(hits){false}else{*last=Some(hits.to_vec());true}}

impl View{fn hover_at(&self,x:f64,y:f64)->Vec<String>{if !self.open||!self.passthrough{return vec![]}self.hover_targets.iter().filter(|t|t.rect.contains(x,y)).map(|t|t.id.clone()).collect()}
fn region_for(&self,crop:bool)->bool{self.open&&(!self.passthrough||self.interacting||!crop)}
fn full_region(&self)->bool{self.region_for(true)}
fn ignore_at(&self,x:f64,y:f64)->bool{self.open&&self.passthrough&&!self.interacting&&!self.rects.iter().any(|r|r.contains(x,y))&&!self.hover_targets.iter().any(|t|t.rect.contains(x,y))}}
#[cfg(test)]mod tests{
 use super::*;
 #[test]fn layer_modes_distinguish_panel_normal_and_preview_independent_of_shortcut_scope(){let mut view=View::default();assert_eq!(layer_mode(&view),0);view.board_open=true;assert_eq!(layer_mode(&view),1);view.shortcuts_open=false;assert_eq!(layer_mode(&view),1);view.passthrough=true;assert_eq!(layer_mode(&view),2);view.board_open=false;assert_eq!(layer_mode(&view),0);}
 #[cfg(not(feature="desktop-diagnostics"))]
 #[test]fn release_has_no_diagnostic_mode(){assert_eq!(diagnostic_mode(),"");}

 #[test]fn passthrough_region_excludes_empty_desktop_but_keeps_visuals_separate_from_controls(){let mut v=View{open:true,passthrough:true,visuals:vec![Rect{x:100.,y:100.,width:180.,height:140.}],rects:vec![Rect{x:0.,y:0.,width:20.,height:80.}],..View::default()};assert!(!v.region_for(true));assert!(v.ignore_at(120.,120.));assert!(!v.ignore_at(10.,10.));v.interacting=true;assert!(v.region_for(true));assert!(!v.ignore_at(120.,120.));v.interacting=false;v.passthrough=false;assert!(v.region_for(true));v.open=false;assert!(!v.region_for(true));}

 #[test]fn preview_images_are_interactive_and_blank_desktop_is_not(){let mut v=View{open:true,passthrough:true,hover_targets:vec![HoverTarget{id:"image".into(),rect:Rect{x:100.,y:100.,width:200.,height:120.}}],..View::default()};assert!(!v.full_region());assert!(!v.ignore_at(110.,110.));assert!(v.ignore_at(50.,50.));v.interacting=true;assert!(v.full_region());assert!(!v.ignore_at(50.,50.));}

 #[test]fn movement_inside_image_emits_only_one_hover_transition(){let mut v=View{open:true,passthrough:true,hover_targets:vec![HoverTarget{id:"a".into(),rect:Rect{x:0.,y:0.,width:100.,height:100.}},HoverTarget{id:"b".into(),rect:Rect{x:50.,y:50.,width:100.,height:100.}}],..View::default()};let mut last=None;let mut count=0;for n in 0..600{if hover_changed(&mut last,&v.hover_at((n%40) as f64,20.)){count+=1}}assert_eq!(count,1);assert_eq!(v.hover_at(60.,60.),vec!["a","b"]);assert!(hover_changed(&mut last,&v.hover_at(60.,60.)));assert!(hover_changed(&mut last,&v.hover_at(500.,500.)));assert!(!hover_changed(&mut last,&v.hover_at(501.,501.)));v.passthrough=false;assert!(v.hover_at(20.,20.).is_empty());v.passthrough=true;v.hover_targets.clear();assert!(v.hover_at(20.,20.).is_empty());}

 #[test]fn view_dedup_preserves_input_mode_and_geometry_changes(){let a=View::default();let mut b=a.clone();assert!(a==b);b.interacting=true;assert!(a!=b);b=a.clone();b.rects.push(Rect{x:1.,y:2.,width:3.,height:4.});assert!(a!=b);b=a.clone();b.passthrough=true;assert!(a!=b);}

 #[test]fn captured_panel_drag_keeps_native_input_until_release(){let mut view=View{open:true,passthrough:true,rects:vec![Rect{x:0.,y:100.,width:18.,height:88.}],..View::default()};assert!(!view.ignore_at(9.,120.));assert!(view.ignore_at(500.,400.));view.interacting=true;assert!(!view.ignore_at(500.,400.));view.interacting=false;assert!(view.ignore_at(500.,400.));view.open=false;assert!(!view.ignore_at(500.,400.));}
}





#[cfg(test)]mod settings_recovery_tests{
 use super::*;
 #[test]fn stale_and_duplicate_replies_never_consume_another_request(){
  let(tx,rx)=std::sync::mpsc::channel();let mut pending=Some(("current".into(),tx));
  assert!(complete_recovery(&mut pending,"old",Some(json!({"directory":"wrong"})),None).is_err());assert!(pending.is_some());assert!(rx.try_recv().is_err());
  complete_recovery(&mut pending,"current",None,Some("save failed".into())).unwrap();assert_eq!(rx.recv().unwrap(),Err("save failed".into()));assert!(pending.is_none());
  assert!(complete_recovery(&mut pending,"current",Some(json!({})),None).is_err());
 }
}






