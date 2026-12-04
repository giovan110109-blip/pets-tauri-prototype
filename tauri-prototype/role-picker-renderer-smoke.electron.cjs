const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const { join } = require('node:path')
const dir = fs.mkdtempSync(join(os.tmpdir(), 'pets-tauri-role-picker-'))
app.setPath('userData', dir)
const fixture = join(dir,'preload.js')
fs.writeFileSync(fixture, `
  const visuals = ${JSON.stringify([
    { id:'chibi-glasses', displayName:'阿强' },
    ...['jingjing', 'xingjiuqi'].map(id => JSON.parse(fs.readFileSync(join(__dirname, '../assets/roles', id, 'pet.json')))),
  ])}
  let current = 'chibi-glasses'
  window.fixture = { calls:[], listeners:{} }
  window.__TAURI__ = {
    core: { invoke: async (name, args) => {
      window.fixture.calls.push([name,args])
      if (name === 'list_roles') return visuals.map(({id,displayName}) => ({id,displayName,imported:false,selected:id===current}))
      if (name === 'preview_role') return visuals.find(role => role.id === args.id)
      if (name === 'current_role') return {revision:10,visual:visuals.find(role => role.id === current)}
      if (name === 'stage_role_import') return { id:'draft', title:'公开角色',message:'向所有用户公开？',confirmLabel:'公开角色' }
      if (name === 'confirm_role_import') return args.approved ? { id:'public-role' } : null
      if (name === 'download_role_reference') return { canceled:true }
      if (name === 'select_role') { current = args.id; return }
    } },
    event: { listen: async (name, cb) => { window.fixture.listeners[name] = cb } }
  }
`)
const wait = '(test) => new Promise((resolve, reject) => { let n = 70; const timer = setInterval(() => { try { if (test()) { clearInterval(timer); resolve() } else if (--n < 0) { clearInterval(timer); reject(Error("renderer wait timeout")) } } catch (e) { clearInterval(timer); reject(e) } }, 25) })'
app.whenReady().then(async () => {
  const path = name => join(__dirname,'dist/ui',name)
  for (const file of ['role-picker.css','role-picker.js','theme.css','feedback.css']) {
    assert.deepEqual(fs.readFileSync(path(file)), fs.readFileSync(join(__dirname,'../ui',file)))
  }
  const base = fs.readFileSync(join(__dirname,'../ui/role-picker.html'),'utf8')
    .replace(/  <meta http-equiv="Content-Security-Policy"[^>]*>\r?\n/, '')
  assert.equal(fs.readFileSync(path('role-picker.html'),'utf8')
    .replace('  <script src="role-picker-bridge.js" defer></script>\n',''),base)
  const open = (width,height) => new BrowserWindow({width,height,useContentSize:true,show:false,
    webPreferences:{preload:fixture,contextIsolation:false,backgroundThrottling:false}})
  const picker = open(414,500)
  await picker.loadFile(path('role-picker.html'))
  const result = await picker.webContents.executeJavaScript(`
    (async () => {
      await (${wait})(() => document.querySelectorAll('.role-choice').length === 3)
      await (${wait})(() => !!document.querySelector('[data-role-id="jingjing"] canvas'))
      document.querySelector('[data-role-id="jingjing"]').click()
      const focused = document.querySelector('#focused-name').textContent
      const before = window.fixture.calls.filter(([name]) => name === 'select_role').length
      document.querySelector('#focused-use').click()
      await (${wait})(() => document.querySelector('#focused-caption').textContent.includes('当前使用'))
      return { focused, before, caption:document.querySelector('#focused-caption').textContent,
        selected:window.fixture.calls.find(([name]) => name === 'select_role')[1].id, width:document.documentElement.scrollWidth }
    })()
  `)
  assert.equal(result.focused,'婧婧')
  assert.equal(result.before,0)
  assert.equal(result.selected,'jingjing')
  assert.match(result.caption,/当前使用/)
  assert.equal(result.width,414)
  const permissions = await picker.webContents.executeJavaScript(`
    (async () => {
      const ready = ${wait}
      const button = document.querySelector('#import')
      const modal = () => document.querySelector('wa-dialog[data-temporary]')
      const calls = () => window.fixture.calls.filter(([name]) => name === 'confirm_role_import').map(([,args]) => args.approved)
      button.click()
      await ready(() => modal()?.open)
      const before = calls()
      modal().querySelector('[value="cancel"]').click()
      await ready(() => calls().length === 1 && !button.disabled)
      button.click()
      await ready(() => modal()?.open)
      modal().querySelector('[data-accept]').click()
      await ready(() => calls().length === 2 && !button.disabled)
      document.querySelector('#focused-reference').click()
      await ready(() => window.fixture.calls.some(([name]) => name === 'download_role_reference'))
      document.querySelector('#download-role-skill').click()
      await ready(() => window.fixture.calls.some(([name]) => name === 'download_role_skill'))
      return { before, approvals:calls() }
    })()
  `)
  assert.deepEqual(permissions,{before:[],approvals:[false,true]})
  const pet = open(136,216)
  await pet.loadFile(path('pet.html'))
  const visual = JSON.parse(fs.readFileSync(join(__dirname,'../assets/roles/jingjing/pet.json')))
  const applied = await pet.webContents.executeJavaScript(`
    (async () => {
      await (${wait})(() => document.title === '阿强')
      const data = canvas => canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data
      const painted = canvas => data(canvas).some((value,index) => index % 4 === 3 && value > 0)
      window.fixture.listeners['prototype-role']({payload:{revision:11,visual:${JSON.stringify(visual)}}})
      window.fixture.listeners['prototype-role']({payload:{revision:9,visual:{id:'chibi-glasses',displayName:'旧阿强'}}})
      const canvas = document.querySelector('#sprite')
      await (${wait})(() => document.title === '婧婧' && painted(canvas))
      return { title:document.title,width:canvas.width,height:canvas.height }
    })()
  `)
  assert.deepEqual(applied,{title:'婧婧',width:152,height:208})
  console.log('PASS: original role picker layout/assets, click vs. activate, canvas switches role and ignores old snapshot')
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
process.on('exit',()=>fs.rmSync(dir,{recursive:true,force:true}))
