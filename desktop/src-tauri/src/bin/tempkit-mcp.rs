//! Codex stdio entry point. The running desktop host owns board access.
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};

const VERSION: &str = "2025-03-26";

fn exchange(endpoint:&str,request:&Value) -> Result<Value, String> {
    use std::io::Read;
    use std::os::windows::fs::OpenOptionsExt;
    let name=format!(r"\\.\pipe\{endpoint}");
    // Identification only: the server never needs to impersonate the caller.
    let start=std::time::Instant::now();
    let mut pipe=loop{
        match std::fs::OpenOptions::new().read(true).write(true).custom_flags(0x0010_0000 | 0x0001_0000).open(&name){
            Ok(pipe)=>break pipe,
            Err(e) if e.raw_os_error()==Some(231) && start.elapsed().as_secs()<4=>std::thread::sleep(std::time::Duration::from_millis(30)),
            Err(e)=>return Err(format!("画板连接不可用：{e}")),
        }
    };
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE, System::Pipes::GetNamedPipeServerProcessId};
    let mut server_pid=0;
    unsafe {GetNamedPipeServerProcessId(HANDLE(pipe.as_raw_handle()),&mut server_pid)}.map_err(|_|"无法验证宿主身份")?;
    let (_process,path)=quickgen_desktop::codex_peer::process_image(server_pid)?;
    let expected=std::env::current_exe().map_err(|e|e.to_string())?.with_file_name("quickgen-desktop.exe");
    if path.canonicalize().map_err(|e|e.to_string())?!=expected.canonicalize().map_err(|e|e.to_string())? {
        return Err("宿主与此适配器不属于同一候选".into())
    }
    writeln!(pipe,"{request}").map_err(|_|"宿主连接中断")?;
    let mut bytes=Vec::new();
    let limit=1_500_000;
    io::BufReader::new((&mut pipe).take(limit)).read_until(b'\n',&mut bytes).map_err(|_|"画板连接中断")?;
    if bytes.len() as u64>=limit || bytes.last()!=Some(&b'\n'){return Err("画板回执不完整".into())}
    let mut message:Value=serde_json::from_slice(&bytes).map_err(|_|"画板协议不兼容")?;
    if message["version"]!=1 || !message["reply"]["content"].is_array(){
        return Err("宿主与适配器协议不兼容，请使用同一候选包中的两个程序".into())
    }
    Ok(message["reply"].take())
}

fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

#[derive(Default)]
struct Session {
    initialized:bool,
    board:Option<String>,
    choices:std::collections::HashMap<String,Vec<String>>,
    client:Option<quickgen_desktop::codex_client_state::ClientState>,
}

