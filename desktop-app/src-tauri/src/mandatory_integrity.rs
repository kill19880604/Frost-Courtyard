//! Read-only Windows Mandatory Integrity Control check for managed code/browser state.
//! Does not set a label, remove a Zone.Identifier, modify ACLs, or replace install-time DACL/zone/origin checks.
use std::path::Path;
pub(crate) fn acceptable(s:&str)->bool{
    // No mandatory-label ACE means the Windows default, Medium / no-write-up.
    // This string contains only LABEL_SECURITY_INFORMATION returned by advapi32.
    if !s.is_empty()&&!s.starts_with("S:"){return false;}
    let mut rest=s;while let Some(i)=rest.find('('){
        rest=&rest[i+1..];let Some(end)=rest.find(')') else{return false};
        let fields:Vec<_>=rest[..end].split(';').collect();rest=&rest[end+1..];
        if fields.len()!=6||fields[0]!="ML"{return false;}
        if !fields[2].as_bytes().chunks_exact(2).any(|x|x==b"NW") {return false;}
        if !matches!(fields[5],"ME"|"MP"|"HI"|"SI"|"S-1-16-8192"|"S-1-16-8448"|"S-1-16-12288"|"S-1-16-16384"){return false;}
    }true
}
#[cfg(windows)]
fn read_label(p:&Path)->Result<String,String>{
    use std::{ffi::c_void,os::windows::ffi::OsStrExt,ptr::null_mut};
    type P=*mut c_void;
    #[link(name="advapi32")] extern "system" {
        fn GetNamedSecurityInfoW(n:*const u16,object_type:u32,requested:u32,owner:*mut P,group:*mut P,dacl:*mut P,sacl:*mut P,descriptor:*mut P)->u32;
        fn ConvertSecurityDescriptorToStringSecurityDescriptorW(sd:*const c_void,rev:u32,requested:u32,text:*mut *mut u16,count:*mut u32)->i32;
    }
    #[link(name="kernel32")] extern "system"{fn LocalFree(p:P)->P;}
    struct Owned(P);impl Drop for Owned{fn drop(&mut self){if !self.0.is_null(){unsafe{LocalFree(self.0);}}}}
    let mut wide:Vec<u16>=p.as_os_str().encode_wide().collect();if wide.contains(&0){return Err("程序或缓存路径无效。".into());}wide.push(0);
    let mut sd:P=null_mut();let mut sacl:P=null_mut();
    let code=unsafe{GetNamedSecurityInfoW(wide.as_ptr(),1,0x10,null_mut(),null_mut(),null_mut(),&mut sacl,&mut sd)};
    if code!=0{return Err(format!("无法只读核对程序或缓存的 Windows 完整性级别（{code}）。"));}
    let descriptor=Owned(sd);if sacl.is_null(){return Ok(String::new());}
    if descriptor.0.is_null(){return Err("Windows 未返回完整性描述符。".into());}
    let mut output:*mut u16=null_mut();let mut len=0u32;
    if unsafe{ConvertSecurityDescriptorToStringSecurityDescriptorW(descriptor.0,1,0x10,&mut output,&mut len)}==0{return Err("Windows 无法读取完整性标签。".into());}
    let _text=Owned(output.cast());if output.is_null()||len==0||len>65536{return Err("Windows 返回异常的完整性标签。".into());}
    let words=unsafe{std::slice::from_raw_parts(output,len as usize)};let n=words.iter().position(|c|*c==0).unwrap_or(words.len());
    String::from_utf16(&words[..n]).map_err(|_|"Windows 返回异常的完整性标签。".into())
}
#[cfg(windows)]
pub(crate) fn require(paths:&[&Path])->Result<(),String>{for path in paths{if !acceptable(&read_label(path)?){return Err("程序或浏览器缓存不再位于普通本机完整性边界，已停止启动；未调整 Windows 的保护。".into());}}Ok(())}
#[cfg(not(windows))]
pub(crate) fn require(_:&[&Path])->Result<(),String>{Err("正式托管路径需要 Windows 完整性检查。".into())}
#[cfg(test)]
mod tests{use super::*;#[test]fn distinguishes_implicit_medium_explicit_nw_and_low_without_touching_acl(){for x in ["","S:","S:(ML;ID;NW;;;ME)","S:(ML;OICI;NWNRNX;;;S-1-16-12288)"]{assert!(acceptable(x),"{x}");}for x in ["S:(ML;ID;NW;;;LW)","S:(ML;;NR;;;ME)","S:(ML;;NW;;;S-1-16-0)","S:(ML;;NW;;;unknown)","S:(ML;;NW;;;ME)(ML;ID;NW;;;LW)","S:(ML;;NW;;;ME"]{assert!(!acceptable(x),"{x}");}}#[cfg(windows)]#[test]fn system_directory_is_readable_with_no_privilege_changes(){let(w,system)=super::super::managed_install::trusted_os_dirs_for_test().unwrap();require(&[&w,&system]).unwrap();}}