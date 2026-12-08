// Let yt-dlp choose supported clients as YouTube changes its player APIs.
export function ytdlpBaseArgs(cookiesOrOptions = '') {
  const opts = typeof cookiesOrOptions === 'string'
    ? { cookiesFile: cookiesOrOptions }
    : (cookiesOrOptions || {});
  const args = [
    '--ignore-config', '--js-runtimes', 'node',
    '--remote-components', 'ejs:github',
    '--socket-timeout', '20', '--retries', '2', '--extractor-retries', '2',
  ];
  if (opts.proxy) args.push('--proxy', opts.proxy);
  if (opts.cookiesFile) args.push('--cookies', opts.cookiesFile);
  return args;
}

export function buildExtractionAttempts({ proxy = '', cookiesFile = '' } = {}) {
  if (proxy) {
    const attempts = [{ proxy, cookiesFile: '', label: 'proxy' }];
    if (cookiesFile) {
      attempts.push({ proxy, cookiesFile, label: 'proxy+cookies' });
    }
    return attempts;
  }
  return [{
    proxy: '',
    cookiesFile: cookiesFile || '',
    label: cookiesFile ? 'direct+cookies' : 'direct',
  }];
}

export function formatYtDlpError(stderr, code) {
  const lines = String(stderr || '').trim().split('\n').filter(Boolean);
  const errLine = [...lines].reverse().find((l) => /ERROR:/i.test(l)) || lines.at(-1) || `yt-dlp salió con código ${code}`;
  if (/not a bot|Sign in to confirm/i.test(errLine)) {
    return 'YouTube bloqueó esta IP de servidor (anti-bot). El administrador debe revisar la conexión o las cookies del backend.';
  }
  if (/Failed to extract any player response/i.test(errLine)) {
    return 'El servidor no pudo obtener el audio de YouTube. Reintenta; si persiste, el administrador debe revisar yt-dlp y la conexión del backend.';
  }
  return errLine.replace(/^ERROR:\s*/i, '');
}
