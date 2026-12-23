import {readFileSync} from 'node:fs';
export const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
export const visible = readFileSync(new URL('./visible.sql', import.meta.url), 'utf8');
