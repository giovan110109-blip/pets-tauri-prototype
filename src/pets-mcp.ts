import { constants, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { createConnection, createServer, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

const VERSION = '2025-11-25'
const SUPPORTED = new Set([VERSION, '2025-06-18', '2025-03-26', '2024-11-05'])
const LIMIT = 8 * 1024 * 1024
const SMALL_LINE = 16 * 1024
const ACTION_FILE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.webp$/
const ROLE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/
const schema = (properties: object, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
const roleId = { type: 'string', description: '已安装角色 ID，省略时使用当前角色。' }
const MCP_TOOLS = [
  { name: 'pets_list_roles', description: '列出已登录桌宠可选的本机角色、单帧尺寸和当前选择。', inputSchema: schema({}), annotations: { readOnlyHint: true, openWorldHint: false } },
  { name: 'pets_get_role_reference', description: '查看参考图规格。exportPng=true 时在桌宠打开保存对话框，用户选择位置后导出 PNG；不会把图片或本机路径交给模型。', inputSchema: schema({ roleId, exportPng: { type: 'boolean', default: false } }), annotations: { destructiveHint: false, openWorldHint: false } },
  { name: 'pets_validate_action', description: '校验 MCP 收件箱里的静态 WebP。只接受文件名，不接受路径或 URL；不导入、上传或公开。', inputSchema: schema({ roleId, fileName: { type: 'string', pattern: ACTION_FILE.source }, frameMs: { type: 'integer', minimum: 40, maximum: 1000, default: 90 } }, ['fileName']), annotations: { readOnlyHint: true, openWorldHint: false } },
] as const

type Args = Record<string, unknown>
type Result = Record<string, unknown>
export type DesktopMcpTools = (name: string, args: Args, signal: AbortSignal) => Promise<Result>
const record = (x: unknown): x is Args => Boolean(x && typeof x === 'object' && !Array.isArray(x))
export function parseMcpTool(name: unknown, value: unknown) {
  if (typeof name !== 'string') throw new Error('工具名称无效。')
  const tool = MCP_TOOLS.find(x => x.name === name)
  const args = value === undefined ? {} : value
  if (!tool || !record(args) || Object.keys(args).some(k => !Object.hasOwn(tool.inputSchema.properties, k))) throw new Error('工具或参数无效。')
  if (args.roleId !== undefined && (typeof args.roleId !== 'string' || !ROLE_ID.test(args.roleId))) throw new Error('角色 ID 无效。')
  if (args.exportPng !== undefined && typeof args.exportPng !== 'boolean') throw new Error('exportPng 必须为 true 或 false。')
  if (name === 'pets_validate_action') {
    if (typeof args.fileName !== 'string' || !ACTION_FILE.test(args.fileName)) throw new Error('请使用收件箱内的英文 .webp 文件名，不要传路径或 URL。')
    if (args.frameMs !== undefined && (typeof args.frameMs !== 'number' || !Number.isInteger(args.frameMs) || args.frameMs < 40 || args.frameMs > 1000)) throw new Error('每帧间隔须为 40–1000 毫秒。')
  }
  return { name, args }
}

function privateDir(path: string, create = false) {
  if (create) { try { mkdirSync(path, { mode: 0o700 }) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e } }
  const info = lstatSync(path)
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077)) throw new Error('MCP 本机目录权限不安全。')
  return path
}
export function mcpRoot() {
  if (!process.getuid) throw new Error('当前版本只支持 macOS 本机 MCP。')
  return '/tmp/giovan-pets-mcp-' + process.getuid()
}
export function mcpInbox(directory = mcpRoot()) {
  return privateDir(join(privateDir(directory), 'inbox'))
}
export async function readMcpAction(directory: string, file: string) {
  if (!ACTION_FILE.test(file)) throw new Error('动作文件名无效。')
  try {
    const path = join(mcpInbox(directory), file)
    const before = await lstat(path)
    if (!before.isFile() || before.size > LIMIT) throw new Error()
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size) throw new Error()
      const data = Buffer.alloc(stat.size)
      for (let offset = 0; offset < data.length;) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
        if (!bytesRead) throw new Error()
        offset += bytesRead
      }
      const after = await handle.stat()
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw new Error()
      return data
    } finally { await handle.close() }
  } catch { throw new Error('无法读取图集：请将普通 .webp 文件复制到 MCP 收件箱，大小须不超过 8 MB。') }
}

