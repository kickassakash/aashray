# Plan: Coverage assistant
- On `policy.issued`, ai splits the wording into a schedule chunk plus one chunk per section, embeds them with nomic-embed-text and stores vectors in its own SQLite db.
- Retrieval: cosine similarity in JS (a policy has ~6 chunks), keyword overlap if embeddings are unavailable.
- Answer: llama3.2:3b streamed as NDJSON: `sources`, then `token`s, then `done`.
