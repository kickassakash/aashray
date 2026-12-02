// Copies documents stored on local disk (DATA_DIR/document/files) into Azure Blob Storage.
// Safe to re-run: blobs are overwritten with the same bytes. Local files are left in place.
//   npm run storage:migrate
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config, openStore } from '@insurehub/kit';

if (config.storage.driver !== 'azure') {
  console.log('✗ Azure Blob Storage is not configured. Set AZURE_STORAGE_CONNECTION_STRING or AZURE_STORAGE_ACCOUNT_URL in .env first.');
  process.exit(1);
}
const dbFile = join(config.dataDir, 'document', 'document.db');
const filesDir = join(config.dataDir, 'document', 'files');
if (!existsSync(dbFile)) {
  console.log(`Nothing to migrate: ${dbFile} does not exist.`);
  process.exit(0);
}

const store = await openStore(filesDir);
const db = new DatabaseSync(dbFile);
const rows = db.prepare('select id, mime_type, path from documents').all() as { id: string; mime_type: string; path: string }[];
let copied = 0, missing = 0;
for (const r of rows) {
  const local = join(filesDir, basename(r.path.replace(/\\/g, '/')));
  if (!existsSync(local)) { missing++; console.log(`  ! ${r.id}: no local file`); continue; }
  await store.put(r.path, readFileSync(local), r.mime_type);
  copied++;
}
// New rows store just the key; normalise old absolute paths too.
db.prepare(`update documents set path = id where path <> id`).run();
db.close();
console.log(`✓ Copied ${copied} file(s) to container "${config.storage.azure.container}"${missing ? `, ${missing} missing locally` : ''}.`);
