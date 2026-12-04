const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { chmodSync, linkSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { createConnection } = require('node:net')
const { createInterface } = require('node:readline')
const test = require('node:test')
const build = join(__dirname,'..','build')
const mod = join(build,'pets-mcp.js')
const { startDesktopMcp, readMcpAction, mcpInbox, mcpEndpointPath, windowsMcpRoot, codexMcpCommand } = require(mod)
const { inspectActionSheet } = require(join(build,'local-actions.js'))
const { RoleLibrary } = require(join(build,'role-library.js'))
const { roleReferenceFrame } = require(join(build,'role-reference.js'))
const { readFileSync } = require('node:fs')
const alpha = Buffer.from(readFileSync(join(__dirname,'local-actions.test.cjs'),'utf8').match(/const alpha = Buffer.from\('([^']+)'/)[1], 'base64')

test('Windows uses a local named pipe and PowerShell literals with spaces and apostrophes', () => {
  assert.equal(windowsMcpRoot('C:\\Users\\阿 强'), 'C:\\Users\\阿 强\\AppData\\Local\\GiovanPets-MCP')
  assert.throws(() => windowsMcpRoot('\\\\nas\\users\\pet'), /本机用户目录/)
  const name='desktop-'+'a'.repeat(20)+'.sock'
  assert.equal(mcpEndpointPath('ignored',name,'win32'),'\\\\.\\pipe\\giovan-pets-desktop-'+'a'.repeat(20))
  assert.throws(()=>mcpEndpointPath('ignored','..\\endpoint','win32'),/无效/)
  assert.equal(codexMcpCommand("C:\\Users\\O'Neil\\桌宠\\GlassesPet.exe",'C:\\Program Files\\桌宠\\pets-mcp.js','win32'),
    "codex mcp add giovan-pets --env ELECTRON_RUN_AS_NODE=1 -- 'C:\\Users\\O''Neil\\桌宠\\GlassesPet.exe' 'C:\\Program Files\\桌宠\\pets-mcp.js'")
  assert.equal(codexMcpCommand("/x/a'b","/x/c d","darwin"),
    "codex mcp add giovan-pets --env ELECTRON_RUN_AS_NODE=1 -- '/x/a'\\''b' '/x/c d'")
})

test('local MCP lists tools and rejects paths in the import and validation requests', {timeout:12000, skip:process.platform!=='win32'&&!process.getuid}, async () => {
  const scope = mkdtempSync(process.platform==='win32'?join(tmpdir(),'pets-mcp-test-'):'/tmp/pets-mcp-test-')
  const realRoles = new RoleLibrary(scope,join(__dirname,'..'))
  let active = true
  let desktop
  try {
    desktop = startDesktopMcp(async (name,args) => {
      if (!active) throw new Error('请先登录本机桌宠。')
      const roles = realRoles.list({id:'fixture',roleId:'jingjing'})
      if (name==='pets_list_roles') return {roles}
      if (name==='pets_import_role') return {folderName:args.folderName}
      const role = realRoles.candidate(args.roleId)
      const {width,height} = roleReferenceFrame(role)
      if (name==='pets_get_role_reference') return {frameWidth:width,frameHeight:height,exported:false}
      const bytes = await readMcpAction(scope,args.fileName)
      return {frameCount:inspectActionSheet(bytes,width,height),frameMs:args.frameMs ?? 90, ...(name==='pets_import_action' ? {name:args.name} : {})}
    },scope)
    await desktop.ready
    const inbox=mcpInbox(scope)
    writeFileSync(join(inbox,'valid.webp'),alpha)
    writeFileSync(join(inbox,'bad.webp'),Buffer.from('broken'))
    writeFileSync(join(scope,'other.webp'),alpha)
    linkSync(join(scope,'other.webp'),join(inbox,'linked.webp'))
    const endpointPath=join(scope,'endpoint.json')
    const descriptor=JSON.parse(readFileSync(endpointPath,'utf8'))
    const rejected=await new Promise((resolve,reject)=>{
      const socket=createConnection(mcpEndpointPath(scope,descriptor.socketName))
      socket.setEncoding('utf8')
      socket.on('error',reject)
      socket.on('connect',()=>socket.write(JSON.stringify({token:'f'.repeat(64),name:'pets_list_roles'})+'\n'))
      socket.on('data',chunk=>resolve(JSON.parse(chunk).error))
    })
    assert.match(rejected,/未获授权/)

    const child=spawn(process.execPath,['-e','require(process.argv[1]).runMcpStdio(process.argv[2])',mod,scope],{stdio:['pipe','pipe','inherit']})
    const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
    const send = data=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...data})+'\n')
    let nextId=0
    async function call(method,params){
      const id=++nextId;send({id,method,params})
      const response=JSON.parse((await lines.next()).value)
      assert.equal(response.id,id)
      return response
    }
    try {
      const init=await call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'test',version:'0'}})
      assert.equal(init.result.protocolVersion,'2025-06-18')
      send({method:'notifications/initialized'})
      const listed=(await call('tools/list')).result.tools
      assert.deepEqual(listed.map(x=>x.name),['pets_list_roles','pets_get_role_reference','pets_validate_action','pets_import_role','pets_import_action'])
      const tool=(name,args={})=>call('tools/call',{name,arguments:args})
      const roles=(await tool(listed[0].name)).result.structuredContent.roles
      assert.equal(roles.find(r=>r.selected).id,'jingjing')
      assert.ok(roles.find(r=>r.id==='xingjiuqi'))
      for(const roleId of ['jingjing','xingjiuqi']){
        assert.deepEqual((await tool(listed[1].name,{roleId})).result.structuredContent,{frameWidth:192,frameHeight:208,exported:false})
      }
      const validate=async fileName=>tool(listed[2].name,{roleId:'jingjing',fileName})
      assert.ok((await validate('valid.webp')).result.structuredContent.frameCount>0)
      assert.equal((await validate('../valid.webp')).error.code,-32602)
      assert.equal((await validate('https://not-used.example/valid.webp')).error.code,-32602)
      for(const file of ['bad.webp','linked.webp','missing.webp']) assert.equal((await validate(file)).result.isError,true)
      const importRole=folderName=>tool('pets_import_role',{folderName})
      assert.equal((await importRole('cream-cat')).result.structuredContent.folderName,'cream-cat')
      for(const folder of ['..','../cream-cat','C:\\cream-cat','cream-cat.zip','https://example.test/cream-cat']) {
        assert.equal((await importRole(folder)).error.code,-32602)
      }
      const action={roleId:'jingjing',fileName:'valid.webp',name:'喝茶',frameMs:150}
      const importAction=args=>tool('pets_import_action',{...action,...args})
      assert.deepEqual((await importAction()).result.structuredContent,{frameCount:8,frameMs:150,name:'喝茶'})
      for(const args of [{name:''},{name:'换\n行'},{fileName:'../valid.webp'},{frameMs:20}]) {
        assert.equal((await importAction(args)).error.code,-32602)
      }
      active=false
      assert.equal((await tool(listed[0].name)).result.isError,true)
      if(process.platform!=='win32') {
        chmodSync(endpointPath,0o644)
        assert.match((await tool(listed[0].name)).result.content[0].text,/未连接/)
        chmodSync(endpointPath,0o600)
      }
      active=true
      desktop.close()
      assert.match((await tool(listed[0].name)).result.content[0].text,/未连接/)
    } finally { child.stdin.end(); child.kill() }
  } finally { desktop?.close();rmSync(scope,{recursive:true,force:true}) }
})