export function codexMcpCommand(executable: string, adapter: string) {
  const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'"
  return 'codex mcp add giovan-pets --env ELECTRON_RUN_AS_NODE=1 -- ' + quote(executable) + ' ' + quote(adapter)
}

export function startDesktopMcp(call: DesktopMcpTools, directory = mcpRoot()) {
  privateDir(directory, true)
  privateDir(join(directory, 'inbox'), true)
  const endpoint = join(directory, 'endpoint.json')
  const token = randomBytes(32).toString('hex')
  const socketName = 'desktop-' + randomBytes(10).toString('hex') + '.sock'
  const socketPath = join(directory, socketName)
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    if (sockets.size >= 8) { socket.destroy(); return }
    sockets.add(socket)
    const abort = new AbortController()
    let data = '', handled = false
    socket.setEncoding('utf8').setTimeout(130_000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.on('close', () => { sockets.delete(socket); abort.abort() })
    socket.on('data', (chunk: string) => {
      if (handled) return
      data += chunk
      if (Buffer.byteLength(data) > SMALL_LINE) { socket.destroy(); return }
      const eol = data.indexOf('\n')
      if (eol < 0) return
      handled = true
      void (async () => {
        try {
          const request = JSON.parse(data.slice(0, eol))
          if (request.token !== token) throw new Error('MCP 本机连接未获授权。')
          const { name, args } = parseMcpTool(request.name, request.args)
          const result = await call(name, args, abort.signal)
          if (!socket.destroyed) socket.end(JSON.stringify({ result }) + '\n')
        } catch (error) {
          if (!socket.destroyed) socket.end(JSON.stringify({ error: error instanceof Error ? error.message : 'MCP 操作失败。' }) + '\n')
        }
      })()
    })
  })
  const eraseEndpoint = () => {
    try {
      if (JSON.parse(readFileSync(endpoint, 'utf8')).token === token) rmSync(endpoint, { force: true })
    } catch { /* stale endpoint */ }
  }
  let stopped = false
  const ready = new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      try {
        if (stopped) { server.close(); reject(new Error('MCP 已关闭。')); return }
        const candidate = endpoint + '-' + token.slice(0, 12)
        try {
          writeFileSync(candidate, JSON.stringify({ socketName, token }), { flag: 'wx', mode: 0o600 })
          renameSync(candidate, endpoint)
        } finally { rmSync(candidate, { force: true }) }
        resolve()
      } catch (e) { server.close(); reject(e) }
    })
  })
  return { ready, close() {
    if (stopped) return
    stopped = true
    eraseEndpoint()
    for (const socket of sockets) socket.destroy()
    if (server.listening) server.close()
  } }
}

async function desktopCall(name: string, args: Args, signal: AbortSignal, directory: string): Promise<Result> {
  let socketName: string, token: string
  try {
    const endpoint = join(privateDir(directory), 'endpoint.json')
    const stat = lstatSync(endpoint)
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size > 1024) throw new Error()
    ;({socketName, token} = JSON.parse(readFileSync(endpoint, 'utf8')))
    if (!/^desktop-[a-f0-9]{20}\.sock$/.test(socketName) || !/^[a-f0-9]{64}$/.test(token)) throw new Error()
  } catch { throw new Error('本机桌宠 MCP 未连接。请登录桌宠，在托盘里打开「本机 MCP」并启用。') }
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(directory, socketName))
    const cancel = () => socket.destroy(new Error('操作已取消。'))
    let data = ''
    socket.setEncoding('utf8').setTimeout(125_000, () => socket.destroy(new Error('桌宠 MCP 等待超时。')))
    socket.on('connect', () => socket.write(JSON.stringify({token, name, args}) + '\n'))
    socket.on('error', (e: NodeJS.ErrnoException) => reject(['ENOENT','ECONNREFUSED'].includes(e.code ?? '') ? new Error('本机桌宠未启动或 MCP 未启用。') : e))
    socket.on('close', () => { signal.removeEventListener('abort', cancel); reject(new Error('桌宠 MCP 连接已关闭。')) })
    socket.on('data', (chunk: string) => {
      data += chunk
      if (Buffer.byteLength(data) > 1024 * 1024) { socket.destroy(new Error('桌宠返回的数据过大。')); return }
      if (!data.includes('\n')) return
      try {
        const reply = JSON.parse(data.slice(0, data.indexOf('\n')))
        if (typeof reply.error === 'string') reject(new Error(reply.error))
        else if (record(reply.result)) resolve(reply.result)
        else reject(new Error('桌宠返回格式无效。'))
      } catch { reject(new Error('桌宠返回格式无效。')) }
      socket.destroy()
    })
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  })
}

