use crate::AppState;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::{Arc, Mutex}};
use tauri::{webview::{WebviewBuilder, NewWindowResponse, PageLoadEvent}, AppHandle, Emitter, Manager, State, Url, WebviewUrl, LogicalPosition, LogicalSize, Rect};
use tauri_plugin_opener::OpenerExt;

#[derive(Clone, Serialize)]
#[serde(rename_all="camelCase")]
struct Tab { id:String, url:String, title:String, loading:bool, #[serde(skip)] root:PathBuf }
#[derive(Default)]
struct Inner { tabs:Vec<Tab>, active:Option<String>, visible:bool, bounds:Option<Bounds> }
#[derive(Default)]
pub struct Browser { inner:Mutex<Inner>, operations:tokio::sync::Mutex<()> }
#[derive(Clone, Copy, Deserialize)]
pub struct Bounds { x:f64, y:f64, width:f64, height:f64 }

pub fn trusted(label:&str)->bool { matches!(label,"workbench"|"pet"|"panel") }

// Browser content is never allowed to navigate into a product/IPC origin.
fn allowed(url:&Url, root:&std::path::Path)->bool {
    if !url.username().is_empty() || url.password().is_some() { return false; }
    match url.scheme() {
        "https"|"http" => url.host_str().is_some_and(|host| !["tauri.localhost","ipc.localhost","asset.localhost"].contains(&host.trim_end_matches('.'))),
        "file" => url.to_file_path().ok().and_then(|path|std::fs::canonicalize(path).ok())
            .zip(std::fs::canonicalize(root).ok()).is_some_and(|(path,root)|path.starts_with(root)),
        _ => false,
    }
}
impl Browser {
    fn snapshot(&self)->Value { let inner=self.inner.lock().unwrap();json!({"tabs":inner.tabs,"active":inner.active}) }
    fn changed(app:&AppHandle) { let _=app.emit_to("workbench","browser-changed",()); }
    fn update(app:&AppHandle,id:&str,update:impl FnOnce(&mut Tab)) {
        let state=app.state::<Arc<AppState>>();
        {let mut inner=state.browser.inner.lock().unwrap();if let Some(tab)=inner.tabs.iter_mut().find(|tab|tab.id==id){update(tab);}}
        Self::changed(app);
    }
    fn apply_layout(&self, app:&AppHandle)->Result<(),String> {
        let (tabs,active,visible,bounds)={let inner=self.inner.lock().unwrap();(inner.tabs.clone(),inner.active.clone(),inner.visible,inner.bounds)};
        for tab in tabs {
            if let Some(view)=app.get_webview(&tab.id) {
                if visible && active.as_deref()==Some(&tab.id) && bounds.is_some() {
                    let bounds=bounds.unwrap();
                    view.set_bounds(Rect{position:LogicalPosition::new(bounds.x,bounds.y).into(),size:LogicalSize::new(bounds.width,bounds.height).into()}).map_err(|e|e.to_string())?;
                    view.show().map_err(|e|e.to_string())?;
                } else {view.hide().map_err(|e|e.to_string())?;}
            }
        }
        Ok(())
    }
    async fn ensure_view(&self,app:&AppHandle,tab:Tab)->Result<(),String> {
        if app.get_webview(&tab.id).is_some() || tab.url.is_empty(){return Ok(());}
        let window=app.get_window("workbench").ok_or("Open the workbench to browse pages")?;
        let url=Url::parse(&tab.url).map_err(|_|"Invalid website address")?;
        let root=tab.root.clone();let id=tab.id.clone();let app_nav=app.clone();
        let id_title=tab.id.clone();let app_title=app.clone();
        let id_load=tab.id.clone();let app_load=app.clone();
        let id_popup=tab.id.clone();let root_popup=tab.root.clone();let app_popup=app.clone();
        let builder=WebviewBuilder::new(&tab.id,WebviewUrl::External(url))
            .incognito(true).disable_drag_drop_handler()
            .initialization_script(include_str!("browser-navigation.js"))
            .on_navigation(move|url|{
                if !allowed(url,&root){return false;}
                Self::update(&app_nav,&id,|tab|{tab.url=url.to_string();tab.loading=true;});true
            })
            .on_document_title_changed(move|_,title|Self::update(&app_title,&id_title,|tab|tab.title=title.chars().take(160).collect()))
            .on_page_load(move|_,payload|{
                let loading=matches!(payload.event(),PageLoadEvent::Started);
                Self::update(&app_load,&id_load,|tab|{tab.loading=loading;tab.url=payload.url().to_string();});
            })
            .on_new_window(move|url,_|{
                if allowed(&url,&root_popup) {
                    let app=app_popup.clone();let id=id_popup.clone();
                    // Keep ordinary target=_blank links inside this browsing surface.
                    tauri::async_runtime::spawn(async move{if let Some(view)=app.get_webview(&id){let _=view.navigate(url);}});
                }
                NewWindowResponse::Deny
            });
        let bounds=self.inner.lock().unwrap().bounds.unwrap_or(Bounds{x:0.,y:0.,width:1.,height:1.});
        let view=window.add_child(builder,LogicalPosition::new(bounds.x,bounds.y),LogicalSize::new(bounds.width,bounds.height)).map_err(|e|e.to_string())?;
        view.hide().map_err(|e|e.to_string())?;
        self.apply_layout(app)
    }
    pub async fn open(&self,app:&AppHandle,url:Url,root:PathBuf,replace:bool)->Result<Value,String> {
        let _operation=self.operations.lock().await;
        if !allowed(&url,&root){return Err("Only websites and local documents can be opened".into());}
        let (tab,root_changed)={
            let mut inner=self.inner.lock().unwrap();
            let existing=inner.active.clone().filter(|id|inner.tabs.iter().any(|tab|&tab.id==id && (replace || tab.url.is_empty())));
            let id=if let Some(id)=existing{id}else{
                if inner.tabs.len()>=8{return Err("Close a browser tab before opening another".into());}
                let id=format!("browser-{}",uuid::Uuid::new_v4());
                inner.tabs.push(Tab{id:id.clone(),url:String::new(),title:String::new(),loading:false,root:root.clone()});id
            };
            inner.active=Some(id.clone());
            let tab=inner.tabs.iter_mut().find(|tab|tab.id==id).unwrap();
            let root_changed=tab.root!=root;
            tab.root=root;tab.url=url.to_string();tab.loading=true;(tab.clone(),root_changed)
        };
        // Recreate when changing a document root: navigation policy captures that root.
        if let Some(view)=app.get_webview(&tab.id){
            if root_changed{view.close().map_err(|e|e.to_string())?;}else{
                view.navigate(url).map_err(|e|e.to_string())?;
                self.apply_layout(app)?;Self::changed(app);return Ok(json!({"kind":"browser"}));
            }
        }
        self.ensure_view(app,tab).await?;
        Self::changed(app);Ok(json!({"kind":"browser"}))
    }
    pub fn close_all(&self,app:&AppHandle) {
        let tabs={let mut inner=self.inner.lock().unwrap();let tabs=inner.tabs.clone();*inner=Inner::default();tabs};
        for tab in tabs {if let Some(view)=app.get_webview(&tab.id){let _=view.close();}}
    }
}

#[tauri::command]
pub async fn embedded_browser_layout(app:AppHandle,state:State<'_,Arc<AppState>>,bounds:Option<Bounds>,visible:bool)->Result<(),String> {
    if let Some(bounds)=bounds {
        if [bounds.x,bounds.y,bounds.width,bounds.height].iter().any(|v|!v.is_finite()) || bounds.x<0. || bounds.y<0. || bounds.width<1. || bounds.height<1. {return Err("Invalid browser bounds".into());}
        let window=app.get_window("workbench").ok_or("Workbench is closed")?;
        let size=window.inner_size().map_err(|e|e.to_string())?.to_logical::<f64>(window.scale_factor().map_err(|e|e.to_string())?);
        if bounds.x+bounds.width>size.width+2. || bounds.y+bounds.height>size.height+2. {return Err("Browser bounds exceed the workbench".into());}
        state.browser.inner.lock().unwrap().bounds=Some(bounds);
    }
    state.browser.inner.lock().unwrap().visible=visible;
    state.browser.apply_layout(&app)
}

#[tauri::command]
pub async fn embedded_browser_action(app:AppHandle,state:State<'_,Arc<AppState>>,action:String,id:Option<String>)->Result<Value,String> {
    if action=="state"{return Ok(state.browser.snapshot());}
    let _operation=state.browser.operations.lock().await;
    if action=="new" {
        let mut inner=state.browser.inner.lock().unwrap();
        if inner.tabs.len()>=8{return Err("Close a browser tab before opening another".into());}
        let id=format!("browser-{}",uuid::Uuid::new_v4());
        inner.tabs.push(Tab{id:id.clone(),url:String::new(),title:String::new(),loading:false,root:PathBuf::new()});inner.active=Some(id);
    } else {
        let id=id.or_else(||state.browser.inner.lock().unwrap().active.clone()).ok_or("No browser page is open")?;
        let tab=state.browser.inner.lock().unwrap().tabs.iter().find(|tab|tab.id==id).cloned().ok_or("Browser tab has closed")?;
        match action.as_str() {
            "select"=>state.browser.inner.lock().unwrap().active=Some(id.clone()),
            "close"=>{
                {let mut inner=state.browser.inner.lock().unwrap();inner.tabs.retain(|tab|tab.id!=id);if inner.active.as_deref()==Some(&id){inner.active=inner.tabs.last().map(|tab|tab.id.clone());}}
                if let Some(view)=app.get_webview(&id){view.close().map_err(|e|e.to_string())?;}
            },
            "external"=>{if !tab.url.is_empty(){
                if let Ok(url)=Url::parse(&tab.url){if url.scheme()=="file"{app.opener().open_path(url.to_file_path().map_err(|_|"Invalid document path")?.to_string_lossy(),None::<&str>).map_err(|_|"Cannot open this document with its default application")?;}else{app.opener().open_url(tab.url,None::<&str>).map_err(|_|"Cannot open the system browser")?;}}
            }},
            "back"|"forward"|"reload"=>{if let Some(view)=app.get_webview(&id){view.eval(match action.as_str(){"back"=>"history.back()","forward"=>"history.forward()",_=>"location.reload()"}).map_err(|e|e.to_string())?;}},
            _=>return Err("Unsupported browser action".into()),
        }
    }
    state.browser.apply_layout(&app)?;Browser::changed(&app);Ok(state.browser.snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browsing_never_enters_product_origins_or_escapes_local_root(){
        let root=std::env::temp_dir().join(format!("browser-policy-{}",uuid::Uuid::new_v4()));std::fs::create_dir_all(&root).unwrap();
        let file=root.join("page.html");std::fs::write(&file,"test").unwrap();
        assert!(allowed(&Url::from_file_path(&file).unwrap(),&root));
        assert!(!allowed(&Url::from_file_path(&file).unwrap(),&root.join("other")));
        for url in ["tauri://localhost","http://tauri.localhost","http://ipc.localhost","http://asset.localhost","javascript:alert(1)","data:text/html,test","https://user:pass@example.org"]{assert!(!allowed(&Url::parse(url).unwrap(),&root),"{url}");}
        for url in ["https://example.org","http://localhost:3000","http://192.168.1.58:9080"]{assert!(allowed(&Url::parse(url).unwrap(),&root));}
        assert!(!trusted("browser-123"));assert!(trusted("workbench"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
