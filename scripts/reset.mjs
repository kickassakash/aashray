// Deletes all local databases and uploaded files so the next start re-seeds from scratch.
import { rmSync } from 'node:fs';
rmSync(new URL('../data', import.meta.url), { recursive: true, force: true });
console.log('Local data removed. Run npm run dev to start fresh.');
