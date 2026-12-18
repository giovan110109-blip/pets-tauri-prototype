const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { pathToFileURL } = require('node:url')
const { spawnSync } = require('node:child_process')
const chrome = process.env.PET_TEST_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const sizes = {
  games:[320,360], account:[320,280], profile:[320,360], 'role-picker':[320,360],
  'local-actions':[350,390], chat:[350,406], 'personal-reminders':[320,360],
  'settings-hub':[320,360], 'mcp-settings':[320,260], 'update-prompt':[320,260],
  quick:[330,220], attention:[330,260], center:[330,360], prefs:[330,360]
}

const defaults = {
  quick:[360,274], attention:[360,380], games:[462,636], account:[382,326], profile:[398,500], 'role-picker':[414,500],
  'local-actions':[430,554], chat:[350,450], 'personal-reminders':[398,500],
  'settings-hub':[400,538], 'mcp-settings':[398,350], 'update-prompt':[382,326]
}

test('native content matches the game lobby at narrow and expanded sizes', {skip:!fs.existsSync(chrome)}, () => {
  const dir = fs.mkdtempSync(join(tmpdir(),'pets-native-layout-'))
  try {
    const base = pathToFileURL(join(__dirname,'../ui/')).href
    const frames = []
    for (const [view,[w,h]] of Object.entries(sizes)) {
      const desk = ['quick','attention','center','prefs'].includes(view)
      const source = fs.readFileSync(join(__dirname,'../ui', (desk?'desk-panel':view)+'.html'),'utf8')
        .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/g,'')
        .replace(/<script[^>]*>[\s\S]*?<\/script>/g,'')
        .replace(/<link[^>]+build\/chat-controls.css[^>]*>/g,'')
        .replace('<head>', '<head><base href="'+base+'">')
      for (const platform of ['macos','windows']) {
        const html = source.replace('<html ',view==='games'?'<html ':'<html data-native-window-titlebar="'+platform+'" ')
          .replace('</body>',desk ? `<script>(${mockDesk.toString()})('${view}')</script><script src="desk-panel.js"></script></body>` : '</body>')
        for (const [width,height] of [[w,h],defaults[view] || [410,500],[740,640]]) {
          frames.push(`<iframe name="${view}-${platform}-${width}" width="${width}" height="${height}" srcdoc="${html.replaceAll('&','&amp;').replaceAll('"','&quot;')}"></iframe>`)
        }
      }
    }
    const page = join(dir,'check.html')
    fs.writeFileSync(page,`<!doctype html><meta charset="utf-8"><output></output>${frames.join('')}<script>onload=${check.toString()}</script>`)
    const result = spawnSync(chrome,['--headless','--no-first-run','--disable-background-networking',
      '--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=2500','--dump-dom',pathToFileURL(page).href],
    {encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024})
    assert.equal(result.status,0,result.stderr)
    assert.equal(result.stdout.match(/<output>([^<]*)<\/output>/)?.[1],'PASS')
  } finally { fs.rmSync(dir,{recursive:true,force:true}) }
})

function mockDesk(page) {
  const friends = ['阿禾','R.','丑丑','测试很长的好友昵称','小林'].map((name,id)=>({name,id:String(id)}))
  const unreadConversations = page==='attention' ? [{conversation:'direct',title:'好友',count:2}] : []
  const data = {items:[],policy:{},unreadChats:unreadConversations.length}
  window.deskPanel = {
    subscribe:async()=>{},
    command:async()=>({ok:true,owner:'fixture',open:{page,serial:1},friends,unreadConversations,data})
  }
}

function check() {
  const failures = []
  for (const frame of document.querySelectorAll('iframe')) {
    const doc = frame.contentDocument
    const verify = (flag,msg) => { if (!flag) failures.push(frame.name+' '+msg) }
    const header = doc.querySelector('header[data-window-titlebar]')
    const logo = header.querySelector('.pet-titlebar-icon')
    const title = header.querySelector('.pet-window-title')
    const closed = header.querySelector('[data-pet-close]')
    const bounds = header.getBoundingClientRect()
    const shell = header.parentElement
    verify(bounds.left===0 && bounds.top===0 && bounds.width===Number(frame.width) && bounds.height===48,'header '+[bounds.left,bounds.top,bounds.width,bounds.height])
    verify(getComputedStyle(header).backgroundColor==='rgb(255, 252, 248)','background')
    verify(logo.offsetWidth===26 && logo.getBoundingClientRect().left===12,'icon')
    verify(title.offsetWidth>0 && getComputedStyle(title).fontSize==='15px','title')
    verify(!closed || !closed.offsetWidth,'duplicate close')
    verify(shell.offsetHeight===Number(frame.height) && shell.scrollWidth<=shell.clientWidth,'shell')
    if (frame.name.startsWith('account-') && frame.height==='326') {
      const content = doc.querySelector('.account-content')
      verify(content.scrollHeight<=content.clientHeight,'login overflow '+[content.scrollHeight,content.clientHeight])
    }
    if (frame.name.startsWith('quick-')) {
      verify(doc.querySelectorAll('.peers .peer').length===5,'recent contacts')
      verify(doc.querySelectorAll('.desk-footer button').length===5,'shortcuts')
      verify(doc.querySelector('#desk-shortcuts').getBoundingClientRect().bottom<=Number(frame.height)+1,'shortcuts clipped')
    }
    if (frame.name.startsWith('attention-')) verify(doc.querySelector('#desk-main').textContent.includes('2 条未读'),'unread list')
    if (doc.body.dataset.deskView) {
      verify(getComputedStyle(shell).borderRadius==='0px' && !shell.clientLeft,'extra frame')
      verify(doc.querySelector('#desk-history').getBoundingClientRect().right <= bounds.right,'history overflow')
    }
    const scroller = shell.querySelector('.pet-window-body, #desk-main, .action-workspace, main')
    if (scroller && scroller.getBoundingClientRect().height) {
      scroller.scrollTop = 100
      verify(header.getBoundingClientRect().top===0,'scroll')
    }
    verify(header.scrollWidth<=header.clientWidth,'overflow')
    for (const tab of doc.querySelectorAll('[data-pet-tabs] > button[aria-pressed=true]')) {
      if (tab.offsetWidth) verify(tab.offsetHeight===34 && getComputedStyle(tab).color==='rgb(168, 64, 41)','tab '+tab.offsetHeight)
    }
  }
  document.querySelector('output').textContent = failures.join(', ') || 'PASS'
}