export function runMcpStdio(directory = mcpRoot()) {
  let pending = '', initialized = false, ready = false
  const active = new Map<string | number, AbortController>()
  const send = (value: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
  const fail = (id: string | number | null, code: number, message: string) => send({ id, error: { code, message } })
  function receive(line: string) {
    let request: unknown
    try { request = JSON.parse(line) } catch { fail(null,-32700,'Parse error'); return }
    if (!record(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') { fail(null,-32600,'Invalid Request'); return }
    const id = request.id
    const params = record(request.params) ? request.params : {}
    if (id === undefined) {
      if (request.method === 'notifications/initialized' && initialized) ready = true
      if (request.method === 'notifications/cancelled' && (typeof params.requestId === 'string' || typeof params.requestId === 'number')) active.get(params.requestId)?.abort()
      return
    }
    if (typeof id !== 'string' && (typeof id !== 'number' || !Number.isSafeInteger(id))) { fail(null,-32600,'Invalid Request'); return }
    const result = (value: object) => send({ id, result: value })
    if (request.method === 'initialize' && !initialized) {
      if (typeof params.protocolVersion !== 'string') { fail(id,-32602,'Invalid params'); return }
      initialized = true
      result({ protocolVersion: SUPPORTED.has(params.protocolVersion) ? params.protocolVersion : VERSION, capabilities:{tools:{}}, serverInfo:{name:'giovan-pets',version:'0.1.0'} })
    } else if (request.method === 'ping') result({})
    else if (!ready) fail(id,-32000,'MCP 尚未初始化。')
    else if (request.method === 'tools/list') result({ tools: MCP_TOOLS })
    else if (request.method === 'tools/call') {
      if (active.has(id) || active.size >= 8) { fail(id,-32600,'MCP 请求重复或过多。'); return }
      let tool: ReturnType<typeof parseMcpTool>
      try { tool = parseMcpTool(params.name,params.arguments) }
      catch (e) { fail(id,-32602,(e as Error).message); return }
      const abort = new AbortController()
      active.set(id,abort)
      void desktopCall(tool.name,tool.args,abort.signal,directory).then(value => {
        if (!abort.signal.aborted) result({ content:[{ type:'text',text:JSON.stringify(value) }], structuredContent:value })
      }, (error: Error) => {
        if (!abort.signal.aborted) result({ isError:true, content:[{type:'text',text:error.message}] })
      }).finally(() => active.delete(id))
    } else fail(id,-32601,'Method not found')
  }
  process.stdin.setEncoding('utf8').on('data', (chunk: string) => {
    pending += chunk
    for (let eol = pending.indexOf('\n'); eol >= 0; eol = pending.indexOf('\n')) {
      const line = pending.slice(0,eol)
      pending = pending.slice(eol+1)
      if (Buffer.byteLength(line) > SMALL_LINE) fail(null,-32600,'Request too large')
      else if (line.trim()) receive(line)
    }
    if (Buffer.byteLength(pending) > SMALL_LINE) { fail(null,-32600,'Request too large'); process.stdin.destroy() }
  }).once('end', () => { for (const abort of active.values()) abort.abort() })
}

if (require.main === module) runMcpStdio()
