use crate::official_tools::VerifiedPackage;
use crate::tool_registry::{ToolId, HOST_API_VERSION};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tauri::{http, Manager};

const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'";

#[derive(Default)]
pub struct Runtime(Mutex<Owners>, std::sync::atomic::AtomicU64, std::sync::atomic::AtomicU64);

#[derive(Default)]
struct Owners {
    sequence: u64,
    windows: HashMap<String, Arc<VerifiedPackage>>,
    draining: HashMap<ToolId, u64>,
    enabled: HashMap<ToolId, (u64, Arc<VerifiedPackage>)>,
    errors: HashMap<ToolId, String>,
    sealed: HashMap<String, ToolId>,
}

impl Runtime {
    pub fn ink_generation(&self) -> u64 {
        self.1.load(std::sync::atomic::Ordering::Acquire)
    }
    pub fn notes_generation(&self) -> u64 {
        self.2.load(std::sync::atomic::Ordering::Acquire)
    }
    pub fn activate(&self, package: VerifiedPackage) -> Result<(), String> {
        let mut owners = self.0.lock().map_err(|e| e.to_string())?;
        let id = package.info.id;
        if owners.draining.contains_key(&id) { return Err("工具正在保存".into()); }
        if owners.enabled.get(&id).is_some_and(|(_, p)| p.info.sha256 == package.info.sha256) {
            return Ok(());
        }
        if owners.enabled.contains_key(&id) { return Err("请先停用旧版本".into()); }
        let generation = owners.sequence.checked_add(1).ok_or("工具代次已用尽")?;
        owners.sequence = generation;
        owners.enabled.insert(id, (generation, Arc::new(package)));
        match id { ToolId::Ink=>&self.1, ToolId::Notes=>&self.2, ToolId::Arke|ToolId::Bookmarks=>return Err("外部程序不加载宿主运行时".into()) }.store(generation,std::sync::atomic::Ordering::Release);
        owners.errors.remove(&id);
        Ok(())
    }

    pub fn active(&self, id: ToolId) -> Option<(u64, Arc<VerifiedPackage>)> {
        self.0.lock().ok()?.enabled.get(&id).cloned()
    }

    pub fn state(&self, id: ToolId) -> Result<Value, String> {
        let owners = self.0.lock().map_err(|e| e.to_string())?;
        Ok(json!({"generation":owners.enabled.get(&id).map(|(generation,_)|generation),
            "draining":owners.draining.contains_key(&id), "error":owners.errors.get(&id)}))
    }

    pub fn restore(&self, app: &tauri::AppHandle, id:ToolId) -> Result<(), String> {
        let root = crate::runtime_paths::data(app)?;
        let result = crate::storage::tool_record_dir(&root, id).and_then(|record| {
            if record.enabled { self.activate(crate::tool_install::installed(&root, id, &record)?) } else { Ok(()) }
        });
        if let Err(message) = result {
            self.0.lock().map_err(|e|e.to_string())?.errors.insert(id, message);
        }
        Ok(())
    }

    pub fn bind_surface(&self, id: ToolId, generation: u64, label: &str) -> Result<(), String> {
        let mut owners = self.0.lock().map_err(|e| e.to_string())?;
        if owners.draining.contains_key(&id) { return Err("工具正在保存".into()); }
        let (_, package) = owners.enabled.get(&id).filter(|(g,_)| *g == generation).ok_or("工具代次已失效")?;
        let package = package.clone();
        if owners.windows.contains_key(label) { return Err("工具窗口已登记".into()); }
        owners.windows.insert(label.into(), package);
        Ok(())
    }
    fn issue(&self, package: Arc<VerifiedPackage>) -> Result<String, String> {
        let mut owners = self.0.lock().map_err(|e| e.to_string())?;
        if owners.draining.contains_key(&package.info.id) { return Err("工具正在保存".into()); }
        owners.sequence = owners.sequence.checked_add(1).ok_or("工具窗口代次已用尽")?;
        let label = format!("qgtool-{}", owners.sequence);
        owners.windows.insert(label.clone(), package);
        Ok(label)
    }

    fn package(&self, label: &str) -> Option<Arc<VerifiedPackage>> {
        self.0.lock().ok()?.windows.get(label).cloned()
    }

    pub fn revoke(&self, label: &str) -> Result<(), String> {
        let mut owners=self.0.lock().map_err(|e|e.to_string())?;
        owners.windows.remove(label);
        owners.sealed.remove(label);
        Ok(())
    }

    pub fn flush_acknowledged(&self, label: &str, id: ToolId) -> Result<(),String> {
        let mut owners=self.0.lock().map_err(|e|e.to_string())?;
        if owners.draining.contains_key(&id) {
            if !owners.windows.get(label).is_some_and(|p|p.info.id==id){return Err("工具窗口已注销".into())}
            owners.sealed.insert(label.into(),id);
        }
        Ok(())
    }

    pub fn begin_drain(&self, id: ToolId) -> Result<u64, String> {
        let mut owners = self.0.lock().map_err(|e| e.to_string())?;
        if owners.draining.contains_key(&id) { return Err("工具保存正在进行".into()); }
        let ticket = owners.sequence.checked_add(1).ok_or("工具操作代次已用尽")?;
        owners.sequence = ticket;
        owners.draining.insert(id, ticket);
        Ok(ticket)
    }

