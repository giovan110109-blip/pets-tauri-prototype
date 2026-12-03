import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';

export const markerEnv = 'GIOVAN_PETS_WATCHDOG_SESSION';
const crashSignals = new Set(['SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGABRT']);
const windowsCrashes = new Set([0xc0000005, 0xc000001d, 0xc0000094, 0xc00000fd, 0xc0000409]);

export function isMainCrash(platform: NodeJS.Platform, code: number | null, signal: string | null): boolean {
  if (platform === 'darwin') return code === null && crashSignals.has(signal ?? '');
  if (platform === 'win32') return signal === null && code !== null && windowsCrashes.has(code >>> 0);
  return false;
}

const horizon = 10 * 60_000;
export function recoveryDelay(previous: number[], now: number): number | null {
  const count = previous.filter(when => now - when < horizon).length;
  return count === 0 ? 1500 : count === 1 ? 4000 : null;
}

export function executableIdentity(): string {
  const real = realpathSync(process.execPath);
  const {dev, ino, size, birthtimeMs, mtimeMs} = statSync(real);
  return JSON.stringify([real, dev, ino, size, birthtimeMs, mtimeMs]);
}

export function spawnEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(NODE_OPTIONS|NODE_PATH|ELECTRON_RUN_AS_NODE|NODE_CHANNEL_FD|NODE_CHANNEL_SERIALIZATION_MODE|GIOVAN_PETS_WATCHDOG_SESSION)$/i.test(key)) delete env[key];
  }
  return env;
}

export function allowsRecovery(file: string): boolean {
  try { return JSON.parse(readFileSync(file, 'utf8'))?.recover === true; } catch { return false; }
}

export function stopFile(config: string, session: string): string {
  return config + '.' + session + '.stop';
}

export function diagnosticFile(config: string): string {
  return config + '.status';
}

type OwnProcessOptions = {
  platform?: NodeJS.Platform;
  testSpawn?: (session: string) => ChildProcess;
  testDelay?: (milliseconds: number) => number;
};

export function supervise(options: OwnProcessOptions = {}): void {
  // This helper is spawned with a private IPC channel, never as a login service.
  const platform = options.platform ?? process.platform;
  if (!process.send || !process.connected || !['win32', 'darwin'].includes(platform)) return;
  let config = '';
  let session = '';
  let identity = '';
  let phase: 'initial' | 'ready' | 'handed-off' | 'done' = 'initial';
  let child: ChildProcess | undefined;
  let next: NodeJS.Timeout | undefined;
  const previous: number[] = [];
  const timeout = setTimeout(() => finish(), 7000);
  function note(result: string): void {
    if (!config) return;
    try { writeFileSync(diagnosticFile(config), JSON.stringify({ time: new Date().toISOString(), result, attempts: previous.length }), { mode: 0o600 }); } catch {}
  }
  function finish(result?: string): void {
    if (phase === 'done') return;
    phase = 'done';
    clearTimeout(timeout);
    if (next) clearTimeout(next);
    if (result) note(result);
    if (child?.connected) child.disconnect();
    if (config && session) {
      try { unlinkSync(stopFile(config, session)); } catch {}
    }
    if (process.connected) process.disconnect?.();
    // Disconnecting detaches the recovery helper, not the running GUI.
    process.exit(0);
  }
  function allowed(): boolean {
    try {
      return allowsRecovery(config) && !existsSync(stopFile(config, session)) &&
        identity === executableIdentity();
    } catch { return false; }
  }
  function launch(): void {
    if (phase !== 'handed-off') return;
    if (!allowed()) return finish('stopped');
    let proc: ChildProcess;
    try {
      proc = options.testSpawn?.(session) ?? spawn(process.execPath, [], {
        env: { ...spawnEnv(), [markerEnv]: session },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], detached: true, windowsHide: true
      });
    } catch { return finish('start-failed'); }
    child = proc;
    proc.on('error', () => finish('start-failed'));
    proc.on('message', (value: {kind?: string;session?: string} | null) => {
      if (value?.session !== session) return;
      if (value.kind === 'stop') finish('stopped');
      if (value.kind === 'main-ready') note('watching');
    });
    proc.once('exit', (code, signal) => {
      child = undefined;
      if (!isMainCrash(platform, code, signal)) return finish('not-restarted-on-exit');
      if (!allowed()) return finish('stopped');
      const now = Date.now();
      const delay = recoveryDelay(previous, now);
      if (delay === null) return finish('crash-limit');
      while (previous.length && now - previous[0] >= horizon) previous.shift();
      previous.push(now);
      note('crash-retrying');
      next = setTimeout(launch, options.testDelay?.(delay) ?? delay);
    });
  }
  process.on('message', (value: {kind?: string;session?: string;config?: string} | null) => {
    if (value?.kind === 'init' && phase === 'initial') {
      const {session: id, config: file} = value;
      if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id) || typeof file !== 'string' ||
          !/-[0-9a-f]{16}\.json$/.test(file) || !allowsRecovery(file)) return finish();
      config = file;
      session = id;
      try { identity = executableIdentity(); } catch { return finish(); }
      phase = 'ready';
      process.send?.({ kind: 'ready', session }, error => { if (error) finish(); });
    } else if (value?.kind === 'handoff' && value.session === session && phase === 'ready') {
      phase = 'handed-off';
    }
  });
  process.on('disconnect', () => {
    clearTimeout(timeout);
    if (phase !== 'handed-off') return finish();
    next = setTimeout(launch, 250);
  });
  process.on('SIGTERM', () => finish('stopped'));
  process.on('SIGINT', () => finish('stopped'));
}

if (require.main === module) supervise();
