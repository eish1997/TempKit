//! Explicit, offline seeding for default-build native acceptance.
use quickgen_desktop::{credential_vault::Secret,gateway_profiles::GatewayProfile,image_protocol::ImageEditPolicy,resources::ResourceService};

#[test]
#[ignore = "requires a fresh G5 acceptance directory and local fixture port"]
fn seed_local_gateway() {
    let root=std::path::PathBuf::from(std::env::var_os("TEMPKIT_G5_FIXTURE_ROOT").unwrap());
    assert!(root.is_absolute() && root.file_name().unwrap().to_string_lossy().starts_with("native-"));
    assert!(!root.exists());
    let port=std::env::var("TEMPKIT_G5_FIXTURE_PORT").unwrap().parse::<u16>().unwrap();
    std::fs::create_dir(&root).unwrap();
    std::fs::write(root.join("quickgen-isolated-v1"),b"QuickGen isolated test data v1").unwrap();
    let mut host=ResourceService::open(&root.join("resource-store")).unwrap();
    host.configure_gateway(GatewayProfile{schema_version:1,profile_id:"fixture".into(),connection_id:"local".into(),account_id:"test".into(),base_url:format!("http://127.0.0.1:{port}")},Secret::from_bytes(b"synthetic-only".to_vec())).unwrap();
    let seedream=std::env::var_os("TEMPKIT_G5_SEEDREAM").is_some();
    let model=if seedream{"doubao-seedream-4-0-250828"}else{"fixture-image"};
    host.record_gateway_check("local",Some(vec![model.into()])).unwrap();
    host.establish_image_budget(if std::env::var_os("TEMPKIT_G5_FAULTS").is_some(){2}else{4}).unwrap();
    let settings=if seedream{[("1024x1024",""),("2048x2048","")]}else{[("320x240","first"),("320x240","second")]};
    for (size,quality) in settings {
        let qualities=if quality.is_empty(){vec![]}else{vec![quality.into()]};
        let binding=host.register_image_binding("local",ImageEditPolicy{model:model.into(),sizes:vec![size.into()],qualities,response_format:Some("b64_json".into())}).unwrap();
        use quickgen_desktop::image_cost_rules::{ImageCostRule,ImageCostScope};
        host.install_image_cost_rule(&ImageCostRule{
            schema_version:1,capability:binding.capability.reference,ceiling_micros:1,
            expires_at_s:quickgen_desktop::image_budget::now_s().unwrap()+3600,
            evidence:"isolated loopback test fixture".into(),
            scope:ImageCostScope{size:size.into(),quality:quality.into(),max_prompt_bytes:8000,max_input_width:320,max_input_height:240,max_input_bytes:100_000},
        }).unwrap();
    }
}