    pub fn finish_drain(&self, id: ToolId, ticket: u64, saved: bool) -> Result<(), String> {
        let mut owners = self.0.lock().map_err(|e| e.to_string())?;
        if owners.draining.get(&id) != Some(&ticket) { return Err("工具保存回执已过期".into()); }
        if saved {
            owners.windows.retain(|_, package| package.info.id != id);
            owners.enabled.remove(&id);
            match id { ToolId::Ink=>&self.1, ToolId::Notes=>&self.2, ToolId::Arke|ToolId::Bookmarks=>return Err("外部程序不加载宿主运行时".into()) }.store(0,std::sync::atomic::Ordering::Release);
            owners.errors.remove(&id);
        }
        owners.draining.remove(&id);
        owners.sealed.retain(|_,tool|*tool!=id);
        Ok(())
    }
}

pub fn may_invoke(runtime: &Runtime, label: &str, command: &str) -> bool {
    if label == "main" && command.starts_with("ink_") {
        let Ok(owners) = runtime.0.lock() else { return false };
        return owners.enabled.contains_key(&ToolId::Ink) && !owners.draining.contains_key(&ToolId::Ink);
    }
    if label=="main" && matches!(command,"note_create"|"notes_list"|"note_get"|"note_open"|"note_patch"|"note_set_resident"|"note_restore"|"notes_present"|"note_focus_recent"|"notes_rehome"){
        let Ok(owners)=runtime.0.lock() else{return false};
        return owners.enabled.contains_key(&ToolId::Notes) && !owners.draining.contains_key(&ToolId::Notes);
    }
    let surface = label.starts_with("ink-qgtool-");
    let editor = label.starts_with("note-");
    if !label.starts_with("qgtool-") && !surface && !editor {
        return true;
    }
    let Ok(owners) = runtime.0.lock() else { return false };
    let Some(package) = owners.windows.get(label) else { return false };
    if editor {
        if package.info.id!=ToolId::Notes{return false}
        return match command {
            "note_get"|"note_ready"|"note_report_error"|"note_flush_ack"|"tool_context"|"tool_theme"|"board_diagnostic"=>true,
            "note_save_geometry"|"note_patch"=>!owners.sealed.contains_key(label),
            "note_hide"|"note_delete"|"note_drag"|"note_resize"|"note_set_top"|"note_set_tab_regions"=>!owners.draining.contains_key(&ToolId::Notes),
            #[cfg(feature="desktop-diagnostics")]
            "board_capacity_progress"|"note_capacity_ack"|"note_capacity_subscribe"=>true,
            _=>false
        };
    }
    match command {
        "tool_context" => true,
        "tool_theme" => !owners.draining.contains_key(&package.info.id)
            && package.info.contributions.services.iter().any(|service| service == "theme"),
        "ink_mutate" => surface && package.info.id == ToolId::Ink && !owners.sealed.contains_key(label),
        "ink_flush_ack" | "ink_report_error" | "ink_snapshot" => surface && package.info.id == ToolId::Ink,
        "ink_subscribe" | "ink_ready" | "ink_set_active" | "ink_color" | "board_diagnostic" => surface
            && package.info.id == ToolId::Ink && !owners.draining.contains_key(&ToolId::Ink),
        #[cfg(feature="desktop-diagnostics")]
        "ink_diagnostic_render" => surface && package.info.id == ToolId::Ink,
        _ => false,
    }
}

pub fn restricted(
    dispatch: impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let caller = invoke.message.webview();
        if caller.label()=="main" && matches!(invoke.message.command(),"note_create"|"notes_list"|"note_get"|"note_open"|"note_patch"|"note_set_resident"|"note_restore"|"notes_present"|"note_focus_recent"|"notes_rehome"){
            let generation=match invoke.message.payload(){tauri::ipc::InvokeBody::Json(args)=>args.get("toolGeneration").and_then(Value::as_u64),_=>None};
            let diagnostic=cfg!(feature="desktop-diagnostics") && generation.is_none() && crate::runtime_paths::isolated().is_some() && !crate::board::diagnostic_mode().is_empty();
            if !diagnostic && generation!=Some(caller.state::<Runtime>().notes_generation()){
                invoke.resolver.reject("便签调用已过期");return true;
            }
        }
        if caller.label().starts_with("note-") && invoke.message.command().starts_with("note_") {
            let generation=match invoke.message.payload(){
                tauri::ipc::InvokeBody::Json(args)=>args.get("toolGeneration").and_then(Value::as_u64),
                _=>None
            };
            if generation!=Some(caller.state::<Runtime>().notes_generation()){
                invoke.resolver.reject("便签窗口代次已失效");
                return true;
            }
        }
        if caller.label()=="main" && invoke.message.command().starts_with("ink_") {
            let generation=match invoke.message.payload(){
                tauri::ipc::InvokeBody::Json(args)=>args.get("toolGeneration").and_then(Value::as_u64),
                _=>None
            };
            let legacy_fixture=cfg!(feature="desktop-diagnostics") && generation.is_none()
                && matches!(crate::board::diagnostic_mode(),"notes-rich-smoke"|"notes-rich-capacity");
            if !legacy_fixture && generation!=Some(caller.state::<Runtime>().ink_generation()){
                invoke.resolver.reject("画笔调用已过期");
                return true;
            }
        }
        if !may_invoke(&caller.state::<Runtime>(), caller.label(), invoke.message.command()) {
            invoke.resolver.reject("工具窗口无权执行此命令");
            return true;
        }
        dispatch(invoke)
    }
}

