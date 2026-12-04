const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { createInterface } = require('node:readline')
const test = require('node:test')
const build = join(__dirname,'..','build')
const mod = join(build,'pets-mcp.js')
const { startDesktopMcp, readMcpAction, mcpInbox } = require(mod)
const { inspectActionSheet } = require(join(build,'local-actions.js'))
const { RoleLibrary } = require(join(build,'role-library.js'))
const { roleReferenceFrame } = require(join(build,'role-reference.js'))
const { readFileSync } = require('node:fs')
const alpha = Buffer.from(readFileSync(join(__dirname,'local-actions.test.cjs'),'utf8').match(/const alpha = Buffer.from\('([^']+)'/)[1], 'base64')

test('local MCP starts over stdio; only authorized filesystem scope and 3 tools', {timeout:12000, skip:!process.getuid}, async () => {
  const scope = mkdtempSync('/tmp/pets-mcp-test-')
  const realRoles = new RoleLibrary(scope,join(__dirname,'..'))
  let active = true
  let desktop
  try {
    desktop = startDesktopMcp(async (name,args) => {
      if (!active) throw new Error('请先登录本机桌宠。')
      const roles = realRoles.list({id:'fixture',roleId:'jingjing'})
      if (name==='pets_list_roles') return {roles}
      const role = realRoles.candidate(args.roleId)
      const {width,height} = roleReferenceFrame(role)
      if (name==='pets_get_role_reference') return {frameWidth:width,frameHeight:height,exported:false}
      const bytes = await readMcpAction(scope,args.fileName)
      return {frameCount:inspectActionSheet(bytes,width,height),frameMs:args.frameMs ?? 90}
    },scope)
    await desktop.ready
    const inbox=mcpInbox(scope)
    writeFileSync(join(inbox,'valid.webp'),alpha)
    writeFileSync(join(inbox,'bad.webp'),Buffer.from('broken'))
    symlinkSync(join(inbox,'valid.webp'),join(inbox,'linked.webp'))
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
      assert.deepEqual(listed.map(x=>x.name),['pets_list_roles','pets_get_role_reference','pets_validate_action'])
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
      active=false
      assert.equal((await tool(listed[0].name)).result.isError,true)
      chmodSync(join(scope,'endpoint.json'),0o644)
      assert.match((await tool(listed[0].name)).result.content[0].text,/未连接/)
    } finally { child.stdin.end(); child.kill() }
  } finally { desktop?.close();rmSync(scope,{recursive:true,force:true}) }
})
