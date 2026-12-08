//! Lazy, bounded resource worker. The old board remains authoritative until activation.
use std::sync::{Mutex,mpsc::{self,SyncSender}};
use quickgen_desktop::resources::ResourceService;
use tauri::Manager;
use base64::Engine;
#[cfg(feature="desktop-diagnostics")]
#[path="performance_trace.rs"]mod performance_trace;
type Reply=Result<serde_json::Value,String>;
#[derive(serde::Deserialize)]
pub struct VersionEdit {
 action:String,expected:serde_json::Value,#[serde(default)]draft:serde_json::Value,
 #[serde(default)] target:u64,#[serde(default)] new_id:String,#[serde(default)] references:Vec<VersionReference>,
 model:Option<(String,quickgen_desktop::image_protocol::ImageEditPolicy)>
}
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum VersionReference{Existing(String),Import((String,String))}
struct PresetExport {prompt:String,copies:Vec<quickgen_desktop::drag_exports::DragCopy>}
enum Operation {RegisterPresetBinding(String,quickgen_desktop::image_protocol::ImageEditPolicy,bool),PreparePreset(String,mpsc::Sender<Result<PresetExport,String>>),VersionEdit(VersionEdit),AddReferencePreset(serde_json::Value,Vec<(String,String)>),ConfirmCost(quickgen_desktop::image_cost_rules::ImageCostRule),TrialRetrySave(String,String),TrialSave(String,String,String,String,Vec<String>),TrialModels,TrialFind(String,String),TrialStart(String,String,String,quickgen_desktop::image_trials::TrialSpec),ImageBudget(Option<u64>),ImageStorage(String),
#[cfg(feature="desktop-diagnostics")] GenerationTest(String),
ReadImageBinding(quickgen_desktop::contracts::CapabilityRef),UnbindImagePreset(String,serde_json::Value),BindImagePreset(String,String,quickgen_desktop::image_protocol::ImageEditPolicy,quickgen_desktop::contracts::Parameters,serde_json::Value),ImageStart(String),ImageShutdown,ImageResume,ImageRetrySave(String,u32,u64),GatewayProbe(String,mpsc::Sender<Result<(quickgen_desktop::gateway_profiles::GatewayProfile,quickgen_desktop::credential_vault::Secret,String),String>>),GatewayProbeCheck(String,String,Option<Vec<String>>),GatewayList,GatewayConfigure(quickgen_desktop::gateway_profiles::GatewayProfile,quickgen_desktop::credential_vault::Secret),GatewayRotate(String,String,String,quickgen_desktop::credential_vault::Secret),GatewayRevoke(String),CopyRead(String,mpsc::Sender<Result<(String,Vec<u8>),String>>),PrepareDrag(String,mpsc::Sender<Result<quickgen_desktop::drag_exports::DragCopy,String>>),Notes,NoteCreate([f64;4],String),NoteGet(String,bool),NotePatch(String,quickgen_desktop::notes::NotePatch),
#[cfg(feature="desktop-diagnostics")] ReviewFault(bool),
#[cfg(feature="desktop-diagnostics")] NotesFault(String,String,bool),
Read(String),ReadExternal(String),Import(String,String),Prepare(serde_json::Value),Verify(String),Activate(serde_json::Value),Storage,Export,Submit(Vec<quickgen_desktop::tasks::BoardSubmission>),Control(quickgen_desktop::tasks::TaskControl),Feed(Option<u64>),Tasks,Scene,NodePreview(String,String),PlacePreset(u64,String,String,f64,f64),SaveScene(u64,serde_json::Value),Place(quickgen_desktop::scenes::OutputPlacement)}
struct ReadRequest {operation:Operation,reply:mpsc::Sender<Reply>,#[cfg(feature="desktop-diagnostics")] queued:Option<std::time::Instant>}
#[cfg(feature="desktop-diagnostics")]
impl Operation {
 fn trace_name(&self)->&'static str {
  match self {
   Self::RegisterPresetBinding(..)=>"register_preset_binding",Self::ConfirmCost(_)=>"confirm_cost_rule",Self::TrialModels=>"trial_models",
   Self::TrialSave(..)=>"trial_save",
   Self::TrialRetrySave(..)=>"trial_retry_save",
   Self::TrialFind(..)=>"trial_find",Self::TrialStart(..)=>"trial_start",
   Self::ImageBudget(..)=>"image_budget",Self::ImageStorage(..)=>"image_storage",Self::GenerationTest(..)=>"fixture",
   Self::ReadImageBinding(..)=>"binding_read",Self::UnbindImagePreset(..)=>"binding_remove",Self::BindImagePreset(..)=>"binding_save",
   Self::ImageStart(..)=>"image_start",Self::ImageShutdown=>"image_shutdown",Self::ImageResume=>"image_resume",Self::ImageRetrySave(..)=>"image_retry_save",
   Self::GatewayProbe(..)=>"gateway_probe",Self::GatewayProbeCheck(..)=>"gateway_probe_check",Self::GatewayList=>"gateway_list",
   Self::GatewayConfigure(..)=>"gateway_configure",Self::GatewayRotate(..)=>"gateway_rotate",Self::GatewayRevoke(..)=>"gateway_revoke",
   Self::CopyRead(..)=>"copy_read",Self::PreparePreset(..)=>"preset_drag_prepare",Self::PrepareDrag(..)=>"drag_prepare",Self::Notes=>"notes_list",Self::NoteCreate(..)=>"note_create",
   Self::NoteGet(..)=>"note_get",Self::NotePatch(..)=>"note_patch",Self::ReviewFault(..)=>"review_fault",Self::NotesFault(..)=>"notes_fault",
   Self::VersionEdit(..)=>"preset_version",Self::AddReferencePreset(..)=>"add_reference_preset",Self::Read(..)=>"resource_read",Self::ReadExternal(..)=>"external_read",Self::Import(..)=>"resource_import",
   Self::Prepare(..)=>"migration_prepare",Self::Verify(..)=>"migration_verify",Self::Activate(..)=>"migration_activate",
   Self::Storage=>"storage_status",Self::Export=>"recovery_export",Self::Submit(..)=>"task_submit",Self::Control(..)=>"task_control",
   Self::Feed(..)=>"task_feed",Self::Tasks=>"task_snapshot",Self::Scene=>"scene_snapshot",Self::NodePreview(..)=>"node_reference_preview",Self::PlacePreset(..)=>"scene_place_preset",Self::SaveScene(..)=>"scene_save",Self::Place(..)=>"result_place",
  }
 }
}
#[derive(Default)]
pub struct ResourceHost {sender:Mutex<Option<SyncSender<ReadRequest>>>}
// Native file drops use the same bounded worker and full decoder as imports.
// Reading the selected source does not archive it or start any task.
#[tauri::command]
pub async fn read_image(window:tauri::WebviewWindow,path:String)->Reply {
    if window.label()!="main"{return Err("main only".into());}
    dispatch(window,Operation::ReadExternal(path)).await
}
fn read_external(path:&str)->Reply {
    let path=std::path::Path::new(path);
    let image=quickgen_desktop::resources::read_image(path)?;
    Ok(serde_json::json!({"name":path.file_name().unwrap_or_default().to_string_lossy(),"data":format!("data:{};base64,{}",image.mime,base64::engine::general_purpose::STANDARD.encode(image.bytes))}))
}
fn authorized(label:&str,id:&str)->Result<(),String> {
    if label!="main" {return Err("resource access is restricted to the main board".into());}
    if !id.starts_with("r-")||id.len()>128||!id.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-') {return Err("invalid resource ID".into());} Ok(())
}
#[tauri::command]
pub async fn resource_read(window:tauri::WebviewWindow,id:String)->Reply {
    authorized(window.label(),&id)?;
    dispatch(window,Operation::Read(id)).await
}
#[tauri::command]
pub async fn migration_prepare(window:tauri::WebviewWindow,snapshot:serde_json::Value)->Reply {
    if window.label()!="main"{return Err("main only".into());}
    dispatch(window,Operation::Prepare(snapshot)).await
}
async fn dispatch(window:tauri::WebviewWindow,operation:Operation)->Reply {
    let host=window.state::<ResourceHost>();
    let (reply,receive)=mpsc::channel();
    {
        let mut sender=host.sender.lock().map_err(|e|e.to_string())?;
        if sender.is_none() {
            let root=crate::runtime_paths::data(window.app_handle())?.join("resource-store");
            let (tx,rx)=mpsc::sync_channel::<ReadRequest>(16);
            let app=window.app_handle().clone();
            std::thread::Builder::new().name("quickgen-resources".into()).spawn(move|| {
                let mut service=ResourceService::open(&root).and_then(|mut service|{service.recover_mock_tasks()?;Ok(service)});
                #[cfg(feature="desktop-diagnostics")] let mut note_read_fault:Option<String>=None;
                let mut scheduling=service.is_ok();
                let mut active=service.is_ok();
                let mut scheduler_error:Option<String>=None;
                let mut image_worker=quickgen_desktop::image_execution::ImageExecution::default();
                let mut image_shutdown=false;
                let mut pending_request=None;
                let mut request_burst=0usize;
                loop {
                    let mut wake=false;
                    let received=if let Some(request)=pending_request.take(){Ok(request)}else if active||image_worker.needs_poll() {rx.recv_timeout(std::time::Duration::from_millis(25))}else{rx.recv().map_err(|_|mpsc::RecvTimeoutError::Disconnected)};
                    let request=match received {
                        Ok(request)=>Some(request),
                        Err(mpsc::RecvTimeoutError::Timeout)=>None,
                        Err(mpsc::RecvTimeoutError::Disconnected)=>break,
                    };
                    if let Some(request)=request {
                    #[cfg(feature="desktop-diagnostics")] let timing={let name=match &request.operation{Operation::NotePatch(..)=>"note",Operation::Feed(..)=>"feed",Operation::Tasks=>"query",_=>"other"};let operation=request.operation.trace_name();performance_trace::record_operation(&format!("{name}.queue"),Some(operation),request.queued);(name,operation,performance_trace::start())};
                    wake=matches!(&request.operation,Operation::Submit(_)|Operation::TrialStart(..)|Operation::TrialRetrySave(..)|Operation::Control(_)|Operation::ImageRetrySave(..));
                    let result=match &mut service {
                        Ok(service)=>match request.operation {
                            Operation::ImageBudget(limit)=>(||{if let Some(limit)=limit{service.establish_image_budget(limit)?;}serde_json::to_value(service.image_budget_status()?).map_err(|e|e.to_string())})(),
                            Operation::ImageStorage(action)=>match action.as_str(){
                             "status"=>service.image_storage_status(),
                             "drag-status"=>service.drag_storage_status(),
                             "drag-clean"=>service.clean_drag_copies(),
                             "drag-archive"=>service.archive_drag_files(),
                             "clean"|"archive" if image_worker.busy()&&image_worker.needs_poll()=>Err("图片任务正在接收结果，请稍后整理暂存".into()),
                             "clean"=>service.clean_received_copies(),
                             "archive"=>service.archive_image_residue(),
                             _=>Err("unknown storage action".into()),
                            },
                            #[cfg(feature="desktop-diagnostics")]
                            Operation::GenerationTest(action)=>(||{match action.as_str(){
                             "manual-text"=>Ok(serde_json::json!(std::env::var_os("TEMPKIT_TEXT_FIXTURE").is_some())),
                             "performance"=>Ok(serde_json::json!({"mode":quickgen_desktop::generation_fixture::performance_mode()})),
                             "pause-scheduling" if !image_worker.busy()=>{scheduling=false;Ok(serde_json::json!(null))},
                             "resume-scheduling"=>{scheduling=true;wake=true;Ok(serde_json::json!(null))},
                             "performance-timings"=>Ok(performance_trace::take()),
                             "setup"=>{let reference=quickgen_desktop::generation_fixture::setup(service)?;crate::storage::bind_image_preset(&app,"clay",reference,std::collections::BTreeMap::new(),crate::storage::image_configuration(crate::storage::load_config(app.clone())?["abilities"].as_array().ok_or("Invalid abilities")?.iter().find(|card|card["id"]=="clay").ok_or("预设已不存在")?))?;quickgen_desktop::generation_fixture::fault(service,true)},
                             "archive-fault"=>quickgen_desktop::generation_fixture::archive_fault(service,true),
                             "archive-clear"=>quickgen_desktop::generation_fixture::archive_fault(service,false),
                             "download-start"=>quickgen_desktop::generation_fixture::start_download(service),
                             "download-clear"=>quickgen_desktop::generation_fixture::clear_download(service),
                             "drag-fixture"=>quickgen_desktop::generation_fixture::drag_fixture(service),
                             "fault"=>quickgen_desktop::generation_fixture::fault(service,true),
                             "clear"=>quickgen_desktop::generation_fixture::fault(service,false),
                             _=>Err("unknown fixture action".into()),
                            }})(),
                            Operation::RegisterPresetBinding(connection,policy,text)=>service.register_preset_binding(&connection,policy,text).and_then(|b|serde_json::to_value(b.capability.reference).map_err(|e|e.to_string())),
                            Operation::ReadImageBinding(reference)=>service.image_binding(&reference).and_then(|binding|serde_json::to_value(binding).map_err(|e|e.to_string())),
                            Operation::UnbindImagePreset(id,expected)=>crate::storage::unbind_image_preset(&app,&id,expected).map(|_|serde_json::json!(null)),
                            Operation::BindImagePreset(connection_id,preset_id,policy,parameters,expected)=>{
                             (||{
                              if parameters.keys().any(|key|!matches!(key.as_str(),"size"|"quality")){return Err("Only size and quality may be stored as image options".into())}
                              let config=crate::storage::load_config(app.clone())?;
                              let card=config["abilities"].as_array().ok_or("Invalid abilities")?.iter().find(|card|card["id"].as_str()==Some(&preset_id)).ok_or("预设已不存在")?;
                              if (card["referenceResourceId"].is_string()||card["referenceResourceIds"].is_array())&&quickgen_desktop::image_protocol::ImageProtocol::for_model(&policy.model)!=quickgen_desktop::image_protocol::ImageProtocol::GeminiImageChat{return Err("此预设含参考图，请选择支持参考图输入的 Gemini Chat 模型".into())}
                              let binding=service.register_preset_binding(&connection_id,policy,card["generationType"]=="text-to-image")?;
                              let mut task_parameters=parameters.clone();task_parameters.insert("prompt".into(),quickgen_desktop::contracts::ParameterValue::Text(card["prompt"].as_str().ok_or("预设指令无效")?.into()));
                              let preset=quickgen_desktop::contracts::Preset{schema_version:1,id:preset_id.clone(),name:card["name"].as_str().ok_or("预设名称无效")?.into(),capability:binding.capability.reference.clone(),parameters:task_parameters,cover_resource_id:None};
                              preset.validate(&binding.capability).map_err(|_|"预设参数与模型能力不匹配")?;
                              for(key,allowed)in [("size",&binding.policy.sizes),("quality",&binding.policy.qualities)]{if let Some(value)=parameters.get(key){if !matches!(value,quickgen_desktop::contracts::ParameterValue::Text(value) if allowed.contains(value)){return Err("预设参数不在模型配置中".into())}}}
                              crate::storage::bind_image_preset(&app,&preset_id,binding.capability.reference.clone(),parameters,expected)?;
                              serde_json::to_value(binding).map_err(|e|e.to_string())
                             })()
                            },
                            Operation::ImageStart(id)=>if image_shutdown{Err("Image execution is shutting down".into())}else{image_worker.start(service,&id).map(|_|serde_json::json!(null))},
                            Operation::ImageRetrySave(id,attempt,version)=>image_worker.retry_task_save(service,&id,attempt,version).and_then(|task|serde_json::to_value(task).map_err(|e|e.to_string())),
                            Operation::ImageShutdown=>image_worker.check_shutdown(service).map(|_|{image_shutdown=true;serde_json::json!(null)}),
                            Operation::ImageResume=>{image_shutdown=false;Ok(serde_json::json!(null))},
                            Operation::GatewayProbe(id,reply)=>{
                             let result=(||{let secret=service.gateway_secret(&id)?;let connection=service.gateway_connections()?.into_iter().find(|c|c.id==id).ok_or("connection not found")?;Ok((service.gateway_profile(&connection.profile_id)?,secret,connection.credential_ref.ok_or("credential missing")?))})();
                             reply.send(result).map(|_|serde_json::json!(null)).map_err(|_|"connection requester closed".into())
                            },
                            Operation::GatewayProbeCheck(id,reference,models)=>{let authenticated=models.is_some();service.record_gateway_check_version(&id,&reference,models).map(|_|{if authenticated{wake=true;}serde_json::json!({"active":true})})},
                            Operation::GatewayRotate(id,reference,account,token)=>service.rotate_gateway_credential(&id,&reference,&account,token).and_then(|v|serde_json::to_value(v).map_err(|_|"connection response unavailable".into())),
                            Operation::GatewayList=>service.gateway_connection_summaries().and_then(|v|serde_json::to_value(v).map_err(|_|"connection list unavailable".into())),
                            Operation::ConfirmCost(rule)=>service.install_image_cost_rule(&rule).map(serde_json::Value::String),
                            Operation::TrialModels=>service.trial_models().map(serde_json::Value::Array),
                            Operation::TrialSave(subject,operation,key,name,tags)=>(||{
                                let task=service.find_trial(&subject,&operation)?.ok_or("未查到本次配对的试跑")?;
                                let ready=service.gateway_connections()?.iter().any(|c|c.id==task.request.capability.connection_id && c.status==quickgen_desktop::contracts::ConnectionStatus::Ready);
                                crate::storage::save_trial_card(&app,&subject,&key,&name,&task,ready,&tags)
                            })(),
                            Operation::TrialFind(subject,operation)=>service.find_trial(&subject,&operation).and_then(|task|{
                                let retry=task.as_ref().is_some_and(|t|image_worker.status().is_some_and(|w|w.task_id==t.id && w.attempt==t.attempt && w.save_failed) || t.failure.as_ref().is_some_and(|f|f.stage==quickgen_desktop::contracts::FailureStage::Archive));
                                let mut value=serde_json::to_value(task).map_err(|_|"试跑记录编码失败")?;
                                if retry{value["savePending"]=true.into();}
                                Ok(value)
                            }),
                            Operation::TrialRetrySave(subject,operation)=>(||{
                                let task=service.find_trial(&subject,&operation)?.ok_or("未查到本次配对的试跑")?;
                                if image_worker.status().is_some_and(|w|w.task_id==task.id && w.save_failed){
                                    image_worker.retry_task_save(service,&task.id,task.attempt,task.event_version)?;
                                }else{
                                    service.control_mock(quickgen_desktop::tasks::TaskControl{task_id:task.id.clone(),attempt:task.attempt,event_version:task.event_version,action:quickgen_desktop::tasks::TaskAction::RetryArchive})?;
                                }
                                Ok(serde_json::json!({"taskId":task.id,"operation":operation}))
                            })(),
                            Operation::TrialStart(subject,operation,input,spec)=>if image_shutdown{Err("正在退出，无法接收试跑".into())}else{service.start_trial(&subject,&operation,input,spec).and_then(|v|serde_json::to_value(v).map_err(|_|"试跑记录编码失败".into()))},
                            Operation::GatewayConfigure(profile,token)=>service.configure_gateway(profile,token).and_then(|v|serde_json::to_value(v).map_err(|_|"connection response unavailable".into())),
                            Operation::GatewayRevoke(id)=>service.revoke_gateway(&id).map(|_|serde_json::json!({"revoked":true})),
                            Operation::CopyRead(id,reply)=>reply.send(service.read(&id).map(|(record,bytes)|(record.resource.mime,bytes))).map(|_|serde_json::json!(null)).map_err(|_|"copy requester closed".to_string()),
                            Operation::PreparePreset(id,reply)=>{
                                let result=(||{
                                    let config=crate::storage::load_config(app.clone())?;
                                    let card=config["abilities"].as_array().into_iter().flatten().find(|row|row["id"]==id).ok_or("预设已删除")?;
                                    let prompt=card["prompt"].as_str().ok_or("缺少提示词")?.to_owned();
                                    let ids=ordered_preset_references(card)?;
                                    let copies=ids.iter().map(|id|service.prepare_drag_copy(id)).collect::<Result<Vec<_>,_>>()?;
                                    Ok(PresetExport{prompt,copies})
                                })();
                                reply.send(result).map(|_|serde_json::Value::Null).map_err(|_|"drag requester closed".to_owned())
                            },
                            Operation::PrepareDrag(id,reply)=>{let result=service.prepare_drag_copy(&id);reply.send(result).map(|_|serde_json::json!(null)).map_err(|_|"drag requester closed".to_string())},
                            #[cfg(feature="desktop-diagnostics")]
                            Operation::ReviewFault(enabled)=>service.review_archive_fault(enabled),
                            #[cfg(feature="desktop-diagnostics")]
                            Operation::NotesFault(id,stage,enabled)=>{
                             if stage=="read"{note_read_fault=if enabled{Some(id)}else{None};Ok(serde_json::json!({"enabled":enabled}))}
                             else if stage=="write"{service.notes_write_fault(&id,enabled)}else{Err("unknown note fault stage".into())}
                            },
                            Operation::Notes=>service.notes_list().and_then(|v|serde_json::to_value(v).map_err(|e|e.to_string())),
                            Operation::NoteCreate(area,monitor)=>service.note_create_in(area,monitor).and_then(|v|serde_json::to_value(v).map_err(|e|e.to_string())),
                            Operation::NoteGet(id,_editor)=>{
                             #[cfg(feature="desktop-diagnostics")]
                             if _editor&&note_read_fault.as_deref()==Some(id.as_str()){Err("isolated note read failure".into())}else{service.note_get(&id).and_then(|v|serde_json::to_value(v).map_err(|e|e.to_string()))}
                             #[cfg(not(feature="desktop-diagnostics"))]
                             service.note_get(&id).and_then(|v|serde_json::to_value(v).map_err(|e|e.to_string()))
                            },
                            Operation::NotePatch(id,patch)=>service.note_patch(&id,patch).and_then(|v|serde_json::to_value(v).map_err(|e|e.to_string())),
                            Operation::ReadExternal(path)=>read_external(&path),
                            Operation::Read(id)=>service.read(&id).map(|(record,bytes)|serde_json::json!({"record":record,"data":format!("data:{};base64,{}",record.resource.mime,base64::engine::general_purpose::STANDARD.encode(bytes))})),
                            Operation::VersionEdit(mut edit)=>(||{
                             let mut held=Vec::new();
                             let owner=format!("version-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_|"时钟无效")?.as_nanos());
                             let result=(||{
                              if matches!(edit.action.as_str(),"save"|"copy"){
                               if edit.expected["generationType"]=="text-to-image"&&!edit.references.is_empty(){return Err("文生图预设不接受参考图".into())}
                               let mut ids=Vec::new();
                               for reference in edit.references{
                                let id=match reference{VersionReference::Existing(id)=>id,VersionReference::Import((data,name))=>{
                                 let (bytes,ext)=decode_import(&data)?;
                                 service.import_bytes(bytes,ext,name,quickgen_desktop::contracts::Provenance{task_id:None,parent_ids:vec![]})?.resource.id
                                }};
                                if !held.contains(&id){service.retain("preset_reference",&owner,&id)?;held.push(id.clone());}
                                ids.push(id);
                               }
                               let obj=edit.draft.as_object_mut().ok_or("无效预设")?;obj.remove("referenceResourceId");obj.remove("referenceResourceIds");
                               if !ids.is_empty(){edit.draft["referenceResourceIds"]=serde_json::json!(ids);}
                               if let Some((connection,policy))=edit.model{
                                let binding=service.register_preset_binding(&connection,policy,edit.expected["generationType"]=="text-to-image")?;
                                edit.draft["imageBinding"]=serde_json::to_value(binding.capability.reference).map_err(|e|e.to_string())?;
                               }
                               if let Some(reference)=edit.draft.get("imageBinding").filter(|v|!v.is_null()){
                                let binding=service.image_binding(&serde_json::from_value(reference.clone()).map_err(|_|"无效模型绑定")?)?;
                                if !ids.is_empty()&&quickgen_desktop::image_protocol::ImageProtocol::for_model(&binding.policy.model)!=quickgen_desktop::image_protocol::ImageProtocol::GeminiImageChat{return Err("此模型不支持预设参考图".into())}
                               }
                              }
                              crate::storage::edit_version(&app,&edit.expected,&edit.action,&edit.draft,edit.target,&edit.new_id)
                             })();
                             if result.is_err(){for id in held{service.release("preset_reference",&owner,&id)?;}}
                             else{service.release_unused_preset_references(&crate::storage::load_config(app.clone())?)?;}
                             result
                            })(),
                            Operation::AddReferencePreset(mut card,images)=>(||{
                             let id=card["id"].as_str().ok_or("预设缺少标识")?.to_owned();
                             let config=crate::storage::load_config(app.clone())?;
                             if config["abilities"].as_array().is_some_and(|cards|cards.iter().any(|c|c["id"]==id)){return Ok(serde_json::Value::Null)}
                             let mut resources=Vec::with_capacity(images.len());
                             let result=(||{
                              for (data,name) in images{
                               let (bytes,ext)=decode_import(&data)?;
                               let record=service.import_bytes(bytes,ext,name,quickgen_desktop::contracts::Provenance{task_id:None,parent_ids:vec![]})?;
                               resources.push(record.resource.id.clone());
                               service.retain("preset_reference",&id,&record.resource.id)?;
                              }
                              card["referenceResourceIds"]=serde_json::json!(&resources);
                              crate::storage::add_ability(app.clone(),card)
                             })();
                             if let Err(error)=result{
                              let saved=crate::storage::load_config(app.clone())?;
                              if saved["abilities"].as_array().is_some_and(|cards|cards.iter().any(|c|c["id"]==id&&c["referenceResourceIds"]==serde_json::json!(&resources))){return Ok(serde_json::Value::Null)}
                              for resource in resources{service.release("preset_reference",&id,&resource)?;service.retire(&resource)?;}
                              return Err(error)
                             }
                             Ok(serde_json::Value::Null)
                            })(),
                            Operation::Import(data,name)=>decode_import(&data).and_then(|(bytes,extension)|service.import_bytes(bytes,extension,name,quickgen_desktop::contracts::Provenance{task_id:None,parent_ids:vec![]})).and_then(|record|serde_json::to_value(record).map_err(|e|e.to_string())),
                            Operation::Prepare(mut snapshot)=>crate::storage::migration_backup(&app).and_then(|backup|{
                                let object=snapshot.as_object_mut().ok_or("scene must be an object")?;object.insert("configBackup".into(),backup);
                                service.prepare_migration(snapshot).map(|id|serde_json::json!({"migrationId":id}))
                            }),
                            Operation::Verify(id)=>service.copy_migration(&id).and_then(|_|service.verify_migration(&id)),
                            Operation::Storage=>service.active_scene().map(|scene|serde_json::json!({"scene":scene,"activationAllowed":true,"isolated":crate::runtime_paths::isolated().is_some()})),
                            Operation::Export=>crate::tool_install::recovery_config(&app).and_then(|config|service.export_recovery(config)),
                            Operation::Activate(mut snapshot)=>crate::storage::migration_backup(&app).and_then(|backup|{
                                snapshot.as_object_mut().ok_or("scene must be an object")?.insert("configBackup".into(),backup);
                                let id=service.prepare_migration(snapshot)?;service.copy_migration(&id)?;service.activate_migration(&id)
                            }),
                            Operation::Submit(submissions)=>crate::storage::load_config(app.clone()).and_then(|config|serde_json::to_value(submissions.into_iter().map(|submission|match submission{quickgen_desktop::tasks::BoardSubmission::Image(s)=>service.admit_board_submission(s,&config),quickgen_desktop::tasks::BoardSubmission::Text(s)=>service.admit_text_submission(s,&config)}).collect::<Vec<_>>()).map_err(|e|e.to_string())),
                            Operation::Tasks=>service.task_snapshot().and_then(|tasks|serde_json::to_value(tasks).map_err(|e|e.to_string())),
                            Operation::Control(command)=>service.control_mock(command).and_then(|task|serde_json::to_value(task).map_err(|e|e.to_string())),
                            Operation::Feed(after)=>service.task_feed(after).and_then(|feed|serde_json::to_value(feed).map_err(|e|e.to_string())).map(|mut feed|{feed["scheduler_error"]=serde_json::json!(scheduler_error);feed["image_work"]=serde_json::json!(image_worker.status());feed}),
                            Operation::Scene=>service.scene_snapshot().map(|scene|serde_json::json!(scene)),
                            Operation::NodePreview(node,id)=>(||{
                                let scene=service.scene_snapshot()?.ok_or("画板尚未初始化")?;
                                let snapshot=scene["presetNodes"].as_array().into_iter().flatten()
                                    .find(|entry|entry["id"]==node).map(|entry|&entry["snapshot"]).ok_or("节点已移除")?;
                                if !snapshot["referenceResourceIds"].as_array().is_some_and(|ids|ids.iter().any(|value|*value==id)){
                                    return Err("参考图不属于此节点".into());
                                }
                                let (record,bytes)=service.read(&id)?;
                                Ok(serde_json::json!({"data":format!("data:{};base64,{}",record.resource.mime,base64::engine::general_purpose::STANDARD.encode(bytes))}))
                            })(),
                            Operation::PlacePreset(revision,id,preset,x,y)=>(||{
                                if let Some(saved)=service.replay_preset_placement(revision,&id)?{return Ok(saved)}
                                let config=crate::storage::load_config(app.clone())?;
                                let card=config["abilities"].as_array().into_iter().flatten()
                                    .find(|card|card["id"]==preset).ok_or("预设已删除")?;
                                if card["coverWarning"].is_string(){return Err("预设封面缺失".into())}
                                let reference_ids=ordered_preset_references(card)?;
                                for resource in &reference_ids{service.read(resource)?;}
                                let mut inputs=vec![];
                                let mut outputs=vec![];
                                if let Some(binding)=card.get("imageBinding").filter(|value|!value.is_null()){
                                    let reference=serde_json::from_value(binding.clone()).map_err(|_|"无效能力绑定")?;
                                    let capability=service.image_binding(&reference)?.capability;
                                    inputs=capability.inputs.into_iter().filter(|port|port.role!="reference").collect();
                                    outputs=capability.outputs;
                                }else if card["referenceResourceId"].is_null() && card["referenceResourceIds"].is_null(){
                                    (inputs,outputs)=quickgen_desktop::tasks::mock_image_ports();
                                }
                                let mut cover=None;
                                if let Some(data)=card["cover"].as_str().filter(|data|!data.is_empty()){
                                    let (bytes,ext)=decode_import(data)?;
                                    cover=Some(service.import_bytes(bytes,ext,format!("preset-cover.{ext}"),
                                        quickgen_desktop::contracts::Provenance{task_id:None,parent_ids:vec![]})?.resource.id);
                                }
                                let mut snapshot=serde_json::json!({"version":1,"presetId":preset,"name":card["name"],"prompt":card["prompt"],
                                    "presetVersion":card["activeVersion"].as_u64().unwrap_or(1),"coverPreset":card["coverPreset"].as_str().unwrap_or(&preset),
                                    "coverResourceId":cover,"referenceResourceIds":reference_ids,"inputs":inputs,"outputs":outputs,
                                    "panelAspect":card["panelAspect"],"imageParameters":card["imageParameters"],"outputCount":card["outputCount"].as_u64().unwrap_or(1)});
                                if let Some(text)=card["negativePrompt"].as_str().filter(|text|!text.trim().is_empty()){
                                    snapshot["negativePrompt"]=serde_json::json!(text);
                                }
                                service.place_preset_node(revision,serde_json::json!({"id":id,"x":x,"y":y,"snapshot":snapshot}))
                            })(),
                            Operation::SaveScene(revision,scene)=>service.save_scene(revision,scene),
                            Operation::Place(p)=>service.place_task_output(p.revision,&p.task_id,p.attempt,&p.resource_id,p.x,p.y),
                        },
                        Err(error)=>Err(error.clone()),
                    };
                    #[cfg(feature="desktop-diagnostics")] performance_trace::record_operation(&format!("{}.service",timing.0),Some(timing.1),timing.2);
                    let _=request.reply.send(result);
                    // Preserve FIFO and durable replies, but do not insert a
                    // potentially slow archive commit before every queued UI
                    // request. Bound the burst so completion cannot starve.
                    request_burst+=1;
                    if !wake&&request_burst<4 {
                        if let Ok(next)=rx.try_recv(){pending_request=Some(next);continue}
                    }
                    }
                    request_burst=0;
                    if let Ok(service)=&mut service {
                        // poll never waits for HTTP/decoding; failed saves retain their
                        // payload and are exposed separately from durable task events.
                        #[cfg(feature="desktop-diagnostics")] let poll_time=performance_trace::start();
                        match image_worker.poll(service){Ok(Some(_))=>wake=true,Ok(None)=>{},Err(_)=>{}}
                        #[cfg(feature="desktop-diagnostics")] performance_trace::record("worker.poll",poll_time);
                    }
                    if scheduling&&(active||wake) {
                        if let Ok(service)=&mut service {
                            #[cfg(feature="desktop-diagnostics")] let schedule_time=performance_trace::start();
                            let step=if image_worker.busy(){Ok(false)}else{service.tick_mock().and_then(|mock_work|{
                                if image_shutdown{Ok(mock_work)}else{image_worker.start_next(service).map(|network_work|mock_work||network_work)}
                            })};
                            #[cfg(feature="desktop-diagnostics")] performance_trace::record("worker.schedule",schedule_time);
                            match step{
                                Ok(work)=>active=work,
                                Err(error)=>{
                                // A storage failure needs recovery, never a busy retry loop.
                                eprintln!("mock scheduler stopped: {error}");scheduler_error=Some(error);scheduling=false;active=false;
                                }
                            }
                        }
                    }
                }
            }).map_err(|e|e.to_string())?;
            *sender=Some(tx);
        }
        sender.as_ref().unwrap().try_send(ReadRequest{operation,reply,#[cfg(feature="desktop-diagnostics")] queued:performance_trace::start()}).map_err(|e|format!("resource worker busy or stopped: {e}"))?;
    }
    tauri::async_runtime::spawn_blocking(move||receive.recv().map_err(|e|e.to_string())?).await.map_err(|e|e.to_string())?
}

pub async fn trial_models(window:tauri::WebviewWindow)->Reply {
    dispatch(window,Operation::TrialModels).await
}
pub async fn trial_find(window:tauri::WebviewWindow,subject:String,operation:String)->Reply{
    dispatch(window,Operation::TrialFind(subject,operation)).await
}
pub async fn trial_save(window:tauri::WebviewWindow,subject:String,operation:String,key:String,name:String,tags:Vec<String>)->Reply{
    dispatch(window,Operation::TrialSave(subject,operation,key,name,tags)).await
}
pub async fn trial_retry_save(window:tauri::WebviewWindow,subject:String,operation:String)->Reply{
    dispatch(window,Operation::TrialRetrySave(subject,operation)).await
}
pub async fn trial_start(window:tauri::WebviewWindow,subject:String,operation:String,input:String,spec:quickgen_desktop::image_trials::TrialSpec)->Reply{
    dispatch(window,Operation::TrialStart(subject,operation,input,spec)).await
}
#[tauri::command]
pub async fn recovery_export(window:tauri::WebviewWindow)->Reply{
    if window.label()!="main"{return Err("main only".into());}dispatch(window,Operation::Export).await
}
#[tauri::command]
pub async fn storage_status(window:tauri::WebviewWindow)->Reply{
    if window.label()!="main"{return Err("main only".into());}dispatch(window,Operation::Storage).await
}
#[tauri::command]
pub async fn migration_activate(window:tauri::WebviewWindow,snapshot:serde_json::Value)->Reply{
    // R4 isolated rehearsal and native acceptance passed. Activation still
    // verifies the original backup and every mapped body before committing.
    if window.label()!="main"{return Err("main only".into());}
    dispatch(window,Operation::Activate(snapshot)).await
}
#[tauri::command]
pub async fn register_preset_binding(window:tauri::WebviewWindow,connection:String,policy:quickgen_desktop::image_protocol::ImageEditPolicy,text:bool)->Reply{
 if !matches!(window.label(),"manager"|"library"){return Err("manager only".into())}
 dispatch(window,Operation::RegisterPresetBinding(connection,policy,text)).await
}
#[tauri::command]
pub async fn preset_model_choices(window:tauri::WebviewWindow)->Reply{
 if !matches!(window.label(),"manager"|"library"){return Err("manager only".into())}
 dispatch(window,Operation::TrialModels).await
}
#[tauri::command]
pub async fn preset_edit(window:tauri::WebviewWindow,edit:VersionEdit)->Reply{
 if !matches!(window.label(),"manager"|"library"){return Err("manager only".into())}
 if !["save","switch","copy","deleteVersion","deletePreset"].contains(&edit.action.as_str()){return Err("无效版本操作".into())}
 if edit.references.iter().any(|r|matches!(r,VersionReference::Import((data,name)) if data.len()>7*1024*1024||name.trim().is_empty()||name.len()>1024)){return Err("无效参考图".into())}
 if edit.references.iter().filter_map(|r|match r{VersionReference::Import((data,_))=>Some(data.len()),_=>None}).sum::<usize>()>64*1024*1024{return Err("参考图合计过大".into())}
 dispatch(window,Operation::VersionEdit(edit)).await
}
#[tauri::command]
pub async fn preset_reference_preview(window:tauri::WebviewWindow,id:String,preset_id:String)->Reply{
 if window.label()!="manager"{return Err("manager only".into())}
 let config=crate::storage::load_config(window.app_handle().clone())?;
 let visible=config["abilities"].as_array().into_iter().flatten().any(|card|card["id"]==preset_id&&(card["referenceResourceId"]==id||card["referenceResourceIds"].as_array().is_some_and(|ids|ids.iter().any(|v|*v==id))));
 if !visible{return Err("参考图未关联此预设".into())}
 dispatch(window,Operation::Read(id)).await
}
#[tauri::command]
pub async fn add_reference_preset(window:tauri::WebviewWindow,ability:serde_json::Value,images:Vec<(String,String)>)->Reply{
 if window.label()!="manager"||images.is_empty()||images.len()>u16::MAX as usize||images.iter().any(|(data,name)|data.len()>7*1024*1024||name.trim().is_empty()||name.len()>1024){return Err("无效参考图".into())}
 if images.iter().map(|(data,_)|data.len()).sum::<usize>()>64*1024*1024{return Err("参考图合计过大，请压缩后再添加".into())}
 dispatch(window,Operation::AddReferencePreset(ability,images)).await
}
#[tauri::command]
pub async fn resource_import(window:tauri::WebviewWindow,data:String,name:String)->Reply{
    if window.label()!="main"||data.len()>28*1024*1024||name.trim().is_empty()||name.len()>1024{return Err("invalid image import".into());}
    dispatch(window,Operation::Import(data,name)).await
}
fn decode_import(data:&str)->Result<(Vec<u8>,&'static str),String>{
    let (header,payload)=data.split_once(',').ok_or("invalid image data")?;
    let extension=match header {"data:image/png;base64"=>"png","data:image/jpeg;base64"=>"jpg","data:image/webp;base64"=>"webp",_=>return Err("unsupported image data".into())};
    let bytes=base64::engine::general_purpose::STANDARD.decode(payload).map_err(|e|e.to_string())?;
    if bytes.is_empty()||bytes.len()>20*1024*1024{return Err("image exceeds 20 MiB or is empty".into())}Ok((bytes,extension))
}
#[tauri::command]
pub async fn scene_snapshot(window:tauri::WebviewWindow)->Reply{
    if window.label()!="main"{return Err("main only".into());}dispatch(window,Operation::Scene).await
}
#[tauri::command]
pub async fn scene_save(window:tauri::WebviewWindow,revision:u64,scene:serde_json::Value)->Reply{
    if window.label()!="main"{return Err("main only".into());}dispatch(window,Operation::SaveScene(revision,scene)).await
}
#[tauri::command]
pub async fn node_reference_preview(window:tauri::WebviewWindow,node:String,id:String)->Reply{
    authorized(window.label(),&id)?;
    dispatch(window,Operation::NodePreview(node,id)).await
}
#[tauri::command]
pub async fn scene_place_preset(window:tauri::WebviewWindow,revision:u64,id:String,preset:String,x:f64,y:f64)->Reply{
    if window.label()!="main"||id.len()>128||!id.starts_with("node-")||!x.is_finite()||!y.is_finite(){return Err("invalid node placement".into())}
    dispatch(window,Operation::PlacePreset(revision,id,preset,x,y)).await
}
#[tauri::command]
pub async fn scene_place_output(window:tauri::WebviewWindow,placement:quickgen_desktop::scenes::OutputPlacement)->Reply{
    if window.label()!="main"{return Err("main only".into());}dispatch(window,Operation::Place(placement)).await
}
#[tauri::command]
pub async fn task_submit(window:tauri::WebviewWindow,submissions:Vec<quickgen_desktop::tasks::BoardSubmission>)->Reply{
    if window.label()!="main"||submissions.is_empty()||submissions.len()>100{return Err("invalid task batch".into());}
    dispatch(window,Operation::Submit(submissions)).await
}
#[tauri::command]
pub async fn task_feed(window:tauri::WebviewWindow,after:Option<u64>)->Reply{
    if window.label()!="main"{return Err("main only".into());}dispatch(window,Operation::Feed(after)).await
}
#[tauri::command]
pub async fn task_control(window:tauri::WebviewWindow,command:quickgen_desktop::tasks::TaskControl)->Reply{
    if window.label()!="main"{return Err("main only".into());}dispatch(window,Operation::Control(command)).await
}
#[tauri::command]
pub async fn task_snapshot(window:tauri::WebviewWindow)->Reply{
    if window.label()!="main"{return Err("main only".into());}dispatch(window,Operation::Tasks).await
}
#[tauri::command]
pub async fn migration_verify(window:tauri::WebviewWindow,id:String)->Reply{
    if window.label()!="main"||!id.starts_with("migration-")||id.len()!=74||!id[10..].bytes().all(|b|b.is_ascii_hexdigit()){return Err("invalid migration request".into());}
    dispatch(window,Operation::Verify(id)).await
}
#[cfg(test)] mod tests {
    #[test]fn import_transport_rejects_arbitrary_paths_and_types(){
        for data in ["C:/private.png","https://example.com/image.png","data:image/svg+xml;base64,PHN2Zz4=","data:image/png;base64,","data:image/png;base64,???"]{assert!(super::decode_import(data).is_err());}
        assert_eq!(super::decode_import("data:image/png;base64,AQID").unwrap(),(vec![1,2,3],"png"));
        // Transport parsing is followed by actual decode in ResourceService.
    }
    #[test] fn only_main_and_opaque_ids_allowed() {
        assert!(super::authorized("main","r-123-456").is_ok());
        for id in ["../file","https://example.com","file:///a","r-../secret",""] {assert!(super::authorized("main",id).is_err());}
        assert!(super::authorized("manager","r-123").is_err());
    }
}


