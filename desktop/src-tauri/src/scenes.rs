//! Full-fidelity board document with optimistic concurrency and durable placement receipts.
use crate::{contracts::{BoardScene,Placement,TaskState},resources::ResourceService};
use serde_json::{Value,json};
use rusqlite::{OptionalExtension,Transaction};
use std::collections::{BTreeMap,BTreeSet};
#[derive(Debug,serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OutputPlacement {pub revision:u64,pub task_id:String,pub attempt:u32,pub resource_id:String,pub x:f64,pub y:f64}

impl ResourceService {
    pub fn scene_snapshot(&self)->Result<Option<Value>,String>{
        let value:Option<String>=self.store.connection.query_row("SELECT scene_json FROM scenes WHERE scene_id='main'",[],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
        value.map(|v|{let mut scene=serde_json::from_str(&v).map_err(|e|e.to_string())?;self.normalize_result_labels(&mut scene)?;Ok(scene)}).transpose()
    }
    // Repair only existing, host-proven real outputs from older scene writers.
    // Read normalization does not create placements or change the scene revision.
    fn normalize_result_labels(&self,scene:&mut Value)->Result<(),String>{
        if let Some(items)=scene["items"].as_array_mut(){for item in items{
            if item["simulated"]!=true{continue}
            let (Some(id),Some(attempt),Some(resource))=(item["taskId"].as_str(),item["attempt"].as_u64(),item["resourceId"].as_str())else{continue};
            let raw:Option<String>=self.store.connection.query_row("SELECT task_json FROM tasks WHERE task_id=?1",[id],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
            let Some(raw)=raw else{continue};let task:crate::contracts::Task=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
            if task.request.capability.connection_id=="internal-mock"||u64::from(task.attempt)!=attempt||task.state!=TaskState::Succeeded||!task.outputs.iter().any(|o|o.resource_id==resource){continue}
            let name=item["name"].as_str().and_then(|name|if name=="模拟结果"{Some("生成结果".to_string())}else{name.strip_suffix("（模拟结果）").map(|prefix|format!("{prefix}（生成结果）"))});
            item["simulated"]=json!(false);if let Some(name)=name{item["name"]=json!(name)}
        }}Ok(())
    }
    /// Internal initialization; activation coordinates this with its durable marker.
    pub fn initialize_scene(&mut self,mut scene:Value)->Result<Value,String>{
        if self.scene_snapshot()?.is_some(){return Err("scene already initialized".into())}
        scene["revision"]=json!(0);let refs=self.validate_scene(&scene)?;
        let tx=self.store.connection.transaction().map_err(|e|e.to_string())?;
        tx.execute("INSERT INTO scenes VALUES('main',0,?1)",[scene.to_string()]).map_err(|e|e.to_string())?;
        retain_scene(&tx,&refs)?;tx.commit().map_err(|e|e.to_string())?;Ok(scene)
    }
    pub fn save_scene(&mut self,expected:u64,mut scene:Value)->Result<Value,String>{
        let current=self.scene_snapshot()?.ok_or("scene not initialized")?;
        if current["revision"].as_u64()!=Some(expected){return Err("scene_version_conflict".into())}
        // Only the placement command can introduce a snapshot. The board can
        // move and delete existing instances without authority over their data.
        let existing:BTreeMap<_,_>=current["presetNodes"].as_array().into_iter().flatten()
            .map(|node|(node["id"].as_str(),&node["snapshot"])).collect();
        for node in scene["presetNodes"].as_array().into_iter().flatten(){
            if existing.get(&node["id"].as_str()).copied()!=Some(&node["snapshot"]){return Err("invalid preset snapshot".into())}
        }
        let keep_owners:BTreeSet<_>=["items","presetNodes"].into_iter().flat_map(|key|scene[key].as_array().into_iter().flatten())
            .filter_map(|row|row["id"].as_str()).collect();
        let deleted_owners:BTreeSet<_>=["items","presetNodes"].into_iter().flat_map(|key|current[key].as_array().into_iter().flatten())
            .filter_map(|row|row["id"].as_str()).filter(|id|!keep_owners.contains(id)).collect();
        if let Some(edges)=scene.get_mut("flowEdges").and_then(Value::as_array_mut){
            edges.retain(|edge|!["from","to"].iter().any(|key|edge[*key]["owner"].as_str().is_some_and(|id|deleted_owners.contains(id))));
        }
        let retained:BTreeSet<_>=scene["presetNodes"].as_array().into_iter().flatten()
            .filter_map(|node|node["id"].as_str()).collect();
        let mut removed:BTreeSet<_>=current["removedPresetIds"].as_array().into_iter().flatten()
            .filter_map(Value::as_str).collect();
        removed.extend(existing.keys().flatten().copied().filter(|id|!retained.contains(id)));
        scene.as_object_mut().ok_or("invalid scene")?.remove("removedPresetIds");
        if !removed.is_empty(){scene["removedPresetIds"]=json!(removed);}
        // Placement already committed the node. A later UI save can describe
        // that exact scene when focus moves into its read-only detail panel.
        if scene==current{return Ok(current);}
        self.commit_scene(expected,scene)
    }
    pub fn replay_preset_placement(&self,expected:u64,id:&str)->Result<Option<Value>,String>{
        let scene=self.scene_snapshot()?.ok_or("scene not initialized")?;
        let existing=scene["presetNodes"].as_array().into_iter().flatten().any(|node|node["id"]==id);
        let deleted=scene["removedPresetIds"].as_array().into_iter().flatten().any(|node|node==id);
        if existing||deleted{return Ok(Some(scene))}
        if scene["revision"].as_u64()!=Some(expected){return Err("scene_version_conflict".into())}
        Ok(None)
    }
    pub fn place_preset_node(&mut self,expected:u64,node:Value)->Result<Value,String>{
        if let Some(scene)=self.replay_preset_placement(expected,node["id"].as_str().ok_or("missing node ID")?)?{return Ok(scene)}
        let mut scene=self.scene_snapshot()?.ok_or("scene not initialized")?;
        if scene["revision"].as_u64()!=Some(expected){return Err("scene_version_conflict".into())}
        if scene.get("presetNodes").is_none(){scene["presetNodes"]=json!([]);}
        scene["presetNodes"].as_array_mut().ok_or("invalid preset nodes")?.push(node);
        self.commit_scene(expected,scene)
    }
    fn commit_scene(&mut self,expected:u64,mut scene:Value)->Result<Value,String>{
        self.normalize_result_labels(&mut scene)?;
        if scene["revision"].as_u64()!=Some(expected){return Err("scene_version_conflict".into())}
        scene["revision"]=json!(expected.checked_add(1).ok_or("scene revision overflow")?);
        let refs=self.validate_scene(&scene)?;
        let tx=self.store.connection.transaction().map_err(|e|e.to_string())?;
        write_scene(&tx,expected,&scene,&refs)?;tx.commit().map_err(|e|e.to_string())?;Ok(scene)
    }
    /// The receipt survives user deletion of an item: replay cannot resurrect it.
    pub fn place_task_output(&mut self,expected:u64,id:&str,attempt:u32,resource:&str,x:f64,y:f64)->Result<Value,String>{
        let mut scene=self.scene_snapshot()?.ok_or("scene not initialized")?;
        let placed:bool=self.store.connection.query_row("SELECT EXISTS(SELECT 1 FROM result_placements WHERE task_id=?1 AND attempt=?2 AND resource_id=?3)",rusqlite::params![id,attempt,resource],|r|r.get(0)).map_err(|e|e.to_string())?;
        if placed{return Ok(scene)}
        if scene["revision"].as_u64()!=Some(expected){return Err("scene_version_conflict".into())}
        if !x.is_finite()||!y.is_finite(){return Err("invalid placement coordinates".into())}
        let task=self.task_snapshot()?.into_iter().find(|t|t.id==id).ok_or("task not found")?;
        if task.attempt!=attempt||task.state!=TaskState::Succeeded||!task.outputs.iter().any(|r|r.resource_id==resource){return Err("output does not belong to successful attempt".into())}
        let placement=format!("result-{id}-{attempt}");
        let simulated=task.request.capability.connection_id=="internal-mock";let label=if simulated{"模拟结果"}else{"生成结果"};
        let name=scene["jobs"].as_array().and_then(|jobs|jobs.iter().find(|job|job["hostTaskId"].as_str()==Some(id)||job["submissionId"].as_str()==Some(&task.request.submission_id)))
            .map(|job|format!("{} · {}（{label}）",job["input"]["name"].as_str().unwrap_or("图片"),job["abilitySnapshot"]["name"].as_str().unwrap_or("能力"))).unwrap_or(label.into());
        let name=if task.request.preset_id==crate::image_trials::TRIAL_SOURCE && task.request.submission_id.starts_with("trial-"){
            let input=scene["items"].as_array().and_then(|rows|rows.iter().find(|row|task.request.inputs.iter().any(|i|row["resourceId"]==i.resource_id))).and_then(|r|r["name"].as_str()).unwrap_or("图片");
            format!("{} · Codex 试跑 · {}",input,id.strip_prefix("task-").unwrap_or(id).chars().take(8).collect::<String>())
        }else{name};
        let order=scene["nextId"].as_u64().unwrap_or(1);let now=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_millis() as u64;
        scene["nextId"]=json!(order.checked_add(1).ok_or("scene item counter overflow")?);
        let items=scene["items"].as_array_mut().ok_or("missing items")?;
        if items.iter().any(|i|i["id"].as_str()==Some(&placement)){return Err("placement identity conflict".into())}
        items.push(json!({"id":placement,"resourceId":resource,"name":name,"result":true,"simulated":simulated,"taskId":id,"attempt":attempt,"x":x,"y":y,"addedAt":now,"order":order}));
        scene["revision"]=json!(expected.checked_add(1).ok_or("scene revision overflow")?);
        let refs=self.validate_scene(&scene)?;
        let tx=self.store.connection.transaction().map_err(|e|e.to_string())?;
        write_scene(&tx,expected,&scene,&refs)?;
        tx.execute("INSERT INTO result_placements VALUES(?1,?2,?3,?4)",rusqlite::params![id,attempt,resource,placement]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())?;Ok(scene)
    }
    pub(crate) fn validate_scene(&self,scene:&Value)->Result<BTreeSet<String>,String>{
        if scene["version"]!=1||scene["resourceSchemaVersion"]!=1{return Err("unsupported scene version".into())}
        if let Some(background)=scene.get("boardBackground"){if !matches!(background.as_str(),Some("gray"|"white"|"black")){return Err("invalid board background".into())}}
        let mut refs=BTreeSet::new();let mut resources=BTreeMap::new();let mut items=vec![];
        for item in scene["items"].as_array().ok_or("missing scene items")? {
            if let Some(scale)=item.get("displayScale"){let n=scale.as_f64().ok_or("invalid image display scale")?;if !n.is_finite()||!(0.05..=6.).contains(&n){return Err("invalid image display scale".into())}}
            if item.get("src").is_some(){return Err("inline scene image rejected".into())}
            let resource=item["resourceId"].as_str().ok_or("missing resource ID")?.to_string();refs.insert(resource.clone());
            items.push(Placement{id:item["id"].as_str().ok_or("missing item ID")?.into(),resource_id:resource,x:item["x"].as_f64().ok_or("missing x")?,y:item["y"].as_f64().ok_or("missing y")?});
        }
        if let Some(nodes)=scene.get("presetNodes"){
            let mut identities:BTreeSet<_>=items.iter().map(|item|item.id.as_str()).collect();
            for node in nodes.as_array().ok_or("invalid preset nodes")? {
                let id=node["id"].as_str().ok_or("missing preset node ID")?;
                if id.is_empty()||id.len()>128||!identities.insert(id){return Err("invalid preset node ID".into())}
                for axis in ["x","y"]{if !node[axis].as_f64().is_some_and(f64::is_finite){return Err("invalid preset position".into())}}
                let snapshot=&node["snapshot"];
                if let Some(cover)=snapshot["coverResourceId"].as_str(){refs.insert(cover.to_owned());}
                for resource in snapshot["referenceResourceIds"].as_array().ok_or("missing preset references")?{
                    refs.insert(resource.as_str().ok_or("invalid preset reference")?.to_owned());
                }
            }
        }
        validate_flow_edges(scene)?;
        for job in scene["jobs"].as_array().ok_or("missing scene jobs")? {
            if job["input"].get("src").is_some(){return Err("inline job image rejected".into())}
            if let Some(input)=job["input"]["resourceId"].as_str(){refs.insert(input.into());}
            if let Some(outputs)=job["outputResourceIds"].as_array(){for output in outputs{refs.insert(output.as_str().ok_or("invalid job output")?.into());}}
        }
        // Saves validate authoritative metadata, without reading all image bodies
        // on every drag. Blob integrity is checked by import/recovery/resource_read.
        for id in &refs {
            let encoded:String=self.store.connection.query_row("SELECT metadata_json FROM resources WHERE resource_id=?1 AND state='available'",[id],|r|r.get(0)).map_err(|e|e.to_string())?;
            let record:crate::resources::StoredImage=serde_json::from_str(&encoded).map_err(|e|e.to_string())?;
            record.resource.validate().map_err(|e|format!("{e:?}"))?;resources.insert(id.clone(),record.resource);
        }
        let selected=scene["selection"].as_array().ok_or("missing selection")?.iter().map(|v|v.as_str().map(String::from).ok_or("invalid selection".to_string())).collect::<Result<Vec<_>,_>>()?;
        BoardScene{schema_version:1,id:"main".into(),revision:scene["revision"].as_u64().ok_or("invalid revision")?,items,camera_x:scene["tx"].as_f64().ok_or("invalid tx")?,camera_y:scene["ty"].as_f64().ok_or("invalid ty")?,zoom:scene["scale"].as_f64().ok_or("invalid scale")?,selected_item_ids:selected}.validate(&resources).map_err(|e|format!("{e:?}"))?;
        Ok(refs)
    }
}
#[derive(serde::Deserialize,PartialEq,Eq,PartialOrd,Ord)]
#[serde(deny_unknown_fields)]
struct Endpoint { owner:String, role:String }
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Edge { id:String, from:Endpoint, to:Endpoint }

fn validate_flow_edges(scene:&Value)->Result<(),String>{
    use crate::contracts::{ResourceKind,RoleSpec};
    let Some(raw)=scene.get("flowEdges") else{return Ok(())};
    let edges:Vec<Edge>=serde_json::from_value(raw.clone()).map_err(|_|"无效连线格式")?;
    if edges.is_empty(){return Ok(())}
    let mut ports=BTreeMap::new();
    for item in scene["items"].as_array().into_iter().flatten(){
        let owner=item["id"].as_str().ok_or("素材缺少标识")?;
        ports.insert((owner,true,"image".to_owned()),RoleSpec{role:"image".into(),kinds:vec![ResourceKind::Image],min:0,max:u16::MAX});
    }
    for node in scene["presetNodes"].as_array().into_iter().flatten(){
        let owner=node["id"].as_str().ok_or("预设节点缺少标识")?;
        for (key,output) in [("inputs",false),("outputs",true)]{
            let roles:Vec<RoleSpec>=serde_json::from_value(node["snapshot"][key].clone()).map_err(|_|"节点端口无效")?;
            for spec in roles{ports.insert((owner,output,spec.role.clone()),spec);}
        }
    }
    let mut ids=BTreeSet::new();
    let mut pairs=BTreeSet::new();
    let mut counts=BTreeMap::new();
    let mut successors:BTreeMap<&str,Vec<&str>>=BTreeMap::new();
    let mut incoming=BTreeMap::new();
    for edge in &edges{
        if edge.id.is_empty()||edge.id.len()>128||!ids.insert(&edge.id)||!pairs.insert((&edge.from,&edge.to)){return Err("连线重复或缺少标识".into())}
        let output=ports.get(&(edge.from.owner.as_str(),true,edge.from.role.clone())).ok_or("输出端口已不存在")?;
        let input=ports.get(&(edge.to.owner.as_str(),false,edge.to.role.clone())).ok_or("输入端口已不存在")?;
        if !output.kinds.iter().any(|kind|input.kinds.contains(kind)){return Err("端口类型不匹配".into())}
        let count=counts.entry(&edge.to).or_insert(0usize);
        *count+=1;
        if *count>usize::from(input.max){return Err("输入端口已满".into())}
        successors.entry(&edge.from.owner).or_default().push(&edge.to.owner);
        incoming.entry(edge.from.owner.as_str()).or_insert(0usize);
        *incoming.entry(edge.to.owner.as_str()).or_default()+=1;
    }
    let mut ready:Vec<_>=incoming.iter().filter_map(|(&id,&count)|(count==0).then_some(id)).collect();
    let mut visited=0;
    while let Some(id)=ready.pop(){
        visited+=1;
        for next in successors.get(id).into_iter().flatten(){
            let count=incoming.get_mut(next).expect("destination counted");
            *count-=1;if *count==0{ready.push(next);}
        }
    }
    if visited!=incoming.len(){return Err("连线会形成回路".into())}
    Ok(())
}

pub(crate) fn retain_scene(tx:&Transaction,refs:&BTreeSet<String>)->Result<(),String>{
    tx.execute("DELETE FROM resource_refs WHERE owner_kind='scene' AND owner_id='main'",[]).map_err(|e|e.to_string())?;
    for id in refs {tx.execute("INSERT INTO resource_refs VALUES('scene','main',?1)",[id]).map_err(|e|e.to_string())?;}Ok(())
}
fn write_scene(tx:&Transaction,expected:u64,scene:&Value,refs:&BTreeSet<String>)->Result<(),String>{
    let changed=tx.execute("UPDATE scenes SET revision=?2,scene_json=?3 WHERE scene_id='main' AND revision=?1",rusqlite::params![expected as i64,scene["revision"].as_u64().unwrap() as i64,scene.to_string()]).map_err(|e|e.to_string())?;
    if changed!=1{return Err("scene_version_conflict".into())}retain_scene(tx,refs)
}
#[cfg(test)]mod tests {
 use super::*;
 use crate::{contracts::Provenance,tasks::MockSubmission};
 #[test]fn preset_references_rollback_replay_and_backup_reopen(){
  let root=std::env::temp_dir().join(format!("tempkit-node-recovery-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
  let mut host=ResourceService::open(&root).unwrap();
  let mut png=std::io::Cursor::new(Vec::new());
  image::DynamicImage::new_rgb8(3,2).write_to(&mut png,image::ImageFormat::Png).unwrap();
  let bytes=png.into_inner();
  let image=host.import_bytes(bytes.clone(),"png","示例".into(),Provenance{task_id:None,parent_ids:vec![]}).unwrap().resource.id;
  let empty=host.initialize_scene(json!({"version":1,"resourceSchemaVersion":1,"items":[],"jobs":[],"selection":[],"scale":1,"tx":0,"ty":0})).unwrap();
  let (inputs,outputs)=crate::tasks::mock_image_ports();
  let node=|id:&str|json!({"id":id,"x":3,"y":4,"snapshot":{"inputs":inputs,"outputs":outputs,"referenceResourceIds":[image,image],"coverResourceId":image}});
  host.retain("preset_reference","old-version",&image).unwrap();
  host.store.connection.execute_batch("CREATE TRIGGER fail_node_ref BEFORE INSERT ON resource_refs WHEN NEW.owner_kind='scene' BEGIN SELECT RAISE(ABORT,'scene reference write failed'); END").unwrap();
  assert!(host.place_preset_node(0,node("A")).unwrap_err().contains("scene reference write failed"));
  assert_eq!(host.scene_snapshot().unwrap().unwrap(),empty);
  host.store.connection.execute_batch("DROP TRIGGER fail_node_ref").unwrap();
  let first=host.place_preset_node(0,node("A")).unwrap();
  assert_eq!(host.place_preset_node(0,node("A")).unwrap(),first);
  let mut pair=host.place_preset_node(1,node("B")).unwrap();
  pair["flowEdges"]=json!([{"id":"wire","from":{"owner":"A","role":"result"},"to":{"owner":"B","role":"source"}}]);
  let linked=host.save_scene(2,pair).unwrap();
  let historical=json!({"abilities":[{"versions":[null,{"referenceResourceId":image}]}]});
  host.release_unused_preset_references(&historical).unwrap();
  let count=|service:&ResourceService,kind:&str| service.store.connection.query_row("SELECT count(*) FROM resource_refs WHERE owner_kind=?1 AND resource_id=?2",rusqlite::params![kind,image],|r|r.get::<_,i64>(0)).unwrap();
  assert_eq!(count(&host,"preset_reference"),1);
  host.release_unused_preset_references(&json!({"abilities":[]})).unwrap();
  assert_eq!(count(&host,"preset_reference"),0);
  assert_eq!(count(&host,"scene"),1);
  let bundle=host.export_recovery(json!({"abilities":[]})).unwrap();
  let backup=ResourceService::open(std::path::Path::new(bundle["directory"].as_str().unwrap())).unwrap();
  assert_eq!(backup.scene_snapshot().unwrap().unwrap(),linked);
  assert_eq!(backup.read(&image).unwrap().1,bytes);
  let mut remove=linked.clone();remove["presetNodes"].as_array_mut().unwrap().remove(0);remove["flowEdges"]=json!([]);
  let remaining=host.save_scene(3,remove).unwrap();
  assert_eq!(host.place_preset_node(4,node("A")).unwrap(),remaining);
  assert!(host.save_scene(3,linked).is_err());assert!(host.retire(&image).is_err());
  let mut remove=remaining;remove["presetNodes"]=json!([]);
  let final_scene=host.save_scene(4,remove).unwrap();drop(host);
  let mut host=ResourceService::open(&root).unwrap();
  assert_eq!(host.place_preset_node(5,node("B")).unwrap(),final_scene);
  assert_eq!(host.task_snapshot().unwrap().len(),0);
  assert_eq!(count(&host,"scene"),0);host.retire(&image).unwrap();
  assert_eq!(backup.read(&image).unwrap().1,bytes);
 }
 #[test]fn flow_edges_use_frozen_roles_and_reject_invalid_graphs(){
  let (inputs,outputs)=crate::tasks::mock_image_ports();
  let node=|id:&str|json!({"id":id,"snapshot":{"inputs":inputs,"outputs":outputs}});
  let edge=|id:&str,owner:&str,role:&str,target:&str|json!({"id":id,"from":{"owner":owner,"role":role},"to":{"owner":target,"role":"source"}});
  let first=edge("one","image","image","A");
  let second=edge("two","A","result","B");
  let mut scene=json!({"items":[{"id":"image"}],"presetNodes":[node("A"),node("B")],"flowEdges":[first,second]});
  validate_flow_edges(&scene).unwrap();
  for extra in [edge("three","image","image","B"),edge("three","A","reference","A"),edge("three","gone","result","A"),second.clone()]{
   let mut invalid=scene.clone();invalid["flowEdges"].as_array_mut().unwrap().push(extra);
   assert!(validate_flow_edges(&invalid).is_err());
  }
  scene["flowEdges"][0]=edge("one","B","result","A");
  assert_eq!(validate_flow_edges(&scene).unwrap_err(),"连线会形成回路");
  scene["flowEdges"][0]=first;
  scene["presetNodes"][1]["snapshot"]["inputs"][0]["kinds"]=json!(["text"]);
  assert_eq!(validate_flow_edges(&scene).unwrap_err(),"端口类型不匹配");
 }
 #[test]fn concurrent_save_and_result_receipt_are_atomic_and_survive_restart(){
  let root=std::env::temp_dir().join(format!("quickgen-scenes-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
  let mut service=ResourceService::open(&root).unwrap();let mut bytes=std::io::Cursor::new(Vec::new());image::DynamicImage::new_rgb8(2,2).write_to(&mut bytes,image::ImageFormat::Png).unwrap();
  let input=service.import_bytes(bytes.into_inner(),"png","input".into(),Provenance{task_id:None,parent_ids:vec![]}).unwrap();
  let scene=json!({"version":1,"resourceSchemaVersion":1,"items":[{"id":"input","resourceId":input.resource.id,"x":12,"y":34,"name":"原图","extra":"keep"}],"jobs":[],"selection":["input"],"scale":1,"tx":2,"ty":3,"pinned":true,"custom":{"keep":true}});
  let original=service.initialize_scene(scene).unwrap();assert!(service.initialize_scene(original.clone()).is_err());assert!(service.retire(&input.resource.id).is_err());
  let task=service.admit_mock(MockSubmission{submission_id:"scene-result".into(),batch_id:None,preset_id:"clay".into(),resource_id:input.resource.id.clone(),simulate_failure:false},&json!({"abilities":[{"id":"clay","name":"mock","prompt":"fixed"}]})).unwrap();
  service.tick_mock().unwrap();service.tick_mock().unwrap();let task=service.task_snapshot().unwrap().into_iter().find(|t|t.id==task.id).unwrap();let output=&task.outputs[0].resource_id;
  let mut moved=original.clone();moved["items"][0]["displayScale"]=json!(2.25);moved["boardBackground"]=json!("white");moved["items"][0]["x"]=json!(222);let moved=service.save_scene(0,moved).unwrap();
  assert_eq!(service.save_scene(0,original.clone()).unwrap_err(),"scene_version_conflict");
  assert_eq!(service.place_task_output(0,&task.id,1,output,240.,34.).unwrap_err(),"scene_version_conflict");
  service.store.connection.execute_batch("CREATE TRIGGER reject_placement BEFORE INSERT ON result_placements BEGIN SELECT RAISE(ABORT,'placement failed'); END;").unwrap();
  assert!(service.place_task_output(1,&task.id,1,output,240.,34.).is_err());assert_eq!(service.scene_snapshot().unwrap().unwrap(),moved);
  service.store.connection.execute_batch("DROP TRIGGER reject_placement").unwrap();
  let placed=service.place_task_output(1,&task.id,1,output,240.,34.).unwrap();assert_eq!(placed["items"][0]["x"],222);assert_eq!(placed["items"][0]["displayScale"],2.25);assert_eq!(placed["boardBackground"],"white");assert_eq!(placed["custom"],original["custom"]);assert_eq!(placed["items"].as_array().unwrap().len(),2);
  assert_eq!(service.place_task_output(1,&task.id,1,output,999.,999.).unwrap(),placed);
  let mut removed=placed.clone();removed["items"].as_array_mut().unwrap().pop();let removed=service.save_scene(2,removed).unwrap();
  drop(service);let mut service=ResourceService::open(&root).unwrap();assert_eq!(service.place_task_output(0,&task.id,1,output,0.,0.).unwrap(),removed);
  let mut bad_scale=removed.clone();bad_scale["items"][0]["displayScale"]=json!(0);assert!(service.save_scene(3,bad_scale).is_err());let mut bad_color=removed.clone();bad_color["boardBackground"]=json!("invalid");assert!(service.save_scene(3,bad_color).is_err());
  let mut invalid=removed.clone();invalid["items"][0]["resourceId"]=json!("missing");assert!(service.save_scene(3,invalid).is_err());assert_eq!(service.scene_snapshot().unwrap().unwrap(),removed);
  // UI permits 5–400%; retain older 600% image placements for recovery.
  let mut resized=removed;let mut revision=3;
  for (camera,image) in [(0.05,0.05),(4.0,4.0),(1.0,6.0)]{
   resized["scale"]=json!(camera);resized["items"][0]["displayScale"]=json!(image);
   resized=service.save_scene(revision,resized).unwrap();revision+=1;
  }
  drop(service);let service=ResourceService::open(&root).unwrap();assert_eq!(service.scene_snapshot().unwrap().unwrap(),resized);
 }
}
