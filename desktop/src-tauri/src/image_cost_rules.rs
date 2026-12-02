//! Host-installed pricing evidence. This is not provider discovery or a bill.
use crate::{contracts::CapabilityRef,resources::ResourceService};
use serde::{Deserialize,Serialize};
use sha2::{Digest,Sha256};

/// Offline installer: existing isolated store only, exclusive writer lock applies.
pub fn install_file(root:&std::path::Path,path:&std::path::Path)->Result<String,String>{
 use std::io::Read;
 let mut bytes=Vec::new();std::fs::File::open(path).map_err(|_|"cost rule file unavailable")?.take(16385).read_to_end(&mut bytes).map_err(|_|"cost rule file unreadable")?;
 if bytes.len()>16384{return Err("cost rule file exceeds limit".into())}
 let rule:ImageCostRule=serde_json::from_slice(&bytes).map_err(|_|"invalid cost rule file")?;
 if !root.join("metadata.sqlite").is_file(){return Err("existing resource store required".into())}
 ResourceService::open(root)?.install_image_cost_rule(&rule)
}

#[derive(Clone,Debug,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImageCostScope {
 pub size:String,pub quality:String,pub max_prompt_bytes:u32,
 pub max_input_width:u32,pub max_input_height:u32,pub max_input_bytes:u64,
}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImageCostRule {
 pub schema_version:u16,pub capability:CapabilityRef,pub ceiling_micros:u64,
 pub expires_at_s:u64,pub evidence:String,pub scope:ImageCostScope,
}
impl ResourceService {
 /// Only a host/operator may install reviewed evidence. No WebView command.
 /// The ceiling must include input, output, currency conversion and gateway retries.
 pub fn install_image_cost_rule(&mut self,rule:&ImageCostRule)->Result<String,String>{
  let binding=self.image_binding(&rule.capability)?;let s=&rule.scope;
  if rule.schema_version!=1 || rule.ceiling_micros==0 || rule.ceiling_micros>1_000_000_000_000
   || rule.expires_at_s<=crate::image_budget::now_s()? || rule.expires_at_s>i64::MAX as u64
   || rule.evidence.trim().is_empty() || rule.evidence.len()>4096
   || s.max_prompt_bytes==0 || s.max_prompt_bytes>32000
   || s.max_input_width==0 || s.max_input_height==0 || s.max_input_width>crate::resources::MAX_DIMENSION || s.max_input_height>crate::resources::MAX_DIMENSION
   || s.max_input_bytes==0 || s.max_input_bytes>crate::resources::MAX_BYTES
   || !(binding.policy.sizes.contains(&s.size) || (binding.protocol==crate::image_protocol::ImageProtocol::GeminiImageChat && s.size.is_empty() && binding.policy.sizes.is_empty()))
   || !(binding.policy.qualities.contains(&s.quality) || (!binding.protocol.is_legacy() && s.quality.is_empty() && binding.policy.qualities.is_empty())){return Err("invalid image cost rule".into())}
  let encoded=serde_json::to_string(rule).map_err(|_|"invalid image cost rule")?;
  let id=format!("scoped-{:x}",Sha256::digest(encoded.as_bytes()));
  let tx=self.store.connection.transaction().map_err(|e|e.to_string())?;
  tx.execute("INSERT INTO image_cost_approvals VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT DO NOTHING",rusqlite::params![id,rule.capability.connection_id,rule.capability.capability_id,rule.capability.revision,rule.ceiling_micros as i64,rule.expires_at_s as i64]).map_err(|e|e.to_string())?;
  tx.execute("INSERT INTO image_cost_scopes VALUES(?1,?2) ON CONFLICT DO NOTHING",rusqlite::params![id,encoded]).map_err(|e|e.to_string())?;
  tx.commit().map_err(|e|e.to_string())?;Ok(id)
 }
}

