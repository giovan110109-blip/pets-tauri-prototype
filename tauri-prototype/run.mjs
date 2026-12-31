import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir, userInfo } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const require = createRequire(import.meta.url)
const env = { ...process.env }
const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo'
const mode = process.argv[2]
const plan = process.argv.includes('--plan')
const signedUpdater = process.argv.includes('--signed-updater')
if (!['dev','check','win','mac'].includes(mode)) throw Error('用 npm start、npm run check、npm run pack:mac 或 npm run pack:win。')
const packaging = ['mac','win'].includes(mode)
if (signedUpdater && !packaging) throw Error('--signed-updater 只能用于打包。')
if (signedUpdater && !plan && !env.TAURI_SIGNING_PRIVATE_KEY && process.platform === 'darwin') {
  const key = join(homedir(), '.config', 'giovan-pets', 'updater', 'signing.key')
  if (existsSync(key)) {
    const credential = spawnSync('/usr/bin/security', ['find-generic-password',
      '-s', 'cn.giovan.pets-tauri-prototype.updater-key', '-a', userInfo().username, '-w'],
      {encoding:'utf8', stdio:['ignore','pipe','ignore'], timeout:15000})
    if (credential.status !== 0 || !credential.stdout?.trim()) throw Error('无法从登录钥匙串读取桌宠更新密钥密码。')
    env.TAURI_SIGNING_PRIVATE_KEY = key
    env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = credential.stdout.trim()
  }
}
if (signedUpdater && !plan && !env.TAURI_SIGNING_PRIVATE_KEY) throw Error('签名打包需要本机签名密钥，或安全注入 TAURI_SIGNING_PRIVATE_KEY。')

const localCargo = join(root, '.toolchain', 'cargo')
const localRustup = join(root, '.toolchain', 'rustup')
const cargoBin = join(localCargo, 'bin')
const local = process.platform === 'darwin' && existsSync(join(cargoBin, cargo)) && existsSync(localRustup)
if (local) {
  env.CARGO_HOME = localCargo
  env.RUSTUP_HOME = localRustup
  env.PATH = cargoBin + delimiter + (env.PATH ?? '')
}
const flags = ['--locked']
if (local) flags.push('--offline', '--config', 'source.crates-io.replace-with="rsproxy"',
  '--config', 'source.rsproxy.registry="sparse+https://rsproxy.cn/index/"')
