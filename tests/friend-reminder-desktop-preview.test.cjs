const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const ts = require('typescript')
const vm = require('node:vm')

test('reminder trial plays only on the matching visible desktop role and never sends a message', async () => {
  const source = readFileSync(join(__dirname, '../src/main.ts'), 'utf8')
  const ast = ts.createSourceFile('main.ts', source, ts.ScriptTarget.Latest, true)
  let registered
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(ast) === 'ipcMain.handle' &&
      node.arguments[0]?.getText(ast) === "'pet:actions-try-out'") registered = node
    ts.forEachChild(node, visit)
  }
  visit(ast)
  assert.ok(registered)
  const calls = []
  const target = { id:'chibi-glasses', motions:{water:{}} }
  const asset = { id:'01234567-1234-1234-1234-0123456789ab' }
  let visible = true, authorized = true, play
  const state = vm.createContext({
    ipcMain: { handle(_channel, handler){play=handler} },
    DEFAULT_ROLE: { id:target.id },
    STANDARD_REMINDER_IDS: new Set(['motion-water','motion-lunch']),
    assemblyContext(_event, id) {
      assert.equal(id,target.id)
      if (!authorized) throw Error('账号已切换')
      return {target,token:'fixture-token'}
    },
    role:target, rolePainted:true, active:false, incoming:{busy:()=>false}, drag:false, typing:false, queuedLocalAction:false,
    pet:{isDestroyed:()=>false,isVisible:()=>visible,webContents:{send:(...args)=>calls.push(args)}},
    playMotion:(...args)=>calls.push(['pet:motion',...args]),
    localActionId:id=>id===asset.id,
    loadRoleAction:async()=>asset,
  })
  vm.runInContext(ts.transpileModule(registered.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,state)
  await play({},target.id,'motion-water')
  await play({},target.id,asset.id)
  await assert.rejects(play({},target.id,'motion-lunch'),/没有该动作/)
  await assert.rejects(play({},target.id,'official-reminder-unknown'),/没有可试播/)
  visible=false
  await assert.rejects(play({},target.id,'motion-water'),/启用并显示/)
  visible=true
  state.role={id:'jingjing'}
  await assert.rejects(play({},target.id,'motion-water'),/启用并显示/)
  state.role=target
  state.typing=true
  await assert.rejects(play({},target.id,'motion-water'),/桌宠正忙/)
  state.typing=false
  state.loadRoleAction=async()=>{ authorized=false;return asset }
  await assert.rejects(play({},target.id,asset.id),/账号已切换/)
  assert.deepEqual(calls,[['pet:motion','water',true],['pet:local-action',asset]])
})