#[tauri::command]
pub async fn review_archive_fault(window:tauri::WebviewWindow,enabled:bool)->Reply {
    if window.label()!="main"||crate::runtime_paths::isolated().is_none(){return Err("isolated diagnostic only".into())}
    #[cfg(feature="desktop-diagnostics")]
    {dispatch(window,Operation::ReviewFault(enabled)).await}
    #[cfg(not(feature="desktop-diagnostics"))]
    {let _=enabled;Err("diagnostic feature disabled".into())}
}

fn note_authorized(label:&str,id:&str)->Result<(),String>{
 if !id.starts_with("note-")||id.len()>128||!id.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'-'){return Err("invalid note ID".into())}
 if label!="main"&&label!=id{return Err("note window identity mismatch".into())}Ok(())
}
#[tauri::command]
pub async fn notes_list(window:tauri::WebviewWindow)->Reply{
 if window.label()!="main"{return Err("main only".into())}dispatch(window,Operation::Notes).await
}
#[tauri::command]
pub async fn note_create(window:tauri::WebviewWindow)->Reply{
 if window.label()!="main"{return Err("main only".into())}let monitor=window.current_monitor().map_err(|e|e.to_string())?.or(window.primary_monitor().map_err(|e|e.to_string())?).ok_or("No available work area")?;let area=monitor.work_area();let scale=monitor.scale_factor();let bounds=[area.position.x as f64/scale,area.position.y as f64/scale,area.size.width as f64/scale,area.size.height as f64/scale];dispatch(window,Operation::NoteCreate(bounds,monitor.name().cloned().unwrap_or_default())).await
}
#[tauri::command]
pub async fn note_get(window:tauri::WebviewWindow,id:String)->Reply{
 note_authorized(window.label(),&id)?;let editor=window.label()!="main";dispatch(window,Operation::NoteGet(id,editor)).await
}
#[tauri::command]
pub async fn note_patch(window:tauri::WebviewWindow,id:String,patch:quickgen_desktop::notes::NotePatch)->Reply{
 note_authorized(window.label(),&id)?;let app=window.app_handle().clone();
 #[cfg(feature="desktop-diagnostics")] let dispatch_time=performance_trace::start();
 let value=dispatch(window,Operation::NotePatch(id,patch)).await?;
 #[cfg(feature="desktop-diagnostics")] performance_trace::record("note.dispatch",dispatch_time);
 #[cfg(feature="desktop-diagnostics")] let emit_time=performance_trace::start();
 use tauri::Emitter;let _=app.emit("note-changed",&value);
 #[cfg(feature="desktop-diagnostics")] performance_trace::record("note.emit",emit_time);
 Ok(value)
}
#[cfg(test)]mod note_permissions {
 #[test]fn windows_cannot_edit_other_notes(){
  assert!(super::note_authorized("main","note-a").is_ok());
  assert!(super::note_authorized("note-a","note-a").is_ok());
  for (label,id) in [("note-a","note-b"),("manager","note-a"),("main","../private"),("main","note-a/b")]{assert!(super::note_authorized(label,id).is_err())}
 }
}