#[tauri::command]
pub fn tools_panel_styles(window:tauri::WebviewWindow,id:ToolId,generation:u64)->Result<Value,String>{
    use base64::{engine::general_purpose::STANDARD,Engine};
    if window.label()!="main"{return Err("仅主面板可以读取工具样式".into())}
    let (active,package)=window.state::<Runtime>().active(id).ok_or("工具未启用")?;
    if generation!=active{return Err("工具窗口代次已失效".into())}
    let css=|name:&str|->Result<&str,String>{
        std::str::from_utf8(package.files.get(name).ok_or("工具缺少面板资源")?).map_err(|e|e.to_string())
    };
    let context = match package.files.get("panel-actions.json") {
        None => None,
        Some(bytes) => {
            let actions:Value=serde_json::from_slice(bytes).map_err(|e|format!("工具动作无效：{e}"))?;
            let action=actions.get(package.info.contributions.panel_context_action()).filter(|v|v.is_object()).ok_or("缺少入口右键动作")?;
            Some(action.clone())
        }
    };
    match id{
        ToolId::Arke|ToolId::Bookmarks=>Err("外部工具没有宿主样式".into()),
        ToolId::Notes=>Ok(json!({"css":css("board-notes.css")?,"context":context})),
        ToolId::Ink=>{
            let png=package.files.get("pencil-cursor.png").ok_or("工具缺少画笔图标")?;
            let options:Value=serde_json::from_slice(package.files.get("panel-options.json").ok_or("工具缺少选项")?)
                .map_err(|e|format!("工具选项无效：{e}"))?;
            let style=css("ink-tools.css")?.replace("url(\"pencil-cursor.png\")",&format!("url(\"data:image/png;base64,{}\")",STANDARD.encode(png)));
            Ok(json!({"css":style,"options":options,"context":context}))
        }
    }
}

#[tauri::command]
pub async fn tools_flush(window:tauri::WebviewWindow)->Result<(),String>{
    if window.label()!="main"{return Err("仅主面板可以发起工具保存".into())}
    crate::ink_windows::tools_flush_ink(window.clone()).await?;
    if window.state::<Runtime>().notes_generation()!=0 || window.app_handle().webview_windows().keys().any(|label|label.starts_with("note-")){
        crate::note_windows::notes_flush(window).await?;
    }
    Ok(())
}

#[tauri::command]
pub fn tool_context(window: tauri::WebviewWindow) -> Result<Value, String> {
    let package = window.state::<Runtime>().package(window.label()).ok_or("工具窗口已注销")?;
    Ok(json!({"id":package.info.id, "version":package.info.version,
              "hostApi":HOST_API_VERSION, "instance":window.label(),
              "contributions":package.info.contributions}))
}

#[tauri::command]
pub fn tool_theme(window: tauri::WebviewWindow) -> Result<Value, String> {
    let runtime = window.state::<Runtime>();
    if !may_invoke(&runtime, window.label(), "tool_theme") || runtime.package(window.label()).is_none() {
        return Err("工具当前不可用".into());
    }
    let config = crate::storage::load_config(window.app_handle().clone())?;
    Ok(json!({"theme": config["theme"]}))
}

fn mime(name: &str) -> Option<&'static str> {
    match name.rsplit_once('.')?.1 {
        "js" => Some("text/javascript; charset=utf-8"),
        "html" => Some("text/html; charset=utf-8"),
        "css" => Some("text/css; charset=utf-8"),
        "png" => Some("image/png"),
        _ => None,
    }
}

fn shared(tool: ToolId, name: &str) -> bool {
    matches!(name, "webview-context-menu.js" | "theme.js")
        || (tool == ToolId::Notes && matches!(name, "icons.js" | "overlay-icons.js"))
}

fn response(status: u16, mime: &str, body: Vec<u8>) -> http::Response<Vec<u8>> {
    http::Response::builder().status(status).header("Content-Type", mime)
        .header("Content-Security-Policy", CSP).header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store").body(body).expect("static response headers")
}

pub fn serve(ctx: tauri::UriSchemeContext<'_, tauri::Wry>, req: http::Request<Vec<u8>>) -> http::Response<Vec<u8>> {
    let denied = || response(404, "text/plain", Vec::new());
    if req.method() != http::Method::GET { return denied(); }
    let label = ctx.webview_label();
    let Some(package) = ctx.app_handle().state::<Runtime>().package(label) else { return denied() };
    let Some((owner, name)) = req.uri().path().trim_start_matches('/').split_once('/') else { return denied() };
    if owner != label { return denied(); }
    let Some(content_type) = mime(name) else { return denied() };
    if let Some(bytes) = package.files.get(name) {
        return response(200, content_type, bytes.clone());
    }
    if shared(package.info.id, name) {
        if let Some(asset) = ctx.app_handle().asset_resolver().get(name.into()) {
            if asset.mime_type.starts_with("text/javascript") || asset.mime_type.starts_with("application/javascript") {
                return response(200, content_type, asset.bytes);
            }
        }
    }
    denied()
}

pub fn serve_panel(ctx:tauri::UriSchemeContext<'_,tauri::Wry>,req:http::Request<Vec<u8>>)->http::Response<Vec<u8>>{
    let denied=||response(404,"text/plain",Vec::new());
    if ctx.webview_label()!="main"||req.method()!=http::Method::GET{return denied()}
    let parts:Vec<_>=req.uri().path().trim_start_matches('/').split('/').collect();
    let [tool,generation,name]=parts.as_slice() else{return denied()};
    let id=match *tool{
        "notes" if matches!(*name,"notes-panel.html"|"notes-panel.css"|"notes-panel.js"|"note-appearance.js"|"note-appearance.css"|"notes-overview.js")=>ToolId::Notes,
        _=>return denied()
    };
    let Some((active,package))=ctx.app_handle().state::<Runtime>().active(id)else{return denied()};
    if generation.parse::<u64>()!=Ok(active){return denied()}
    let Some(bytes)=package.files.get(*name)else{return denied()};
    let Some(content_type)=mime(name)else{return denied()};
    http::Response::builder().status(200).header("Content-Type",content_type)
        .header("Content-Security-Policy","default-src 'none'; script-src http://qgpanel.localhost; style-src http://qgpanel.localhost 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors http://tauri.localhost")
        .header("Cache-Control","no-store").header("X-Content-Type-Options","nosniff").body(bytes.clone()).unwrap()
}

