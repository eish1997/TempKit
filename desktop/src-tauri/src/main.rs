#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod board;
mod asset_library;
mod codex_selection;
mod codex_pipe;
mod shortcuts;
mod updates;
mod tool_registry;
mod external_tools;
mod bookmarks;
mod native_packages;
mod official_tools;
mod online_tools;
mod tool_install;
mod tool_windows;
mod note_windows;
mod ink_windows;
mod ink_occlusion;
mod storage;
mod overlay_support;
mod geometry;
mod resource_commands;
mod runtime_paths;
#[cfg(feature="desktop-diagnostics")]
mod resource_smoke;
fn main(){if quickgen_desktop::decode_worker::run_if_requested(){return} if let Err(error)=runtime_paths::initialize(){eprintln!("{error}");std::process::exit(2)}
let args:Vec<String>=std::env::args().collect();
if let Some(pos)=args.iter().position(|arg|arg=="--adopt-legacy-tool-copy"){
 let result=(||{
  let root=runtime_paths::isolated().ok_or("旧配置演练需要明确的隔离目录")?;
  if args.len()!=pos+3{return Err("需要两个官方工具包路径".into())}
  tool_install::adopt_legacy_copy(&root,std::path::Path::new(&args[pos+1]),std::path::Path::new(&args[pos+2]))
 })();
 if let Err(error)=result{eprintln!("{error}");std::process::exit(2)}
 return
}
if args.iter().any(|a|a=="--install-image-cost-rule"){
 let result=(||{
  let positions:Vec<_>=args.iter().enumerate().filter(|(_,a)|a.as_str()=="--install-image-cost-rule").map(|(i,_)|i).collect();
  if positions.len()!=1{return Err("cost rule option must occur exactly once".to_string())}
  let path=args.get(positions[0]+1).ok_or("cost rule file required")?;
  let root=runtime_paths::isolated().ok_or("cost rule installation requires --isolated-data in this phase")?;
  quickgen_desktop::image_cost_rules::install_file(&root.join("resource-store"),std::path::Path::new(path))
 })();
 match result{Ok(id)=>{println!("Installed image cost rule {id}");return},Err(error)=>{eprintln!("{error}");std::process::exit(2)}}
}
#[cfg(feature="desktop-diagnostics")]
if std::env::args().any(|a|a=="--resource-smoke"){resource_smoke::run();return}
board::run()}