#[tauri::command]
pub async fn notes_test_fault(window:tauri::WebviewWindow,id:String,stage:String,enabled:bool)->Reply{
 if window.label()!="main"||crate::runtime_paths::isolated().is_none()||!matches!(crate::board::diagnostic_mode(),"notes-fault"|"tool-protocol"){return Err("isolated notes fault diagnostic only".into())}
 note_authorized(window.label(),&id)?;
 #[cfg(feature="desktop-diagnostics")]{dispatch(window,Operation::NotesFault(id,stage,enabled)).await}
 #[cfg(not(feature="desktop-diagnostics"))]{let _=(stage,enabled);Err("diagnostic feature disabled".into())}
}


fn ordered_preset_references(card:&serde_json::Value)->Result<Vec<String>,String>{
    match card.get("referenceResourceIds"){
        Some(ids)=>serde_json::from_value(ids.clone()).map_err(|_|"无效参考图列表".into()),
        None=>Ok(card["referenceResourceId"].as_str().map(String::from).into_iter().collect()),
    }
}
fn drag_target_outside(window:&tauri::WebviewWindow,x:f64,y:f64)->Result<bool,String>{
 use windows::Win32::{Foundation::POINT,UI::{Input::KeyboardAndMouse::{GetAsyncKeyState,VK_LBUTTON,VK_ESCAPE},
    WindowsAndMessaging::{GetCursorPos,WindowFromPoint,GetAncestor,GA_ROOT}}};
 unsafe{
  if GetAsyncKeyState(i32::from(VK_LBUTTON.0))>=0||GetAsyncKeyState(i32::from(VK_ESCAPE.0))<0{return Ok(false);}
  let mut p=POINT::default();GetCursorPos(&mut p).map_err(|e|e.to_string())?;
  let origin=window.inner_position().map_err(|e|e.to_string())?;
  let dpi=window.scale_factor().map_err(|e|e.to_string())?;
  if ((f64::from(p.x-origin.x)/dpi-x).hypot(f64::from(p.y-origin.y)/dpi-y))<=4.{return Ok(false);}
  let target=GetAncestor(WindowFromPoint(p),GA_ROOT);
  Ok(!target.0.is_null()&&!window.app_handle().webview_windows().values().any(|w|w.hwnd().is_ok_and(|hwnd|hwnd==target)))
 }
}
#[tauri::command]
pub fn preset_external_target(window:tauri::WebviewWindow,x:f64,y:f64)->Result<bool,String>{
 if window.label()!="main"{return Err("main only".into())}
 drag_target_outside(&window,x,y)
}
#[tauri::command]
pub async fn preset_drag_out(window:tauri::WebviewWindow,id:String,x:f64,y:f64,preview:Option<quickgen_desktop::native_file_drag::CardPreview>)->Reply{
 if window.label()!="main"{return Err("main only".into())}
 if !drag_target_outside(&window,x,y)?{return Ok(serde_json::json!({"outcome":"Cancelled"}))}
 if DRAG_ACTIVE.swap(true,std::sync::atomic::Ordering::AcqRel){return Err("已有拖放进行中".into())}
 let active=DragActive;let (send,receive)=mpsc::channel();
 dispatch(window.clone(),Operation::PreparePreset(id,send)).await?;
 let export=receive.recv().map_err(|e|e.to_string())??;
 let (finish,wait)=mpsc::channel::<Reply>();let source=window.clone();
 window.run_on_main_thread(move||{
  let result=(||{
   if !drag_target_outside(&source,x,y)?{return Ok(serde_json::json!({"outcome":"Cancelled"}))}
   let paths:Vec<_>=export.copies.iter().map(|copy|copy.path.as_path()).collect();
   let diagnostic=crate::runtime_paths::isolated().map(|root|root.join("preset-drag.json"));
   let outcome=quickgen_desktop::native_file_drag::drag_preset(&export.prompt,&paths,diagnostic.as_deref(),source.hwnd().map_err(|e|e.to_string())?.0 as isize,preview)?;
   if let quickgen_desktop::native_file_drag::DropOutcome::Returned(px,py)=outcome{
    let pos=source.inner_position().map_err(|e|e.to_string())?;let scale=source.scale_factor().map_err(|e|e.to_string())?;
    return Ok(serde_json::json!({"outcome":"Returned","x":f64::from(px-pos.x)/scale,"y":f64::from(py-pos.y)/scale}))
   }
   Ok(serde_json::json!({"outcome":format!("{outcome:?}")}))
  })();
  drop(export);let _=finish.send(result);
 }).map_err(|e|e.to_string())?;
 tauri::async_runtime::spawn_blocking(move||{
  let _active=active;
  let result=wait.recv().map_err(|e|e.to_string())??;
  if result["outcome"]=="Cancelled"{
   // OLE may return while the same Escape is still reaching the WebView.
   // Keep ownership of that gesture without blocking the window message loop.
   use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState,VK_ESCAPE};
   while unsafe{GetAsyncKeyState(i32::from(VK_ESCAPE.0))}<0{
    std::thread::sleep(std::time::Duration::from_millis(10));
   }
  }
  Ok(result)
 }).await.map_err(|e|e.to_string())?
}
static DRAG_ACTIVE:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
pub(crate) fn drag_active()->bool{DRAG_ACTIVE.load(std::sync::atomic::Ordering::Acquire)}
struct DragActive;
impl Drop for DragActive{fn drop(&mut self){DRAG_ACTIVE.store(false,std::sync::atomic::Ordering::Release);}}
#[tauri::command]
pub async fn resource_drag_out(window:tauri::WebviewWindow,id:String)->Reply{
 authorized(window.label(),&id)?;
 if DRAG_ACTIVE.swap(true,std::sync::atomic::Ordering::AcqRel){return Err("drag already active".into())}
 let active=DragActive;
 let (send,receive)=mpsc::channel();
 dispatch(window.clone(),Operation::PrepareDrag(id,send)).await?;
 let copy=receive.recv().map_err(|e|e.to_string())??;
 let (finish,wait)=mpsc::channel();let target=window.clone();
 window.run_on_main_thread(move||{
  let _active=active;
  let result=(||->Reply{
   target.hide().map_err(|e|e.to_string())?;
   #[cfg(windows)]let outcome=quickgen_desktop::native_file_drag::drag_export_copy(&copy.path,crate::runtime_paths::isolated().map(|root|root.join("drag-diagnostic.json")).as_deref());
   #[cfg(not(windows))]let outcome:Result<(),String>=Err("native drag requires Windows".into());
   // Restore regardless of whether OLE copied, cancelled, or failed.
   let restored=target.show().map_err(|e|format!("window restoration failed: {e}"));
   restored?;
   outcome.map(|value|serde_json::json!({"outcome":format!("{value:?}")}))
  })();
  drop(copy);let _=finish.send(result);
 }).map_err(|e|e.to_string())?;
 tauri::async_runtime::spawn_blocking(move||wait.recv().map_err(|e|e.to_string())?).await.map_err(|e|e.to_string())?
}


