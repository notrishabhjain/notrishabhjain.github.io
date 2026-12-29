// The names that must never be published, as fingerprints. The list is kept in the private posts repository, because
// guesses could be tested against a public one. Looked for in PRIVATE_NAMES, then in ../blog next to this repository.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function privateNames(file = process.env.PRIVATE_NAMES || join(fileURLToPath(import.meta.url), '..', '..', '..', 'blog', 'private-names.json')) {
  if (!existsSync(file)) { console.error('The private list of names was not found. Clone the private blog repository next to this one, or set PRIVATE_NAMES to its private-names.json.'); process.exit(2); }
  const { hashes } = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(hashes) || !hashes.length || !hashes.every((h) => /^[0-9a-f]{64}$/.test(h))) { console.error('The private list of names cannot be read.'); process.exit(2); }
  return new Set(hashes);
}