function run(file, args) {
  if (plan) { console.log([file, ...args].join(' ')); return }
  const child = spawnSync(file, args, { cwd: root, env, stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
}
if (!plan) {
  try { require.resolve('esbuild') } catch { throw Error('缺少依赖。请回到项目根目录执行 npm ci。') }
}
if (packaging && !plan && mode === 'mac' && process.platform !== 'darwin') throw Error('Mac DMG 请在 macOS 上打包。')
const crossRoot = join(root, '.toolchain', 'windows-gnu')
const crossWin = mode === 'win' && process.platform === 'darwin'
const crossWinTarget = 'x86_64-pc-windows-gnullvm'
const winCompiler = 'x86_64-w64-mingw32'
if (crossWin) {
  const tools = join(crossRoot, 'tool', 'bin')
  const nsis = join(crossRoot, 'nsis', 'bin')
  if (!plan && (!existsSync(join(tools, winCompiler + '-clang')) || !existsSync(join(nsis, 'makensis')))) {
    throw Error('这台 Mac 没有配置 Windows 交叉工具。请在无敌巨兽或已配置 MSVC 的 Windows 上打包。')
  }
  Object.assign(env, {
    PATH: [tools, nsis, env.PATH ?? ''].join(delimiter),
    NSIS_PATH: nsis,
    NSISDIR: join(crossRoot, 'nsis', 'share', 'nsis'),
    CARGO_TARGET_DIR: join(root, 'target'),
    CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER: winCompiler + '-clang',
    CC_x86_64_pc_windows_gnullvm: winCompiler + '-clang',
    AR_x86_64_pc_windows_gnullvm: winCompiler + '-ar',
    RC_x86_64_pc_windows_gnullvm: winCompiler + '-windres',
    CARGO_BUILD_JOBS: env.CARGO_BUILD_JOBS ?? '6',
  })
} else if (packaging && !plan && mode === 'win' && process.platform !== 'win32') {
  throw Error('Windows EXE 请在已配置 MSVC 的 Windows 或无敌巨兽上打包。')
}
if (packaging && !plan && env.PETS_TAURI_API_ORIGIN) throw Error('请取消 PETS_TAURI_API_ORIGIN 后再打测试包。')
run(process.execPath, [join(root, 'prepare-frontend.mjs')])
if (!packaging) {
  const localPlugin = mode==='dev' && env.GIOVAN_GAME_PLUGIN_LOCAL_MAC==='1'
  if(localPlugin){
    const localAPI=new URL(env.PETS_TAURI_API_ORIGIN??'')
    if(process.platform!=='darwin'|| localAPI.protocol!=='http:' || !['127.0.0.1','[::1]'].includes(localAPI.hostname) ||
      localAPI.username||localAPI.password||localAPI.pathname!=='/'||localAPI.search||localAPI.hash)
      throw Error('Mac 扩展游戏联调只允许无凭据的本机回环测试后端。')
  }
  if (mode === 'dev' && process.platform === 'darwin') env.GIOVAN_SOURCE_WINDOW = '1'
  run(cargo, [mode === 'dev' ? 'run' : 'check', ...flags])
} else {
  const cli = plan ? '@tauri-apps/cli/tauri.js' : require.resolve('@tauri-apps/cli/tauri.js')
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const target = mode === 'mac' ? arch + '-apple-darwin' : crossWin ? crossWinTarget : 'x86_64-pc-windows-msvc'
  const override = {}
  if (crossWin || signedUpdater) override.bundle = {
    ...(crossWin ? {useLocalToolsDir:true} : {}),
    ...(signedUpdater ? {createUpdaterArtifacts:true} : {}),
  }
  if (crossWin && !plan) {
    // The GNU/LLVM build imports the WebView2 loader dynamically. Bundle the
    // x64 loader from the exact Cargo-locked crate used by this build.
    const metadata = spawnSync(cargo,
      ['metadata', '--format-version', '1', '--filter-platform', target, ...flags],
      { cwd: root, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] })
    if (metadata.error) throw metadata.error
    if (metadata.status !== 0) throw Error('无法定位锁定版本的 WebView2 加载器依赖。')
    const loaders = JSON.parse(metadata.stdout).packages.filter(pkg => pkg.name === 'webview2-com-sys')
    if (loaders.length !== 1) throw Error('无法唯一确定 WebView2 加载器依赖。')
    const loader = join(loaders[0].manifest_path, '..', 'x64', 'WebView2Loader.dll')
    if (!existsSync(loader)) throw Error('缺少 x64 WebView2Loader.dll，停止 Windows 打包。')
    const unwind = join(crossRoot, 'tool', winCompiler, 'bin', 'libunwind.dll')
    const unwindLicense = join(crossRoot, 'tool', 'LICENSE.TXT')
    if (!existsSync(unwind) || !existsSync(unwindLicense)) throw Error('缺少 x64 LLVM 运行库或其许可证，停止 Windows 打包。')
    override.bundle.resources = {
      [loader]: 'WebView2Loader.dll',
      [unwind]: 'libunwind.dll',
      [unwindLicense]: 'licenses/LLVM-MinGW.txt',
    }
  }
  const options = override.bundle ? ['--config', JSON.stringify(override)] : []
  run(process.execPath, [cli, 'build', '--target', target, '--bundles',
    mode === 'mac' ? (signedUpdater ? 'app,dmg' : 'dmg') : 'nsis', ...options, '--', ...flags])
}
