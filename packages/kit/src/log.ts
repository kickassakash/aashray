type Level = 'debug' | 'info' | 'warn' | 'error';

/** Structured, single-line logs. The dev runner prefixes each line with the service name. */
export function createLogger(service: string) {
  const write = (level: Level, msg: string, fields: Record<string, unknown> = {}) => {
    if (level === 'debug' && !process.env.DEBUG) return;
    const extra = Object.keys(fields).length ? ' ' + JSON.stringify(fields) : '';
    const line = `${new Date().toISOString().slice(11, 23)} ${level.toUpperCase().padEnd(5)} ${msg}${extra}`;
    (level === 'error' ? console.error : console.log)(line);
  };
  return {
    service,
    debug: (m: string, f?: Record<string, unknown>) => write('debug', m, f),
    info: (m: string, f?: Record<string, unknown>) => write('info', m, f),
    warn: (m: string, f?: Record<string, unknown>) => write('warn', m, f),
    error: (m: string, f?: Record<string, unknown>) => write('error', m, f),
  };
}

export type Logger = ReturnType<typeof createLogger>;
