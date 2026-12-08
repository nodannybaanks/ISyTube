// Let yt-dlp choose supported clients as YouTube changes its player APIs.
export function ytdlpBaseArgs(cookiesOrOptions = '') {
  const opts = typeof cookiesOrOptions === 'string'
    ? { cookiesFile: cookiesOrOptions }
    : (cookiesOrOptions || {});
  const useNodeEjs = opts.jsRuntime !== 'none';
  const args = ['--ignore-config'];
  if (useNodeEjs) {
    args.push('--js-runtimes', 'node', '--remote-components', 'ejs:github');
  } else {
    args.push('--no-js-runtimes');
  }
  args.push('--socket-timeout', '20', '--retries', '2', '--extractor-retries', '2');
  if (opts.proxy) args.push('--proxy', opts.proxy);
  if (opts.cookiesFile) args.push('--cookies', opts.cookiesFile);
  return args;
}

export function buildExtractionAttempts({ proxy = '', cookiesFile = '', preferredLabel = '' } = {}) {
  let attempts;
  if (proxy) {
    attempts = cookiesFile
      ? [
          { proxy, cookiesFile, jsRuntime: 'node', label: 'proxy+cookies-ejs' },
          { proxy, cookiesFile: '', jsRuntime: 'none', label: 'proxy-fast' },
          { proxy, cookiesFile: '', jsRuntime: 'node', label: 'proxy-ejs' },
        ]
      : [
          { proxy, cookiesFile: '', jsRuntime: 'none', label: 'proxy-fast' },
          { proxy, cookiesFile: '', jsRuntime: 'node', label: 'proxy-ejs' },
        ];
  } else {
    attempts = [
      {
        proxy: '',
        cookiesFile: cookiesFile || '',
        jsRuntime: 'none',
        label: cookiesFile ? 'direct+cookies-fast' : 'direct-fast',
      },
      {
        proxy: '',
        cookiesFile: cookiesFile || '',
        jsRuntime: 'node',
        label: cookiesFile ? 'direct+cookies-ejs' : 'direct-ejs',
      },
    ];
  }
  if (preferredLabel) {
    const idx = attempts.findIndex((a) => a.label === preferredLabel);
    if (idx > 0) {
      const [winner] = attempts.splice(idx, 1);
      attempts.unshift(winner);
    }
  }
  return attempts;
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
