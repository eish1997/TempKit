//! One explicitly paired adapter process in an isolated desktop run.
use std::{collections::HashMap, fs::File, io::{BufRead,BufReader,Read,Write}, os::windows::io::FromRawHandle,time::{Duration,Instant}};
use tauri::{Emitter,Manager};
use base64::{engine::general_purpose::STANDARD,Engine};
use std::sync::{Arc,Mutex,atomic::{AtomicBool,Ordering}};
#[derive(Default)]
pub struct Pairings(Mutex<HashMap<u32,Arc<AtomicBool>>>);

#[derive(Default)]
pub struct CostProposal(pub Mutex<Option<quickgen_desktop::image_cost_rules::ImageCostRule>>);
#[tauri::command]
pub async fn codex_cost_proposal(window:tauri::WebviewWindow)->Result<serde_json::Value,String>{
    if window.label()!="manager"{return Err("请从设置页查看".into())}
    let state=window.state::<CostProposal>();
    let proposal=state.0.lock().map_err(|_|"费用建议不可用")?.clone();
    let Some(rule)=proposal else{return Ok(serde_json::Value::Null)};
    let binding=crate::resource_commands::gateway_image_binding(window,rule.capability.clone()).await?;
    Ok(serde_json::json!({"rule":rule,"model":binding["policy"]["model"]}))
}
fn revoke(pid:u32,active:&AtomicBool){
    active.store(false,Ordering::Release);
    // Wake an idle ConnectNamedPipe. The server verifies the PID before reading.
    let _=std::fs::OpenOptions::new().read(true).open(format!(r"\\.\pipe\TempKit-selection-v1-{pid}"));
}

#[tauri::command]
pub fn codex_connections(window:tauri::WebviewWindow)->Result<serde_json::Value,String>{
    if !matches!(window.label(),"manager"|"main"){return Err("仅主窗口和设置可查看连接".into())}
    let pairs=window.state::<Pairings>();
    let entries=pairs.0.lock().map_err(|_|"连接状态不可用")?;
    let mut pids:Vec<u32>=entries.keys().copied().collect();
    pids.sort_unstable();
    Ok(serde_json::json!({"available":true,"pids":pids}))
}

#[tauri::command]
pub fn codex_disconnect(window:tauri::WebviewWindow,pid:u32)->Result<(),String>{
    if !matches!(window.label(),"manager"|"main"){return Err("仅主窗口和设置可断开连接".into())}
    let pairs=window.state::<Pairings>();
    let active=pairs.0.lock().map_err(|_|"连接状态不可用")?.remove(&pid);
    if let Some(active)=active{revoke(pid,&active);}
    Ok(())
}
use windows::{core::{HSTRING, w}, Win32::{
    Foundation::{ERROR_PIPE_CONNECTED, HANDLE, HLOCAL, LocalFree},
    Security::{Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1}, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES},
    Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, FlushFileBuffers, PIPE_ACCESS_DUPLEX},
    System::Pipes::*,
}};

fn server(pid:u32)->Result<File,String>{named_server(&format!("TempKit-selection-v1-{pid}"))}
fn named_server(endpoint:&str) -> Result<File,String> {
    let name = HSTRING::from(format!(r"\\.\pipe\{endpoint}"));
    unsafe {
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(w!("D:P(A;;GA;;;OW)"),SDDL_REVISION_1,&mut sd,None).map_err(|e|e.to_string())?;
        let security = SECURITY_ATTRIBUTES{nLength:std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,lpSecurityDescriptor:sd.0,..Default::default()};
        let handle = CreateNamedPipeW(&name,PIPE_ACCESS_DUPLEX|FILE_FLAG_FIRST_PIPE_INSTANCE,PIPE_TYPE_BYTE|PIPE_REJECT_REMOTE_CLIENTS,1,65536,1024,2000,Some(&security));
        let pipe = if handle.is_invalid() { Err(std::io::Error::last_os_error().to_string()) } else { Ok(File::from_raw_handle(handle.0)) };
        LocalFree(Some(HLOCAL(sd.0)));
        pipe
    }
}

#[derive(Default)]
struct Grants {
    rows:HashMap<String,(Instant,crate::codex_selection::SelectedItem)>,
}
impl Grants{
    fn issue(&mut self,row:&crate::codex_selection::SelectedItem)->Result<String,String>{
        if self.rows.len()>=1024{return Err("本次配对的有效素材引用已达上限".into())}
        let id=unsafe{windows::Win32::System::Com::CoCreateGuid()}.map_err(|_|"无法创建临时素材引用")?;
        let reference=format!("selection-{id:?}");
        self.rows.insert(reference.clone(),(Instant::now(),row.clone()));
        Ok(reference)
    }
}

