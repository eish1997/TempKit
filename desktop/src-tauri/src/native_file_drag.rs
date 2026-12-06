//! Native COPY-only OLE operation. Caller owns the export copy lifetime and UI restoration.
use std::{path::Path, os::windows::ffi::OsStrExt};
use windows::core::{implement, BOOL, HRESULT, PCWSTR};
use windows::Win32::{Foundation::{DRAGDROP_S_CANCEL,DRAGDROP_S_DROP,DRAGDROP_S_USEDEFAULTCURSORS},System::{Com::{IDataObject,IBindCtx},Ole::{IDropSource,IDropSource_Impl,DROPEFFECT,DROPEFFECT_COPY,DoDragDrop,OleInitialize,OleUninitialize},SystemServices::{MODIFIERKEYS_FLAGS,MK_LBUTTON}},UI::Shell::{IShellItem,SHCreateItemFromParsingName,BHID_DataObject}};

use std::sync::{Arc,atomic::{AtomicU32,Ordering}};
use windows::Win32::System::Ole::{IDropSourceNotify,IDropSourceNotify_Impl};
#[derive(Default)]
struct DragTrace{queries:AtomicU32,first_keys:AtomicU32,last_keys:AtomicU32,feedback:AtomicU32,accepted_feedback:AtomicU32,targets:AtomicU32,abort:std::sync::atomic::AtomicBool}
#[implement(IDropSource,IDropSourceNotify)]
struct CopySource{trace:Arc<DragTrace>,origin:Option<isize>,returned:Arc<std::sync::Mutex<Option<(i32,i32)>>>,release:ReleaseSite,follow:Option<DropSite>}
#[derive(Clone,Copy,Debug,Eq,PartialEq)]
struct DropSite{root:isize,pid:u32,x:i32,y:i32}
type ReleaseSite=Arc<std::sync::Mutex<Option<DropSite>>>;
fn current_site()->Option<DropSite>{
 use windows::Win32::{Foundation::POINT,UI::WindowsAndMessaging::{GetCursorPos,WindowFromPoint,GetAncestor,GetWindowThreadProcessId,GA_ROOT}};
 unsafe{let mut p=POINT::default();GetCursorPos(&mut p).ok()?;
  let hwnd=GetAncestor(WindowFromPoint(p),GA_ROOT);if hwnd.0.is_null(){return None}
  let mut pid=0;GetWindowThreadProcessId(hwnd,Some(&mut pid));Some(DropSite{root:hwnd.0 as isize,pid,x:p.x,y:p.y})}
}
impl IDropSource_Impl for CopySource_Impl {
 fn QueryContinueDrag(&self, escape:BOOL, keys:MODIFIERKEYS_FLAGS)->HRESULT {
  if self.trace.queries.fetch_add(1,Ordering::Relaxed)==0{self.trace.first_keys.store(keys.0,Ordering::Relaxed);}
  self.trace.last_keys.store(keys.0,Ordering::Relaxed);
  if escape.as_bool(){return DRAGDROP_S_CANCEL}
  if let Some(expected)=self.follow{
   if self.trace.abort.load(Ordering::Acquire)||current_site()!=Some(expected)||keys.0 & MK_LBUTTON.0!=0{return DRAGDROP_S_CANCEL}
   if self.trace.accepted_feedback.load(Ordering::Acquire)==0{return HRESULT(0)}
  }
  if keys.0 & MK_LBUTTON.0 != 0{return HRESULT(0)}
  if let Some(origin)=self.origin{
   use windows::Win32::{Foundation::POINT,UI::WindowsAndMessaging::{GetCursorPos,WindowFromPoint,GetAncestor,GA_ROOT}};
   let mut p=POINT::default();
   unsafe{if GetCursorPos(&mut p).is_ok()&&GetAncestor(WindowFromPoint(p),GA_ROOT).0 as isize==origin{
    if let Ok(mut result)=self.returned.lock(){*result=Some((p.x,p.y));}
    return DRAGDROP_S_CANCEL
   }}
  }
  if let Ok(mut release)=self.release.lock(){*release=current_site();}
  DRAGDROP_S_DROP
 }
 fn GiveFeedback(&self,effect:DROPEFFECT)->HRESULT{self.trace.feedback.fetch_add(1,Ordering::Relaxed);if effect.0!=0{self.trace.accepted_feedback.fetch_add(1,Ordering::Relaxed);}DRAGDROP_S_USEDEFAULTCURSORS}
}
impl IDropSourceNotify_Impl for CopySource_Impl{
 fn DragEnterTarget(&self,target:windows::Win32::Foundation::HWND)->windows::core::Result<()>{
  use windows::Win32::UI::WindowsAndMessaging::{GetAncestor,GA_ROOT};
  if self.follow.is_some_and(|site|unsafe{GetAncestor(target,GA_ROOT)}.0 as isize!=site.root){
   self.trace.abort.store(true,Ordering::Release);
  }
  self.trace.targets.fetch_add(1,Ordering::Relaxed);Ok(())
 }
 fn DragLeaveTarget(&self)->windows::core::Result<()>{Ok(())}
}
struct OleScope;
impl Drop for OleScope{fn drop(&mut self){unsafe{OleUninitialize()}}}
#[derive(Debug,PartialEq,Eq)]
pub enum DropOutcome{Copied,Cancelled,Returned(i32,i32)}
// ResourceService deliberately uses canonical extended paths. Shell parsing does
// not accept that namespace. Convert only at this boundary and verify identity;
// retain the original guarded export lease throughout the OLE operation.
fn shell_path(path:&Path)->Result<Vec<u16>,String>{
 use std::os::windows::ffi::OsStringExt;
 let canonical=path.canonicalize().map_err(|e|format!("export path resolution failed: {e}"))?;
 let units:Vec<u16>=canonical.as_os_str().encode_wide().collect();
 let prefix:Vec<u16>="\\\\?\\".encode_utf16().collect();
 let unc:Vec<u16>="UNC\\".encode_utf16().collect();
 let converted=if units.starts_with(&prefix){
  let tail=&units[4..];
  if tail.starts_with(&unc){let mut out=vec![92,92];out.extend_from_slice(&tail[4..]);out}
  else if tail.len()>=3&&tail[1]==58&&tail[2]==92{tail.to_vec()}
  else{return Err("unsupported Shell path namespace".into())}
 }else{units};
 let shell=std::path::PathBuf::from(std::ffi::OsString::from_wide(&converted));
 if shell.canonicalize().map_err(|e|format!("Shell path resolution failed: {e}"))?!=canonical{return Err("Shell path changes export identity".into())}
 if converted.contains(&0){return Err("invalid export path".into())}
 Ok(converted.into_iter().chain(Some(0)).collect())
}
/// Must run on a dedicated STA or the native UI thread, never the resource worker.
/// `path` must be a validated export COPY, not a managed original. No cleanup here:
/// Explorer may retain the data object and read the file after this call returns.
pub fn drag_export_copy(path:&Path,diagnostic:Option<&Path>)->Result<DropOutcome,String>{
 if !path.is_absolute()||!path.is_file(){return Err("export copy is unavailable".into())}
 let wide=shell_path(path)?;
 unsafe{
  OleInitialize(None).map_err(|e|format!("OLE initialization failed: {e}"))?;
  let _scope=OleScope;
  let item:IShellItem=SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()),None::<&IBindCtx>).map_err(|e|format!("Shell export item failed: {e}"))?;
  let data:IDataObject=item.BindToHandler(None::<&IBindCtx>,&BHID_DataObject).map_err(|e|format!("Shell export data failed: {e}"))?;
  run_drag(&data,diagnostic,None,None).map(|(outcome,_)|outcome)
 }
}
fn run_drag(data:&IDataObject,diagnostic:Option<&Path>,origin:Option<isize>,follow:Option<DropSite>)->Result<(DropOutcome,Option<DropSite>),String>{
 unsafe{
  let trace=Arc::new(DragTrace::default());
  let returned=Arc::new(std::sync::Mutex::new(None));
  let release=ReleaseSite::default();
  let source:IDropSource=CopySource{trace:trace.clone(),origin,returned:returned.clone(),release:release.clone(),follow}.into();let mut effect=DROPEFFECT(0);
  let started=std::time::Instant::now();
  let result=if let Some(site)=follow{
   use windows::Win32::{Foundation::{LPARAM,POINT,WPARAM},System::Threading::GetCurrentThreadId,Graphics::Gdi::ScreenToClient,UI::WindowsAndMessaging::*};
   let thread_id=GetCurrentThreadId();
   let done=std::sync::atomic::AtomicBool::new(false);
    // The previous physical release has already been consumed. Wake only our
    // own OLE tracking loop, without issuing a click or moving the OS cursor.
    std::thread::scope(|workers|{
     workers.spawn(||{
      while !done.load(Ordering::Acquire){
       std::thread::sleep(std::time::Duration::from_millis(15));
       if done.load(Ordering::Acquire){break}
       if started.elapsed()>std::time::Duration::from_millis(900)||current_site()!=Some(site){
        trace.abort.store(true,Ordering::Release);
        let _=PostThreadMessageW(thread_id,WM_KEYDOWN,WPARAM(27),LPARAM(1));
       }
       let mut gui=GUITHREADINFO{cbSize:std::mem::size_of::<GUITHREADINFO>() as u32,..Default::default()};
       if GetGUIThreadInfo(thread_id,&mut gui).is_err()||gui.hwndCapture.0.is_null(){continue}
       let h=gui.hwndCapture;let mut class=[0u16;64];
       let n=GetClassNameW(h,&mut class) as usize;
       if GetWindowThreadProcessId(h,None)!=thread_id||String::from_utf16_lossy(&class[..n])!="CLIPBRDWNDCLASS"{continue}
       let mut point=POINT{x:site.x,y:site.y};
       let _=ScreenToClient(h,&mut point);
       let lp=LPARAM(((point.y as u16 as u32)<<16|point.x as u16 as u32) as isize);
       let msg=if trace.abort.load(Ordering::Acquire)||trace.accepted_feedback.load(Ordering::Acquire)>0{WM_LBUTTONUP}else{WM_MOUSEMOVE};
       let _=PostMessageW(Some(h),msg,WPARAM(0),lp);
      }
     });
     let r=DoDragDrop(data,&source,DROPEFFECT_COPY,&mut effect);
     done.store(true,Ordering::Release);r
    })
  }else{DoDragDrop(data,&source,DROPEFFECT_COPY,&mut effect)};
  // Only the explicitly isolated runtime supplies this path. No clipboard data,
  // file names, target window identity, or user content is recorded.
  if let Some(file)=diagnostic{
   let value=serde_json::json!({"elapsedMs":started.elapsed().as_millis(),"hresult":result.0,"effect":effect.0,"queries":trace.queries.load(Ordering::Relaxed),"firstKeys":trace.first_keys.load(Ordering::Relaxed),"lastKeys":trace.last_keys.load(Ordering::Relaxed),"feedback":trace.feedback.load(Ordering::Relaxed),"acceptedFeedback":trace.accepted_feedback.load(Ordering::Relaxed),"targets":trace.targets.load(Ordering::Relaxed)});
   if let Ok(bytes)=serde_json::to_vec_pretty(&value){let _=std::fs::write(file,bytes);}
  }
  if result==DRAGDROP_S_CANCEL{return Ok((returned.lock().map_err(|e|e.to_string())?.map(|(x,y)|DropOutcome::Returned(x,y)).unwrap_or(DropOutcome::Cancelled),None))}
  if result==DRAGDROP_S_DROP && effect==DROPEFFECT_COPY{return Ok((DropOutcome::Copied,*release.lock().map_err(|e|e.to_string())?))}
  Err(format!("Drag did not confirm a copy: {result:?}, effect {}",effect.0))
 }
}

