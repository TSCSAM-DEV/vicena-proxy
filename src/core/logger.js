const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(levelName = 'info') {
  const threshold = LEVELS[levelName] ?? 20;
  const log = (level, ...args) => {
    if (LEVELS[level] >= threshold) console.error(`[${new Date().toISOString()}] ${level.toUpperCase()}`, ...args);
  };
  return {
    debug: (...a) => log('debug', ...a),
    info: (...a) => log('info', ...a),
    warn: (...a) => log('warn', ...a),
    error: (...a) => log('error', ...a)
  };
}
