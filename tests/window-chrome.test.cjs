const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const read = p => fs.readFileSync(require.resolve('../'+p),'utf8')
const tick = () => new Promise(setImmediate)
function fixture(view='center',desk=false){
  const calls=[],timers=new Map(),attributes={},events={}
  let isModal=false,zoom=false,id=0,failAction,observer
  class Control {
    constructor(){this.attrs={};this.handlers={};this.dataset={};this.children=[]}
    append(node){this.children.push(node)}
    setAttribute(key,value){this.attrs[key]=value}
    addEventListener(key,fn){this.handlers[key]=fn}
    click(){this.handlers.click()}
    before(node){this.previous=node}
  }
  const close=new Control(),header={querySelector:()=>close,closest:()=>desk?{}:null}
  const body={dataset:{deskView:view},toggleAttribute:(k,v)=>attributes[k]=v}
  const document={body,createElement:()=>new Control(),querySelector:selector=>selector==='[data-window-controls]'?header:isModal?{}:null}
  const ctx=vm.createContext({
    window:{__TAURI__:{core:{invoke:async(endpoint,payload)=>{
      calls.push([endpoint,payload.action,payload.view])
      if(payload.action===failAction)throw Error('native failure')
      if(payload.action==='toggle-maximize')zoom=!zoom
      return zoom
    }}},addEventListener:(k,fn)=>{events[k]=fn},MutationObserver:class{
      constructor(fn){observer=fn} observe(){}
    }},
    document, setTimeout(fn){timers.set(++id,fn);return id},clearTimeout(key){timers.delete(key)},
  })
  vm.runInContext(read('ui/window-chrome.js'),ctx)
  const [min,max,status]=close.previous.children
  return {min,max,status,calls,attributes,events,body,modal:v=>isModal=v,fail:v=>failAction=v,observe:()=>observer?.(),
    async sync(){const run=[...timers.values()];timers.clear();run.forEach(fn=>fn());await tick()}}
}
test('real native bridge actions keep minimize and maximize/restore separate and leave the existing close alone',async()=>{
  const f=fixture()
  await f.sync()
  assert.equal(f.max.attrs['aria-label'],'放大窗口')
  assert.deepEqual(f.calls,[['desktop_window_chrome','state','center']])
  f.max.click();f.max.click();await tick()
  assert.equal(f.max.attrs['aria-label'],'还原窗口')
  assert.equal(f.attributes['data-window-maximized'],true)
  assert.equal(f.calls.filter(c=>c[1]==='toggle-maximize').length,1)
  f.max.click();await tick()
  assert.equal(f.max.title,'放大窗口')
  assert.equal(f.attributes['data-window-maximized'],false)
  f.min.click();await tick()
  assert.equal(f.calls.at(-1)[1],'minimize')
  f.fail('toggle-maximize')
  f.max.click();await tick()
  assert.match(f.status.textContent,/未能调整/)
  assert.equal(f.max.disabled,false)
})
test('compact views and active confirmation do not issue window operations',async()=>{
  const f=fixture('quick',true)
  f.max.click();f.min.click()
  await f.sync()
  assert.equal(f.calls.length,0)
  f.body.dataset.deskView='attention';f.max.click()
  assert.equal(f.calls.length,0)
  f.body.dataset.deskView='center';f.observe()
  await f.sync()
  f.modal(true);f.max.click();assert.equal(f.calls.at(-1)[1],'state')
  f.modal(false);f.max.click();await tick()
  assert.equal(f.calls.at(-1)[1],'toggle-maximize')
})
test('all independent frameless windows opt in once and native/system surfaces do not',()=>{
  const current=['account','profile','role-picker','local-actions','chat','personal-reminders','settings-hub','mcp-settings','update-prompt','desk-panel']
  for(const page of current){
    const html=read('ui/'+page+'.html')
    assert.equal((html.match(/data-window-controls/g)||[]).length,1,page)
    assert.match(html,/data-window-titlebar data-window-controls/,page)
    assert.match(html,/href="feedback.css"/,page)
  }
  for(const page of ['games','bubble','pet','pet-visitor','feedback-window']){
    assert.doesNotMatch(read('ui/'+page+'.html'),/data-window-controls/,page)
  }
  assert.match(read('tauri-prototype/src/desktop_appearance.rs'),/window\.unmaximize\(\)[\s\S]+window\.maximize\(\)/)
  assert.match(read('tauri-prototype/src/placement.rs'),/is_minimized\(\)[\s\S]+unminimize\(\)/)
  assert.match(read('tauri-prototype/src/notifications.rs'),/window\.is_maximized\(\)\?[\s\S]+window\.unmaximize\(\)/)
})
test('games Escape cancels a top decision, backs out of a round, or closes only the game lobby',()=>{
  const code=read('ui/games.js')
  const snippet=code.slice(code.lastIndexOf("  document.addEventListener('keydown'"),code.indexOf('  room.subscribe(route'))
  const calls=[];let escape,choice=null
  const ctx=vm.createContext({document:{addEventListener:(_,f)=>escape=f},petFeedback:{confirming:()=>false},
    current:null,$:()=>({querySelector:()=>choice}),room:{control:async action=>calls.push(action)},play:x=>calls.push(x),fail:()=>{}})
  vm.runInContext(snippet,ctx)
  const key=extra=>escape({key:'Escape',preventDefault(){},...extra})
  key({isComposing:true});key({keyCode:229});key({repeat:true});assert.deepEqual(calls,[])
  ctx.petFeedback.confirming=()=>true;key();assert.deepEqual(calls,[])
  ctx.petFeedback.confirming=()=>false;ctx.current={}
  choice={click:()=>calls.push('continue')}
  key();choice=null;key();ctx.current=null;key()
  assert.deepEqual(calls,['continue',null,'close'])
  assert.match(read('ui/chat.js'),/if \(menuState\) \{ event\.preventDefault\(\); closeMessageMenu\(true\); return \}/)
  assert.match(read('ui/pet-social.js'),/dialog\.querySelector\('\.pet-gomoku-keep-playing'\)[\s\S]+keepPlaying\.click\(\);return/)
})