static COPY_ACTIVE:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
struct CopyActive;
impl Drop for CopyActive{fn drop(&mut self){COPY_ACTIVE.store(false,std::sync::atomic::Ordering::Release);}}
#[tauri::command]
pub async fn resource_copy_image(window:tauri::WebviewWindow,id:String)->Reply{
 authorized(window.label(),&id)?;
 if COPY_ACTIVE.swap(true,std::sync::atomic::Ordering::AcqRel){return Err("image copy already active".into())}
 let active=CopyActive;
 let(send,receive)=mpsc::channel();dispatch(window.clone(),Operation::CopyRead(id,send)).await?;
 let(mime,bytes)=receive.recv().map_err(|e|e.to_string())??;
 let extension=match mime.as_str(){"image/png"=>"png","image/jpeg"=>"jpg","image/webp"=>"webp",_=>return Err("unsupported clipboard image".into())};
 let dib=tauri::async_runtime::spawn_blocking(move||quickgen_desktop::decode_worker::clipboard_dib(&bytes,extension)).await.map_err(|e|e.to_string())??;
 let(send,receive)=mpsc::channel();let target=window.clone();
 window.run_on_main_thread(move||{
  let _active=active;
  #[cfg(windows)]let result=target.hwnd().map_err(|e|e.to_string()).and_then(|hwnd|quickgen_desktop::native_clipboard::write_dib(hwnd,&dib));
  #[cfg(not(windows))]let result:Result<(),String>=Err("image clipboard requires Windows".into());
  let _=send.send(result.map(|_|serde_json::json!({"copied":true})));
 }).map_err(|e|e.to_string())?;
 tauri::async_runtime::spawn_blocking(move||receive.recv().map_err(|e|e.to_string())?).await.map_err(|e|e.to_string())?
}

