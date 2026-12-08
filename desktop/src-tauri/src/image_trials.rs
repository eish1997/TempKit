//! Immutable host-side configuration for a trial that has no saved card.
use crate::{
    contracts::{CapabilityRef, ParameterValue, Parameters, Preset, ResourceRef, Task, TaskRequest},
    resources::ResourceService,
};
use sha2::{Digest, Sha256};

pub const TRIAL_SOURCE: &str = "tempkit-codex-trial";

#[derive(serde::Serialize,serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TrialSpec {
    pub connection:String,
    pub model:String,
    pub prompt:String,
    pub size:Option<String>,
    pub quality:Option<String>,
    pub response_format:Option<String>,
    pub binding:Option<CapabilityRef>,
}

fn submission_id(subject:&str,operation:&str)->Result<String,String>{
    let identity=serde_json::to_vec(&(subject,operation)).map_err(|_|"操作号编码失败")?;
    Ok(format!("trial-{:x}",Sha256::digest(identity)))
}

pub fn check_prompt(prompt: &str) -> Result<(), String> {
    if prompt.trim().is_empty() {
        return Err("试跑提示词不能为空".into());
    }
    if prompt.chars().count() > 2000 {
        return Err("试跑提示词超过可存卡的 2000 字符".into());
    }
    if prompt.len() > 32000 {
        return Err("试跑提示词超过图片协议的 32000 字节".into());
    }
    Ok(())
}

impl ResourceService {
    fn trial_bindings(&self,connection:&str)->Result<Vec<crate::image_bindings::ImageBinding>,String>{
        let mut stmt=self.store.connection.prepare("SELECT binding_json FROM image_bindings WHERE connection_id=?1 ORDER BY capability_id,revision").map_err(|_|"模型配置不可读")?;
        let rows=stmt.query_map([connection],|row|row.get::<_,String>(0)).map_err(|_|"模型配置不可读")?;
        rows.map(|row|serde_json::from_str(&row.map_err(|_|"模型配置不可读")?).map_err(|_|"模型配置无效".into())).collect()
    }
    pub fn find_trial(&self,subject:&str,operation:&str)->Result<Option<Task>,String>{
        use rusqlite::OptionalExtension;
        let id=submission_id(subject,operation)?;
        let raw:Option<String>=self.store.connection.query_row("SELECT task_json FROM tasks WHERE submission_id=?1",[id],|r|r.get(0)).optional().map_err(|_|"试跑记录不可读")?;
        raw.map(|s|serde_json::from_str(&s).map_err(|_|"试跑记录无效".into())).transpose()
    }

