// The wrapper supervises only this explicitly enabled installation, never an arbitrary command.
use serde::{Deserialize,Serialize};
use sha2::{Digest,Sha256};
use std::{collections::VecDeque,fs::{self,File,OpenOptions},io,io::Write,path::{Path,PathBuf},process::{Command,ExitStatus,Stdio},time::{Duration,Instant}};
const APP:&str="cn.giovan.pets-tauri-prototype";
const SUBPROCESS:&str="--pets-guarded";
const TEN:Duration=Duration::from_secs(600);
#[cfg(target_os="windows")]
const NAMESPACE:&str="GiovanPetsTauriPrototype";

#[derive(Clone)]
pub struct Plan{exe:PathBuf,dir:PathBuf,bundle:Option<PathBuf>}
#[derive(Default,Deserialize,Serialize)]
struct Pref{recover:bool}
fn name_path()->Option<PathBuf>{
    #[cfg(target_os="macos")]
    {std::env::var_os("HOME").map(PathBuf::from).map(|dir|dir.join("Library/Application Support").join(APP))}
    #[cfg(target_os="windows")]
    {std::env::var_os("APPDATA").map(PathBuf::from).map(|dir|dir.join(APP))}
}
impl Plan{
    pub fn current()->Option<Self>{
        if cfg!(debug_assertions)||std::env::var_os("PETS_TAURI_API_ORIGIN").is_some(){return None;}
        let exe=std::env::current_exe().ok()?.canonicalize().ok()?;
        let base=name_path()?.join("lifecycle");
        let tag=Sha256::digest(exe.as_os_str().to_string_lossy().as_bytes()).iter().take(8)
            .map(|b|format!("{b:02x}")).collect::<String>();
        #[cfg(target_os="macos")]
        let bundle=Some(app_bundle(&exe)?);
        #[cfg(target_os="windows")]
        let bundle={
            if exe.components().any(|part|part.as_os_str()=="target"){return None;}
            None
        };
        Some(Self{exe,dir:base.join(tag),bundle})
    }
    fn pref_path(&self)->PathBuf{self.dir.join("settings.json")}
    fn lock(&self,name:&str)->io::Result<Option<File>>{
        fs::create_dir_all(&self.dir)?;
        if !fs::symlink_metadata(&self.dir)?.is_dir(){return Err(io::Error::other("invalid lifecycle directory"));}
        let path=self.dir.join(name);
        if fs::symlink_metadata(&path).is_ok_and(|info|!info.is_file()){return Err(io::Error::other("invalid lifecycle lock"));}
        let file=OpenOptions::new().write(true).create(true).truncate(false).open(path)?;
        match file.try_lock(){Ok(())=>Ok(Some(file)),Err(std::fs::TryLockError::WouldBlock)=>Ok(None),
            Err(std::fs::TryLockError::Error(err))=>Err(err)}
    }
    pub fn enabled(&self)->bool{
        crate::role_cache::read_regular(&self.pref_path(),512).ok().and_then(|raw|serde_json::from_slice::<Pref>(&raw).ok()).unwrap_or_default().recover
    }
    pub fn set(&self,value:bool)->io::Result<()>{
        fs::create_dir_all(&self.dir)?;
        atomic(&self.pref_path(),&serde_json::to_vec(&Pref{recover:value}).map_err(io::Error::other)?)
    }
    pub fn lock_ui(&self)->io::Result<Option<File>>{self.lock("main.lock")}
}
#[cfg(target_os="macos")]
fn app_bundle(exe:&Path)->Option<PathBuf>{
    let parent=exe.parent()?;
    let contents=parent.parent()?;
    let bundle=contents.parent()?;
    (parent.file_name()?.to_str()?=="MacOS"&&contents.file_name()?.to_str()?=="Contents"&&bundle.extension()?.to_str()?=="app")
        .then(||bundle.to_owned())
}
struct Budget(VecDeque<Instant>);
impl Budget{
    fn permit(&mut self,now:Instant,crashed:bool,enabled:bool)->bool{
        if !crashed||!enabled{return false;}
        self.0.retain(|past|now.saturating_duration_since(*past)<TEN);
        if self.0.len()>=2{return false;}
        self.0.push_back(now);true
    }
}
fn crash(status:ExitStatus)->bool{
    #[cfg(unix)]{
        use std::os::unix::process::ExitStatusExt;
        // No restart after normal termination, explicit kill, system shutdown or logout.
        matches!(status.signal(),Some(libc::SIGABRT|libc::SIGBUS|libc::SIGSEGV|libc::SIGILL|libc::SIGFPE))
    }
    #[cfg(windows)]{
        matches!(status.code().map(|code|code as u32),Some(0xc0000005|0xc000001d|0xc0000094|0xc00000fd|0xc0000409))
    }
}
// Called before any window is created. None means "continue into the ordinary app".
pub fn supervise(plan:&Plan)->Option<i32>{
    if std::env::args_os().any(|arg|arg==SUBPROCESS)||!plan.enabled(){return None;}
    let _guard=match plan.lock("watch.lock"){Ok(Some(file))=>file,Ok(None)=>return Some(0),Err(_)=>return None};
    // A user may have enabled protection while an unsupervised instance is still open.
    match plan.lock_ui(){Ok(Some(file))=>drop(file),Ok(None)=>return Some(0),Err(_)=>return None}
    let mut budget=Budget(VecDeque::new());
    let mut spawned=false;
    loop{
        let mut child=Command::new(&plan.exe);
        child.arg(SUBPROCESS).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]{
            use std::os::windows::process::CommandExt;
            child.creation_flags(0x08000000);
        }
        let status=match child.status(){Ok(status)=>status,Err(_)=>return if spawned{Some(0)}else{None}};
        spawned=true;
        if !budget.permit(Instant::now(),crash(status),plan.enabled()){return Some(0);}
        std::thread::sleep(Duration::from_millis(750));
        if !plan.enabled(){return Some(0);}
    }
}
fn atomic(path:&Path,bytes:&[u8])->io::Result<()>{
    let dir=path.parent().ok_or_else(||io::Error::other("invalid lifecycle path"))?;
    let mut stage=tempfile::Builder::new().prefix(".startup-").tempfile_in(dir)?;
    stage.write_all(bytes)?;stage.as_file().sync_all()?;
    stage.persist(path).map_err(|e|e.error)?;
    Ok(())
}
#[cfg(target_os="macos")]
fn xml(raw:&str)->String{raw.replace('&',"&amp;").replace('<',"&lt;").replace('>',"&gt;").replace('"',"&quot;").replace(char::from(39),"&apos;")}
#[cfg(target_os="macos")]
fn plist(bundle:&Path)->String{
    format!(r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{APP}.login</string>
<key>RunAtLoad</key><true/>
<key>ProgramArguments</key><array><string>/usr/bin/open</string><string>-a</string><string>{}</string></array>
</dict></plist>
"#,xml(&bundle.to_string_lossy()))
}
impl Plan{
    #[cfg(target_os="macos")]
    fn login_file(&self)->io::Result<PathBuf>{
        let path=std::env::var_os("HOME").map(PathBuf::from).ok_or_else(||io::Error::other("HOME unavailable"))?;
        Ok(path.join("Library/LaunchAgents").join(format!("{APP}.login.plist")))
    }
    #[cfg(target_os="macos")]
    pub fn login_enabled(&self)->io::Result<bool>{
        let file=self.login_file()?;
        match fs::symlink_metadata(&file){
            Err(error) if error.kind()==io::ErrorKind::NotFound=>Ok(false),
            Err(error)=>Err(error),
            Ok(_) if crate::role_cache::read_regular(&file,8192).ok().as_deref()==Some(plist(self.bundle.as_deref().ok_or_else(||io::Error::other("invalid app bundle"))?).as_bytes())=>Ok(true),
            _=>Err(io::Error::other("existing login item differs"))
        }
    }
    #[cfg(target_os="macos")]
    pub fn login_set(&self,on:bool)->io::Result<()>{
        let path=self.login_file()?;
        let before=self.login_enabled()?;
        if before==on{return Ok(());}
        if on{
            let parent=path.parent().ok_or_else(||io::Error::other("invalid login folder"))?;
            fs::create_dir_all(parent)?;
            if !fs::symlink_metadata(parent)?.is_dir(){return Err(io::Error::other("invalid login folder"));}
            // A LaunchAgent is loaded on the next login; saving the preference never starts another copy.
            atomic(&path,plist(self.bundle.as_deref().ok_or_else(||io::Error::other("invalid app bundle"))?).as_bytes())
        }else{fs::remove_file(path)}
    }
    #[cfg(target_os="windows")]
    fn reg(&self,args:&[&str])->io::Result<std::process::Output>{
        use std::os::windows::process::CommandExt;
        let system=std::env::var_os("SystemRoot").map(PathBuf::from).ok_or_else(||io::Error::other("SystemRoot unavailable"))?;
        Command::new(system.join("System32/reg.exe")).args(args).creation_flags(0x08000000).output()
    }
    #[cfg(target_os="windows")]
    fn run_value(&self)->String{format!("\"{}\"",self.exe.display())}
    #[cfg(target_os="windows")]
    pub fn login_enabled(&self)->io::Result<bool>{
        let _=&self.bundle;
        let result=self.reg(&["query",r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run","/v",NAMESPACE])?;
        if !result.status.success(){
            // Distinguish a missing entry from a blocked registry hive.
            let parent=self.reg(&["query",r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run"])?;
            return if parent.status.success(){Ok(false)}else{Err(io::Error::other("cannot query startup items"))};
        }
        let output=String::from_utf8_lossy(&result.stdout);
        let expected=self.run_value();
        for line in output.lines(){
            if let Some((key,value))=line.trim().split_once("REG_SZ"){
                if key.trim().eq_ignore_ascii_case(NAMESPACE){
                    return if value.trim().eq_ignore_ascii_case(&expected){Ok(true)}
                        else{Err(io::Error::other("existing login item differs"))};
                }
            }
        }
        Err(io::Error::other("invalid startup item"))
    }
    #[cfg(target_os="windows")]
    pub fn login_set(&self,on:bool)->io::Result<()>{
        if self.login_enabled()?==on{return Ok(());}
        const KEY:&str=r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        let result=if on{self.reg(&["add",KEY,"/v",NAMESPACE,"/t","REG_SZ","/d",&self.run_value(),"/f"])?}
            else{self.reg(&["delete",KEY,"/v",NAMESPACE,"/f"])?};
        if !result.status.success()||self.login_enabled()?!=on{return Err(io::Error::other("could not set login item"));}
        Ok(())
    }
}
#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn limits_two_crashes_and_never_restarts_normal_exit_or_opt_out(){
        let t=Instant::now();
        let mut budget=Budget(VecDeque::new());
        assert!(!budget.permit(t,false,true));
        assert!(!budget.permit(t,true,false));
        assert!(budget.permit(t,true,true));assert!(budget.permit(t+Duration::from_secs(1),true,true));
        assert!(!budget.permit(t+Duration::from_secs(2),true,true));
        assert!(budget.permit(t+TEN,true,true));
    }
    #[cfg(unix)]
    #[test]
    fn classifies_real_child_exit_without_running_the_desktop_or_writing_system_login_items(){
        let stopped=Command::new("/bin/sh").args(["-c","exit 0"]).status().unwrap();
        let killed=Command::new("/bin/sh").args(["-c","kill -TERM $$"]).status().unwrap();
        use std::os::unix::process::ExitStatusExt;
        let crash_status=ExitStatus::from_raw(libc::SIGSEGV);
        assert!(!crash(stopped)&&!crash(killed)&&crash(crash_status));
        let dir=tempfile::tempdir().unwrap();
        let plan=Plan{exe:PathBuf::new(),dir:dir.path().join("t"),bundle:None};
        assert!(!plan.enabled()); plan.set(true).unwrap();assert!(plan.enabled());
        let _lock=plan.lock_ui().unwrap().unwrap();assert!(plan.lock_ui().unwrap().is_none());
        plan.set(false).unwrap();assert!(!plan.enabled());
    }
    #[cfg(target_os="macos")]
    #[test]
    fn login_item_uses_only_bundle_and_escapes_filenames(){
        let file=plist(Path::new("/Applications/桌宠 & 家.app"));
        assert!(file.contains("/usr/bin/open"));assert!(file.contains("桌宠 &amp; 家"));
        assert!(app_bundle(Path::new("/tmp/pets/target/pet")).is_none());
        assert!(app_bundle(Path::new("/Applications/测试.app/Contents/MacOS/pet")).is_some());
    }
}