fn selection(app: &tauri::AppHandle,grants:&mut Grants) -> Result<serde_json::Value,String> {
    let selected = crate::codex_selection::snapshot(app)?;
    if selected.is_empty() {return Err("请先在画板选择一张图片".into())}
    if selected.len()>128 || selected.len()+grants.rows.len()>1024 {return Err("交接素材数已达上限，请缩小选区或稍后再试".into())}
    let mut references=Vec::with_capacity(selected.len());
    for row in &selected {
        let reference=grants.issue(row)?;
        references.push(serde_json::json!({"reference":reference,"sceneItemId":row.scene_item_id,"resourceId":row.resource_id,"name":row.name,"width":row.width,"height":row.height}));
    }
    if selected.len()>1 {
        return Ok(serde_json::json!({"content":[{"type":"text","text":serde_json::json!({"count":references.len(),"items":references}).to_string()}]}));
    }
    read_item(app,&selected[0],references[0]["reference"].as_str().unwrap())
}

fn read_item(app:&tauri::AppHandle,row:&crate::codex_selection::SelectedItem,reference:&str)->Result<serde_json::Value,String>{
    let window=app.get_webview_window("main").ok_or("画板未打开")?;
    let record=tauri::async_runtime::block_on(crate::resource_commands::resource_read(window,row.resource_id.clone()))?;
    let image=record["data"].as_str().and_then(|s|s.split_once(',')).ok_or("宿主未返回图片")?.1;
    let resource=&record["record"]["resource"];
    let mut metadata=serde_json::json!({"reference":reference,"sceneItemId":row.scene_item_id,"resourceId":row.resource_id,"name":record["record"]["display_name"],"media":resource["media"],"preview":false});
    let block=if resource["byte_length"].as_u64().ok_or("图片长度无效")?>1_048_576 {
        let extension=match resource["mime"].as_str(){Some("image/jpeg")=>"jpg",Some("image/png")=>"png",Some("image/webp")=>"webp",_=>return Err("不支持的图片格式".into())};
        let bytes=STANDARD.decode(image).map_err(|_|"宿主图片编码无效")?;
        let dib=quickgen_desktop::decode_worker::clipboard_dib(&bytes,extension)?;
        let width=u32::from_le_bytes(dib[4..8].try_into().unwrap());
        let height=i32::from_le_bytes(dib[8..12].try_into().unwrap()).unsigned_abs();
        let mut rgba=Vec::from(&dib[124..]);
        for pixel in rgba.chunks_exact_mut(4){pixel.swap(0,2);}
        let full=image::RgbaImage::from_raw(width,height,rgba).ok_or("预览尺寸无效")?;
        let preview=image::DynamicImage::ImageRgba8(full).thumbnail(480,480);
        let mut png=std::io::Cursor::new(Vec::new());
        preview.write_to(&mut png,image::ImageFormat::Png).map_err(|_|"预览编码失败")?;
        if png.get_ref().len()>1_048_576{return Err("预览超过传输上限".into())}
        metadata["preview"]=true.into();
        metadata["previewWidth"]=preview.width().into();
        metadata["previewHeight"]=preview.height().into();
        serde_json::json!({"type":"image","mimeType":"image/png","data":STANDARD.encode(png.into_inner())})
    }else{serde_json::json!({"type":"image","mimeType":resource["mime"],"data":image})};
    Ok(serde_json::json!({"content":[{"type":"text","text":metadata.to_string()},block]}))
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    version:u8, action:Option<String>, reference:Option<String>, subject:Option<String>,
    image:Option<String>, rule:Option<quickgen_desktop::image_cost_rules::ImageCostRule>, operation:Option<String>, spec:Option<quickgen_desktop::image_trials::TrialSpec>, save_key:Option<String>, name:Option<String>, tags:Option<Vec<String>>,
}

fn checked_item(app:&tauri::AppHandle,grants:&Grants,reference:&str)->Result<crate::codex_selection::SelectedItem,String>{
    let (_,row)=grants.rows.get(reference).ok_or("素材引用已过期或不属于本次配对")?;
    let window=app.get_webview_window("main").ok_or("画板未打开")?;
    let scene=tauri::async_runtime::block_on(crate::resource_commands::scene_snapshot(window))?;
    if !scene["items"].as_array().is_some_and(|items|items.iter().any(|v|v["id"]==row.scene_item_id && v["resourceId"]==row.resource_id)){
        return Err("素材已移除或画板仍在保存，请重新选图".into())
    }
    Ok(row.clone())
}