pub fn open(app: &tauri::AppHandle, package: Arc<VerifiedPackage>) -> Result<tauri::WebviewWindow, String> {
    let runtime = app.state::<Runtime>();
    let label = runtime.issue(package.clone())?;
    let path = format!("/{label}/{}", package.info.entry);
    let url = tauri::Url::parse(&format!("http://qgtool.localhost{path}")).map_err(|e| e.to_string())?;
    let result = tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::CustomProtocol(url))
        .on_navigation(move |url| url.scheme() == "http" && url.host_str() == Some("qgtool.localhost")
            && url.port().is_none() && url.path() == path)
        .visible(false);
    let builder = if let Some(root) = crate::runtime_paths::isolated() {
        result.data_directory(root.join("webview"))
    } else { result };
    match builder.build() {
        Ok(window) => Ok(window),
        Err(error) => { runtime.revoke(&label)?; Err(error.to_string()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::official_tools::PackageInfo;

    fn sample(id: ToolId) -> Arc<VerifiedPackage> {
        let catalog: Vec<Value> = serde_json::from_str(include_str!("../official-tools.json")).unwrap();
        let approved = catalog.into_iter().find(|v| v["id"] == json!(id)).unwrap();
        Arc::new(VerifiedPackage { files: Default::default(), info: PackageInfo {
            id, version: approved["version"].as_str().unwrap().into(), host_api: HOST_API_VERSION,
            entry: approved["entry"].as_str().unwrap().into(), sha256: approved["sha256"].as_str().unwrap().into(),
            file_count: 0, installed_bytes: 0,
            contributions: serde_json::from_value(approved["contributions"].clone()).unwrap(),
        }})
    }

    #[test]
    fn acknowledged_surface_rejects_edits_until_aborted_drain_resumes() {
        let runtime = Runtime::default();
        let id = ToolId::Ink;
        runtime.activate(Arc::try_unwrap(sample(id)).ok().unwrap()).unwrap();
        let generation = runtime.active(id).unwrap().0;
        let label = "ink-qgtool-test";
        runtime.bind_surface(id, generation, label).unwrap();
        let ticket = runtime.begin_drain(id).unwrap();
        assert!(may_invoke(&runtime, label, "ink_mutate"));
        runtime.flush_acknowledged(label,id).unwrap();
        assert!(!may_invoke(&runtime, label, "ink_mutate"));
        runtime.finish_drain(id,ticket,false).unwrap();
        assert!(may_invoke(&runtime, label, "ink_mutate"));
        let next = runtime.begin_drain(id).unwrap();
        runtime.finish_drain(id,next,true).unwrap();
        assert!(!may_invoke(&runtime, label, "ink_mutate"));
    }

    #[test]
    fn tool_drain_is_scoped_and_stale_completion_cannot_remove_new_owners() {
        let runtime = Runtime::default();
        let ink = sample(ToolId::Ink);
        let weak = Arc::downgrade(&ink);
        let editor = runtime.issue(sample(ToolId::Notes)).unwrap();
        let first = runtime.issue(ink.clone()).unwrap();
        let second = runtime.issue(ink.clone()).unwrap();
        let ticket = runtime.begin_drain(ToolId::Ink).unwrap();
        assert!(runtime.issue(ink.clone()).is_err());
        assert!(runtime.begin_drain(ToolId::Ink).is_err());
        assert!(may_invoke(&runtime, &editor, "tool_theme"));
        assert!(!may_invoke(&runtime, &first, "tool_theme"));
        runtime.finish_drain(ToolId::Ink, ticket, false).unwrap();
        assert!(may_invoke(&runtime, &second, "tool_theme"));
        let next = runtime.begin_drain(ToolId::Ink).unwrap();
        runtime.finish_drain(ToolId::Ink, next, true).unwrap();
        drop(ink);
        assert!(weak.upgrade().is_none());
        let fresh = runtime.issue(sample(ToolId::Ink)).unwrap();
        assert!(runtime.finish_drain(ToolId::Ink, next, true).is_err());
        assert!(may_invoke(&runtime, &fresh, "tool_context"));
        assert!(!may_invoke(&runtime, &first, "tool_context"));
        assert!(!may_invoke(&runtime, "qgtool-999", "tool_context"));
        assert!(!may_invoke(&runtime, &fresh, "save_config"));
    }
}

#[tauri::command]
pub async fn tools_protocol_probe(window: tauri::WebviewWindow) -> Result<Value, String> {
    if window.label() != "main" || crate::board::diagnostic_mode() != "tool-protocol" {
        return Err("仅隔离协议验证可用".into());
    }
    #[cfg(feature = "desktop-diagnostics")]
    return tauri::async_runtime::spawn_blocking(move || probe(window.app_handle()))
        .await.map_err(|e| e.to_string())?;
    #[cfg(not(feature = "desktop-diagnostics"))]
    Err("需要诊断构建".into())
}

#[cfg(feature = "desktop-diagnostics")]
fn wait_page(window: &tauri::WebviewWindow, expression: &str) -> Result<Value, String> {
    use std::time::{Duration, Instant};
    let inspect = |expression: &str| -> Result<Value, String> {
        let (tx, rx) = std::sync::mpsc::channel();
        window.eval_with_callback(expression, move |value| { let _ = tx.send(value); })
            .map_err(|e| e.to_string())?;
        let encoded = rx.recv_timeout(Duration::from_secs(3)).map_err(|e| e.to_string())?;
        serde_json::from_str(&encoded).map_err(|e| e.to_string())
    };
        let start = Instant::now();
        loop {
            let value = inspect(expression)?;
            if !value.is_null() && value != false { return Ok(value) }
            if start.elapsed() >= Duration::from_secs(12) {
                return Err(format!("页面验证超时：{}", inspect("location.href + ' ' + document.readyState")?));
            }
            std::thread::sleep(Duration::from_millis(100));
        }
}

#[cfg(feature = "desktop-diagnostics")]
fn probe(app: &tauri::AppHandle) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let root = crate::runtime_paths::isolated().ok_or("需要隔离目录")?;
    let bytes = std::fs::read(root.join("sample.qgtool")).map_err(|e| e.to_string())?;
    let expected = crate::official_tools::verify(&bytes)?.info;
    if expected.id != ToolId::Ink { return Err("需要官方画笔包".into()) }
    let manager = app.get_webview_window("manager").ok_or("设置窗口未创建")?;
    wait_page(&manager, "!!document.querySelector('#settings-tools')")?;
    manager.eval("document.querySelector('#settings-tools').click()").map_err(|e| e.to_string())?;
    wait_page(&manager, "document.querySelector('[data-tool=ink]')?.textContent.includes('未安装')")?;
    let script = r#"(() => {
      const data = Uint8Array.from(atob('PACKAGE_DATA'), c => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([data], 'ink.qgtool'));
      const picker = document.querySelector('input[type=file]');
      picker.files = transfer.files;
      picker.dispatchEvent(new Event('change'));
    })()"#.replace("PACKAGE_DATA", &STANDARD.encode(bytes));
    manager.eval(script).map_err(|e| e.to_string())?;
    wait_page(&manager, "document.querySelector('[data-tool=ink]')?.textContent.includes('已停用')")?;
    let record = crate::storage::tool_record_dir(&root, ToolId::Ink)?;
    let package = Arc::new(crate::tool_install::installed(&root, ToolId::Ink, &record)?);
    if package.info.sha256 != expected.sha256 || record.enabled || record.revision != 1 {
        return Err("安装后登记和磁盘包身份不符".into());
    }
    let window = open(app, package.clone())?;
    let runtime = app.state::<Runtime>();
    let wait_for = |expression: &str| wait_page(&window, expression);
    let result = (|| {
        wait_for("document.readyState === 'complete' && !!window.quickgenInkGeometry")?;
        window.show().map_err(|e| e.to_string())?;
        window.eval(r#"void (async () => {
          const call = window.__TAURI__.core.invoke;
          const context = await call('tool_context');
          const theme = await call('tool_theme');
          const script = await fetch('ink-geometry.js');
          const other = await fetch('note.js');
          const page = await fetch('ink.html');
          let denied = false;
          try { await call('tools_read') } catch { denied = true }
          window.protocolResult = {context, theme, denied, other:other.status, title:document.title,
            mime:script.headers.get('content-type'), csp:page.headers.get('content-security-policy'),
            geometry:typeof window.quickgenInkGeometry.preview, canvas:!!document.querySelector('canvas')};
        })().catch(e => window.protocolResult = {error:String(e)})"#).map_err(|e| e.to_string())?;
        let loaded = wait_for("window.protocolResult || null")?;
        if loaded["context"]["instance"] != window.label() || loaded["context"]["id"] != "ink"
            || loaded["denied"] != true || loaded["other"] != 404 || loaded["geometry"] != "function"
            || loaded["theme"] != json!({"theme":"system"}) || loaded["canvas"] != true
            || loaded["csp"] != CSP || loaded["mime"] != "text/javascript; charset=utf-8" {
            return Err(format!("工具页面验证失败：{loaded}"));
        }
        let ticket = runtime.begin_drain(ToolId::Ink)?;
        window.eval(r#"void window.__TAURI__.core.invoke('tool_theme')
          .then(() => window.blockedDuringDrain = 'granted', () => window.blockedDuringDrain = 'denied')"#)
            .map_err(|e| e.to_string())?;
        let blocked = wait_for("window.blockedDuringDrain || null")?;
        // Exercise the failure branch while the real window is still present.
        runtime.finish_drain(ToolId::Ink, ticket, false)?;
        window.eval(r#"void window.__TAURI__.core.invoke('tool_theme')
          .then(r => window.resumedTheme = r.theme, e => window.resumedTheme = String(e))"#)
            .map_err(|e| e.to_string())?;
        let resumed = wait_for("window.resumedTheme || null")?;
        let next = runtime.begin_drain(ToolId::Ink)?;
        let stale_denied = runtime.finish_drain(ToolId::Ink, ticket, true).is_err();
        runtime.finish_drain(ToolId::Ink, next, true)?;
        if blocked != "denied" || resumed != "system" || !stale_denied {
            return Err("工具排空、恢复或迟到回执验证失败".into());
        }
        window.eval(r#"void (async () => {
          let denied = false;
          try { await window.__TAURI__.core.invoke('tool_context') } catch { denied = true }
          window.revokedResult = {denied, status:(await fetch('ink.html')).status};
        })().catch(e => window.revokedResult = {error:String(e)})"#).map_err(|e| e.to_string())?;
        let revoked = wait_for("window.revokedResult || null")?;
        if revoked["denied"] != true || revoked["status"] != 404 {
            return Err(format!("工具窗口注销失败：{revoked}"));
        }
        Ok(json!({"loaded":loaded, "revoked":revoked, "sha256":package.info.sha256,
            "installedRecord":record, "settingsWindowVisible":manager.is_visible().map_err(|e|e.to_string())?,
            "blockedDuringDrain":blocked, "resumedTheme":resumed, "staleDrainDenied":stale_denied,
            "visible":window.is_visible().map_err(|e| e.to_string())?, "physicalInputTest":false}))
    })();
    runtime.revoke(window.label())?;
    window.destroy().map_err(|e| e.to_string())?;
    let mut report=result?;
    report["inkLifecycle"]=probe_ink_lifecycle(app,&manager)?;
    if root.join("notes-sample.qgtool").is_file(){report["notesLifecycle"]=probe_notes_lifecycle(app,&manager,&root)?;}
    Ok(report)
}