fn gateway_authorized(label:&str)->Result<(),String>{if label=="main"||label=="manager"{Ok(())}else{Err("connection settings are restricted to the main panel".into())}}
#[tauri::command]
pub async fn gateway_connections(window:tauri::WebviewWindow)->Reply{
 gateway_authorized(window.label())?;dispatch(window,Operation::GatewayList).await
}
#[tauri::command]
pub async fn gateway_configure(window:tauri::WebviewWindow,profile:quickgen_desktop::gateway_profiles::GatewayProfile,token:String)->Result<serde_json::Value,GatewayConfigureError>{
 let secret=quickgen_desktop::credential_vault::Secret::from_bytes(token.into_bytes());
 gateway_authorized(window.label()).map_err(|message|GatewayConfigureError{code:"not_authorized",message})?;
 let profile=quickgen_desktop::gateway_connections::prepare_gateway_input(profile,secret.bytes()).map_err(|message|GatewayConfigureError{code:"invalid_input",message})?;
 dispatch(window,Operation::GatewayConfigure(profile,secret)).await.map_err(|message|GatewayConfigureError{code:"save_unconfirmed",message})
}
/// Only pure pre-dispatch rejection is safe to retry as a fresh creation.
#[derive(serde::Serialize)]pub struct GatewayConfigureError{code:&'static str,message:String}
#[tauri::command]
pub async fn gateway_rotate(window:tauri::WebviewWindow,id:String,expected_ref:String,account_id:String,token:String)->Reply{
 let secret=quickgen_desktop::credential_vault::Secret::from_bytes(token.into_bytes());
 gateway_authorized(window.label())?;
 dispatch(window,Operation::GatewayRotate(id,expected_ref,account_id,secret)).await
}
#[tauri::command]
pub async fn gateway_revoke(window:tauri::WebviewWindow,id:String)->Reply{
 gateway_authorized(window.label())?;dispatch(window,Operation::GatewayRevoke(id)).await
}

