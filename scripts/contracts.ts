// Writes contracts/events/<type>.schema.json from the zod event contracts in packages/kit.
import { mkdirSync, writeFileSync } from 'node:fs';
import { z, Events } from '@insurehub/kit';

const dir = new URL('../contracts/events/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const [type, schema] of Object.entries(Events)) {
  const json = { $id: `insurehub/events/${type}`, title: type, ...z.toJSONSchema(schema) };
  writeFileSync(new URL(`${type}.schema.json`, dir), JSON.stringify(json, null, 2) + '\n');
}
console.log(`Wrote ${Object.keys(Events).length} event schemas to contracts/events/`);
