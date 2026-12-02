import { createHash } from 'node:crypto';
import { llm, type ChatMessage, type Db } from '@insurehub/kit';

/**
 * Guardrails around every model call:
 *  - PII is replaced with tokens before the prompt leaves this service, then restored.
 *  - Every call is logged with feature, model, latency and an input hash (GET /log).
 */
export function scrub(text: string, names: string[] = []) {
  const map = new Map<string, string>();
  let n = 0;
  const token = (kind: string, value: string) => {
    for (const [k, v] of map) if (v === value) return k;
    const k = `[${kind}_${++n}]`;
    map.set(k, value);
    return k;
  };
  let out = text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, (m) => token('EMAIL', m))
    .replace(/(?<!\d)(?:\+91[\s-]?)?[6-9]\d{9}(?!\d)/g, (m) => token('PHONE', m))
    .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, (m) => token('PAN', m))
    .replace(/\b\d{4}\s?\d{4}\s?\d{4}\b/g, (m) => token('ID', m));
  for (const name of names.filter((x) => x && x.length > 2)) out = out.split(name).join(token('NAME', name));
  return {
    text: out,
    restore: (s: string) => {
      let r = s;
      for (const [k, v] of map) r = r.split(k).join(v);
      return r;
    },
  };
}

export async function logCall(db: Db, feature: string, model: string, input: string, output: unknown, ms: number, ok: boolean) {
  const inputHash = createHash('sha256').update(input).digest('hex').slice(0, 16);
  await db.query('insert into ai_calls (feature, model, input_hash, output, ms, ok) values ($1,$2,$3,$4,$5,$6)', [
    feature, model, inputHash, JSON.stringify(output).slice(0, 4000), ms, ok,
  ]);
}

/** Chat with timing + logging; returns null when the LLM backend or the model is unavailable. */
export async function tryChat(db: Db, feature: string, model: string, messages: ChatMessage[], format?: unknown) {
  const t = Date.now();
  try {
    const text = await llm.chat(model, messages, { format });
    await logCall(db, feature, model, JSON.stringify(messages.map((m) => m.content)), text, Date.now() - t, true);
    return text;
  } catch (err) {
    await logCall(db, feature, model, JSON.stringify(messages.map((m) => m.content)), { error: String(err) }, Date.now() - t, false);
    return null;
  }
}