#[cfg(feature = "desktop-diagnostics")]
fn probe_notes_lifecycle(app:&tauri::AppHandle,manager:&tauri::WebviewWindow,root:&std::path::Path)->Result<Value,String>{
    use base64::{engine::general_purpose::STANDARD,Engine};
    let main=app.get_webview_window("main").ok_or("需要主窗")?;
    wait_page(&main,"document.querySelector('#notes-entry').hidden && !window.quickgenNotesOverview")?;
    let bytes=std::fs::read(root.join("notes-sample.qgtool")).map_err(|e|e.to_string())?;
    let info=crate::official_tools::verify(&bytes)?.info;
    if info.id!=ToolId::Notes{return Err("需要官方便签包".into())}
    let script=r#"(()=>{const t=new DataTransfer();t.items.add(new File([Uint8Array.from(atob('DATA'),c=>c.charCodeAt(0))],'notes.qgtool'));const p=document.querySelector('input[type=file]');p.files=t.files;p.dispatchEvent(new Event('change'))})()"#.replace("'DATA'",&format!("'{}'",STANDARD.encode(bytes)));
    manager.eval(&script).map_err(|e|e.to_string())?;
    wait_page(manager,"document.querySelector('#tool-toggle-notes')?.textContent==='启用'")?;
    manager.eval("document.querySelector('#tool-toggle-notes').click()").map_err(|e|e.to_string())?;
    wait_page(&main,"!document.querySelector('#notes-entry').hidden")?;
    main.eval("document.querySelector('#notes-entry').dispatchEvent(new MouseEvent('contextmenu'))").map_err(|e|e.to_string())?;
    let deadline=std::time::Instant::now()+std::time::Duration::from_secs(12);
    let child=loop{
        if let Some((_,w))=app.webview_windows().into_iter().find(|(id,_)|id.starts_with("note-")){break w}
        if std::time::Instant::now()>deadline{return Err("便签编辑窗未创建".into())}
        std::thread::sleep(std::time::Duration::from_millis(35));
    };
    wait_page(&child,"location.hostname==='qgtool.localhost' && document.querySelector('[contenteditable=true]') && !document.querySelector('#top').disabled")?;
    child.eval("document.querySelector('[contenteditable=true]').focus();document.execCommand('insertText',false,'QuickGen-P3')").map_err(|e|e.to_string())?;
    wait_page(&child,"document.querySelector('[contenteditable=true]').textContent.includes('QuickGen-P3')")?;
    child.eval("document.querySelector('[contenteditable=true]').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))").map_err(|e|e.to_string())?;
    manager.eval("document.querySelector('#tool-toggle-notes').click()").map_err(|e|e.to_string())?;
    wait_page(manager,"document.body.textContent.includes('输入法组合尚未结束') && !document.querySelector('#tool-toggle-notes').disabled")?;
    if !crate::storage::tool_record_dir(root,ToolId::Notes)?.enabled{return Err("组合输入中错误停用了便签".into())}
    wait_page(&child,"document.querySelector('[contenteditable=true]')?.textContent.includes('QuickGen-P3')")?;
    child.eval("document.querySelector('[contenteditable=true]').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))").map_err(|e|e.to_string())?;
    tauri::async_runtime::block_on(crate::resource_commands::notes_test_fault(main.clone(),child.label().into(),"write".into(),true))?;
    child.eval("document.querySelector('[contenteditable=true]').focus();document.execCommand('insertText',false,'-保存重试')").map_err(|e|e.to_string())?;
    wait_page(&child,"document.querySelector('[contenteditable=true]')?.textContent.includes('保存重试')")?;
    manager.eval("document.querySelector('#tool-toggle-notes').click()").map_err(|e|e.to_string())?;
    wait_page(manager,"document.body.textContent.includes('isolated note write failure') && !document.querySelector('#tool-toggle-notes').disabled")?;
    if !crate::storage::tool_record_dir(root,ToolId::Notes)?.enabled{return Err("正文写入失败后便签被停用".into())}
    wait_page(&child,"document.querySelector('[contenteditable=true]')?.textContent.includes('保存重试')")?;
    tauri::async_runtime::block_on(crate::resource_commands::notes_test_fault(main.clone(),child.label().into(),"write".into(),false))?;
    manager.eval("document.querySelector('#tool-toggle-notes').click()").map_err(|e|e.to_string())?;
    wait_page(manager,"document.querySelector('#tool-toggle-notes')?.textContent==='启用'")?;
    wait_page(&main,"document.querySelector('#notes-entry').hidden && !window.quickgenNotesOverview")?;
    if app.get_webview_window(child.label()).is_some(){return Err("停用后仍有便签编辑窗".into())}
    manager.eval("document.querySelector('#tool-toggle-notes').click()").map_err(|e|e.to_string())?;
    wait_page(&main,"!document.querySelector('#notes-entry').hidden")?;
    let restored=app.get_webview_window(child.label()).ok_or("常驻便签未恢复")?;
    wait_page(&restored,"document.querySelector('[contenteditable=true]')?.textContent.includes('QuickGen-P3')")?;
    wait_page(&restored,"document.querySelector('[contenteditable=true]')?.textContent.includes('保存重试')")?;
    let command=|label:&str|manager.eval(format!("Array.from(document.querySelector('[data-tool=notes]').querySelectorAll('button')).find(b=>b.textContent==={}).click()",json!(label))).map_err(|e|e.to_string());
    command("隐藏入口")?;
    wait_page(&main,"document.querySelector('#notes-entry').hidden && !document.querySelector('#notes-overview iframe')")?;
    if !restored.is_visible().map_err(|e|e.to_string())?{return Err("隐藏入口改变了便签窗口".into())}
    command("显示入口")?;
    wait_page(&main,"!document.querySelector('#notes-entry').hidden")?;
    main.eval("if(!document.getElementById('notch').hidden)document.getElementById('notch').click()").map_err(|e|e.to_string())?;
    command("下移")?;
    let position=wait_page(&main,"document.querySelector('#panel-bottom-tools').dataset.firstTool==='ink' && document.getElementById('ink-entry').getBoundingClientRect().left < document.getElementById('notes-entry').getBoundingClientRect().left");
    if let Err(error)=position{
        let detail=wait_page(&main,"JSON.stringify(['ink-entry','notes-entry','panel-bottom-tools','dock'].map(id=>{const e=document.getElementById(id);return [id,e.dataset.firstTool,e.dataset.edge,e.hidden,getComputedStyle(e).left,e.getBoundingClientRect().toJSON()]}))")?;
        return Err(format!("{error}，入口位置：{detail}"))
    }
    if crate::storage::tool_record_dir(root,ToolId::Notes)?.order!=1{return Err("入口顺序未落盘".into())}
    command("停用")?;
    wait_page(manager,"document.querySelector('#tool-toggle-notes')?.textContent==='启用'")?;
    command("卸载")?;command("保留内容并卸载")?;
    wait_page(manager,"document.querySelector('[data-tool=notes]').textContent.includes('未安装')")?;
    if root.join("tool-packages/notes").join(&info.sha256).exists(){return Err("卸载后还有便签版本目录".into())}
    manager.eval(script).map_err(|e|e.to_string())?;
    wait_page(manager,"document.querySelector('#tool-toggle-notes')?.textContent==='启用'")?;
    command("启用")?;
    wait_page(&main,"!document.querySelector('#notes-entry').hidden")?;
    let reinstalled=app.get_webview_window(child.label()).ok_or("重装后未恢复常驻便签")?;
    wait_page(&reinstalled,"document.querySelector('[contenteditable=true]')?.textContent.includes('保存重试')")?;
    main.eval("document.querySelector('#notes-entry').click()").map_err(|e|e.to_string())?;
    wait_page(&main,"document.querySelector('#notes-overview iframe') && document.querySelector('#notes-overview').dataset.rendered==='1'")?;
    if reinstalled.is_visible().map_err(|e|e.to_string())?{return Err("总览中编辑器仍可见".into())}
    main.eval("document.querySelector('#notes-entry').click()").map_err(|e|e.to_string())?;
    wait_page(&main,"document.querySelector('#notes-overview').hidden && !document.querySelector('#notes-overview iframe')")?;
    main.eval("void(async()=>{const call=window.__TAURI__.core.invoke;await call('tools_flush');try{window.pluginExport=await call('recovery_export')}finally{await call('notes_release')}})().catch(e=>window.pluginExport={error:String(e)})").map_err(|e|e.to_string())?;
    let exported=wait_page(&main,"window.pluginExport || null")?;
    let folder=std::path::PathBuf::from(exported["directory"].as_str().ok_or_else(||format!("恢复导出失败：{exported}"))?);
    let inventory:Value=serde_json::from_slice(&std::fs::read(folder.join("inventory.json")).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    for id in [ToolId::Notes,ToolId::Ink]{
        let entry=&inventory["configBackup"]["officialPackages"][id.key()];
        let bytes=STANDARD.decode(entry["data"].as_str().ok_or("恢复副本缺少工具包")?).map_err(|e|e.to_string())?;
        let actual=crate::official_tools::verify(&bytes)?.info;
        if actual.id!=id||entry["sha256"]!=actual.sha256{return Err("恢复包身份不符".into())}
    }
    Ok(json!({"id":child.label(),"package":info.sha256,"restoredText":"QuickGen-P3 / 保存重试","compositionBlockedDisable":true,"writeFailureKeptDraft":true,"visibilityAndOrder":true,"reinstalled":true,"exportDirectory":folder,"physicalInputTest":false}))
}

#[cfg(feature = "desktop-diagnostics")]
fn wait_ink_capture(window:&tauri::WebviewWindow)->Result<(),String>{
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW,GWL_EXSTYLE,WS_EX_TRANSPARENT};
    let start=std::time::Instant::now();
    loop{
        let hwnd=window.hwnd().map_err(|e|e.to_string())?;
        let style=unsafe{GetWindowLongW(hwnd,GWL_EXSTYLE)} as u32;
        if window.is_visible().map_err(|e|e.to_string())? && style&WS_EX_TRANSPARENT.0==0 {return Ok(())}
        if start.elapsed().as_secs()>=10{
            let reason=wait_page(window,"document.querySelector('#ink-error span')?.textContent || 'no renderer error'")?;
            return Err(format!("画笔窗口尚未可见或未接收输入：{reason}"));
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

#[cfg(feature = "desktop-diagnostics")]
fn probe_ink_lifecycle(app: &tauri::AppHandle, manager: &tauri::WebviewWindow) -> Result<Value,String> {
    let main=app.get_webview_window("main").ok_or("主面板不存在")?;
    let enter="document.querySelector('#ink-entry')";
    let visible=format!("!{enter}.hidden");
    let active=format!("{enter}.getAttribute('aria-pressed') === 'true'");
    manager.eval("document.querySelector('#tool-toggle-ink').click()").map_err(|e|e.to_string())?;
    wait_page(&main,&visible)?;
    main.eval(format!("{enter}.click()")).map_err(|e|e.to_string())?;
    wait_page(&main,&active)?;
    let (label,surface)=app.webview_windows().into_iter().find(|(id,_)|id.starts_with("ink-qgtool-"))
        .ok_or("未建立官方画笔覆盖窗")?;
    wait_page(&surface,"document.readyState==='complete' && !!window.quickgenInkGeometry")?;
    wait_ink_capture(&surface)?;
    wait_page(&main,"document.querySelectorAll('#ink-tools button').length===13 && !document.querySelector('#ink-tools iframe')")?;
    main.eval("document.dispatchEvent(new KeyboardEvent('keydown',{key:'2',bubbles:true,cancelable:true}))").map_err(|e|e.to_string())?;
    surface.eval("void(async()=>{for(let i=0;i<100;i++){const s=await window.__TAURI__.core.invoke('ink_snapshot');if(s.session.style.color==='#f4c85b'){window.verifiedPanelColor=true;break}await new Promise(r=>setTimeout(r,25));}})()").map_err(|e|e.to_string())?;
    wait_page(&surface,"window.verifiedPanelColor===true")?;
    surface.eval(r#"void(async()=>{
      const invoke=window.__TAURI__.core.invoke;
      const {session,screen}=await invoke('ink_snapshot');
      const object={id:'plugin-check',monitor:screen.key,content:{type:'stroke',points:[{x:80,y:80},{x:100,y:100}],style:session.style}};
      const result=await invoke('ink_mutate',{stream:'plugin-check',sequence:1,epoch:session.epoch,revision:session.revision,mutation:{op:'add',object}});
      window.pluginMark={count:result.session.objects.length,origin:location.hostname};
    })().catch(e=>window.pluginMark={error:String(e)})"#).map_err(|e|e.to_string())?;
    let mark=wait_page(&surface,"window.pluginMark || null")?;
    if mark["count"]!=1 || mark["origin"]!="qgtool.localhost" {return Err(format!("画笔写入失败：{mark}"))}
    let click_toggle="document.querySelector('#tool-toggle-ink').click()";
    let confirm="[...document.querySelectorAll('button')].find(b=>b.textContent==='清除本次临时标注并停用')";
    manager.eval(click_toggle).map_err(|e|e.to_string())?;
    wait_page(manager,&format!("!!{confirm}"))?;
    let root=crate::runtime_paths::isolated().ok_or("需要隔离目录")?;
    let fault=root.join("config.tmp");
    std::fs::create_dir(&fault).map_err(|e|e.to_string())?;
    let failed_save=(|| {
        manager.eval(format!("{confirm}.click()")).map_err(|e|e.to_string())?;
        wait_page(manager,"document.querySelector('#tool-toggle-ink')?.textContent==='停用' && !!document.querySelector('#error').textContent")?;
        let state=crate::storage::tool_record_dir(&root,ToolId::Ink)?;
        if !state.enabled || crate::ink_windows::disable_status(app)?["hasMarks"]!=true {
            return Err("配置写入失败后画笔状态丢失".to_string());
        }
        wait_ink_capture(&surface)
    })();
    std::fs::remove_dir(&fault).map_err(|e|e.to_string())?;
    failed_save?;
    manager.eval(click_toggle).map_err(|e|e.to_string())?;
    wait_page(manager,&format!("!!{confirm}"))?;
    manager.eval("[...document.querySelectorAll('button')].find(b=>b.textContent==='取消').click()").map_err(|e|e.to_string())?;
    if !crate::ink_windows::disable_status(app)?["hasMarks"].as_bool().unwrap_or(false) {
        return Err("取消停用后笔迹丢失".into());
    }
    manager.eval(click_toggle).map_err(|e|e.to_string())?;
    wait_page(manager,&format!("!!{confirm}"))?;
    manager.eval(format!("{confirm}.click()")).map_err(|e|e.to_string())?;
    wait_page(manager,"document.querySelector('#tool-toggle-ink')?.textContent==='启用'")?;
    wait_page(&main,&format!("{enter}.hidden"))?;
    if app.get_webview_window(&label).is_some() || crate::ink_windows::disable_status(app)?["hasMarks"]!=false {
        return Err("停用未释放覆盖窗或未完成已确认的清除".into());
    }
    manager.eval(click_toggle).map_err(|e|e.to_string())?;
    wait_page(&main,&visible)?;
    main.eval(format!("{enter}.click()")).map_err(|e|e.to_string())?;
    wait_page(&main,&active)?;
    let (new_label,new_surface)=app.webview_windows().into_iter().find(|(id,_)|id.starts_with("ink-qgtool-"))
        .ok_or("重新启用未建窗")?;
    if label==new_label {return Err("重新启用复用了已注销的窗口身份".into())}
    wait_page(&new_surface,"!!document.querySelector('canvas') && !!window.quickgenInkGeometry")?;
    wait_ink_capture(&new_surface)?;
    Ok(json!({"first":label,"reopened":new_label,"mark":mark,"cancelKeptMark":true,
        "saveFailureKeptCaptureAndMark":true,"confirmedDisableDestroyedWindow":true,"reopenedVisible":true}))
}
