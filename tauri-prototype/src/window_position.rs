use serde_json::{json,Value};
use std::{fs,io::Write,path::{Path,PathBuf},sync::atomic::{AtomicBool,Ordering},time::Duration};
use tauri::{AppHandle,Manager,PhysicalPosition,WebviewWindow,WindowEvent};

pub struct WindowPosition {
    position:Option<PathBuf>,
    armed:AtomicBool,
    moves:tokio::sync::watch::Sender<Option<PhysicalPosition<i32>>>,
}
impl WindowPosition {
    pub fn new(position:Option<PathBuf>)->Self {
        Self{position,armed:AtomicBool::new(false),moves:tokio::sync::watch::channel(None).0}
    }
}
fn coordinates(raw:&Value)->Option<(i32,i32)>{
    let convert=|n:&Value|n.as_i64().filter(|n|(-32000..=32000).contains(n)).map(|v|v as i32);
    Some((convert(&raw["x"])?,convert(&raw["y"])?))
}
fn persist(path:&Path,data:&Value)->Option<()>{
    let parent=path.parent()?;
    fs::create_dir_all(parent).ok()?;
    let mut temp=tempfile::Builder::new().prefix(".pet-position-").tempfile_in(parent).ok()?;
    temp.write_all(data.to_string().as_bytes()).ok()?;temp.as_file().sync_all().ok()?;
    temp.persist(path).ok()?;Some(())
}
fn read_position(path:&Path)->Option<(i32,i32)>{
    let bytes=crate::mcp_local::safe_read(path,1024,false).ok()?;
    coordinates(&serde_json::from_slice(&bytes).ok()?)
}
fn placement(window:&WebviewWindow,position:(i32,i32))->Option<(i32,i32)>{
    let monitor=window.monitor_from_point(position.0 as f64,position.1 as f64).ok().flatten()
        .or_else(||window.primary_monitor().ok().flatten())?;
    let work=monitor.work_area();let current=window.outer_size().ok()?;
    let xmax=work.position.x+work.size.width.saturating_sub(current.width) as i32;
    let ymax=work.position.y+work.size.height.saturating_sub(current.height) as i32;
    Some((position.0.clamp(work.position.x,xmax),
        position.1.clamp(work.position.y,ymax)))
}
pub fn restore(window:&WebviewWindow){
    let app=window.app_handle();
    let state=app.state::<WindowPosition>();
    if let Some(file)=&state.position{
        if let Some(position)=read_position(file).and_then(|position|placement(window,position)){
            let _=window.set_position(PhysicalPosition::new(position.0,position.1));
        }
    }
    let Some(path) = state.position.clone() else { return };
    let mut moves = state.moves.subscribe();
    tauri::async_runtime::spawn(async move {
        while moves.changed().await.is_ok() {
            // Keep only the last position once dragging settles, not a disk sync per frame.
            loop {
                match tokio::time::timeout(Duration::from_millis(180), moves.changed()).await {
                    Ok(Ok(())) => continue,
                    Ok(Err(_)) => return,
                    Err(_) => break,
                }
            }
            let final_position = *moves.borrow_and_update();
            if let Some(pos) = final_position {
                let path = path.clone();
                let _ = tauri::async_runtime::spawn_blocking(move || persist(&path, &json!({"x":pos.x,"y":pos.y}))).await;
            }
        }
    });
    let app=app.clone();
    window.on_window_event(move|event|{
        if let WindowEvent::Moved(pos)=event{
            let state=app.state::<WindowPosition>();
            if state.armed.load(Ordering::Relaxed){
                state.moves.send_replace(Some(*pos));
            }
        }
    });
}
pub fn user_drag(app:&AppHandle){app.state::<WindowPosition>().armed.store(true,Ordering::Relaxed);}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn current_position_round_trips_and_rejects_invalid_coordinates(){
        let root=tempfile::tempdir().unwrap();
        let path=root.path().join("pet-position.json");
        assert_eq!(read_position(&path),None);
        assert!(persist(&path,&json!({"x":-1560,"y":30})).is_some());
        assert_eq!(read_position(&path),Some((-1560,30)));
        assert!(persist(&path,&json!({"x":32001,"y":30})).is_some());
        assert_eq!(read_position(&path),None);
    }
}