test('platform is declared before paint; native windows never construct a second row of window buttons',()=>{
  let ready
  const attrs={}, window={__PET_NATIVE_TITLEBAR__:true}, document={
    documentElement:{setAttribute:(k,v)=>{attrs[k]=v}},
    addEventListener:(event,fn)=>{assert.equal(event,'DOMContentLoaded');ready=fn},
    querySelector(){throw Error('business controls cannot be inspected before document load')}
  }
  vm.runInNewContext(read('ui/window-platform.js'),{window,document})
  assert.equal(attrs['data-native-window-titlebar'],'macos')
  assert.equal(typeof ready,'function')
  vm.runInNewContext(read('ui/window-chrome.js'),{window,document})
  delete attrs['data-native-window-titlebar'];ready=undefined
  vm.runInNewContext(read('ui/window-platform.js'),{window:{navigator:{userAgent:'looks like macOS'}},document})
  assert.ok(!Object.hasOwn(attrs,'data-native-window-titlebar'))
  assert.equal(ready,undefined)
  vm.runInNewContext(read('ui/window-platform.js'),{window:{__PET_NATIVE_TITLEBAR__:'windows'},document})
  assert.equal(attrs['data-native-window-titlebar'],'windows')
  vm.runInNewContext(read('ui/window-chrome.js'),{window:{__PET_NATIVE_TITLEBAR__:'windows'},document})
  const assets=read('tauri-prototype/prepare-frontend.mjs')
  assert.match(assets,/replace\('<head>', '<head>\\n  <script src="window-platform.js"><\/script>'\)/)
  assert.match(read('ui/chat.html'),/id="chat-layout"[^>]*aria-label="切换宽屏布局"/)
})

