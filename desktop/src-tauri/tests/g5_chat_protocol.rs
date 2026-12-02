use quickgen_desktop::{contracts::{Parameters,ParameterValue},image_protocol::{ImageEditPolicy,ImageOutput,ImageProtocol,parse_chat_image}};

#[test]
fn chat_image_keeps_selected_bytes_and_accepts_one_trusted_result(){
    let model="gemini-3.1-flash-image";
    let policy=ImageEditPolicy{model:model.into(),sizes:vec![],qualities:vec![],response_format:None};
    let params=Parameters::from([("prompt".into(),ParameterValue::Text("blue ink".into()))]);
    let body=ImageProtocol::for_model(model).build(&policy,&params,"image/png",&[0,1,2,255],"").unwrap();
    let json:serde_json::Value=serde_json::from_slice(&body.bytes).unwrap();
    assert_eq!(json["messages"][0]["content"][0]["text"],"blue ink");
    assert_eq!(json["messages"][0]["content"][1]["image_url"]["url"],"data:image/png;base64,AAEC/w==");
    assert_eq!(json["max_tokens"],2048);
    let parse=|content|parse_chat_image(&serde_json::to_vec(&serde_json::json!({"choices":[{"message":{"content":content}}]})).unwrap());
    assert!(matches!(parse("![image](https://file.302.ai/sample.png)"),Ok(ImageOutput::Remote(_))));
    assert!(parse("![image](https://untrusted.example/sample.png)").is_err());
    assert!(parse("no generated image").is_err());
}
