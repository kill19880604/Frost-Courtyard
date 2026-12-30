//! Split install B: the slot chooses code, the protected marker chooses one data root.
//! File provenance, NTFS ACL/MIC and installed file manifests are installer responsibilities.
use serde::Deserialize;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

#[derive(Debug,Deserialize,Clone)]
#[serde(rename_all="camelCase", deny_unknown_fields)]
pub struct ManagedInstall {schema:u8,mode:String,pub profile:String,pub release_id:String,pub distribution_digest:String,pub storage_root:PathBuf, #[serde(default)] pub desktop_topology:Option<String>, #[serde(default)] pub local_media_qualification:Option<serde_json::Value>}

fn is_reparse(p:&Path)->Result<bool,String>{
 let m=fs::symlink_metadata(p).map_err(|e|format!("路径不存在：{} ({e})",p.display()))?;
 #[cfg(windows)] {use std::os::windows::fs::MetadataExt; Ok(m.file_attributes()&0x400!=0)}
 #[cfg(not(windows))] {Ok(m.file_type().is_symlink())}
}
fn equal(a:&Path,b:&Path)->bool {
 #[cfg(windows)] {a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())}
 #[cfg(not(windows))] {a==b}
}
fn local_absolute(p:&Path)->bool{
 p.is_absolute()&&!p.components().any(|c|matches!(c,Component::ParentDir|Component::CurDir))&&!p.to_string_lossy().starts_with(r"\\")&&!p.to_string_lossy().starts_with("//")
}
fn looks_managed(slot:&Path)->bool{
 let version=slot.parent();
 let app=version.and_then(|x|x.parent());
 let programs=app.and_then(|x|x.parent());
 let name=|p:Option<&Path>|p.and_then(Path::file_name).and_then(|x|x.to_str()).unwrap_or("").to_ascii_lowercase();
 name(version)=="versions"&&matches!(name(app).as_str(),"frost courtyard"|"frost courtyard qa")&&name(programs)=="programs"
}
fn valid_id(s:&str)->bool{
 let id=s.as_bytes();if id.is_empty()||id.len()>79||!id[0].is_ascii_alphanumeric()||!id.iter().all(|b|b.is_ascii_alphanumeric()||matches!(*b,b'.'|b'_'|b'-'))||s.contains("..")||s.ends_with('.') {return false;}
 let base=s.split('.').next().unwrap_or("").to_ascii_uppercase();if matches!(base.as_str(),"CON"|"AUX"|"NUL"|"PRN"){return false;}!((base.starts_with("LPT")||base.starts_with("COM"))&&base.len()==4&&base.as_bytes()[3].is_ascii_digit())
}
pub fn load(slot:&Path)->Result<Option<ManagedInstall>,String>{
 let marker=slot.join("frost-install-v2.json");
 if !marker.exists(){return if looks_managed(slot){Err("正式程序槽缺少 frost-install-v2.json；未回退开发目录。".into())}else{Ok(None)};}
 if !looks_managed(slot)||is_reparse(&marker)?||!marker.is_file(){return Err("正式程序槽或安装清单不符合目录合同。".into());}
 for ancestor in slot.ancestors(){if is_reparse(ancestor)?{return Err(format!("程序目录包含重解析点：{}",ancestor.display()));}}
 let m:ManagedInstall=serde_json::from_slice(&fs::read(&marker).map_err(|e|e.to_string())?).map_err(|e|format!("无法验证安装清单：{e}"))?;
 let root=&m.storage_root;let product=slot.ancestors().nth(2).and_then(Path::file_name).and_then(|s|s.to_str()).unwrap_or("");
 if (m.profile=="synthetic"&&!product.eq_ignore_ascii_case("Frost Courtyard QA"))||(m.profile=="production"&&!product.eq_ignore_ascii_case("Frost Courtyard")){return Err("配置与本程序所在产品目录不一致。".into());}
 if m.distribution_digest.len()!=64||!m.distribution_digest.bytes().all(|b|b.is_ascii_hexdigit())||m.schema!=2||m.mode!="managed"||!matches!(m.profile.as_str(),"synthetic"|"production")||!valid_id(&m.release_id)||slot.file_name().and_then(|x|x.to_str())!=Some(m.release_id.as_str()){
  return Err("不支持的正式安装协议或版本号不匹配。".into());
 }
 if let Some(q)=m.local_media_qualification.as_ref(){if m.profile!="synthetic"||m.desktop_topology.as_deref()!=Some("native-no-st")||q.get("schema").and_then(serde_json::Value::as_u64)!=Some(1)||q.get("kind").and_then(serde_json::Value::as_str)!=Some("local-media-qualification-v1")||q.get("releaseId").and_then(serde_json::Value::as_str)!=Some(m.release_id.as_str())||!q.get("reviewSha256").and_then(serde_json::Value::as_str).is_some_and(|s|s.len()==64&&s.bytes().all(|x|x.is_ascii_hexdigit())){return Err("本机媒体验收许可不属于本次隔离安装。".into());}}
 if !local_absolute(root)||!root.is_dir()||root.parent().is_none()||is_reparse(root)?{return Err("存储根必须是存在的本机普通目录。".into());}
 let fixture=root.join(".frost-b-synthetic");
 if m.profile=="synthetic"{if !fixture.is_file()||is_reparse(&fixture)?||fs::read(&fixture).map_err(|e|e.to_string())?!=b"FROST_SYNTHETIC_B_V2"{return Err("合成验收拒绝连接未标记的资料，正式资料未启动。".into());}}else if fixture.exists(){return Err("正式版本拒绝连接合成资料。".into());}
 let a=fs::canonicalize(root).map_err(|e|e.to_string())?;let b=fs::canonicalize(slot).map_err(|e|e.to_string())?;
 if a.starts_with(&b)||b.starts_with(&a)||equal(&a,&b){return Err("资料根与程序版本槽必须分开。".into());}
 Ok(Some(m))
}
/// Verify the prospective/active slot's protected, independently registered book.
pub fn desktop_native(m:&ManagedInstall,slot:&Path)->Result<bool,String>{
 use sha2::{Digest,Sha256};use serde_json::Value;
 let fail=||"程序拓扑、发布账本或受保护安装记录不一致，未启动或回退其他程序。".to_string();
 let product=slot.ancestors().nth(2).ok_or_else(fail)?;
 let read=|p:&Path,max:u64|->Result<Vec<u8>,String>{
   let st=fs::symlink_metadata(p).map_err(|_|fail())?;
   if !st.is_file()||is_reparse(p)?||st.len()>max{return Err(fail());}
   fs::read(p).map_err(|_|fail())
 };
 let sha=|bytes:&[u8]|Sha256::digest(bytes).iter().map(|b|format!("{b:02x}")).collect::<String>();
 let book_bytes=read(&slot.join(".frost-program-v2.json"),48*1024*1024)?;
 let b:Value=serde_json::from_slice(&book_bytes).map_err(|_|fail())?;
 let s:Value=serde_json::from_slice(&read(&product.join("managed-state-v2.json"),2*1024*1024)?).map_err(|_|fail())?;
 let reg=&s["known"][&m.release_id];let digest=sha(&book_bytes);
 let m_path=slot.join("frost-install-v2.json");let metadata=read(&m_path,128*1024)?;
 let registered=|k:&str,v:&str|reg.get(k).and_then(Value::as_str)==Some(v);
 let recorded=|k:&str,v:&str|b.get(k).and_then(Value::as_str)==Some(v);
 if s["schema"].as_u64()!=Some(2)||b["schema"].as_u64()!=Some(2)||!registered("bookSha256",&digest)
  ||!recorded("releaseId",&m.release_id)||!recorded("profile",&m.profile)||!recorded("distributionDigest",&m.distribution_digest)
  ||!recorded("installSha256",&sha(&metadata))
  ||!recorded("executionSha256",&sha(&read(&slot.join("frost-execution-v2.json"),4*1024*1024)?))
  ||!recorded("distributionLedgerFileSha256",&sha(&read(&slot.join(".frost-distribution.json"),48*1024*1024)?))
  ||!["contentDigest","sourceDigest"].iter().all(|k|b.get(*k).and_then(Value::as_str).is_some_and(|v|v.len()==64&&v.bytes().all(|c|c.is_ascii_hexdigit())&&registered(k,v)))
  ||!reg.get("storageRoot").and_then(Value::as_str).is_some_and(|p|equal(Path::new(p),&m.storage_root))
  {return Err(fail());}
 let declared=b.get("desktopTopology");let effective=match(m.desktop_topology.as_deref(),declared){
  (None,None)=>"st-compat",(Some(v),Some(Value::String(d))) if v==d && matches!(v,"native-no-st"|"st-compat")=>v,_=>return Err(fail())
 };
 if m.local_media_qualification.is_some() && (effective!="native-no-st"||m.profile!="synthetic"||!registered("scope","specified-full")){return Err("仅完整的独立合成安装可进行本机媒体验收。".into());}
 if effective=="native-no-st" && m.profile=="production" && (s.get("current").and_then(Value::as_str)!=Some(m.release_id.as_str())||!registered("scope","specified-full")){return Err("正式原生程序需为已验收启用的完整版本槽。".into());}
 Ok(effective=="native-no-st")
}
/// Check bytes, not only installation receipts, before Node or WebView loads the native workspace.
/// Includes packaged dependencies/WASM and front-end assets, but never traverses mutable Data or Models.
pub fn verify_native_files(slot:&Path,m:&ManagedInstall)->Result<(),String>{
 use std::collections::{HashMap,HashSet};use std::io::Read;use serde_json::Value;use sha2::{Digest,Sha256};
 let bad=||"当前原生程序文件与已登记版本不一致，未加载代码、未回退旧壳。".to_owned();
 let product=slot.ancestors().nth(2).ok_or_else(bad)?;
 let state:Value=serde_json::from_slice(&fs::read(product.join("managed-state-v2.json")).map_err(|_|bad())?).map_err(|_|bad())?;
 let book=fs::read(packaged(slot,&slot.join(".frost-program-v2.json"))?).map_err(|_|bad())?;
 let hex=|a:&[u8]|a.iter().map(|c|format!("{c:02x}")).collect::<String>();
 if state["known"][&m.release_id]["bookSha256"].as_str()!=Some(hex(&Sha256::digest(&book)).as_str()){return Err(bad());}
 let b:Value=serde_json::from_slice(&book).map_err(|_|bad())?;
 let files=b["files"].as_object().ok_or_else(bad)?;if files.len()>250_000{return Err(bad());}
 let allowed=|p:&str|p=="Frost Courtyard.exe"||p=="tavern-neko.ico"||p.starts_with("node/")||p.starts_with("tavern-kit/")||p.starts_with("extensions/");
 let mut targets=HashMap::new();let mut expected_dirs=HashSet::new();
 for (n,v) in files {
   if !allowed(n){continue;}
   if n.contains('\\')||n.contains(':')||n.split('/').any(|p|p.is_empty()||p=="."||p==".."){return Err(bad());}
   let k=n.to_ascii_lowercase();let digest=v["sha256"].as_str().ok_or_else(bad)?;let size=v["bytes"].as_u64().ok_or_else(bad)?;
   if digest.len()!=64||!digest.bytes().all(|c|c.is_ascii_hexdigit())||targets.insert(k.clone(),(digest,size)).is_some(){return Err(bad());}
   for (i,_) in k.match_indices('/'){expected_dirs.insert(k[..i].to_owned());}
 }
 for n in ["Frost Courtyard.exe","node/node.exe","tavern-kit/native-workspace/source-inventory.json","tavern-kit/native-workspace/server.mjs","extensions/courtyard-workspace/native-workspace/main.js","extensions/courtyard-workspace/native-workspace/index.html"]{
    if !targets.contains_key(&n.to_ascii_lowercase()){return Err(bad());}
 }
 for blocked in ["SillyTavern","ST","node_modules","package.json"]{if fs::symlink_metadata(slot.join(blocked)).is_ok(){return Err(bad());}}
 let mut remaining=targets;let mut todo=vec!["Frost Courtyard.exe".to_string(),"node".to_string(),"tavern-kit".to_string(),"extensions".to_string()];
 if remaining.contains_key("tavern-neko.ico"){todo.push("tavern-neko.ico".into());}
 let mut buf=vec![0u8;128*1024];
 while let Some(name)=todo.pop(){let p=slot.join(&name);let st=fs::symlink_metadata(&p).map_err(|_|bad())?;if is_reparse(&p)?{return Err(bad());}
   let key=name.to_ascii_lowercase();if st.is_dir(){if !expected_dirs.contains(&key){return Err(bad());}
     for e in fs::read_dir(&p).map_err(|_|bad())?{let entry=e.map_err(|_|bad())?;let n=entry.file_name().into_string().map_err(|_|bad())?;todo.push(format!("{name}/{n}"));}
   }else if st.is_file(){
      let (digest,size)=remaining.remove(&key).ok_or_else(bad)?;if st.len()!=size{return Err(bad());}
      let mut f=fs::File::open(&p).map_err(|_|bad())?;let mut h=Sha256::new();loop{let n=f.read(&mut buf).map_err(|_|bad())?;if n==0{break;}h.update(&buf[..n]);}
      if hex(&h.finalize())!=digest{return Err(bad());}
   }else{return Err(bad());}
 }
 if !remaining.is_empty(){return Err(bad());} Ok(())
}
pub fn packaged(slot:&Path,p:&Path)->Result<PathBuf,String>{
 let relative=p.strip_prefix(slot).map_err(|_|"托管程序拒绝加载不在当前程序槽的代码。".to_string())?;
 let mut cursor=slot.to_path_buf();
 for c in relative.components(){if !matches!(c,Component::Normal(_)){return Err("程序路径含未审核的层级。".into());}cursor.push(c);if is_reparse(&cursor)?{return Err(format!("程序槽不允许外部代码联接：{}",cursor.display()));}}
 Ok(cursor)
}
pub fn mutable_state(m:&ManagedInstall,slot:&Path)->PathBuf{
 // Normal per-user state under LocalAppData. Never execute a service-worker or browser-code cache from the original Low data root.
 let local=slot.ancestors().nth(4).expect("validated Programs/App/versions/id ancestry");
 let app=if m.profile=="synthetic"{"Frost Courtyard QA"}else{"Frost Courtyard"};
 let state=local.join(app).join("ManagedState");if m.profile=="synthetic"{state.join(&m.release_id)}else{state.join("production")}
}
pub fn ensure_mutable_state(m:&ManagedInstall,slot:&Path)->Result<PathBuf,String>{
 let local=slot.ancestors().nth(4).ok_or("缺少用户程序目录层级。")?;
 let wanted=mutable_state(m,slot);let rel=wanted.strip_prefix(local).map_err(|e|e.to_string())?;
 let mut d=local.to_path_buf();for part in rel.components(){d.push(part);if !d.is_dir()||is_reparse(&d)?{return Err("正式托管活动缓存目录未由安装器预置，或包含联接。".into());}}
 let marker=wanted.join(".frost-managed-state-v2.json");if !marker.is_file()||is_reparse(&marker)?{return Err("活动缓存缺少受保护的安装器标记。".into());}
 let receipt:serde_json::Value=serde_json::from_slice(&fs::read(&marker).map_err(|e|e.to_string())?).map_err(|_|"活动缓存标记格式无效。".to_string())?;
 let expected_state=if m.profile=="synthetic"{m.release_id.as_str()}else{"production"};
 if receipt.as_object().map(|o|o.len())!=Some(4)||receipt.get("schema").and_then(|v|v.as_u64())!=Some(2)||receipt.get("purpose").and_then(|v|v.as_str())!=Some("fresh-program-browser-state")||receipt.get("profile").and_then(|v|v.as_str())!=Some(m.profile.as_str())||receipt.get("stateId").and_then(|v|v.as_str())!=Some(expected_state){return Err("缓存未由相容安装器安全初始化。".into());}
 for sub in ["WebView2","Temp","compute-cache"]{let d=wanted.join(sub);if !d.is_dir()||is_reparse(&d)?{return Err("活动缓存子目录不符合受保护资料边界。".into());}}
 Ok(wanted)
}
#[cfg(windows)]
fn windows_dirs()->Result<(PathBuf,PathBuf),String>{
 use std::os::windows::ffi::OsStringExt;
 #[link(name="kernel32")] extern "system"{fn GetSystemWindowsDirectoryW(buf:*mut u16,size:u32)->u32;fn GetSystemDirectoryW(buf:*mut u16,size:u32)->u32;}
 let get=|api:unsafe extern "system" fn(*mut u16,u32)->u32|{let mut buf=vec![0u16;32768];let n=unsafe{api(buf.as_mut_ptr(),buf.len() as u32)} as usize;if n==0||n>=buf.len(){return Err("无法通过 Windows 系统 API 确定程序目录。".to_string());}Ok(PathBuf::from(std::ffi::OsString::from_wide(&buf[..n])))};
 Ok((get(GetSystemWindowsDirectoryW)?,get(GetSystemDirectoryW)?))
}
#[cfg(all(test,windows))]
pub(crate) fn trusted_os_dirs_for_test()->Result<(PathBuf,PathBuf),String>{windows_dirs()}
#[cfg(not(windows))]
fn windows_dirs()->Result<(PathBuf,PathBuf),String>{Err("托管正式端只运行在 Windows。".into())}
pub fn child_env(m:&ManagedInstall,slot:&Path,cmd:&mut Command)->Result<(),String>{
 // Keep selected OS profile/locale/proxy support, never carry injection variables or executable search locations through.
 cmd.env_clear();
 for k in ["COMPUTERNAME","USERNAME","LANG","HTTP_PROXY","HTTPS_PROXY","NO_PROXY","ALL_PROXY"]{
  if let Some(v)=std::env::var_os(k){cmd.env(k,v);}
 }
 let (windows,system)=windows_dirs()?;cmd.env("SystemRoot",&windows).env("windir",&windows).env("FROST_MANAGED_SYSTEM32",&system);
 let local=slot.ancestors().nth(4).ok_or("安装层级异常")?;cmd.env("LOCALAPPDATA",local);
 // Avoid inheriting executable lookup locations under an unrelated profile. Optional tools must use a separately approved absolute path.
 let p=std::env::join_paths([slot.join("node"),system]).map_err(|_|"系统工具路径异常")?;cmd.env("PATH",p);
 cmd.env("FROST_MANAGED_INSTALL","1").env("FROST_MANAGED_STORAGE",&m.storage_root).env("FROST_MANAGED_PROFILE",&m.profile).env("FROST_DISTRIBUTION_SHA256",&m.distribution_digest).env("PYTHONNOUSERSITE","1").env("PYTHONDONTWRITEBYTECODE","1");
 if m.profile=="synthetic"{cmd.env("TAVERN_SKIP_EXTERNAL_QQ","1");}
 Ok(())
}
#[cfg(test)]
mod tests{
 use super::*;
 fn sample()->(PathBuf,PathBuf){let u=format!("FrostB-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());let base=std::env::temp_dir().join(u);let slot=base.join("Programs/Frost Courtyard QA/versions/b01");let data=base.join("storage");fs::create_dir_all(&slot).unwrap();fs::create_dir_all(&data).unwrap();fs::write(data.join(".frost-b-synthetic"),b"FROST_SYNTHETIC_B_V2").unwrap();(slot,data)}
 fn write(s:&Path,d:&Path){fs::write(s.join("frost-install-v2.json"),serde_json::to_vec(&serde_json::json!({"schema":2,"mode":"managed","profile":"synthetic","releaseId":"b01","distributionDigest":"a".repeat(64),"storageRoot":d})).unwrap()).unwrap();}
 #[test]fn topology_is_the_registered_protected_pair_not_an_environment_switch(){
    use sha2::{Digest,Sha256};use serde_json::{Value,json};let sha=|b:&[u8]|Sha256::digest(b).iter().map(|b|format!("{b:02x}")).collect::<String>();
    let(s,d)=sample();write(&s,&d);let mf=s.join("frost-install-v2.json");let mut marker:Value=serde_json::from_slice(&fs::read(&mf).unwrap()).unwrap();
    let ex=b"{}";let distribution=br#"{"test":1}"#;fs::write(s.join("frost-execution-v2.json"),ex).unwrap();fs::write(s.join(".frost-distribution.json"),distribution).unwrap();
    let registry=s.ancestors().nth(2).unwrap().join("managed-state-v2.json");
    let enroll=|mark:&Value,top:Option<&str>|{
      let bytes=serde_json::to_vec(mark).unwrap();fs::write(&mf,&bytes).unwrap();let mut book=json!({"schema":2,"profile":"synthetic","releaseId":"b01","sourceDigest":"b".repeat(64),"contentDigest":"c".repeat(64),"distributionDigest":"a".repeat(64),"installSha256":sha(&bytes),"executionSha256":sha(ex),"distributionLedgerFileSha256":sha(distribution)});
      if let Some(v)=top{book["desktopTopology"]=json!(v);}
      let b=serde_json::to_vec(&book).unwrap();fs::write(s.join(".frost-program-v2.json"),&b).unwrap();
      fs::write(&registry,serde_json::to_vec(&json!({"schema":2,"current":null,"known":{"b01":{"bookSha256":sha(&b),"storageRoot":d,"contentDigest":"c".repeat(64),"sourceDigest":"b".repeat(64),"scope":"core-isolated"}}})).unwrap()).unwrap();
    };
    enroll(&marker,None);assert!(!desktop_native(&load(&s).unwrap().unwrap(),&s).unwrap());
    marker["desktopTopology"]=json!("native-no-st");enroll(&marker,Some("native-no-st"));assert!(desktop_native(&load(&s).unwrap().unwrap(),&s).unwrap());
    enroll(&marker,None);assert!(desktop_native(&load(&s).unwrap().unwrap(),&s).is_err());
    enroll(&marker,Some("st-compat"));assert!(desktop_native(&load(&s).unwrap().unwrap(),&s).is_err());
    enroll(&marker,Some("native-no-st"));fs::write(s.join("frost-execution-v2.json"),b"modified").unwrap();assert!(desktop_native(&load(&s).unwrap().unwrap(),&s).is_err());
 }
 #[test]fn registered_native_runtime_matches_only_actual_original_program_bytes(){
    use sha2::{Digest,Sha256};use serde_json::{json,Map};
    let digest=|b:&[u8]|Sha256::digest(b).iter().map(|b|format!("{b:02x}")).collect::<String>();
    let (s,d)=sample();write(&s,&d);let m=load(&s).unwrap().unwrap();let mut files=Map::new();
    for n in ["Frost Courtyard.exe","node/node.exe","tavern-kit/native-workspace/source-inventory.json","tavern-kit/native-workspace/server.mjs","extensions/courtyard-workspace/native-workspace/main.js","extensions/courtyard-workspace/native-workspace/index.html"]{
      let p=s.join(n);fs::create_dir_all(p.parent().unwrap()).unwrap();fs::write(&p,n.as_bytes()).unwrap();files.insert(n.to_string(),json!({"sha256":digest(n.as_bytes()),"bytes":n.len()}));
    }
    let b=serde_json::to_vec(&json!({"files":files})).unwrap();fs::write(s.join(".frost-program-v2.json"),&b).unwrap();let state=json!({"known":{"b01":{"bookSha256":digest(&b)}}});
    fs::write(s.ancestors().nth(2).unwrap().join("managed-state-v2.json"),serde_json::to_vec(&state).unwrap()).unwrap();
    verify_native_files(&s,&m).unwrap();let entry=s.join("tavern-kit/native-workspace/server.mjs");fs::write(&entry,b"updated outside installer").unwrap();assert!(verify_native_files(&s,&m).is_err());
    fs::write(&entry,b"tavern-kit/native-workspace/server.mjs").unwrap();verify_native_files(&s,&m).unwrap();
    fs::write(s.join("tavern-kit/native-workspace/unregistered.js"),b"extra ordinary source").unwrap();assert!(verify_native_files(&s,&m).is_err());
 }
 #[test]fn bound_storage_and_program_are_disjoint(){let(s,d)=sample();write(&s,&d);let m=load(&s).unwrap().unwrap();assert_eq!(m.storage_root,d);write(&s,&s);assert!(load(&s).is_err());}
 #[test]fn executable_browser_cache_is_not_under_original_user_data(){let(s,d)=sample();write(&s,&d);let m=load(&s).unwrap().unwrap();let state=mutable_state(&m,&s);assert!(ensure_mutable_state(&m,&s).is_err());assert!(!state.exists());for sub in ["Temp","WebView2","compute-cache"]{fs::create_dir_all(state.join(sub)).unwrap();}assert!(ensure_mutable_state(&m,&s).is_err());fs::write(state.join(".frost-managed-state-v2.json"),br#"{"schema":2,"purpose":"fresh-program-browser-state","profile":"synthetic","stateId":"b01"}"#).unwrap();assert_eq!(state,ensure_mutable_state(&m,&s).unwrap());assert!(!state.starts_with(&d));assert!(!state.starts_with(&s));assert!(state.join("WebView2").is_dir());assert!(state.join("Temp").is_dir());assert!(state.join("compute-cache").is_dir());}
 #[test]fn synthetic_bad_marker_never_uses_other_accounts(){let(s,d)=sample();write(&s,&d);fs::write(d.join(".frost-b-synthetic"),b"other").unwrap();assert!(load(&s).is_err());}
 #[test]#[cfg(windows)]fn child_uses_system_api_not_inherited_executable_search(){let(slot,data)=sample();write(&slot,&data);let m=load(&slot).unwrap().unwrap();let mut cmd=Command::new("fixture-not-executed");cmd.env("NODE_OPTIONS","fixture-not-executed").env("PATH","wrong").env("SystemRoot","wrong");child_env(&m,&slot,&mut cmd).unwrap();let found=cmd.get_envs().filter_map(|(k,v)|v.map(|v|(k.to_string_lossy().into_owned().to_uppercase(),v.to_string_lossy().into_owned()))).collect::<std::collections::HashMap<_,_>>();let(w,sys)=windows_dirs().unwrap();assert_eq!(found["SYSTEMROOT"],w.to_string_lossy());assert_eq!(found["FROST_MANAGED_SYSTEM32"],sys.to_string_lossy());assert!(!found.contains_key("NODE_OPTIONS"));assert!(!found["PATH"].contains("wrong"));}
 #[test]fn release_name_and_product_contract(){for s in ["B.1","alpha_1-rc.3"]{assert!(valid_id(s));}for s in ["CON.qa","COM1.txt","..","a..1","b.","-b","1/2"]{assert!(!valid_id(s));}let(slot,data)=sample();write(&slot,&data);let f=slot.join("frost-install-v2.json");let mut j:serde_json::Value=serde_json::from_slice(&fs::read(&f).unwrap()).unwrap();j["profile"]=serde_json::json!("production");fs::write(&f,serde_json::to_vec(&j).unwrap()).unwrap();assert!(load(&slot).is_err());}
 #[test]fn missing_managed_marker_does_not_fall_back(){let(s,d)=sample();assert!(load(&s).is_err());assert!(load(&d).unwrap().is_none());}
 #[test]fn external_program_and_relative_traversal_declined(){let(s,d)=sample();write(&s,&d);fs::create_dir(s.join("node")).unwrap();fs::write(s.join("node/node.exe"),b"qa").unwrap();assert!(packaged(&s,&s.join("node/node.exe")).is_ok());assert!(packaged(&s,&d).is_err());assert!(packaged(&s,&s.join("node/../node/node.exe")).is_err());}
}