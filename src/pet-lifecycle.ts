import type { App, MenuItemConstructorOptions } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { allowsRecovery, diagnosticFile, markerEnv, spawnEnv, stopFile } from './pet-watchdog';

type QuitIntent = 'quit' | 'shutdown' | 'update';
const windowsStartupName = 'GiovanPets';

export function createPetLifecycle(app: App) {
  const supported = app.isPackaged && ['win32', 'darwin'].includes(process.platform);
  let execPath = process.execPath;
  try { execPath = realpathSync(process.execPath); } catch {}
  const install = createHash('sha256').update(execPath).digest('hex').slice(0, 16);
  const config = join(app.getPath('userData'), 'lifecycle', 'desktop-' + install + '.json');
  const helper = join(process.resourcesPath ?? '', 'app.asar.unpacked', 'build', 'pet-watchdog.js');
  const inherited = process.env[markerEnv];
  const session = typeof inherited === 'string' && /^[0-9a-f]{32}$/.test(inherited) &&
    process.connected && process.send && supported ? inherited : null;
  delete process.env[markerEnv];
  let supervised = !!session;
  let bootstrapHandoff = false;
  let failed = false;
  let loginError = '';
  let recoveryError = '';
  let lastLimit = false;
  if (supported && allowsRecovery(config)) {
    try {
      const last = JSON.parse(readFileSync(diagnosticFile(config), 'utf8'));
      const age = Date.now() - Date.parse(last.time);
      lastLimit = last.result === 'crash-limit' && age >= 0 && age < 24 * 60 * 60 * 1000;
    } catch {}
  }

  function saveRecovery(recover: boolean): void {
    mkdirSync(dirname(config), { mode: 0o700, recursive: true });
    const tmp = config + '.' + process.pid + '.tmp';
    writeFileSync(tmp, JSON.stringify({ recover }), { mode: 0o600 });
    renameSync(tmp, config);
  }
  function stop(_intent: QuitIntent): void {
    if (bootstrapHandoff || !session || !supervised) return;
    try { writeFileSync(stopFile(config, session), '', { mode: 0o600 }); } catch {}
    if (process.connected) process.send?.({ kind: 'stop', session }, () => {});
    supervised = false;
  }
  async function start(): Promise<boolean> {
    if (!supported) return false;
    if (session) {
      process.on('disconnect', () => { supervised = false; });
      process.send?.({ kind: 'main-ready', session }, () => {});
      return false;
    }
    if (!allowsRecovery(config)) return false;
    if (!existsSync(helper)) { failed = true; return false; }
    const id = randomBytes(16).toString('hex');
    let guardian: ChildProcess;
    try {
      guardian = spawn(process.execPath, [helper], {
        env: { ...spawnEnv(), ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true, detached: true
      });
    } catch { failed = true; return false; }
    return await new Promise<boolean>(complete => {
      let finished = false;
      let handing = false;
      const timeout = setTimeout(() => fail(), 3000);
      const fail = () => {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        failed = true;
        guardian.kill();
        complete(false);
      };
      guardian.on('error', fail);
      guardian.once('exit', fail);
      guardian.on('message', (value: { kind?: string; session?: string } | null) => {
        if (finished || handing || value?.kind !== 'ready' || value.session !== id) return;
        handing = true;
        guardian.send({ kind: 'handoff', session: id }, error => {
          if (finished) return;
          if (error) return fail();
          finished = true;
          clearTimeout(timeout);
          bootstrapHandoff = true;
          app.releaseSingleInstanceLock();
          guardian.disconnect();
          guardian.unref();
          complete(true);
          app.exit(0);
        });
      });
      guardian.send({ kind: 'init', session: id, config }, error => { if (error) fail(); });
    });
  }
  function loginOptions() {
    return process.platform === 'win32' ? { path: process.execPath, args: [] as string[] } : {};
  }
  function readLoginItem() {
    const result = app.getLoginItemSettings(loginOptions());
    if (process.platform === 'win32') {
      // openAtLogin 只读取 AppUserModelID，而桌宠用自定义的 GiovanPets 键写入。
      // launchItems 已按可执行文件筛选，这里只接受自己注册的当前用户条目。
      const item = result.launchItems.find((entry) =>
        entry.scope === 'user' && entry.name.toLowerCase() === windowsStartupName.toLowerCase() && !entry.args.length);
      return { enabled: item?.enabled === true, notice: item && !item.enabled ? 'Windows 启动应用中已停用桌宠' : '' };
    }
    return { enabled: result.openAtLogin, notice: result.status === 'requires-approval' ? '需在 macOS「系统设置 → 登录项」内允许' : '' };
  }
  function menuItems(refresh?: () => void): MenuItemConstructorOptions[] {
    let login: boolean | null = null;
    let loginNotice = '';
    if (supported) {
      try {
        const state = readLoginItem();
        login = state.enabled;
        loginNotice = state.notice;
      } catch { loginNotice = '无法读取系统登录项'; }
    }
    const recover = supported && allowsRecovery(config);
    const status = !supported ? '仅支持 Windows 和 macOS 安装版' : failed ? '崩溃恢复助手不可用' :
      supervised ? '崩溃恢复运行中' : recover ? '崩溃恢复将在下次打开后生效' : '';
    const prior = recover && lastLimit ? '上一会话已达到崩溃恢复次数上限' : '';
    return [{ label: '启动与恢复', submenu: [
      { label: '开机自启', type: 'checkbox', checked: login === true, enabled: login !== null,
        click: item => {
          try {
            loginError = '';
            const enabled = item.checked;
            app.setLoginItemSettings({
              ...loginOptions(), openAtLogin: enabled,
              ...(process.platform === 'win32' ? { name: windowsStartupName, enabled } : {}),
            });
            const state = readLoginItem();
            if (enabled !== state.enabled && !state.notice) loginError = '系统未确认自启设置，请在系统启动应用中检查';
          } catch { loginError = '无法修改系统登录项'; }
          finally { refresh?.(); }
        } },
      { label: '崩溃后自动恢复', type: 'checkbox', checked: recover, enabled: supported && existsSync(helper),
        click: item => {
          try {
            recoveryError = '';
            saveRecovery(item.checked);
            if (!item.checked) stop('quit');
          } catch { recoveryError = '无法保存崩溃恢复设置'; }
          finally { refresh?.(); }
        } },
      ...[loginError || loginNotice, recoveryError, status, prior].filter(Boolean).map(label => ({label, enabled: false}))
    ] }];
  }
  return { start, stop, menuItems };
}

export type PetLifecycle = ReturnType<typeof createPetLifecycle>;
