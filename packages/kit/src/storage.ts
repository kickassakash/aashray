import { createReadStream, existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Readable } from 'node:stream';
import { BlobServiceClient, type ContainerClient } from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import { config } from './config.ts';

/**
 * Object storage for document files (uploads and generated PDFs).
 *  - azure: Azure Blob Storage, one blob per document in AZURE_STORAGE_CONTAINER.
 *  - local: files under DATA_DIR/<service>/files (no cloud account needed).
 * Objects are addressed by a key (the document id). Older rows that stored an absolute
 * local path still work: only the last path segment is used as the key.
 */
export interface ObjectStore {
  readonly driver: 'azure' | 'local';
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Readable>;
  getBuffer(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

const keyOf = (keyOrPath: string) => basename(keyOrPath.replace(/\\/g, '/'));

function localStore(dir: string): ObjectStore {
  mkdirSync(dir, { recursive: true });
  const file = (k: string) => join(dir, keyOf(k));
  return {
    driver: 'local',
    async put(key, bytes) { writeFileSync(file(key), bytes); },
    async get(key) {
      const p = file(key);
      if (!existsSync(p)) throw new Error(`Object ${keyOf(key)} not found`);
      return createReadStream(p);
    },
    async getBuffer(key) {
      const chunks: Buffer[] = [];
      for await (const c of await this.get(key)) chunks.push(c as Buffer);
      return Buffer.concat(chunks);
    },
    async delete(key) { try { unlinkSync(file(key)); } catch { /* already gone */ } },
  };
}

async function azureStore(): Promise<ObjectStore> {
  const { connectionString, accountUrl, container } = config.storage.azure;
  let service: BlobServiceClient;
  if (connectionString) service = BlobServiceClient.fromConnectionString(connectionString);
  else if (accountUrl) service = new BlobServiceClient(accountUrl, new DefaultAzureCredential());
  else throw new Error('STORAGE_DRIVER=azure needs AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT_URL');
  const client: ContainerClient = service.getContainerClient(container);
  await client.createIfNotExists(); // private container: files are only served through the document service
  const blob = (k: string) => client.getBlockBlobClient(keyOf(k));
  return {
    driver: 'azure',
    async put(key, bytes, contentType) {
      await blob(key).uploadData(bytes, { blobHTTPHeaders: { blobContentType: contentType } });
    },
    async get(key) {
      const res = await blob(key).download();
      if (!res.readableStreamBody) throw new Error(`Object ${keyOf(key)} has no body`);
      return res.readableStreamBody as unknown as Readable;
    },
    async getBuffer(key) { return blob(key).downloadToBuffer(); },
    async delete(key) { await blob(key).deleteIfExists(); },
  };
}

/** Opens the configured store. `localDir` is used by the local driver only. */
export async function openStore(localDir: string): Promise<ObjectStore> {
  return config.storage.driver === 'azure' ? azureStore() : localStore(localDir);
}
