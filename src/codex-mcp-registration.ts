import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

const NAME = 'giovan-pets'
const ENV_KEY = 'ELECTRON_RUN_AS_NODE'
type Target = { executable: string; adapter: string; platform: NodeJS.Platform }
type Discovery = { platform: NodeJS.Platform; arch: string; home: string; env: NodeJS.ProcessEnv }
type Outcome = 'registered' | 'already-configured' | 'codex-not-found' | 'conflict' | 'failed' | 'cancelled'
type Runner = (args: string[]) => Promise<string>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

export function codexCandidates({ platform, arch, home, env }: Discovery, nvmVersions: string[] = []) {
  const windows = platform === 'win32'
  if (!windows && platform !== 'darwin') return []
  const path = windows ? win32 : posix
  const bin = windows ? 'codex.exe' : 'codex'
  const localAbsolute = (p: string) => path.isAbsolute(p) && (!windows || /^[a-z]:\\/i.test(p))
  const roots = [
    home,
    ...(windows ? [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA, env.APPDATA] : ['/Applications', '/usr/local', '/opt/homebrew', '/opt/local', '/usr/bin']),
  ].filter((p): p is string => Boolean(p && localAbsolute(p)))
  const key = (value: string) => windows ? path.normalize(value).toLowerCase() : path.normalize(value)
  const trusted = (p: string) => localAbsolute(p) && roots.some(root => {
    const relative = path.relative(key(root),key(p))
    return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative))
  })
  const inheritedPath = env.PATH ?? env.Path ?? env.path ?? ''
  const pathDirs = inheritedPath.split(path.delimiter).map(x=>x.trim().replace(/^"(.*)"$/,'$1')).filter(trusted)
  const nvm = nvmVersions.filter(v => /^v\d+\.\d+\.\d+$/.test(v))
    .sort((a,b)=>b.localeCompare(a,undefined,{numeric:true})).slice(0,12).map(v=>path.join(home,'.nvm','versions','node',v))
  const npmDirs = windows
    ? [env.APPDATA && path.join(env.APPDATA,'npm','node_modules'),path.join(home,'AppData','Roaming','npm','node_modules')]
    : [...nvm.map(x=>path.join(x,'lib','node_modules')), '/opt/homebrew/lib/node_modules','/usr/local/lib/node_modules',
        path.join(home,'.npm-global','lib','node_modules')]
  const chip = arch === 'arm64' ? 'arm64' : 'x64'
  const triple = (chip === 'arm64' ? 'aarch64' : 'x86_64') + (windows ? '-pc-windows-msvc' : '-apple-darwin')
  const npmExecutables = npmDirs.filter((p):p is string=>Boolean(p)).flatMap(dir => {
    const root=path.join(dir,'@openai','codex')
    const vendor=[path.join(root,'node_modules','@openai','codex-'+platform+'-'+chip,'vendor'),path.join(root,'vendor')]
    return vendor.flatMap(v=>['bin','codex'].map(folder=>path.join(v,triple,folder,bin)))
  })
  const appCandidates = windows
    ? [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA,'Programs','Codex','resources',bin),
       env.LOCALAPPDATA && path.join(env.LOCALAPPDATA,'Programs','OpenAI','Codex','resources',bin),
       env.LOCALAPPDATA && path.join(env.LOCALAPPDATA,'Microsoft','WindowsApps',bin),
       env.ProgramFiles && path.join(env.ProgramFiles,'Codex','resources',bin),
       path.join(home,'scoop','shims',bin),path.join(home,'.cargo','bin',bin)]
    : ['/Applications/Codex.app/Contents/Resources/codex',path.join(home,'Applications','Codex.app','Contents','Resources','codex'),
       '/opt/homebrew/bin/codex','/usr/local/bin/codex',path.join(home,'.local','bin','codex'), ...nvm.map(x=>path.join(x,'bin','codex'))]
  const valid=[...npmExecutables,...appCandidates,...pathDirs.map(dir=>path.join(dir,bin))]
    .filter((p):p is string=>Boolean(p && trusted(p)))
  return [...new Map(valid.map(p=>[key(p),p])).values()].slice(0,80)
}