fn trial(app:&tauri::AppHandle,request:Request,grants:&mut Grants,action:&str)->Result<serde_json::Value,String>{
    let subject=request.subject.filter(|id|id.len()==64 && id.bytes().all(|b|b.is_ascii_hexdigit())).ok_or("缺少配对身份")?;
    let operation=request.operation.filter(|id|!id.trim().is_empty()&&id.len()<=128).ok_or("缺少试跑操作号")?;
    let window=app.get_webview_window("main").ok_or("画板未打开")?;
    let run=tauri::async_runtime::block_on;
    if action=="retry_trial_save"{
        let ack=tauri::async_runtime::block_on(crate::resource_commands::trial_retry_save(window,subject,operation))?;
        return Ok(serde_json::json!({"content":[{"type":"text","text":ack.to_string()}]}))
    }
    if action=="save_trial"{
        let card=tauri::async_runtime::block_on(crate::resource_commands::trial_save(window,subject,operation,request.save_key.ok_or("缺少存卡操作号")?,request.name.ok_or("缺少预设名称")?,request.tags.unwrap_or_default()))?;
        return Ok(serde_json::json!({"content":[{"type":"text","text":card.to_string()}]}))
    }
    let task=if action=="start_trial" {
        let row=checked_item(app,grants,request.reference.as_deref().ok_or("请选择输入图片")?)?;
        let spec=request.spec.ok_or("缺少试跑配置")?;
        tauri::async_runtime::block_on(crate::resource_commands::trial_start(window,subject,operation.clone(),row.resource_id,spec))?
    }else{
        run(crate::resource_commands::trial_find(window,subject,operation.clone()))?
    };
    if task.is_null(){return Err("未查到本次配对的已受理任务，请核对操作号；不会自动重发".into())}
    if action=="trial_result"{
        if task["state"]!="succeeded"{return Err("试跑尚无已保存结果，请查询任务状态".into())}
        let resource=task["outputs"][0]["resource_id"].as_str().ok_or("试跑没有图片输出")?;
        let scene=tauri::async_runtime::block_on(crate::resource_commands::scene_snapshot(app.get_webview_window("main").ok_or("画板未打开")?))?;
        let row=scene["items"].as_array().and_then(|items|items.iter().find(|row|row["resourceId"]==resource && row["taskId"]==task["id"])).ok_or("结果尚未放置或已从画板移除")?;
        let output=crate::codex_selection::SelectedItem{scene_item_id:row["id"].as_str().ok_or("场景项无效")?.into(),resource_id:resource.into(),name:row["name"].as_str().unwrap_or("结果").into(),width:None,height:None};
        return read_item(app,&output,&grants.issue(&output)?)
    }
    let state=if task["savePending"]==true{"save_pending"}else if task["failure"]["outcome_unknown"]==true{"acceptance_unknown"}else{task["state"].as_str().unwrap_or("unknown")};
    let summary=serde_json::json!({"operation":operation,"taskId":task["id"],"state":state,"input":task["request"]["inputs"],"parameters":task["request"]["parameters"],"capability":task["request"]["capability"],"failure":task["failure"],"outputs":task["outputs"]});
    Ok(serde_json::json!({"content":[{"type":"text","text":summary.to_string()}]}))
}

