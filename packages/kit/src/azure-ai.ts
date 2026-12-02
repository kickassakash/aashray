import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';
import { config } from './config.ts';
import type { ChatMessage, ChatOptions, EmbedKind, LlmProvider } from './llm.ts';

/**
 * Azure AI Foundry models through the OpenAI-compatible REST API (chat completions + embeddings).
 * Works for Azure OpenAI deployments and other Foundry models (Llama, Mistral, DeepSeek, Phi, …)
 * deployed in the same resource: `model` is the deployment name.
 * Auth: `api-key` header when AZURE_AI_API_KEY is set, otherwise an Entra ID token (DefaultAzureCredential).
 */
const SCOPE = 'https://cognitiveservices.azure.com/.default';
let credential: TokenCredential | null = null;

async function authHeaders(): Promise<Record<string, string>> {
  if (config.azureAi.apiKey) return { 'api-key': config.azureAi.apiKey };
  credential ??= new DefaultAzureCredential();
  const token = await credential.getToken(SCOPE);
  if (!token) throw new Error('Could not get an Entra ID token for Azure AI Foundry');
  return { authorization: `Bearer ${token.token}` };
}

function url(path: string) {
  const v = config.azureAi.apiVersion;
  return `${config.azureAi.endpoint}${path}${v ? `?api-version=${encodeURIComponent(v)}` : ''}`;
}

class AzureError extends Error {
  constructor(public status: number, public body: string, path: string) {
    super(`Azure AI Foundry ${path} answered ${status}: ${body.slice(0, 300)}`);
  }
}

async function post(path: string, body: unknown, timeoutMs = 120_000) {
  if (!config.azureAi.endpoint) throw new Error('AZURE_AI_ENDPOINT is not set');
  const res = await fetch(url(path), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new AzureError(res.status, await res.text(), path);
  return res;
}

/** Ollama-style messages (base64 `images`) → OpenAI content parts with data URLs. */
function sniffMime(b64: string) {
  if (b64.startsWith('/9j/')) return 'image/jpeg';
  if (b64.startsWith('UklGR')) return 'image/webp';
  if (b64.startsWith('R0lGOD')) return 'image/gif';
  return 'image/png';
}
function toOpenAi(messages: ChatMessage[]) {
  return messages.map((m) =>
    m.images?.length
      ? { role: m.role, content: [{ type: 'text', text: m.content }, ...m.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${sniffMime(img)};base64,${img}` } }))] }
      : { role: m.role, content: m.content });
}

/** Some models wrap JSON in ```json fences; strip them so callers can JSON.parse. */
const unfence = (s: string) => s.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');

/**
 * Sends a chat request, degrading gracefully for models that reject a parameter:
 *  - json_schema response_format → json_object (schema moved into the system prompt)
 *  - temperature (reasoning models) → omitted
 */
async function chatRequest(model: string, messages: ChatMessage[], opts: ChatOptions, stream: boolean) {
  let msgs = toOpenAi(messages);
  let responseFormat: unknown = opts.format ? { type: 'json_schema', json_schema: { name: 'result', schema: opts.format, strict: false } } : undefined;
  let temperature: number | undefined = opts.temperature ?? 0.2;
  for (let attempt = 0; ; attempt++) {
    try {
      return await post('/chat/completions', { model, messages: msgs, stream, temperature, response_format: responseFormat });
    } catch (err) {
      if (!(err instanceof AzureError) || err.status !== 400 || attempt >= 3) throw err;
      const b = err.body.toLowerCase();
      if (b.includes('temperature') && temperature !== undefined) { temperature = undefined; continue; }
      if (opts.format && (b.includes('response_format') || b.includes('json_schema')) && (responseFormat as { type: string })?.type === 'json_schema') {
        responseFormat = { type: 'json_object' };
        msgs = [{ role: 'system', content: `Respond with a single JSON object matching this JSON Schema:\n${JSON.stringify(opts.format)}` }, ...msgs];
        continue;
      }
      if (opts.format && b.includes('json_object') && responseFormat) { responseFormat = undefined; continue; }
      throw err;
    }
  }
}

const deployments = () => {
  const a = config.azureAi;
  return { chat: a.chatModel, fast: a.fastModel, embed: a.embedModel, vision: a.visionModel };
};

export const azureAi: LlmProvider = {
  name: 'azure',
  label: 'Azure AI Foundry',
  get endpoint() { return config.azureAi.endpoint; },
  get model() { return deployments(); },

  /** Deployments can't be listed with a data-plane key, so this reports the configured ones. */
  async models() {
    if (!config.azureAi.endpoint) return null;
    return [...new Set(Object.values(deployments()).filter(Boolean))];
  },

  async has(model: string) {
    return !!config.azureAi.endpoint && !!model;
  },

  async chat(model, messages, opts = {}) {
    const res = await chatRequest(model, messages, opts, false);
    const data = (await res.json()) as { choices: { message: { content: string | null } }[] };
    const text = data.choices?.[0]?.message?.content ?? '';
    return opts.format ? unfence(text) : text;
  },

  async *chatStream(model, messages) {
    const res = await chatRequest(model, messages, {}, true);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return;
        const chunk = JSON.parse(payload) as { choices?: { delta?: { content?: string | null } }[] };
        const piece = chunk.choices?.[0]?.delta?.content;
        if (piece) yield piece;
      }
    }
  },

  async embed(inputs: string[], _kind: EmbedKind) {
    const res = await post('/embeddings', { model: config.azureAi.embedModel, input: inputs });
    const data = (await res.json()) as { data: { index: number; embedding: number[] }[] };
    return data.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  },
};