impl Session {
    fn boards()->Result<Vec<String>,String>{
        let mut boards=Vec::new();
        for entry in std::fs::read_dir(r"\\.\pipe\").map_err(|e|e.to_string())?{
            let name=entry.map_err(|e|e.to_string())?.file_name();
            if let Some(id)=name.to_str().and_then(|n|n.strip_prefix("TempKit-board-v2-")){
                if id.len()==32 && id.bytes().all(|b|b.is_ascii_hexdigit()){boards.push(id.to_owned())}
            }
        }
        boards.sort();
        Ok(boards)
    }
    fn call_board(id:&str,req:&Value)->Result<Value,String>{
        exchange(&format!("TempKit-board-v2-{id}"),req)
    }
    fn host_call(&self,request:Value)->Result<Value,String>{
        if let Some(id)=&self.board{return Self::call_board(id,&request)}
        let ids=Self::boards()?;
        match ids.as_slice(){
            [id]=>Self::call_board(id,&request),
            []=>exchange(&format!("TempKit-selection-v1-{}",std::process::id()),&request),
            _=>Err("请先读取画板选图以确定目标画板".into())
        }
    }
    fn selection_ids(reply:&Value)->Result<Vec<String>,String>{
        let meta:Value=serde_json::from_str(reply["content"][0]["text"].as_str().ok_or("缺少选图信息")?).map_err(|_|"选图格式无效")?;
        let items=meta["items"].as_array().map(Vec::as_slice).unwrap_or_else(||std::slice::from_ref(&meta));
        Ok(items.iter().map(|item|format!("{}:{}",item["sceneItemId"],item["resourceId"])).collect())
    }
    fn selection(&mut self,args:&Value)->Result<Value,String>{
        let ids=Self::boards()?;
        let target=args.get("board").map(|v|v.as_str().ok_or("画板标识无效")).transpose()?;
        let req=match (args.get("item"),args.get("resource")){
            (None,None)=>json!({"version":1}),
            (Some(i),Some(r)) if target.is_some() && i.is_string() && r.is_string()=>json!({"version":1,"action":"selected_item","name":i,"image":r}),
            _=>return Err("画板交接信息不完整".into())
        };
        if let Some(id)=target{
            if !ids.iter().any(|v|v==id){return Err("目标画板已关闭，请重新选择".into())}
            let result=Self::call_board(id,&req)?;
            if result["isError"]!=true{
                if args.get("item").is_none(){
                    if let Some(previous)=self.choices.get(id){
                        if previous!=&Self::selection_ids(&result)?{return Err("选图已变化，请重新读取并选择画板".into())}
                    }
                }
                self.board=Some(id.to_owned());
                self.choices.clear();
            }
            return Ok(result)
        }
        self.board=None;
        self.choices.clear();
        if ids.is_empty(){return self.host_call(req)}
        let mut choices=Vec::new();
        for id in ids{
            let reply=match Self::call_board(&id,&req){
                Err(e) if e=="宿主与此适配器不属于同一候选"=>continue,
                result=>result?,
            };
            if reply["isError"]==true{
                if reply["content"][0]["text"]=="请先在画板选择一张图片"{continue}
                return Ok(reply)
            }
            choices.push((id,reply));
        }
        if choices.len()==1{
            let (id,reply)=choices.pop().unwrap();self.board=Some(id);return Ok(reply)
        }
        if choices.is_empty(){return Err("请在与适配器配套的 TempKit 画板中选择图片".into())}
        let mut blocks=vec![json!({"type":"text","text":"多个画板有选图。请展示以下候选并让用户选择，再调用 board_selection 并传入对应 board。"} )];
        for (index,(id,reply)) in choices.into_iter().enumerate(){
            self.choices.insert(id.clone(),Self::selection_ids(&reply)?);
            if !reply["content"].as_array().is_some_and(|rows|rows.iter().any(|r|r["type"]=="image")){
                let meta:Value=serde_json::from_str(reply["content"][0]["text"].as_str().ok_or("选图数据不完整")?).map_err(|_|"选图格式无效")?;
                if let Some(reference)=meta["items"][0]["reference"].as_str(){
                    let preview=Self::call_board(&id,&json!({"version":1,"reference":reference}))?;
                    blocks.push(json!({"type":"text","text":format!("画板 {} · 选区首图",index+1)}));
                    if let Some(row)=preview["content"].as_array().and_then(|rows|rows.iter().find(|r|r["type"]=="image")){blocks.push(row.clone())}
                }
            }
            blocks.push(json!({"type":"text","text":format!("画板 {} · board={id}",index+1)}));
            if let Some(content)=reply["content"].as_array(){blocks.extend(content.iter().cloned())}
        }
        Ok(json!({"content":blocks}))
    }
    fn trial(&mut self,tool:&str,args:&Value)->Result<Value,String>{
        let operation=args["operation"].as_str().filter(|s|!s.trim().is_empty() && s.len()<=128).ok_or("需要稳定的操作号")?;
        if self.client.is_none(){
            let mut iter=std::env::args().skip_while(|a|a!="--client-state");
            let dir=iter.nth(1).ok_or("此注册仅支持读图。试跑请为适配器配置 --client-state 专用绝对目录")?;
            self.client=Some(quickgen_desktop::codex_client_state::ClientState::open(std::path::Path::new(&dir))?);
        }
        let client=self.client.as_mut().unwrap();
        let mut request=json!({"version":1,"action":tool,"subject":client.subject,"operation":operation});
        if tool=="save_trial"{
            request["save_key"]=args["saveKey"].clone();
            if let Some(tags)=args.get("tags"){request["tags"]=tags.clone();}
            request["name"]=args["name"].clone();
        }
        if tool=="start_trial" {
            let reference=args["reference"].as_str().ok_or("请选择参考图")?;
            let spec:quickgen_desktop::image_trials::TrialSpec=serde_json::from_value(args["spec"].clone()).map_err(|_|"试跑配置无效")?;
            quickgen_desktop::image_trials::check_prompt(&spec.prompt)?;
            if client.record(operation,args)?{
                request["reference"]=json!(reference);
                request["spec"]=json!(spec);
            }else{
                request["action"]=json!("trial_status");
            }
        }
        self.host_call(request)
    }
}