    pub fn start_trial(&mut self,subject:&str,operation:&str,input:String,spec:TrialSpec)->Result<Task,String>{
        check_prompt(&spec.prompt)?;
        let policy=crate::image_protocol::ImageEditPolicy{model:spec.model,sizes:spec.size.iter().cloned().collect(),qualities:spec.quality.iter().cloned().collect(),response_format:spec.response_format.clone()};
        let matches=|b:&crate::image_bindings::ImageBinding| b.capability.reference.capability_id=="image-edit" && b.policy.model==policy.model
            && spec.size.as_ref().is_none_or(|v|b.policy.sizes.contains(v))
            && spec.quality.as_ref().is_none_or(|v|b.policy.qualities.contains(v))
            && spec.response_format.as_ref().is_none_or(|v|b.policy.response_format.as_ref()==Some(v));
        let binding=if let Some(reference)=spec.binding{
            let b=self.image_binding(&reference)?;
            if reference.connection_id!=spec.connection || !matches(&b){return Err("指定能力版本与本次配置不匹配".into())}
            b
        }else{
            let protocol=crate::image_protocol::ImageProtocol::for_model(&policy.model);
            let mut compatible=self.trial_bindings(&spec.connection)?.into_iter().filter(|b| b.protocol==protocol && matches(b));
            match (compatible.next(),compatible.next()){
                (Some(b),None)=>b,
                (Some(_),Some(_))=>return Err("存在多个可用能力版本，请从模型目录指定 binding".into()),
                _=>self.register_image_binding(&spec.connection,policy)?,
            }
        };
        let mut options=Parameters::new();
        if let Some(size)=spec.size{options.insert("size".into(),ParameterValue::Text(size));}
        if let Some(quality)=spec.quality{options.insert("quality".into(),ParameterValue::Text(quality));}
        self.admit_image_trial(subject,operation,input,binding.capability.reference,spec.prompt,options)
    }
    pub fn trial_models(&self) -> Result<Vec<serde_json::Value>,String> {
        use rusqlite::OptionalExtension;
        let mut choices=Vec::new();
        for connection in self.gateway_connections()? {
            if connection.status!=crate::contracts::ConnectionStatus::Ready {continue}
            let catalog:Option<String>=self.store.connection.query_row(
                "SELECT models_json FROM gateway_checks WHERE connection_id=?1",
                [&connection.id],|row|row.get(0),
            ).optional().map_err(|_|"无法读取已验证模型")?;
            let Some(catalog)=catalog else {continue};
            let models:Vec<String>=serde_json::from_str(&catalog).map_err(|_|"模型清单无效")?;
            let bindings=self.trial_bindings(&connection.id)?;
            for model in models {
                let versions:Vec<_>=bindings.iter().filter(|b|b.policy.model==model).map(|b|serde_json::json!({"binding":b.capability.reference,"budgetCheck":null,"sizes":b.policy.sizes,"qualities":b.policy.qualities,"response_format":b.policy.response_format})).collect();
                choices.push(serde_json::json!({"connection":connection.id,"model":model,"versions":versions}));
            }
        }
        Ok(choices)
    }
    /// The caller has authenticated the subject and resolved its input grant.
    pub fn admit_image_trial(
        &mut self, subject: &str, operation: &str, resource_id: String,
        capability: CapabilityRef, prompt: String, mut options: Parameters,
    ) -> Result<Task, String> {
        check_prompt(&prompt)?;
        if operation.is_empty() || operation.len() > 128 || operation.chars().any(char::is_control) {
            return Err("试跑操作号无效".into());
        }
        if options.keys().any(|key| !matches!(key.as_str(), "size" | "quality")) {
            return Err("不支持的试跑参数".into());
        }
        options.insert("prompt".into(), ParameterValue::Text(prompt));
        let submission_id = submission_id(subject,operation)?;
        let preset = Preset {
            schema_version: 1, id: TRIAL_SOURCE.into(), name: "Codex 试跑".into(),
            capability: capability.clone(), parameters: options.clone(), cover_resource_id: None,
        };
        let request = TaskRequest {
            text_input:None,
            preset_version: None,
            schema_version: 1, submission_id, batch_id: None, preset_id: preset.id.clone(),
            capability, inputs: vec![ResourceRef{role:"source".into(),resource_id}], parameters: options,
        };
        self.admit_image_task(request,&preset)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{contracts::Provenance, credential_vault::Secret, gateway_profiles::GatewayProfile, image_protocol::ImageEditPolicy};

    #[test]
    fn prompt_limit_counts_unicode_scalars() {
        for ch in ["中","🎨","a"] {
            assert!(super::check_prompt(&ch.repeat(2000)).is_ok());
            assert!(super::check_prompt(&ch.repeat(2001)).unwrap_err().contains("2000"));
        }
        assert!(super::check_prompt("  ").is_err());
    }

    #[test]
    fn zero_cards_replay_the_same_snapshot_and_separate_subjects() {
        let root=std::env::temp_dir().join(format!("tempkit-trial-{}-{:?}",std::process::id(),unsafe{windows::Win32::System::Com::CoCreateGuid()}.unwrap()));
        let mut host=ResourceService::open(&root).unwrap();
        let connection="isolated";
        host.configure_gateway(GatewayProfile{schema_version:1,profile_id:"profile".into(),connection_id:connection.into(),account_id:"fixture".into(),base_url:"http://127.0.0.1:3000".into()},Secret::from_bytes(b"synthetic-only".to_vec())).unwrap();
        host.record_gateway_check(connection,Some(vec!["fixture".into()])).unwrap();
        let capability=host.register_image_binding(connection,ImageEditPolicy{model:"fixture".into(),sizes:vec![],qualities:vec![],response_format:None}).unwrap().capability.reference;
        let mut png=std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2,2).write_to(&mut png,image::ImageFormat::Png).unwrap();
        let image=host.import_bytes(png.into_inner(),"png","A".into(),Provenance{task_id:None,parent_ids:vec![]}).unwrap().resource.id;
        let mut submit=|subject:&str,prompt:&str|host.admit_image_trial(subject,"round-one",image.clone(),capability.clone(),prompt.into(),Parameters::new());
        let first=submit("one","指令一").unwrap();
        assert_eq!(first,submit("one","指令一").unwrap());
        assert!(submit("one","指令二").unwrap_err().contains("submission_conflict"));
        assert_ne!(first.id,submit("two","指令一").unwrap().id);
        assert!(submit("three",&"🎨".repeat(2001)).is_err());
        assert_eq!(host.task_snapshot().unwrap().len(),2);
        assert_eq!(first.request.preset_id,TRIAL_SOURCE);
        assert_eq!(first.request.parameters["prompt"],ParameterValue::Text("指令一".into()));
        assert_eq!(first.request.capability,capability);
        assert_eq!(first.request.inputs[0].resource_id,image);
    }
}
