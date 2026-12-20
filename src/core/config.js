import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';

const DEFAULTS = {
  host: '127.0.0.1',
  port: 8788,
  upstream: 'https://vicena.ai/api',
  dataDir: path.join(os.homedir(), '.vicena-bridge'),
  requestTimeoutMs: 600000,
  heartbeatMs: 15000,
  bodyLimitMb: 64,
  loopbackAuth: false,
  reasoningFormat: 'field',
  bufferMs: 25,
  accountStrategy: 'failover',
  modelsCacheMs: 3600000,
  accountRefreshMs: 300000,
  logLevel: 'info'
};

export async function loadConfig() {
  const dataDir = path.resolve(process.env.VICENA_DATA_DIR || DEFAULTS.dataDir);
  await fs.mkdir(dataDir, { recursive: true });
  const configPath = path.join(dataDir, 'config.json');
  let file = {};
  try {
    file = JSON.parse(await fs.readFile(configPath, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const merged = {
    ...DEFAULTS,
    ...file,
    dataDir,
    host: process.env.VICENA_HOST || file.host || DEFAULTS.host,
    port: Number(process.env.VICENA_PORT || file.port || DEFAULTS.port),
    upstream: process.env.VICENA_UPSTREAM || file.upstream || DEFAULTS.upstream,
    loopbackAuth: process.env.VICENA_LOOPBACK_AUTH === '1' ? true : process.env.VICENA_LOOPBACK_AUTH === '0' ? false : !!file.loopbackAuth,
    reasoningFormat: process.env.REASONING_FORMAT || file.reasoningFormat || DEFAULTS.reasoningFormat,
    accountRefreshMs: Number(process.env.VICENA_ACCOUNT_REFRESH_MS || file.accountRefreshMs || DEFAULTS.accountRefreshMs)
  };
  merged.configPath = configPath;
  merged.accountsPath = path.join(dataDir, 'accounts.json');
  merged.tokensPath = path.join(dataDir, 'tokens.json');
  merged.statsPath = path.join(dataDir, 'stats.json');
  merged.modelsPath = path.join(dataDir, 'models.json');
  return merged;
}

export const atomicWrite = async (file, data) => {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, file);
};

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}
