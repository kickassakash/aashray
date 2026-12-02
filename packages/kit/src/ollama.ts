import { config } from './config.ts';
import type { ChatMessage, ChatOptions, EmbedKind, LlmProvider } from './llm.ts';

/**
 * Thin client for the local Ollama REST API (no SDK, no API key).
 * Small models are used so several can stay loaded at once (OLLAMA_MAX_LOADED_MODELS).
 */
async function post(path: string, body: unknown, timeoutMs = 120_000) {
  const res = await fetch(`${config.ollama.url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Ollama ${path} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}

export const ollama: LlmProvider = {
  name: 'ollama',
  label: 'Ollama',
  get endpoint() { return config.ollama.url; },
  get model() {
    const o = config.ollama;
    return { chat: o.chatModel, fast: o.fastModel, embed: o.embedModel, vision: o.visionModel };
  },

  /** Lists installed model names, or null when Ollama is not running. */
  async models(): Promise<string[] | null> {
    try {
      const res = await fetch(`${config.ollama.url}/api/tags`, { signal: AbortSignal.timeout(2000) });
      const data = (await res.json()) as { models: { name: string }[] };
      return data.models.map((m) => m.name);
    } catch {
      return null;
    }
  },

  async has(model: string) {
    const list = await this.models();
    if (!list || !model) return false;
    const want = model.includes(':') ? model : `${model}:latest`;
    return list.includes(want) || list.includes(model);
  },

  /** One-shot chat. Pass `format` (a JSON Schema) to force structured output. */
  async chat(model: string, messages: ChatMessage[], opts: ChatOptions = {}) {
    const res = await post('/api/chat', {
      model,
      messages,
      stream: false,
      format: opts.format,
      keep_alive: config.ollama.keepAlive,
      options: { temperature: opts.temperature ?? 0.2 },
    });
    const data = (await res.json()) as { message: { content: string } };
    return data.message.content;
  },

  /** Streaming chat: yields text chunks as the model writes them. */
  async *chatStream(model: string, messages: ChatMessage[]) {
    const res = await post('/api/chat', {
      model,
      messages,
      stream: true,
      keep_alive: config.ollama.keepAlive,
      options: { temperature: 0.2 },
    });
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
        if (!line) continue;
        const chunk = JSON.parse(line) as { message?: { content: string }; done: boolean };
        if (chunk.message?.content) yield chunk.message.content;
      }
    }
  },

  /** nomic-embed-text expects task prefixes on its inputs. */
  async embed(inputs: string[], kind: EmbedKind): Promise<number[][]> {
    const prefix = kind === 'query' ? 'search_query: ' : 'search_document: ';
    const res = await post('/api/embed', { model: config.ollama.embedModel, input: inputs.map((s) => prefix + s), keep_alive: config.ollama.keepAlive });
    const data = (await res.json()) as { embeddings: number[][] };
    return data.embeddings;
  },
};