static GATEWAY_PROBE_ACTIVE:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
struct GatewayProbeActive;
impl Drop for GatewayProbeActive{fn drop(&mut self){GATEWAY_PROBE_ACTIVE.store(false,std::sync::atomic::Ordering::Release);}}
#[tauri::command]
pub async fn gateway_probe(window:tauri::WebviewWindow,id:String)->Reply{
 gateway_authorized(window.label())?;
 if GATEWAY_PROBE_ACTIVE.swap(true,std::sync::atomic::Ordering::AcqRel){return Err("connection check already running".into())}
 let _active=GatewayProbeActive;
 let(send,receive)=mpsc::channel();dispatch(window.clone(),Operation::GatewayProbe(id.clone(),send)).await?;
 let(profile,secret,reference)=receive.recv().map_err(|_|"connection worker unavailable")??;
 // No network waits on the resource worker or UI thread.
 let result=tauri::async_runtime::spawn_blocking(move||quickgen_desktop::gateway_discovery::discover(&profile,secret)).await.map_err(|_|"connection check worker failed")?;
 // Revocation during the request invalidates even a successful late response.
 dispatch(window,Operation::GatewayProbeCheck(id,reference,result.as_ref().ok().cloned())).await?;
 result.map(|models|serde_json::json!({"models":models,"authenticated":true,"generationVerified":false}))
}

