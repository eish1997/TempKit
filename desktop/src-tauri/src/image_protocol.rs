//! OpenAI-compatible image edit framing. Pure protocol code, never sends requests.
//! A model-specific verified policy must be supplied by the capability binding.
use crate::contracts::{Parameters,ParameterValue};
use base64::Engine;
use serde::{Serialize,Deserialize};
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImageEditPolicy{pub model:String,pub sizes:Vec<String>,pub qualities:Vec<String>,pub response_format:Option<String>}
pub struct EditBody{pub protocol:ImageProtocol,pub content_type:String,pub bytes:Vec<u8>}
#[derive(Clone,Copy,Default,PartialEq,Eq,Serialize,Deserialize)]
#[serde(rename_all="snake_case")]
pub enum ImageProtocol { #[default] OpenaiEdit, OpenaiGenerate, SeedreamSingle, GeminiImageChat }
impl ImageProtocol {
 pub fn for_model(model:&str)->Self {
  match model {
   "doubao-seedream-4-0-250828"|"seedream-4-0-250828"=>Self::SeedreamSingle,
   "gemini-3.1-flash-image"|"gemini-3.1-flash-image-preview"|"gemini-3-pro-image"|"gemini-3-pro-image-preview"=>Self::GeminiImageChat,
   _=>Self::OpenaiEdit,
  }
 }
 pub fn is_legacy(&self)->bool { *self==Self::OpenaiEdit }
 pub fn revision_prefix(self)->&'static [u8] {
  match self {Self::OpenaiEdit=>b"openai-image-edit-v1\0",Self::OpenaiGenerate=>b"openai-image-generate-v1\0",Self::SeedreamSingle=>b"seedream-single-v1\0",Self::GeminiImageChat=>b"gemini-image-chat-ordered-references-v3\0"}
 }
 pub fn build_text(self,policy:&ImageEditPolicy,parameters:&Parameters)->Result<EditBody,String>{
  let fields=edit_fields(policy,parameters)?;
  let mut body=serde_json::json!({"n":1});
  for (name,value) in fields {if name!="n"{body[name]=value.into();}}
  match self{
   Self::OpenaiGenerate=>{},
   Self::SeedreamSingle=>{body["sequential_image_generation"]="disabled".into();body["stream"]=false.into();},
   Self::GeminiImageChat=>{
    let prompt=body.as_object_mut().unwrap().remove("prompt").ok_or("missing prompt")?;
    body["messages"]=serde_json::json!([{"role":"user","content":[{"type":"text","text":prompt}]}]);
    body["stream"]=false.into();body["max_tokens"]=if policy.model.starts_with("gemini-3-pro-image"){1280}else{2048}.into();
   },
   Self::OpenaiEdit=>return Err("文字请求不能使用图片编辑端点".into())
  }
  Ok(EditBody{protocol:self,content_type:"application/json".into(),bytes:serde_json::to_vec(&body).map_err(|_|"invalid text image request")?})
 }
 pub fn build(self,policy:&ImageEditPolicy,parameters:&Parameters,mime:&str,image:&[u8],boundary:&str)->Result<EditBody,String>{
  self.build_with_reference(policy,parameters,mime,image,boundary,&[])
 }
 pub fn build_with_reference(self,policy:&ImageEditPolicy,parameters:&Parameters,mime:&str,image:&[u8],boundary:&str,references:&[(&str,&[u8])])->Result<EditBody,String>{
  if !references.is_empty()&&self!=Self::GeminiImageChat{return Err("当前通道不支持附加参考图".into())}
  if self==Self::OpenaiEdit{return build_edit(policy,parameters,mime,image,boundary)}
  let fields=edit_fields(policy,parameters)?;
  if !policy.qualities.is_empty() || image.is_empty() || image.len() as u64>crate::resources::MAX_BYTES || !matches!(mime,"image/png"|"image/jpeg"|"image/webp"){
   return Err("invalid image reference or quality".into())
  }
  if self==Self::GeminiImageChat {
   if !policy.sizes.is_empty()||policy.response_format.is_some(){return Err("Gemini Chat uses the model's default image size and output format".into())}
   let prompt=fields.iter().find(|(name,_)|*name=="prompt").ok_or("missing prompt")?.1;
   let output_limit=if policy.model.starts_with("gemini-3-pro-image"){1280}else{2048};
   let mut body=serde_json::json!({"model":policy.model,"n":1,"max_tokens":output_limit,"stream":false,"messages":[
    {"role":"user","content":[{"type":"text","text":prompt},{"type":"image_url","image_url":{"url":format!("data:{mime};base64,{}",base64::engine::general_purpose::STANDARD.encode(image))}}]}
   ]});
   if !references.is_empty(){
    let content=body["messages"][0]["content"].as_array_mut().ok_or("invalid image message")?;
    content.insert(1,serde_json::json!({"type":"text","text":"图1：用户输入的待修改原图。"}));
    for (i,(mime,bytes)) in references.iter().enumerate(){
     content.push(serde_json::json!({"type":"text","text":format!("图{}：预设参考图。",i+2)}));
    content.push(serde_json::json!({"type":"image_url","image_url":{"url":format!("data:{mime};base64,{}",base64::engine::general_purpose::STANDARD.encode(bytes))}}));
    }
   }
   return Ok(EditBody{protocol:self,content_type:"application/json".into(),bytes:serde_json::to_vec(&body).map_err(|_|"invalid image chat request")?});
  }
  let mut body=serde_json::json!({
   "image":format!("data:{mime};base64,{}",base64::engine::general_purpose::STANDARD.encode(image)),
   "sequential_image_generation":"disabled","stream":false,"n":1
  });
  for (name,value) in fields {
   if name!="n"{body[name]=value.into();}
  }
  Ok(EditBody{protocol:self,content_type:"application/json".into(),bytes:serde_json::to_vec(&body).map_err(|_|"invalid Seedream request")?})
 }
}
pub enum ImageOutput{Inline(Vec<u8>),Remote(String)}
fn scalar(value:&str)->bool{!value.is_empty()&&value.len()<=256&&!value.chars().any(char::is_control)}
impl ImageEditPolicy{
 pub fn validate(&self)->Result<(),String>{
  if !scalar(&self.model)||self.sizes.iter().chain(self.qualities.iter()).any(|v|!scalar(v)){return Err("invalid image policy".into())}
  if !matches!(self.response_format.as_deref(),None|Some("b64_json")|Some("url")){return Err("unsupported image response format".into())}Ok(())
 }
}
pub fn validate_parameters(policy:&ImageEditPolicy,parameters:&Parameters)->Result<(),String>{edit_fields(policy,parameters).map(|_|())}
fn edit_fields<'a>(policy:&'a ImageEditPolicy,parameters:&'a Parameters)->Result<Vec<(&'static str,&'a str)>,String>{
 policy.validate()?;
 if parameters.keys().any(|key|!matches!(key.as_str(),"prompt"|"size"|"quality")){return Err("unsupported image parameter".into())}
 let prompt=match parameters.get("prompt"){Some(ParameterValue::Text(value)) if !value.trim().is_empty()&&value.len()<=32000=>value,_=>return Err("image prompt is required or exceeds limit".into())};
 let mut fields=vec![("model",policy.model.as_str()),("prompt",prompt.as_str()),("n","1")];
 for(key,allowed)in [("size",&policy.sizes),("quality",&policy.qualities)]{
  if let Some(value)=parameters.get(key){match value{ParameterValue::Text(value) if allowed.contains(value)=>fields.push((key,value)),_=>return Err(format!("unsupported {key} for this model policy"))}}
 }
 if let Some(format)=&policy.response_format{fields.push(("response_format",format))}
 Ok(fields)
}
pub fn build_edit(policy:&ImageEditPolicy,parameters:&Parameters,mime:&str,image:&[u8],boundary:&str)->Result<EditBody,String>{
 policy.validate()?;
 if boundary.len()<16||boundary.len()>70||!boundary.bytes().all(|v|v.is_ascii_alphanumeric()||v==b'-'){return Err("invalid multipart boundary".into())}
 if image.is_empty()||image.len() as u64>crate::resources::MAX_BYTES{return Err("image input exceeds limit".into())}
 let extension=match mime{"image/png"=>"png","image/jpeg"=>"jpg","image/webp"=>"webp",_=>return Err("unsupported input image MIME".into())};
 let fields=edit_fields(policy,parameters)?;
 if image.windows(boundary.len()).any(|part|part==boundary.as_bytes())||fields.iter().any(|(_,value)|value.contains(boundary)){return Err("multipart boundary collides with content".into())}
 let mut body=Vec::with_capacity(image.len()+fields.iter().map(|(_,value)|value.len()).sum::<usize>()+4096);
 for(key,value)in fields{body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n").as_bytes());}
 body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"input.{extension}\"\r\nContent-Type: {mime}\r\n\r\n").as_bytes());
 body.extend_from_slice(image);body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
 Ok(EditBody{protocol:ImageProtocol::OpenaiEdit,content_type:format!("multipart/form-data; boundary={boundary}"),bytes:body})
}
pub fn parse_chat_image(bytes:&[u8])->Result<ImageOutput,String>{
 let value:serde_json::Value=serde_json::from_slice(bytes).map_err(|_|"invalid image chat response")?;
 let choices=value["choices"].as_array().filter(|a|a.len()==1).ok_or("expected one image chat result")?;
 let content=choices[0]["message"]["content"].as_str().ok_or("missing image chat content")?;
 let mut images=content.split("![");images.next();
 let image=images.next().and_then(|s|s.split_once("](")).and_then(|(_,s)|s.split_once(')')).map(|(url,_)|url).ok_or("image chat returned no image")?;
 if images.next().is_some(){return Err("image chat returned multiple images".into())}
 crate::gateway_discovery::image_download_url(image)?;
 Ok(ImageOutput::Remote(image.into()))
}
/// Remote references are untrusted descriptors, not authorization to fetch.
/// G2 must apply download origin/redirect/size rules before requesting any URL.
pub fn parse_output(bytes:&[u8])->Result<ImageOutput,String>{
 const MAX_RESPONSE:usize=28*1024*1024;
 if bytes.len()>MAX_RESPONSE{return Err("image response exceeds limit".into())}
 let value:serde_json::Value=serde_json::from_slice(bytes).map_err(|_|"invalid image response JSON")?;
 if value.get("error").is_some(){return Err("image provider returned an error".into())}
 let data=value.get("data").and_then(|v|v.as_array()).ok_or("image response has no data")?;
 if data.len()!=1{return Err("image response must contain exactly one output".into())}
 let entry=&data[0];let inline=entry.get("b64_json").and_then(|v|v.as_str()).filter(|v|!v.is_empty());let remote=entry.get("url").and_then(|v|v.as_str()).filter(|v|!v.is_empty());
 // Gateways may provide both representations. Inline bytes take precedence;
 // an invalid nonempty inline value remains an error, never a URL fallback.
 match(inline,remote){
  (Some(encoded),_)=>{let decoded=base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_|"invalid base64 image output")?;if decoded.is_empty()||decoded.len() as u64>crate::resources::MAX_BYTES{return Err("image output exceeds limit".into())}Ok(ImageOutput::Inline(decoded))},
  (None,Some(remote))=>{if remote.len()>8192{return Err("output URL exceeds limit".into())}let url=url::Url::parse(remote).map_err(|_|"invalid output URL")?;
   if url.scheme()!="https"||url.host().is_none()||!url.username().is_empty()||url.password().is_some()||url.fragment().is_some(){return Err("unsafe output URL".into())}Ok(ImageOutput::Remote(remote.into()))},
  _=>Err("image output is absent or ambiguous".into())
 }
}
#[cfg(test)]mod tests{
 use super::*;
 #[test]fn gateway_dual_representation_uses_inline_without_fetching_url(){
  // Real New API/302 response shape: both representations are supplied.
  let value=br#"{"data":[{"b64_json":"AQID","url":"https://file.302.ai/result.png","revised_prompt":null}]}"#;
  assert!(matches!(parse_output(value).unwrap(),ImageOutput::Inline(v) if v==[1,2,3]));
 }
 #[test]fn optional_representations_preserve_validation(){
  for url in ["https://example.test/result.png","file:///unused",""]{
   let value=serde_json::json!({"data":[{"b64_json":"AQID","url":url}]});
   assert!(matches!(parse_output(&serde_json::to_vec(&value).unwrap()).unwrap(),ImageOutput::Inline(v) if v==[1,2,3]));
  }
  for inline in [serde_json::Value::Null,serde_json::json!("")]{
   let value=serde_json::json!({"data":[{"b64_json":inline,"url":"https://example.test/result.png"}]});
   assert!(matches!(parse_output(&serde_json::to_vec(&value).unwrap()).unwrap(),ImageOutput::Remote(_)));
  }
  for value in [r#"{"data":[{"b64_json":"","url":""}]}"#,r#"{"data":[{"b64_json":"?","url":"https://example.test/x"}]}"#,r#"{"data":[{"b64_json":"","url":"file:///secret"}]}"#]{assert!(parse_output(value.as_bytes()).is_err());}
 }
 fn policy()->ImageEditPolicy{ImageEditPolicy{model:"explicit-fixture-model".into(),sizes:vec!["1024x1024".into()],qualities:vec!["standard".into()],response_format:None}}
 #[test]fn multipart_preserves_binary_and_never_invents_model_options(){
  let mut params=Parameters::new();params.insert("prompt".into(),ParameterValue::Text("测试\r\nsecond line".into()));let bytes=[0,255,13,10,1];
  let body=build_edit(&policy(),&params,"image/png",&bytes,"quickgen-fixture-boundary").unwrap();assert!(body.bytes.windows(bytes.len()).any(|part|part==bytes));let text=String::from_utf8_lossy(&body.bytes);assert!(text.contains("explicit-fixture-model"));assert!(text.contains("测试\r\nsecond line"));assert!(!text.contains("response_format"));assert!(!text.contains("name=\"quality\""));
  params.insert("size".into(),ParameterValue::Text("unknown".into()));assert!(build_edit(&policy(),&params,"image/png",&bytes,"quickgen-fixture-boundary").is_err());params.remove("size");
  params.insert("n".into(),ParameterValue::Integer(2));assert!(build_edit(&policy(),&params,"image/png",&bytes,"quickgen-fixture-boundary").is_err());params.remove("n");
  assert!(build_edit(&policy(),&params,"image/png",b"quickgen-fixture-boundary","quickgen-fixture-boundary").is_err());
 }
 #[test]fn outputs_are_bounded_unambiguous_and_errors_do_not_echo_body(){
  assert!(matches!(parse_output(br#"{"data":[{"b64_json":"AQID"}]}"#).unwrap(),ImageOutput::Inline(v) if v==[1,2,3]));
  assert!(matches!(parse_output(br#"{"data":[{"url":"https://example.test/result.png"}]}"#).unwrap(),ImageOutput::Remote(_)));
  for value in [r#"{"data":[]}"#,r#"{"data":[{},{}]}"#,r#"{"data":[{"url":"file:///secret"}]}"#,r#"{"data":[{"url":"https://u:p@example.test/x"}]}"#,r#"{"data":[{"url":"https://example.test/x","b64_json":"?"}]}"#,r#"{"data":[{"b64_json":"?"}]}"#]{assert!(parse_output(value.as_bytes()).is_err());}
  assert_eq!(parse_output(br#"{"error":{"message":"private detail"}}"#).err().unwrap(),"image provider returned an error");
 }
}
