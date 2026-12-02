import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repo root, found from this file's location (packages/kit/src). */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

// Minimal .env loader: KEY=value lines, no dependency needed.
for (const file of ['.env', '.env.example']) {
  const p = join(ROOT, file);
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}

const env = (k: string, d: string) => process.env[k] ?? d;

export const PORTS = {
  gateway: 8080,
  bus: 4000,
  identity: 4001,
  catalog: 4002,
  policy: 4003,
  payment: 4004,
  claims: 4005,
  document: 4006,
  notification: 4007,
  ai: 4008,
  audit: 4009,
} as const;

export type ServiceName = keyof typeof PORTS;

export const serviceUrl = (name: ServiceName) => `http://127.0.0.1:${PORTS[name]}`;

const azureBlobConfigured = !!(process.env.AZURE_STORAGE_CONNECTION_STRING || process.env.AZURE_STORAGE_ACCOUNT_URL);
const azureAiConfigured = !!process.env.AZURE_AI_ENDPOINT;

export const config = {
  jwtSecret: env('JWT_SECRET', 'insurehub-demo-secret-change-me'),
  dataDir: resolve(ROOT, env('DATA_DIR', 'data')),
  /** Where uploaded documents and generated PDFs live. Defaults to Azure when it is configured. */
  storage: {
    driver: env('STORAGE_DRIVER', azureBlobConfigured ? 'azure' : 'local') as 'azure' | 'local',
    azure: {
      /** Either a connection string (account key or SAS)… */
      connectionString: env('AZURE_STORAGE_CONNECTION_STRING', ''),
      /** …or an account URL (https://<account>.blob.core.windows.net) used with Entra ID (DefaultAzureCredential). */
      accountUrl: env('AZURE_STORAGE_ACCOUNT_URL', ''),
      container: env('AZURE_STORAGE_CONTAINER', 'documents'),
    },
  },
  /** Which LLM backend the ai service calls. Defaults to Azure AI Foundry when it is configured. */
  llm: {
    provider: env('LLM_PROVIDER', azureAiConfigured ? 'azure' : 'ollama') as 'azure' | 'ollama',
  },
  azureAi: {
    /**
     * OpenAI-compatible base URL of the Foundry resource, e.g.
     *   https://<resource>.services.ai.azure.com/openai/v1
     *   https://<resource>.openai.azure.com/openai/v1
     * `/chat/completions` and `/embeddings` are appended.
     */
    endpoint: env('AZURE_AI_ENDPOINT', '').replace(/\/+$/, ''),
    /** API key. Leave empty to authenticate with Entra ID (DefaultAzureCredential). */
    apiKey: env('AZURE_AI_API_KEY', ''),
    /** Only needed for endpoints that require it (the v1 endpoint does not). */
    apiVersion: env('AZURE_AI_API_VERSION', ''),
    /** Deployment names in your Foundry project. Leave one empty to use the rule-based fallback for that role. */
    chatModel: env('AZURE_AI_CHAT_DEPLOYMENT', 'gpt-4.1-mini'),
    fastModel: env('AZURE_AI_FAST_DEPLOYMENT', 'gpt-4.1-nano'),
    embedModel: env('AZURE_AI_EMBED_DEPLOYMENT', 'text-embedding-3-small'),
    visionModel: env('AZURE_AI_VISION_DEPLOYMENT', 'gpt-4.1-mini'),
  },
  ollama: {
    url: env('OLLAMA_URL', 'http://127.0.0.1:11434'),
    chatModel: env('OLLAMA_CHAT_MODEL', 'llama3.2:3b'),
    fastModel: env('OLLAMA_FAST_MODEL', 'qwen2.5:1.5b'),
    embedModel: env('OLLAMA_EMBED_MODEL', 'nomic-embed-text'),
    visionModel: env('OLLAMA_VISION_MODEL', 'qwen2.5vl:3b'),
    keepAlive: env('OLLAMA_KEEP_ALIVE', '30m'),
  },
};
