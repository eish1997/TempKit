//! A transparent desktop utility must not masquerade as an opaque full-screen
//! application window to native occlusion tracking. Tao rewrites EXSTYLE during
//! input-mode changes, so preserve the tool-window role at the style boundary.
use windows::Win32::{Foundation::{HWND,LPARAM,LRESULT,WPARAM},UI::{Shell::{DefSubclassProc,RemoveWindowSubclass,SetWindowSubclass},WindowsAndMessaging::*}};
const SUBCLASS_ID:usize=0x51474f43;
fn tool_style(style:u32)->u32{(style|WS_EX_TOOLWINDOW.0)&!WS_EX_APPWINDOW.0}
fn overlay_ex_style(style:u32,ink:bool)->u32{let style=tool_style(style);if ink{style&!(WS_EX_WINDOWEDGE.0|WS_EX_CLIENTEDGE.0|WS_EX_DLGMODALFRAME.0|WS_EX_STATICEDGE.0)}else{style}}
unsafe extern "system" fn preserve_role(hwnd:HWND,message:u32,wparam:WPARAM,lparam:LPARAM,_id:usize,ink:usize)->LRESULT{
 // Windows can request a caption redraw independently of the current style.
 if ink!=0{
  match message{
   WM_SETTEXT if lparam.0!=0 && *(lparam.0 as *const u16)!=0=>return LRESULT(1),
   WM_NCPAINT=>return LRESULT(0),
   WM_NCACTIVATE=>return DefSubclassProc(hwnd,message,wparam,LPARAM(-1)),
   _=>{}
  }
 }
 if message==WM_STYLECHANGING&&!((lparam.0 as *mut STYLESTRUCT).is_null()){
  let styles=&mut *(lparam.0 as *mut STYLESTRUCT);
  if wparam.0 as i32==GWL_EXSTYLE.0{styles.styleNew=overlay_ex_style(styles.styleNew,ink!=0);return LRESULT(0)}
  if ink!=0&&wparam.0 as i32==GWL_STYLE.0{styles.styleNew&=!WS_OVERLAPPEDWINDOW.0;return LRESULT(0)}
 }
 if message==WM_NCDESTROY{let _=RemoveWindowSubclass(hwnd,Some(preserve_role),SUBCLASS_ID);}
 DefSubclassProc(hwnd,message,wparam,lparam)
}
/// Call on the creating UI thread, before showing the main window.
pub fn install(hwnd:HWND)->Result<(),String>{install_role(hwnd,false)}
/// Tao keeps WS_CAPTION on undecorated top-level windows and can restore it
/// during input-mode changes. A transparent ink surface must never expose
/// that native frame (including on non-client activation/redraw).
/// Only ink opts in: ordinary main/note window behavior stays unchanged.
pub fn install_ink(hwnd:HWND)->Result<(),String>{install_role(hwnd,true)}
fn install_role(hwnd:HWND,ink:bool)->Result<(),String>{unsafe{
 if !SetWindowSubclass(hwnd,Some(preserve_role),SUBCLASS_ID,usize::from(ink)).as_bool(){return Err("Cannot preserve overlay window role".into())}
 if ink{SetWindowTextW(hwnd,windows::core::w!("")).map_err(|e|e.to_string())?;let style=GetWindowLongW(hwnd,GWL_STYLE) as u32;SetWindowLongW(hwnd,GWL_STYLE,(style&!WS_OVERLAPPEDWINDOW.0) as i32);}
 let previous=GetWindowLongW(hwnd,GWL_EXSTYLE) as u32;
 SetWindowLongW(hwnd,GWL_EXSTYLE,overlay_ex_style(previous,ink) as i32);
 if ink&&GetWindowLongW(hwnd,GWL_STYLE) as u32&WS_OVERLAPPEDWINDOW.0!=0{return Err("Cannot remove ink native frame".into())}
 if GetWindowLongW(hwnd,GWL_EXSTYLE) as u32&WS_EX_TOOLWINDOW.0==0{let _=RemoveWindowSubclass(hwnd,Some(preserve_role),SUBCLASS_ID);return Err("Cannot set overlay tool-window role".into())}
 SetWindowPos(hwnd,None,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER|SWP_NOACTIVATE|SWP_FRAMECHANGED).map_err(|e|e.to_string())?;
 Ok(())
}}
#[cfg(test)]mod tests{
 use super::*;use windows::core::w;
 #[test]fn ink_has_no_native_caption_after_style_and_input_rewrites(){unsafe{
  let hwnd=CreateWindowExW(WS_EX_WINDOWEDGE|WS_EX_ACCEPTFILES,w!("STATIC"),w!("isolated ink frame fixture"),WS_OVERLAPPEDWINDOW,0,0,640,480,None,None,None,None).unwrap();
  install_ink(hwnd).unwrap();
  let check=||assert_eq!(GetWindowLongW(hwnd,GWL_STYLE) as u32&WS_OVERLAPPEDWINDOW.0,0,"ink must not retain native caption/frame/button styles");
  check();
  for pass_through in [true,false,true,false]{
   SetWindowLongW(hwnd,GWL_STYLE,(WS_OVERLAPPEDWINDOW|WS_CLIPCHILDREN|WS_CLIPSIBLINGS).0 as i32);
   SetWindowLongW(hwnd,GWL_EXSTYLE,(WS_EX_APPWINDOW|WS_EX_ACCEPTFILES|if pass_through{WS_EX_TRANSPARENT|WS_EX_LAYERED}else{WINDOW_EX_STYLE(0)}).0 as i32);
   SetWindowPos(hwnd,None,0,0,0,0,SWP_NOACTIVATE|SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER|SWP_FRAMECHANGED).unwrap();
   SetWindowTextW(hwnd,w!("late caption")).unwrap();
   assert_eq!(GetWindowTextLengthW(hwnd),0);
   check();
   assert_ne!(GetWindowLongW(hwnd,GWL_STYLE) as u32&WS_CLIPCHILDREN.0,0);
   assert_eq!(GetWindowLongW(hwnd,GWL_EXSTYLE) as u32&WS_EX_TRANSPARENT.0!=0,pass_through);
  }
  DestroyWindow(hwnd).unwrap();
 }}
 #[test]fn overlay_role_survives_native_style_rewrites_without_forcing_passthrough(){unsafe{
  // Hidden native fixture: no desktop/UI changes or production data.
  let hwnd=CreateWindowExW(WS_EX_WINDOWEDGE|WS_EX_ACCEPTFILES,w!("STATIC"),w!("isolated overlay style fixture"),WS_OVERLAPPED,0,0,1920,1080,None,None,None,None).unwrap();
  let before=GetWindowLongW(hwnd,GWL_EXSTYLE) as u32;
  assert_eq!(before&(WS_EX_TOOLWINDOW.0|WS_EX_TRANSPARENT.0|WS_EX_LAYERED.0),0,"ordinary Tao-style host lacks an occlusion exemption");
  install(hwnd).unwrap();
  for proposed in [WS_EX_ACCEPTFILES.0,WS_EX_ACCEPTFILES.0|WS_EX_TRANSPARENT.0|WS_EX_LAYERED.0,WS_EX_ACCEPTFILES.0,WS_EX_APPWINDOW.0|WS_EX_NOACTIVATE.0]{
   SetWindowLongW(hwnd,GWL_EXSTYLE,proposed as i32);
   let actual=GetWindowLongW(hwnd,GWL_EXSTYLE) as u32;
   // Windows may restore WINDOWEDGE for this STATIC fixture. Assert the
   // role and input bits we own, not unrelated OS-managed frame bits.
   assert_eq!(actual&(WS_EX_TOOLWINDOW.0|WS_EX_APPWINDOW.0),WS_EX_TOOLWINDOW.0);
   assert_eq!(actual&WS_EX_ACCEPTFILES.0,proposed&WS_EX_ACCEPTFILES.0);
   assert_eq!(actual&(WS_EX_TRANSPARENT.0|WS_EX_LAYERED.0|WS_EX_NOACTIVATE.0),proposed&(WS_EX_TRANSPARENT.0|WS_EX_LAYERED.0|WS_EX_NOACTIVATE.0));
  }
  DestroyWindow(hwnd).unwrap();assert!(!IsWindow(Some(hwnd)).as_bool());
 }}
}