fn add_format(object:&IDataObject,format:u16,bytes:&[u8])->Result<(),String>{
 use windows::Win32::{Foundation::GlobalFree,System::{
  Com::{FORMATETC,DVASPECT_CONTENT,STGMEDIUM,STGMEDIUM_0,TYMED_HGLOBAL},
  Memory::{GlobalAlloc,GlobalLock,GlobalUnlock,GMEM_MOVEABLE},Ole::ReleaseStgMedium}};
 unsafe{
  let handle=GlobalAlloc(GMEM_MOVEABLE,bytes.len()).map_err(|e|e.to_string())?;
  let target=GlobalLock(handle).cast::<u8>();
  if target.is_null(){let _=GlobalFree(Some(handle));return Err("无法锁定拖放内存".into());}
  std::ptr::copy_nonoverlapping(bytes.as_ptr(),target,bytes.len());
  let _=GlobalUnlock(handle);
  let fmt=FORMATETC{cfFormat:format,ptd:std::ptr::null_mut(),dwAspect:DVASPECT_CONTENT.0,lindex:-1,tymed:TYMED_HGLOBAL.0 as u32};
  let mut medium=STGMEDIUM{tymed:TYMED_HGLOBAL.0 as u32,u:STGMEDIUM_0{hGlobal:handle},pUnkForRelease:Default::default()};
  if let Err(e)=object.SetData(&fmt,&medium,true){ReleaseStgMedium(&mut medium);return Err(e.to_string());}
 }
 Ok(())
}
fn preset_object(prompt:&str,paths:&[&Path])->Result<IDataObject,String>{
 use std::os::windows::ffi::OsStringExt;
 if prompt.is_empty()||prompt.contains('\0'){return Err("提示词不能用于系统拖放".into());}
 let object:IDataObject=unsafe{windows::Win32::UI::Shell::SHCreateDataObject(None,None,None::<&IDataObject>)}.map_err(|e|e.to_string())?;
 let text:Vec<u8>=prompt.encode_utf16().chain(Some(0)).flat_map(u16::to_le_bytes).collect();
 add_format(&object,13,&text)?;
 if !paths.is_empty(){
  let mut files=Vec::with_capacity(paths.len());
  for path in paths{
   let mut wide=shell_path(path)?;wide.pop();
   files.push(std::path::PathBuf::from(std::ffi::OsString::from_wide(&wide)));
  }
  let names:Vec<_>=files.iter().map(|path|path.as_path()).collect();
  add_format(&object,15,&crate::file_drop_payload::file_drop_payload(&names)?)?;
 }
 Ok(object)
}
#[derive(serde::Deserialize)]
pub struct CardPreview{rgba:Vec<u8>,x:i32,y:i32}
impl CardPreview{
 fn attach(mut self,data:&IDataObject)->windows::core::Result<()>{
  use windows::Win32::{Foundation::{COLORREF,POINT,SIZE},Graphics::Gdi::*,System::Com::{CoCreateInstance,CLSCTX_INPROC_SERVER},UI::Shell::{CLSID_DragDropHelper,IDragSourceHelper,SHDRAGIMAGE}};
  const W:i32=108;const H:i32=68;
  if self.rgba.len()!=(W*H*4) as usize{return Err(windows::core::Error::from_hresult(windows::Win32::Foundation::E_INVALIDARG))}
  for pixel in self.rgba.chunks_exact_mut(4){pixel.swap(0,2);}
  unsafe{
   let helper:IDragSourceHelper=CoCreateInstance(&CLSID_DragDropHelper,None,CLSCTX_INPROC_SERVER)?;
   let info=BITMAPINFO{bmiHeader:BITMAPINFOHEADER{biSize:std::mem::size_of::<BITMAPINFOHEADER>() as u32,biWidth:W,biHeight:-H,biPlanes:1,biBitCount:32,biCompression:BI_RGB.0,..Default::default()},..Default::default()};
   let mut bits=std::ptr::null_mut();let bitmap=CreateDIBSection(None,&info,DIB_RGB_COLORS,&mut bits,None,0)?;
   std::ptr::copy_nonoverlapping(self.rgba.as_ptr(),bits.cast(),self.rgba.len());
   let image=SHDRAGIMAGE{sizeDragImage:SIZE{cx:W,cy:H},ptOffset:POINT{x:self.x.clamp(0,W-1),y:self.y.clamp(0,H-1)},hbmpDragImage:bitmap,crColorKey:COLORREF(0xffff_ffff)};
   let result=helper.InitializeFromBitmap(&image,data);
   if result.is_err(){let _=DeleteObject(bitmap.into());}
   result
  }
 }
}
pub fn drag_preset(prompt:&str,paths:&[&Path],diagnostic:Option<&Path>,origin:isize,preview:Option<CardPreview>)->Result<DropOutcome,String>{
 unsafe{OleInitialize(None)}.map_err(|e|e.to_string())?;
 let _scope=OleScope;
 let data=preset_object(prompt,paths)?;
 if let Some(preview)=preview{let _=preview.attach(&data);}
 let (outcome,release)=run_drag(&data,diagnostic,Some(origin),None)?;
 if paths.is_empty()||outcome!=DropOutcome::Copied{return Ok(outcome)}
 if let Some(site)=release{
  let weixin=crate::codex_peer::process_image(site.pid).is_ok_and(|(_,path)|path.file_name().is_some_and(|s|s.eq_ignore_ascii_case("Weixin.exe")));
  if weixin{
   let partial="图片已投递，文字未确认；请检查当前草稿";
   if current_site()!=Some(site){return Err(partial.into())}
   let log=diagnostic.map(|file|file.with_file_name("preset-drag-text.json"));
   let text=preset_object(prompt,&[])?;
   match run_drag(&text,log.as_deref(),None,Some(site)){
    Ok((DropOutcome::Copied,Some(actual))) if actual==site=>{},
    _=>return Err(partial.into())
   }
  }
 }
 Ok(outcome)
}

