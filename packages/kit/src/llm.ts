import { config } from './config.ts';
import { azureAi } from './azure-ai.ts';
import { ollama } from './ollama.ts';

/**
 * Provider-neutral LLM client. LLM_PROVIDER picks the backend:
 *  - azure:  Azure AI Foundry deployments (default when AZURE_AI_ENDPOINT is set)
 *  - ollama: local Ollama models
 * Callers use `llm.model.<role>` for the model/deployment name and `llm.has()` to decide
 * whether to fall back to rules.
 */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: string[]; // base64, for vision models
}

export interface ChatOptions {
  /** JSON Schema: forces structured JSON output. */
  format?: unknown;
  temperature?: number;
}

/** Some embedding models (nomic) want a task prefix; others ignore this. */
export type EmbedKind = 'query' | 'document';

export interface ModelRoles { chat: string; fast: string; embed: string; vision: string }

export interface LlmProvider {
  readonly name: 'azure' | 'ollama';
  readonly label: string;
  readonly endpoint: string;
  readonly model: ModelRoles;
  /** Available model names, or null when the backend is unreachable / not configured. */
  models(): Promise<string[] | null>;
  has(model: string): Promise<boolean>;
  chat(model: string, messages: ChatMessage[], opts?: ChatOptions): Promise<string>;
  chatStream(model: string, messages: ChatMessage[]): AsyncGenerator<string>;
  embed(inputs: string[], kind: EmbedKind): Promise<number[][]>;
}

export const llm: LlmProvider = config.llm.provider === 'azure' ? azureAi : ollama;
