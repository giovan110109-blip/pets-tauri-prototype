const assert=require('node:assert/strict')
const test=require('node:test')
const {codexCandidates,registerCodexMcpWithRunner}=require('../build/codex-mcp-registration')
const mac={platform:'darwin',executable:'/Applications/醒酒器桌宠.app/Contents/MacOS/醒酒器桌宠',adapter:'/Applications/醒酒器桌宠.app/Contents/Resources/app.asar.unpacked/build/pets-mcp.js'}
const win={platform:'win32',executable:"C:\\Users\\O'Neil\\桌宠\\GlassesPet.exe",adapter:"C:\\Program Files\\桌宠\\resources\\app.asar.unpacked\\build\\pets-mcp.js"}
const item=(t,override={})=>({name:'giovan-pets',enabled:true,
  transport:{type:'stdio',command:t.executable,args:[t.adapter],env:{ELECTRON_RUN_AS_NODE:'1'}},...override})
const makeRunner=(target,initial=[],opts={})=>{
  let rows=[...initial]; const calls=[]
  return {calls,run:async argv=>{
    calls.push(argv)
    if(argv[1]==='list') return opts.nonJson?'not JSON':JSON.stringify(rows)
    if(argv[1]!=='add') assert.fail('Unexpected mutation')
    if(!opts.skipWrite) rows.push(item(target))
    if(opts.addError) throw Error('ambiguous exit')
    return ''
  }}
}
for(const target of [mac,win]){
  test(target.platform+': add once and verify an exact argv vector including unquoted spaced paths',async()=>{
    const r=makeRunner(target)
    assert.equal(await registerCodexMcpWithRunner(target,r.run),'registered')
    assert.deepEqual(r.calls,[['mcp','list','--json'],
      ['mcp','add','giovan-pets','--env','ELECTRON_RUN_AS_NODE=1','--',target.executable,target.adapter],
      ['mcp','list','--json']])
    assert.equal(await registerCodexMcpWithRunner(target,r.run),'already-configured')
    assert.equal(r.calls.filter(x=>x[1]==='add').length,1)
  })
}
test('existing different, disabled or non-stdio entries are not overwritten',async()=>{
  for(const config of [
    {...item(mac),enabled:false},
    {...item(mac),transport:{type:'streamable_http',url:'https://example.invalid'}},
    item({...mac,adapter:'/some-other-path'}),
    {...item(mac),transport:{...item(mac).transport,env:{}}},
  ]) {
    const r=makeRunner(mac,[config])
    assert.equal(await registerCodexMcpWithRunner(mac,r.run),'conflict')
    assert.equal(r.calls.length,1)
  }
})
test('ambiguous CLI write is read back without retry; unknown list output never writes',async()=>{
  const after=makeRunner(mac,[],{addError:true})
  assert.equal(await registerCodexMcpWithRunner(mac,after.run),'registered')
  const none=makeRunner(mac,[],{addError:true,skipWrite:true})
  assert.equal(await registerCodexMcpWithRunner(mac,none.run),'failed')
  assert.equal(none.calls.filter(x=>x[1]==='add').length,1)
  const invalid=makeRunner(mac,[],{nonJson:true})
  assert.equal(await registerCodexMcpWithRunner(mac,invalid.run),'failed')
  assert.equal(invalid.calls.length,1)
})
test('cancellation after reading configuration never writes',async()=>{
  const controller=new AbortController()
  let executions=0
  const run=async()=>{executions++;controller.abort();return '[]'}
  assert.equal(await registerCodexMcpWithRunner(mac,run,controller.signal),'cancelled')
  assert.equal(executions,1)
})
test('GUI discovery can find NVM or native Windows/npm CLI without executing a shell',()=>{
  const paths=codexCandidates({platform:'darwin',arch:'arm64',home:'/Users/dot',env:{PATH:'/tmp/random:/usr/bin'}},['v22.22.0'])
  assert.ok(paths.some(x=>x.endsWith('/.nvm/versions/node/v22.22.0/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex')))
  assert.ok(!paths.includes('/tmp/random/codex'))
  const root='C:\\Users\\dot\\AppData'
  const w=codexCandidates({platform:'win32',arch:'x64',home:'C:\\Users\\dot',env:{APPDATA:root+'\\Roaming',LOCALAPPDATA:root+'\\Local',Path:'\\\\nas\\tools;C:\\Users\\dot\\bin'}})
  assert.ok(w.some(x=>x.endsWith('\\vendor\\x86_64-pc-windows-msvc\\bin\\codex.exe')))
  assert.ok(w.includes(root+'\\Local\\Microsoft\\WindowsApps\\codex.exe'))
  assert.ok(w.includes('C:\\Users\\dot\\bin\\codex.exe'))
  assert.ok(w.every(x=>x.toLowerCase().endsWith('.exe')&&!x.startsWith('\\\\')))
})