fn dispatch(request: Value, session: &mut Session) -> Option<Value> {
    let id = request.get("id")?;
    let method = request["method"].as_str();
    if request["jsonrpc"] != "2.0" || method.is_none() {
        return Some(error(id, -32600, "Invalid request"));
    }
    let result = match method.unwrap() {
        "initialize" => {
            session.initialized = true;
            json!({"protocolVersion":VERSION,"capabilities":{"tools":{}},
                   "serverInfo":{"name":"TempKit","version":env!("CARGO_PKG_VERSION")}})
        }
        "ping" => json!({}),
        _ if !session.initialized => return Some(error(id,-32002,"Initialize first")),
        "tools/list" => json!({"tools":[{
            "name":"board_selection","description":"查看 TempKit 画板中为本次连接选中的图片","annotations":{"readOnlyHint":true,"openWorldHint":false},
            "inputSchema":{"type":"object","properties":{"board":{"type":"string","description":"用户选择的候选或画板交接标识"},"item":{"type":"string"},"resource":{"type":"string"}},"additionalProperties":false}
        },{
            "name":"put_board_image","description":"把用户提供的已有图片放入当前配对画板。仅收纳；提供完整图片 data URI，最多20 MiB，不接受文件路径或网络 URL。",
            "inputSchema":{"type":"object","required":["name","image"],"additionalProperties":false,"properties":{"name":{"type":"string","maxLength":128},"image":{"type":"string"}}}
        },{
            "name":"read_board_image","description":"凭本次配对取得的短期引用查看指定图片","annotations":{"readOnlyHint":true,"openWorldHint":false},
            "inputSchema":{"type":"object","required":["reference"],"properties":{"reference":{"type":"string","maxLength":96}},"additionalProperties":false}
        },{
            "name":"trial_models","description":"列出已验证连接的模型目录，使用连接编号区分同名模型。图像协议在试跑前校验。","annotations":{"readOnlyHint":true,"openWorldHint":false},
            "inputSchema":{"type":"object","properties":{},"additionalProperties":false}
        },{
            "name":"start_trial","description":"用指定图片与模型试跑。每一轮使用新的稳定操作号，重试同轮必须沿用原号。每次新试跑可能产生费用。",
            "inputSchema":{"type":"object","required":["operation","reference","spec"],"properties":{
                "operation":{"type":"string","maxLength":128},"reference":{"type":"string"},
                "spec":{"type":"object","required":["connection","model","prompt"],"properties":{"binding":{"type":"object","properties":{"connection_id":{"type":"string"},"capability_id":{"type":"string"},"revision":{"type":"string"}},"required":["connection_id","capability_id","revision"],"additionalProperties":false},"connection":{"type":"string"},"model":{"type":"string"},"prompt":{"type":"string","maxLength":2000},"size":{"type":"string"},"quality":{"type":"string"},"response_format":{"type":"string","enum":["b64_json","url"]}},"additionalProperties":false}
            },"additionalProperties":false}
        },{
            "name":"trial_status","description":"用原操作号查回试跑状态与生效配置","annotations":{"readOnlyHint":true,"openWorldHint":false},
            "inputSchema":{"type":"object","properties":{"operation":{"type":"string"}},"required":["operation"],"additionalProperties":false}
        },{
            "name":"trial_result","description":"查看指定一轮已在画板归档的图片","annotations":{"readOnlyHint":true,"openWorldHint":false},
            "inputSchema":{"type":"object","properties":{"operation":{"type":"string"}},"required":["operation"],"additionalProperties":false}
        },{
            "name":"save_trial","description":"从指定成功试跑创建可独立执行的预设。operation 指所选轮次，saveKey 是本次存卡的稳定操作号。",
            "inputSchema":{"type":"object","required":["operation","saveKey","name"],"properties":{"operation":{"type":"string"},"saveKey":{"type":"string"},"name":{"type":"string","maxLength":24},"tags":{"type":"array","items":{"type":"string"},"description":"按这次试跑的用途给出相关标签"}},"additionalProperties":false}
        },{
            "name":"retry_trial_save","description":"重试保存已收到的结果。不会提交新的生成请求。",
            "inputSchema":{"type":"object","required":["operation"],"properties":{"operation":{"type":"string"}},"additionalProperties":false}
        }]}),
        "tools/call" if matches!(request["params"]["name"].as_str(),Some("start_trial"|"trial_status"|"trial_result"|"save_trial"|"retry_trial_save"))=>{
            session.trial(request["params"]["name"].as_str().unwrap(),&request["params"]["arguments"])
                .unwrap_or_else(|text|json!({"isError":true,"content":[{"type":"text","text":text}]}))
        }
        "tools/call" if matches!(request["params"]["name"].as_str(),Some("put_board_image"|"propose_cost_rule"))=>{
            let args=&request["params"]["arguments"];
            let msg=if request["params"]["name"]=="put_board_image"{json!({"version":1,"action":"put_board_image","image":args["image"],"name":args["name"]})}
                else {json!({"version":1,"action":"propose_cost_rule","rule":args["rule"]})};
            session.host_call(msg).unwrap_or_else(|text|json!({"isError":true,"content":[{"type":"text","text":text}]}))
        }
        "tools/call" if request["params"]["name"] == "trial_models" => {
            let args=&request["params"]["arguments"];
            if !args.is_null() && !args.as_object().is_some_and(|o|o.is_empty()){return Some(error(id,-32602,"trial_models takes no arguments"))}
            session.host_call(json!({"version":1,"action":"trial_models"})).unwrap_or_else(|text|json!({"isError":true,"content":[{"type":"text","text":text}]}))
        }
        "tools/call" if request["params"]["name"] == "read_board_image" => {
            let args=&request["params"]["arguments"];
            let Some(reference)=args["reference"].as_str().filter(|s|s.len()<=96 && s.starts_with("selection-") && args.as_object().is_some_and(|o|o.len()==1)) else {
                return Some(error(id,-32602,"Invalid selection reference"));
            };
            session.host_call(json!({"version":1,"reference":reference})).unwrap_or_else(|text|json!({"isError":true,"content":[{"type":"text","text":text}]}))
        }
        "tools/call" if request["params"]["name"] == "board_selection" => {
            let args = &request["params"]["arguments"];
            session.selection(args).unwrap_or_else(|text|json!({"isError":true,"content":[{"type":"text","text":text}]}))
        }
        "tools/call" => return Some(error(id,-32602,"Unknown tool")),
        _ => return Some(error(id,-32601,"Method not found")),
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}

fn main() -> io::Result<()> {
    let mut initialized = Session::default();
    let mut stdout = io::stdout().lock();
    let mut input=io::stdin().lock();
    loop {
        use std::io::Read;
        let mut line=Vec::new();
        if (&mut input).take(28_100_001).read_until(b'\n',&mut line)?==0{break}
        if line.len()>28_100_000{
            writeln!(stdout,"{}",error(&Value::Null,-32600,"Request exceeds image transfer limit"))?;
            break;
        }
        let response = match serde_json::from_slice(&line) {
            Ok(request) => dispatch(request, &mut initialized),
            Err(_) => Some(error(&Value::Null,-32700,"Parse error")),
        };
        if let Some(value) = response {
            writeln!(stdout,"{value}")?;
            stdout.flush()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_requires_initialize_and_notifications_have_no_reply() {
        let mut ready = Session::default();
        let list = json!({"jsonrpc":"2.0","method":"tools/list","id":2});
        assert_eq!(dispatch(list.clone(), &mut ready).unwrap()["error"]["code"], -32002);
        let init = json!({"jsonrpc":"2.0","method":"initialize","id":1});
        assert_eq!(dispatch(init,&mut ready).unwrap()["result"]["protocolVersion"], VERSION);
        assert!(dispatch(json!({"jsonrpc":"2.0","method":"notifications/initialized"}),&mut ready).is_none());
        assert_eq!(dispatch(list,&mut ready).unwrap()["result"]["tools"][0]["name"], "board_selection");
    }

    #[test]
    fn rejects_caller_paths_and_reports_disconnected_host() {
        let mut ready = Session{initialized:true,..Default::default()};
        let mut call = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"board_selection","arguments":{"path":"sample.png"}}});
        assert_eq!(dispatch(call.clone(), &mut ready).unwrap()["error"]["code"], -32602);
        call["params"]["arguments"] = json!({});
        assert_eq!(dispatch(call, &mut ready).unwrap()["result"]["isError"], true);
    }
}
