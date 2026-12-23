import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CommunityStore } from './model.mjs';

const defaultFile = fileURLToPath(new URL('./data/news.sqlite', import.meta.url));

export class Store extends CommunityStore {
  constructor(file = process.env.FIELDNEWS_DB || defaultFile) {
    if (file !== ':memory:') mkdirSync(dirname(file), { mode: 0o700, recursive: true });
    super(new DatabaseSync(file));
  }
}