const sameFile = (actual: unknown, expected: string, windows: boolean) => typeof actual === 'string' &&
  (windows ? win32.normalize(actual).toLowerCase() === win32.normalize(expected).toLowerCase() : actual === expected)
function matchConfiguration(item: unknown, target: Target) {
  if (!isRecord(item) || item.name !== NAME || item.enabled !== true || !isRecord(item.transport)) return false
  const { command, type, args, env } = item.transport
  const windows = target.platform === 'win32'
  return type === 'stdio' && sameFile(command,target.executable,windows) &&
    Array.isArray(args) && args.length === 1 && sameFile(args[0],target.adapter,windows) && isRecord(env) && env[ENV_KEY] === '1'
}
function findExisting(stdout: string) {
  const list: unknown = JSON.parse(stdout)
  if (!Array.isArray(list) || list.some(item => !isRecord(item) || typeof item.name !== 'string')) throw new Error('Invalid Codex configuration response')
  const matches = list.filter(item=>item.name === NAME)
  if (matches.length > 1) throw new Error('Ambiguous Codex configuration response')
  return matches[0]
}

export async function registerCodexMcpWithRunner(target: Target, run: Runner, signal?: AbortSignal): Promise<Outcome> {
  if (signal?.aborted) return 'cancelled'
  try {
    const current = findExisting(await run(['mcp','list','--json']))
    if (signal?.aborted) return 'cancelled'
    if (current) return matchConfiguration(current,target) ? 'already-configured' : 'conflict'
    try {
      await run(['mcp','add',NAME,'--env',ENV_KEY+'=1','--',target.executable,target.adapter])
    } catch {
      // A CLI can exit after saving. Read back once instead of repeating a possibly completed write.
      if (signal?.aborted) return 'cancelled'
    }
    if (signal?.aborted) return 'cancelled'
    const after = findExisting(await run(['mcp','list','--json']))
    if (signal?.aborted) return 'cancelled'
    return matchConfiguration(after,target) ? 'registered' : after ? 'conflict' : 'failed'
  } catch { return signal?.aborted ? 'cancelled' : 'failed' }
}

function executablePresent(file: string) {
  try {
    if (!statSync(file).isFile()) return false
    accessSync(file,constants.X_OK)
    return true
  } catch { return false }
}
export async function registerCodexMcp(target: Target, signal?: AbortSignal): Promise<Outcome> {
  if (signal?.aborted) return 'cancelled'
  if (!executablePresent(target.executable) || !executablePresentAsFile(target.adapter)) return 'failed'
  const home = homedir()
  let versions: string[] = []
  if (target.platform === 'darwin') {
    try { versions = readdirSync(posix.join(home,'.nvm','versions','node')) } catch { /* No NVM install */ }
  }
  const cli=codexCandidates({platform:target.platform,arch:process.arch,home,env:process.env},versions).find(executablePresent)
  if (!cli) return 'codex-not-found'
  const env={...process.env}
  delete env.ELECTRON_RUN_AS_NODE
  delete env.NODE_OPTIONS
  delete env.NODE_PATH
  const path = target.platform === 'win32' ? win32 : posix
  if (target.platform !== 'win32')
    env.PATH = [path.dirname(cli),'/usr/bin','/bin','/usr/local/bin','/opt/homebrew/bin',env.PATH].filter(Boolean).join(':')
  return registerCodexMcpWithRunner(target,args=>new Promise<string>((resolve,reject)=>{
    execFile(cli,args,{ cwd:home,env,signal,windowsHide:true,shell:false,timeout:8000,maxBuffer:1024*1024,encoding:'utf8' },
      (error,stdout)=> error ? reject(error) : resolve(stdout))
  }),signal)
}
function executablePresentAsFile(file: string) {
  try { return statSync(file).isFile() } catch { return false }
}