// Host-only entry: future preset/fee admission must authorize before calling.
// Deliberately not registered as a WebView command.
#[allow(dead_code)]
pub(crate) async fn start_authorized_image(window:tauri::WebviewWindow,id:String)->Reply{
 if window.label()!="main"{return Err("main only".into())}dispatch(window,Operation::ImageStart(id)).await
}
pub(crate) async fn image_shutdown(window:tauri::WebviewWindow)->Reply{
 dispatch(window,Operation::ImageShutdown).await
}
#[tauri::command]
pub async fn image_retry_save(window:tauri::WebviewWindow,id:String,attempt:u32,event_version:u64)->Reply{
 if window.label()!="main"{return Err("main only".into())}dispatch(window,Operation::ImageRetrySave(id,attempt,event_version)).await
}

#[tauri::command]
pub async fn gateway_bind_preset(window:tauri::WebviewWindow,connection_id:String,preset_id:String,policy:quickgen_desktop::image_protocol::ImageEditPolicy,parameters:quickgen_desktop::contracts::Parameters,expected:serde_json::Value)->Reply{
 gateway_authorized(window.label())?;dispatch(window,Operation::BindImagePreset(connection_id,preset_id,policy,parameters,expected)).await
}

#[tauri::command]
pub async fn gateway_image_binding(window:tauri::WebviewWindow,reference:quickgen_desktop::contracts::CapabilityRef)->Reply{
 if window.label()!="library"{gateway_authorized(window.label())?;}dispatch(window,Operation::ReadImageBinding(reference)).await
}
#[tauri::command]
pub async fn gateway_unbind_preset(window:tauri::WebviewWindow,preset_id:String,expected:serde_json::Value)->Reply{
 gateway_authorized(window.label())?;dispatch(window,Operation::UnbindImagePreset(preset_id,expected)).await
}

