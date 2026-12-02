// Checks that Ollama is running and the small models from .env are pulled.
import { readFileSync, existsSync } from 'node:fs';
const env = {};
for (const f of ['.env', '.env.example']) if (existsSync(f)) for (const l of readFileSync(f, 'utf8').split(/\r?\n/)) {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/); if (m && !(m[1] in env)) env[m[1]] = m[2].trim();
}
const url = process.env.OLLAMA_URL ?? env.OLLAMA_URL ?? 'http://127.0.0.1:11434';
const want = ['OLLAMA_CHAT_MODEL', 'OLLAMA_FAST_MODEL', 'OLLAMA_EMBED_MODEL', 'OLLAMA_VISION_MODEL'].map((k) => [k, process.env[k] ?? env[k]]);
let models;
try { models = (await (await fetch(`${url}/api/tags`)).json()).models.map((m) => m.name); }
catch { console.log(`✗ Ollama is not reachable at ${url}. Start the Ollama app, then run this again.`); process.exit(1); }
console.log(`✓ Ollama is running at ${url}\n`);
let missing = [];
for (const [k, m] of want) {
  const ok = models.includes(m) || models.includes(`${m}:latest`);
  console.log(`${ok ? '✓' : '✗'} ${k.padEnd(20)} ${m}`);
  if (!ok) missing.push(m);
}
if (missing.length) {
  console.log(`\nPull the missing models:\n${missing.map((m) => `  ollama pull ${m}`).join('\n')}`);
  console.log('\nThe app still runs without them: AI features fall back to rules and will say so.');
} else console.log('\nAll models present.');
