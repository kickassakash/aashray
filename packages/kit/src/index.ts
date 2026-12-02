export * from './config.ts';
export * from './log.ts';
export * from './db.ts';
export * from './contracts.ts';
export * from './bus.ts';
export * from './service.ts';
export * from './llm.ts';
export * from './ollama.ts';
export * from './azure-ai.ts';
export * from './storage.ts';
export * from './jwt.ts';
export * from './requirements.ts';

export const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
export const money = (n: number) => Math.round(n * 100) / 100;
export { z } from 'zod';
