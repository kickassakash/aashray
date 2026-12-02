// Starts every service as its own Node process (no Docker), with prefixed, coloured logs.
// Usage: npm run dev            -> everything
//        npm run dev -- catalog policy   -> only those services (plus bus + gateway)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// node:sqlite (one database file per service) ships with Node 22.13+.
try {
  await import('node:sqlite');
} catch {
  console.error(`InsureHub needs Node.js 22.13 or newer (you have ${process.version}). Install the current LTS from https://nodejs.org`);
  process.exit(1);
}
const SERVICES = ['bus', 'identity', 'catalog', 'policy', 'payment', 'claims', 'document', 'notification', 'ai', 'audit', 'gateway'];
const COLORS = [36, 33, 32, 35, 34, 31, 96, 93, 92, 95, 94, 97];
const only = process.argv.slice(2);
const wanted = only.length ? SERVICES.filter((s) => ['bus', 'gateway', ...only].includes(s)) : SERVICES;

const children = [];
const prefix = (name, i) => `\x1b[${COLORS[i % COLORS.length]}m${name.padEnd(12)}\x1b[0m│ `;

function run(name, i, cmd, args, cwd) {
  const child = spawn(cmd, args, { cwd, env: { ...process.env, FORCE_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const p = prefix(name, i);
  const pipe = (stream, out) => {
    let buf = '';
    stream.on('data', (d) => {
      buf += d;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      for (const l of lines) out.write(p + l + '\n');
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => process.stdout.write(`${p}exited with code ${code}\n`));
  children.push(child);
}

const tsx = ['--disable-warning=ExperimentalWarning', '--import', 'tsx'];
async function waitFor(url, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
}

// The bus starts first so producers and consumers find it.
run('bus', 0, process.execPath, [...tsx, 'services/bus/src/main.ts'], ROOT);
await waitFor('http://127.0.0.1:4000/health');
wanted.filter((s) => s !== 'bus').forEach((s, i) => run(s, i + 1, process.execPath, [...tsx, `services/${s}/src/main.ts`], ROOT));

const vite = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
if (existsSync(vite)) run('web', 11, process.execPath, [vite, '--port', '5173', '--strictPort'], join(ROOT, 'apps', 'web'));

console.log('\n  InsureHub is starting. Web app: http://localhost:5173   Gateway: http://localhost:8080\n');

const stop = () => { for (const c of children) c.kill(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