fn serve(app:&tauri::AppHandle,pipe:&mut File,grants:&mut Grants)->Result<serde_json::Value,String>{
    let mut line=Vec::new();
    BufReader::new(pipe.take(28_100_000)).read_until(b'\n',&mut line).map_err(|_|"交接请求中断")?;
    if line.last()!=Some(&b'\n'){return Err("交接请求无效".into())}
    let request:Request=serde_json::from_slice(&line).map_err(|_|"交接协议不兼容")?;
    if request.version!=1{return Err("交接协议版本不兼容".into())}
    grants.rows.retain(|_,(issued,_)|issued.elapsed()<Duration::from_secs(300));
    if let Some(action)=request.action.clone() {
        if matches!(action.as_str(),"start_trial"|"trial_status"|"trial_result"|"save_trial"|"retry_trial_save"){return trial(app,request,grants,&action)}
        if action=="selected_item" {
            let item=crate::codex_selection::snapshot(app)?.into_iter().find(|i|Some(&i.scene_item_id)==request.name.as_ref() && Some(&i.resource_id)==request.image.as_ref()).ok_or("画板选图已变化，请重新交接")?;
            return read_item(app,&item,&grants.issue(&item)?)
        }
        if action=="put_board_image" {
            let data=request.image.ok_or("缺少图片内容")?;
            let name=request.name.filter(|s|!s.trim().is_empty() && s.chars().count()<=128 && !s.chars().any(char::is_control)).ok_or("图片名称无效")?;
            if !["data:image/png;base64,","data:image/jpeg;base64,","data:image/webp;base64,"].iter().any(|prefix|data.starts_with(prefix)){return Err("只接受 PNG、JPEG 或 WebP 图片内容".into())}
            let window=app.get_webview_window("main").ok_or("画板未打开")?;
            let record=tauri::async_runtime::block_on(crate::resource_commands::resource_import(window.clone(),data,name.clone()))?;
            let rid=record["resource"]["id"].as_str().ok_or("图片归档失败")?;
            let id=format!("mcp-{}",unsafe{windows::Win32::System::Com::CoCreateGuid()}.map_err(|_|"无法创建场景标识")?.to_u128());
            app.emit_to("main","codex-place-image",serde_json::json!({"id":id,"resourceId":rid,"name":name})).map_err(|_|"画板未连接")?;
            for _ in 0..40 {
                let scene=tauri::async_runtime::block_on(crate::resource_commands::scene_snapshot(window.clone()))?;
                if scene["items"].as_array().is_some_and(|rows|rows.iter().any(|item|item["id"]==id && item["resourceId"]==rid)){
                    return Ok(serde_json::json!({"content":[{"type":"text","text":format!("图片已放入画板：{name}（{id}）")}]}))
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            return Err("图片已归档，画板尚未确认放置，请先查看画板再决定是否重新导入".into())
        }
        if action=="propose_cost_rule" {
            let rule=request.rule.ok_or("缺少费用规则")?;
            if rule.evidence.trim().is_empty() || rule.evidence.len()>4096 || rule.ceiling_micros==0{return Err("请提供有效的费用依据及上限".into())}
            *app.state::<CostProposal>().0.lock().map_err(|_|"费用建议不可用")?=Some(rule);
            return Ok(serde_json::json!({"content":[{"type":"text","text":"建议已送达。请在 TempKit 设置 → 调用额度查看并确认单次费用规则。尚未授权或发起生成。"}]}))
        }
        if action!="trial_models" || request.reference.is_some(){return Err("未知的交接请求".into())}
        let window=app.get_webview_window("main").ok_or("画板未打开")?;
        let models=tauri::async_runtime::block_on(crate::resource_commands::trial_models(window))?;
        let text=if models.as_array().is_some_and(Vec::is_empty){"尚无已验证连接，请在设置的模型连接页完成验证。".into()}else{models.to_string()};
        return Ok(serde_json::json!({"content":[{"type":"text","text":text}]}))
    }
    let Some(reference)=request.reference else{return selection(app,grants)};
    read_item(app,&checked_item(app,grants,&reference)?,&reference)
}

struct BoardEndpoint(String);

#[tauri::command]
pub fn codex_board_id(window:tauri::WebviewWindow)->Result<String,String>{
    if window.label()!="main"{return Err("仅画板可交接选图".into())}
    Ok(window.state::<BoardEndpoint>().0.clone())
}

fn start_discovery(app:&tauri::AppHandle)->Result<(),String>{
    use std::os::windows::io::AsRawHandle;
    let id=format!("{:032x}",unsafe{windows::Win32::System::Com::CoCreateGuid()}.map_err(|e|e.to_string())?.to_u128());
    let mut pipe=named_server(&format!("TempKit-board-v2-{id}"))?;
    app.manage(BoardEndpoint(id));
    let expected=std::env::current_exe().map_err(|e|e.to_string())?.with_file_name("tempkit-mcp.exe");
    let app=app.clone();
    std::thread::spawn(move||{
        let handle=HANDLE(pipe.as_raw_handle());
        let mut clients:HashMap<u32,(File,Grants)>=HashMap::new();
        loop{
            if unsafe{ConnectNamedPipe(handle,None)}.is_err_and(|e|e.code()!=ERROR_PIPE_CONNECTED.to_hresult()){break}
            clients.retain(|_,(process,_)|{
                let mut status=0;
                unsafe{windows::Win32::System::Threading::GetExitCodeProcess(HANDLE(process.as_raw_handle()),&mut status)}.is_ok() && status==259
            });
            let mut pid=0;
            if unsafe{GetNamedPipeClientProcessId(handle,&mut pid)}.is_ok(){
                if let Ok((peer,path))=quickgen_desktop::codex_peer::process_image(pid){
                    if path.canonicalize().ok().zip(expected.canonicalize().ok()).is_some_and(|(a,b)|a==b){
                        let (_,grants)=clients.entry(pid).or_insert_with(||(peer,Grants::default()));
                        let reply=serve(&app,&mut pipe,grants).unwrap_or_else(|error|serde_json::json!({"isError":true,"content":[{"type":"text","text":error}]}));
                        if writeln!(pipe,"{}",serde_json::json!({"version":1,"reply":reply})).is_ok(){let _=unsafe{FlushFileBuffers(handle)};}
                    }
                }
            }
            let _=unsafe{DisconnectNamedPipe(handle)};
        }
    });
    Ok(())
}

pub fn start(app: &tauri::AppHandle) -> Result<(),String> {
    start_discovery(app)?;
    let mut args=std::env::args().skip_while(|arg|arg!="--codex-client-pid");
    if args.next().is_none(){return Ok(())}
    if crate::runtime_paths::isolated().is_none(){return Err("当前 Codex 交接需要隔离画板".into())}
    let pid=args.next().and_then(|arg|arg.parse::<u32>().ok()).ok_or("需要适配器进程编号")?;
    pair(app,pid)
}

#[tauri::command]
pub fn codex_pair_isolated(window: tauri::WebviewWindow,pid: u32) -> Result<(),String> {
    if !matches!(window.label(),"manager"|"main") || crate::runtime_paths::isolated().is_none(){
        return Err("仅隔离画板可启用测试配对".into())
    }
    pair(window.app_handle(),pid)
}

#[tauri::command]
pub fn codex_pair(window:tauri::WebviewWindow,pid:u32)->Result<(),String>{
    if window.label()!="manager"{return Err("请在设置中连接 Codex".into())}
    pair(window.app_handle(),pid)
}

fn pair(app: &tauri::AppHandle,pid:u32) -> Result<(),String> {
    let (peer,image)=quickgen_desktop::codex_peer::process_image(pid)?;
    let expected=std::env::current_exe().map_err(|e|e.to_string())?.with_file_name("tempkit-mcp.exe");
    if image.canonicalize().map_err(|e|e.to_string())?!=expected.canonicalize().map_err(|e|e.to_string())?{return Err("配对进程与候选适配器不匹配".into())}
    let mut pipe=server(pid)?;
    let active=Arc::new(AtomicBool::new(true));
    app.state::<Pairings>().0.lock().map_err(|_|"连接状态不可用")?.insert(pid,active.clone());
    let watch=active.clone();
    let host=app.clone();
    std::thread::spawn(move||{
        use std::os::windows::io::AsRawHandle;
        while watch.load(Ordering::Acquire){
            let mut status=0;
            if unsafe{windows::Win32::System::Threading::GetExitCodeProcess(HANDLE(peer.as_raw_handle()),&mut status)}.is_err() || status!=259 {
                let pairs=host.state::<Pairings>();
                if let Ok(mut entries)=pairs.0.lock(){
                    if entries.get(&pid).is_some_and(|current|Arc::ptr_eq(current,&watch)){
                        entries.remove(&pid);
                        revoke(pid,&watch);
                    }
                }
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    });
    let app=app.clone();
    std::thread::spawn(move||{
        use std::os::windows::io::AsRawHandle;
        let handle=HANDLE(pipe.as_raw_handle());
        let mut grants=Grants::default();
        while active.load(Ordering::Acquire) {
            let connected=unsafe{ConnectNamedPipe(handle,None)};
            if connected.is_err_and(|e|e.code()!=ERROR_PIPE_CONNECTED.to_hresult()){break}
            let mut actual=0;
            if active.load(Ordering::Acquire) && unsafe{GetNamedPipeClientProcessId(handle,&mut actual)}.is_ok() && actual==pid {
                let result=serve(&app,&mut pipe,&mut grants).unwrap_or_else(|error|serde_json::json!({"isError":true,"content":[{"type":"text","text":error}]}));
                let envelope=serde_json::json!({"version":1,"reply":result});
                if active.load(Ordering::Acquire) && writeln!(pipe,"{envelope}").is_ok(){let _=unsafe{FlushFileBuffers(handle)};}
            }
            let _=unsafe{DisconnectNamedPipe(handle)};
        }
    });
    Ok(())
}