#[cfg(test)]
mod shell_tests {
 use super::*;
 #[test]fn mixed_object_returns_unicode_and_ordered_paths(){
  use windows::Win32::System::{Com::{FORMATETC,DVASPECT_CONTENT,TYMED_HGLOBAL},Memory::{GlobalLock,GlobalUnlock},Ole::ReleaseStgMedium};
  use windows::Win32::UI::Shell::{HDROP,DragQueryFileW};
  let dir=std::env::temp_dir().join(format!("tempkit-mixed-{}",std::process::id()));
  std::fs::create_dir_all(&dir).unwrap();
  let a=dir.join("第二.png");let b=dir.join("第一.jpg");
  std::fs::write(&a,b"a").unwrap();std::fs::write(&b,b"b").unwrap();
  unsafe{
   OleInitialize(None).unwrap();let _scope=OleScope;
   let prompt="按序使用参考图 🖼";
   let format=|cf|FORMATETC{cfFormat:cf,ptd:std::ptr::null_mut(),dwAspect:DVASPECT_CONTENT.0,lindex:-1,tymed:TYMED_HGLOBAL.0 as u32};
   for paths in [vec![],vec![a.as_path(),b.as_path(),a.as_path()]]{
    let obj=preset_object(prompt,&paths).unwrap();
    let mut text=obj.GetData(&format(13)).unwrap();
    let units:Vec<_>=prompt.encode_utf16().chain(Some(0)).collect();
    let buffer=GlobalLock(text.u.hGlobal).cast::<u16>();assert!(!buffer.is_null());
    assert_eq!(std::slice::from_raw_parts(buffer,units.len()),units);let _=GlobalUnlock(text.u.hGlobal);ReleaseStgMedium(&mut text);
    if paths.is_empty(){assert!(obj.GetData(&format(15)).is_err());continue}
    let mut data=obj.GetData(&format(15)).unwrap();let files=HDROP(data.u.hGlobal.0);
    assert_eq!(DragQueryFileW(files,u32::MAX,None) as usize,paths.len());
    for (index,path) in paths.iter().enumerate(){
     let mut name=vec![0;DragQueryFileW(files,index as u32,None) as usize+1];
     DragQueryFileW(files,index as u32,Some(&mut name));assert_eq!(name,shell_path(path).unwrap());
    }
    ReleaseStgMedium(&mut data);
   }
  }
 }
 #[test]fn canonical_export_binds_after_boundary_conversion(){
  let dir=std::env::temp_dir().join(format!("quickgen-shell-fixed-{}",std::process::id()));
  std::fs::create_dir_all(&dir).unwrap();let path=dir.join("测试 image.png");std::fs::write(&path,b"isolated test file").unwrap();
  let canonical=path.canonicalize().unwrap();let wide=shell_path(&canonical).unwrap();
  unsafe{OleInitialize(None).unwrap();let _scope=OleScope;
   let item:IShellItem=SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()),None::<&IBindCtx>).unwrap();
   let data:IDataObject=item.BindToHandler(None::<&IBindCtx>,&BHID_DataObject).unwrap();
   use windows::Win32::{System::{Com::{FORMATETC,DVASPECT_CONTENT,TYMED_HGLOBAL},Ole::ReleaseStgMedium},UI::Shell::{HDROP,DragQueryFileW}};
   let format=FORMATETC{cfFormat:15,ptd:std::ptr::null_mut(),dwAspect:DVASPECT_CONTENT.0,lindex:-1,tymed:TYMED_HGLOBAL.0 as u32};
   let mut medium=data.GetData(&format).unwrap();
   let drop=HDROP(medium.u.hGlobal.0);
   let count=DragQueryFileW(drop,u32::MAX,None);
   let size=DragQueryFileW(drop,0,None);let mut name=vec![0u16;size as usize+1];
   DragQueryFileW(drop,0,Some(&mut name));ReleaseStgMedium(&mut medium);
   assert_eq!(count,1);name.pop();
   use std::os::windows::ffi::OsStringExt;
   let exported=std::path::PathBuf::from(std::ffi::OsString::from_wide(&name));
   assert_eq!(exported.canonicalize().unwrap(),canonical);
   assert_eq!(std::fs::read(exported).unwrap(),b"isolated test file");
  }
  assert_eq!(std::fs::read(&canonical).unwrap(),b"isolated test file");
 }
 #[test]fn diagnose_canonical_shell_path(){
  let dir=std::env::temp_dir().join(format!("quickgen-shell-path-{}",std::process::id()));
  std::fs::create_dir_all(&dir).unwrap();let plain=dir.join("test.png");std::fs::write(&plain,b"isolated shell path probe").unwrap();
  let canonical=plain.canonicalize().unwrap();
  unsafe{OleInitialize(None).unwrap();let _scope=OleScope;
   for (name,path) in [("plain",plain),("canonical",canonical)] {
    let wide:Vec<u16>=path.as_os_str().encode_wide().chain(Some(0)).collect();
    let item:windows::core::Result<IShellItem>=SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()),None::<&IBindCtx>);
    match item {Ok(item)=>{let data:windows::core::Result<IDataObject>=item.BindToHandler(None::<&IBindCtx>,&BHID_DataObject);println!("{name}: create OK; bind {:?}",data.map(|_|()));},Err(e)=>println!("{name}: create {e}")}
   }
  }
 }
}