test('both native library pages relocate the original logo to the existing tool row; other pages never remove it',()=>{
  const pages=['account','profile','role-picker','local-actions','chat','personal-reminders','settings-hub','mcp-settings','update-prompt','desk-panel']
  for(const page of pages){
    const html=read('ui/'+page+'.html')
    const header=html.match(/<header\b[^>]+data-window-controls[^>]*>[\s\S]*?<\/header>/)?.[0]||''
    assert.equal((header.match(/<img\b[^>]+class="pet-titlebar-icon"[^>]*>/g)||[]).length,1,page)
    const hasSlot=['role-picker','local-actions'].includes(page)
    assert.equal(html.includes('data-native-brand-slot'),hasSlot,page)
    for(const platform of [true,'windows']){
      let ready;const placements=[], flags=[], logo={image:'original'}
      const header={querySelector:q=>q===':scope > .pet-titlebar-icon'?logo:null,setAttribute:(k,v)=>flags.push([k,v])}
      const toolbar=hasSlot?{prepend:v=>placements.push(v)}:null
      const document={documentElement:{setAttribute(){}},addEventListener:(_,fn)=>ready=fn,
        querySelector:q=>q==='[data-window-controls]'?header:q==='[data-native-brand-slot]'?toolbar:null}
      vm.runInNewContext(read('ui/window-platform.js'),{window:{__PET_NATIVE_TITLEBAR__:platform},document})
      ready()
      assert.deepEqual(placements,hasSlot?[logo]:[],page)
      assert.deepEqual(flags,hasSlot?[['data-brand-moved','']]:[],page)
    }
  }
  const css=read('ui/feedback.css')
  assert.doesNotMatch(css,/\.pet-titlebar-icon[^{}]*\{[^{}]*display:\s*none/)
  assert.match(css,/\[data-native-brand-slot\] > \.pet-titlebar-icon \{\s*display: block;/)
  assert.match(css,/\[data-brand-moved\]:not\(:has\(> button:not\(\[hidden\], \[data-pet-close\]\)\)\) \{\s*height: 0;/)
})

test('business controls below the caption start at the usual inset, with no duplicate drag interception',()=>{
  const css=read('ui/feedback.css')
  assert.match(css,/min-height: 38px; height: 38px; flex: 0 0 38px; padding: 1\.5px var\(--pet-space-3,12px\);\s*-webkit-app-region: no-drag;/)
  assert.match(css,/\[data-native-window-titlebar\] .chat-shell \[data-window-controls\] > #chat-layout \{ flex: none; margin-inline-start: auto;/)
  assert.match(css,/padding-inline-start: max\(78px,[^\n]+/)
  assert.equal((css.match(/max\(78px/g)||[]).length,1)
  assert.match(css,/body:not\(\[data-desk-view="center"\],\[data-desk-view="prefs"\]\)\s*\.desk-shell > \[data-window-controls\] \{ padding-inline-start: max\(78px,/)
  assert.match(read('ui/desktop-appearance.js'),/if\(hasNativeCaption&&heading.hasAttribute\('data-window-controls'\)\)return\s*heading.dataset.popupDrag=/)
  for(const page of ['settings-hub','personal-reminders','chat','desk-panel']){
    assert.match(read('ui/'+page+'.html'),/data-pet-back\b/,page)
  }
})

test('AppKit starts with separate content and a real opaque caption; only compact desk keeps an overlay',()=>{
  const native=read('tauri-prototype/src/placement.rs')
  assert.match(native,/window\.decorations\(true\)\.min_inner_size\(width,height\)/)
  assert.match(native,/if label=="desk-panel"\{[\s\S]+?\.title_bar_style\(tauri::TitleBarStyle::Overlay\)\.hidden_title\(true\)\.build\(\)/)
  assert.match(native,/else\{[\s\S]+?\.transparent\(false\)\.hidden_title\(false\)\.title_bar_style\(tauri::TitleBarStyle::Transparent\)\.build\(\)\?;\s*with_mac_window\(&window,\|native\|native\.setTitlebarAppearsTransparent\(false\)\)/)
  assert.match(native,/initialization_script\("Object\.defineProperty\(window,'__PET_NATIVE_TITLEBAR__'/)
  assert.match(native,/#\[cfg\(not\(any\(target_os="macos",target_os="windows"\)\)\)\]\s*\{let _=label;window\.build\(\)\}/)
  assert.match(native,/style\.set\(NSWindowStyleMask::FullSizeContentView,!business\);\s*native\.setStyleMask\(style\);/)
  assert.match(native,/standardWindowButton\(NSWindowButton::CloseButton\)\{close\.setHidden\(false\)/)
  assert.match(native,/NSWindowButton::MiniaturizeButton,NSWindowButton::ZoomButton\][\s\S]+button\.setHidden\(!business\)/)
  for(const source of ['account_windows','chat','roles','action_assets','timers','mcp_local','settings_hub','updates','notifications']){
    assert.match(read('tauri-prototype/src/'+source+'.rs'),/crate::placement::build_business_window\(/,source)
  }
  assert.doesNotMatch(read('tauri-prototype/src/game_room.rs'),/build_business_window/)
  // The existing native update CloseRequested handler still hides on progress instead of cancelling.
  assert.match(read('tauri-prototype/src/updates.rs'),/CloseRequested\{api,\.\.\}=>\{[\s\S]+api\.prevent_close\(\);[\s\S]+window\.hide\(\);[\s\S]+!matches!\(menu_state/)
})

test('Windows retains the system caption and desk fitting measures the native frame',()=>{
  const placement=read('tauri-prototype/src/placement.rs')
  const native=placement.slice(placement.indexOf('#[cfg(target_os="windows")]'),placement.indexOf('#[cfg(target_os="macos")]\nfn with_mac_window'))
  assert.match(native,/window\.decorations\(business\)\.resizable\(business\)\.minimizable\(business\)\.maximizable\(business\)/)
  assert.match(native,/let business=matches!\(page,"center"\|"prefs"\)/)
  assert.match(native,/set_decorations\(business\)[\s\S]+set_resizable\(business\)[\s\S]+set_maximizable\(business\)/)
  assert.match(native,/window\.set_title\(desk_caption\(page\)\)/)
  const css=read('ui/feedback.css')
  assert.match(css,/html\[data-native-window-titlebar\] \[data-window-controls\] > \[data-pet-close\] \{ display: none !important;/)
  assert.match(css,/\[data-native-desk-frame="compact"\]:is\(\[data-desk-view="quick"\],\[data-desk-view="attention"\]\)/)
  const desk=read('tauri-prototype/src/notifications.rs')
  assert.match(desk,/outer\.height\.saturating_sub\(measured\.height\)/)
  assert.match(desk,/work\.size\.height\.saturating_sub\(ph\.saturating_add\(frame\.1\)\)/)
  assert.match(desk,/"nativeFrame":cfg!\(any\(target_os="macos",target_os="windows"\)\)\&\&matches!\(page,"center"\|"prefs"\)/)
  assert.match(read('ui/desk-panel.js'),/document\.body\.dataset\.nativeDeskFrame=res\.nativeFrame\?'native':'compact'/)
})
