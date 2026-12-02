use std::{fs::File, os::windows::io::FromRawHandle, path::PathBuf};
use windows::{core::PWSTR, Win32::System::Threading::*};
pub fn process_image(pid: u32) -> Result<(File, PathBuf), String> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,false,pid).map_err(|e|e.to_string())?;
        let process = File::from_raw_handle(handle.0);
        let mut buffer = vec![0u16;32768];
        let mut count = buffer.len() as u32;
        QueryFullProcessImageNameW(handle,PROCESS_NAME_FORMAT(0),PWSTR(buffer.as_mut_ptr()),&mut count).map_err(|e|e.to_string())?;
        use std::os::windows::ffi::OsStringExt;
        Ok((process,PathBuf::from(std::ffi::OsString::from_wide(&buffer[..count as usize]))))
    }
}