#[tauri::command]
pub async fn generation_test(window:tauri::WebviewWindow,action:String)->Reply{
 if window.label()!="main"||crate::runtime_paths::isolated().is_none()||crate::board::diagnostic_mode()!="generation-recovery"{return Err("isolated generation diagnostic only".into())}
 #[cfg(feature="desktop-diagnostics")]
 {dispatch(window,Operation::GenerationTest(action)).await}
 #[cfg(not(feature="desktop-diagnostics"))]
 {let _=action;Err("diagnostic feature disabled".into())}
}

#[tauri::command]
pub async fn confirm_cost_rule(window:tauri::WebviewWindow,rule:quickgen_desktop::image_cost_rules::ImageCostRule)->Reply {
 if window.label()!="manager"{return Err("请在设置页核验".into())}
 dispatch(window,Operation::ConfirmCost(rule)).await
}
#[tauri::command]
pub async fn image_budget(window:tauri::WebviewWindow,limit_micros:Option<u64>)->Reply{
 if !matches!(window.label(),"main"|"manager"){return Err("main or manager only".into())}
 dispatch(window,Operation::ImageBudget(limit_micros)).await
}
#[tauri::command]
pub async fn image_storage(window:tauri::WebviewWindow,action:String)->Reply{
 if !matches!(window.label(),"main"|"manager"){return Err("main or manager only".into())}
 dispatch(window,Operation::ImageStorage(action)).await
}

pub(crate) async fn image_resume(window:tauri::WebviewWindow)->Reply{dispatch(window,Operation::ImageResume).await}
