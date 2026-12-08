import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DEFAULT_HTTP_PORT = 10889;
const DEFAULT_ENDPOINT_PORTS = [2408, 500, 4500];

export function shouldEnableWarp(env = process.env) {
  if (String(env.YTDLP_PROXY || '').trim()) return false;
  const raw = String(env.WARP_ENABLED ?? '').trim().toLowerCase();
  if (raw === '0' || raw === 'false' || raw === 'no' || raw === 'off') return false;
  if (raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on') return true;
  return Boolean(String(env.RENDER || '').trim());
}

export function parseCloudflareTrace(text) {
  const map = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      map[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  const warpVal = String(map.warp || '').toLowerCase();
  return {
    warp: warpVal === 'on' || warpVal === 'plus',
    colo: map.colo || null,
  };
}

export function buildWireproxyConfig(wgConfText, httpBindAddress = `127.0.0.1:${DEFAULT_HTTP_PORT}`, endpointPort = null) {
  let cleaned = String(wgConfText || '').replace(/\r\n/g, '\n').trim();
  // Remove any previously appended proxy sections so regeneration stays idempotent.
  cleaned = cleaned.replace(/\n*\[(http|Socks5)\][\s\S]*$/i, '').trim();
  if (endpointPort) {
    cleaned = cleaned.replace(
      /^(\s*Endpoint\s*=\s*[^:\s]+):\d+\s*$/m,
      `$1:${endpointPort}`,
    );
  }
  return `${cleaned}\n\n[http]\nBindAddress = ${httpBindAddress}\n`;
}

function runCommand(bin, args, { cwd, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      reject(new Error(`${path.basename(bin)} timeout (${Math.round(timeoutMs / 1000)}s)`));
    }, timeoutMs);

    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => err.push(c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function createWarpProxyManager({ dataDir, env = process.env, findBin }) {
  const customProxy = String(env.YTDLP_PROXY || '').trim();
  const enabled = shouldEnableWarp(env);
  const httpPort = Number(env.WARP_HTTP_PORT) || DEFAULT_HTTP_PORT;
  const bindAddress = `127.0.0.1:${httpPort}`;
  const localProxyUrl = `http://${bindAddress}`;
  const warpDir = path.join(dataDir, 'warp');
  const wgProfilePath = path.join(warpDir, 'wgcf-profile.conf');
  const wireproxyConfPath = path.join(warpDir, 'wireproxy.conf');

  const wgcfBin = findBin('wgcf');
  const wireproxyBin = findBin('wireproxy');
  const curlBin = findBin('curl');

  const state = {
    mode: customProxy ? 'custom' : (enabled ? 'warp' : 'direct'),
    ready: Boolean(customProxy),
    warp: false,
    colo: null,
    endpointPort: null,
    error: null,
  };

  let child = null;
  let stopping = false;
  let startPromise = null;

  function binAvailable(binPath) {
    if (!binPath || !binPath.includes('/')) return false;
    try {
      fs.accessSync(binPath, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  async function ensureBaseWgProfile() {
    await fsp.mkdir(warpDir, { recursive: true, mode: 0o700 });
    const envConfB64 = String(env.WARP_WG_CONF_B64 || '').trim();
    if (envConfB64) {
      const decoded = Buffer.from(envConfB64, 'base64').toString('utf8');
      if (!decoded.includes('[Interface]') || !decoded.includes('[Peer]')) {
        throw new Error('WARP_WG_CONF_B64 no contiene un perfil WireGuard válido');
      }
      await fsp.writeFile(wgProfilePath, decoded, { mode: 0o600 });
      return decoded;
    }

    if (fs.existsSync(wgProfilePath)) {
      const existing = await fsp.readFile(wgProfilePath, 'utf8');
      if (existing.includes('[Interface]') && existing.includes('[Peer]')) {
        return existing;
      }
    }

    if (!binAvailable(wgcfBin)) {
      throw new Error('wgcf no está instalado');
    }

    const accountPath = path.join(warpDir, 'wgcf-account.toml');
    if (!fs.existsSync(accountPath)) {
      const reg = await runCommand(wgcfBin, ['register', '--accept-tos'], { cwd: warpDir, timeoutMs: 25000 });
      if (reg.code !== 0) {
        throw new Error(`wgcf register falló (${reg.code})`);
      }
    }

    const gen = await runCommand(wgcfBin, ['generate'], { cwd: warpDir, timeoutMs: 15000 });
    if (gen.code !== 0 || !fs.existsSync(wgProfilePath)) {
      throw new Error(`wgcf generate falló (${gen.code})`);
    }
    await fsp.chmod(wgProfilePath, 0o600).catch(() => {});
    return fsp.readFile(wgProfilePath, 'utf8');
  }

  async function probeWarpTrace() {
    const res = await runCommand(
      curlBin,
      ['-fsS', '--max-time', '8', '--proxy', localProxyUrl, 'https://www.cloudflare.com/cdn-cgi/trace'],
      { timeoutMs: 10000 },
    );
    if (res.code !== 0) return null;
    const parsed = parseCloudflareTrace(res.stdout);
    return parsed.warp ? parsed : null;
  }

  function killChild() {
    if (!child) return;
    const old = child;
    child = null;
    try { old.kill('SIGTERM'); } catch {}
  }

  async function tryPort(baseWgConf, endpointPort) {
    killChild();
    const wpConf = buildWireproxyConfig(baseWgConf, bindAddress, endpointPort);
    await fsp.writeFile(wireproxyConfPath, wpConf, { mode: 0o600 });

    const proc = spawn(wireproxyBin, ['-c', wireproxyConfPath], {
      cwd: warpDir,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    child = proc;

    let exited = false;
    proc.on('exit', () => {
      exited = true;
      if (child === proc) {
        child = null;
        if (!stopping && state.ready) {
          state.ready = false;
          state.warp = false;
          state.error = 'wireproxy se detuvo';
        }
      }
    });

    // Give wireproxy a short window to bind and complete WireGuard handshake.
    for (let attempt = 0; attempt < 3; attempt++) {
      await sleep(attempt === 0 ? 1500 : 2000);
      if (exited || stopping) return null;
      const trace = await probeWarpTrace().catch(() => null);
      if (trace && trace.warp) {
        return trace;
      }
    }

    killChild();
    return null;
  }

  async function startInternal() {
    if (customProxy || !enabled) return state;
    if (!binAvailable(wireproxyBin)) {
      state.ready = false;
      state.warp = false;
      state.error = 'wireproxy no está instalado';
      return state;
    }

    try {
      const baseWgConf = await ensureBaseWgProfile();
      const forcedPort = Number(env.WARP_ENDPOINT_PORT) || null;
      const ports = forcedPort ? [forcedPort] : DEFAULT_ENDPOINT_PORTS;

      for (const port of ports) {
        if (stopping) break;
        const trace = await tryPort(baseWgConf, port);
        if (trace) {
          state.ready = true;
          state.warp = true;
          state.colo = trace.colo;
          state.endpointPort = port;
          state.error = null;
          console.log(`WARP proxy listo (colo=${trace.colo || 'unknown'}, udp=${port})`);
          return state;
        }
      }

      state.ready = false;
      state.warp = false;
      state.error = 'No se pudo completar el túnel Cloudflare WARP (UDP bloqueado o sin respuesta)';
      console.warn(state.error);
      return state;
    } catch (err) {
      state.ready = false;
      state.warp = false;
      state.error = err?.message || 'Error iniciando WARP';
      console.warn('Error iniciando WARP:', state.error);
      return state;
    }
  }

  function start() {
    if (!enabled || customProxy) return Promise.resolve(state);
    if (!startPromise) {
      startPromise = startInternal().finally(() => {
        if (!state.ready) startPromise = null;
      });
    }
    return startPromise;
  }

  async function waitReady(timeoutMs = 15000) {
    if (customProxy || !enabled) return state;
    if (state.ready && child) return state;
    const p = start();
    await Promise.race([p, sleep(timeoutMs)]);
    return state;
  }

  function getProxyUrl() {
    if (customProxy) return customProxy;
    if (enabled && state.ready && child) return localProxyUrl;
    return '';
  }

  function getPublicStatus() {
    return {
      mode: state.mode,
      ready: state.mode === 'custom' ? true : Boolean(state.ready && child),
      warp: Boolean(state.warp && child),
      colo: state.colo,
      endpointPort: state.endpointPort,
      ...(state.error ? { error: state.error } : {}),
    };
  }

  function stop() {
    stopping = true;
    killChild();
  }

  return {
    start,
    waitReady,
    getProxyUrl,
    getPublicStatus,
    stop,
  };
}
