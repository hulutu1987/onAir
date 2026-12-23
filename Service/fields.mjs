import { Buffer } from 'node:buffer';
import { topicSlugs } from './topics.mjs';

export const topics = new Set(Object.keys(topicSlugs));
export const formats = new Map([['short', 300], ['medium', 1000], ['long', 2000]]);
export const maxImageBytes = 4 * 1024 * 1024;
const chars = new Intl.Segmenter('zh', { granularity: 'grapheme' });

export class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function check(condition, message, status = 400) {
  if (!condition) throw new RequestError(status, message);
}

export function field(raw, name, max, { multiline = false, optional = false } = {}) {
  check(typeof raw === 'string' && raw.isWellFormed() && raw.length < max * 64 + 1000, `Check the ${name}.`);
  const value = raw.trim();
  check((optional || value.length) && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u.test(value)
    && (multiline || !/[\r\n\t\u2028\u2029]/u.test(value)), `Check the ${name}.`);
  let count = 0;
  for (const _ of chars.segment(value)) check(++count <= max, `The ${name} can have up to ${max} characters.`);
  return value;
}

export function decodePhoto(data) {
  check(typeof data === 'string' && data.length <= Math.ceil(maxImageBytes / 3) * 4
    && /^[A-Za-z0-9+/]+={0,2}$/.test(data), 'Use a JPEG or PNG of up to 4 MB.');
  const buffer = Buffer.from(data, 'base64');
  check(buffer.length <= maxImageBytes &&
    (buffer[0] === 0xff && buffer[1] === 0xd8 || buffer[0] === 0x89 && buffer[1] === 0x50),
    'Use JPEG or PNG images.');
  return buffer;
}

// The platform supplies an image decoder. Keep all other submission checks identical.
export function formInputs(photo) {
  async function profileInput({ name, contact, avatar, declaration }) {
    check(declaration === true, 'Confirm that the name, photo and contact details are yours.');
    name = field(name, 'name', 60);
    check(/^[\p{L}\p{M} .·'’\-]+$/u.test(name) && (name.match(/\p{L}/gu) ?? []).length >= 2, 'Enter your full legal name.');
    contact = field(contact, 'contact details', 254);
    const phone = contact.replace(/[ ()-]/g, '');
    if (/^\+?\d{7,15}$/.test(phone)) contact = phone;
    else {
      check(/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(contact), 'Enter a valid email or phone number.');
      contact = contact.toLowerCase();
    }
    return { name, contact, jpeg: await photo(avatar, true) };
  }

  async function storyInput({ title, body, topic, format, pictures = [] }) {
    check(topics.has(topic) && formats.has(format), 'Choose a valid topic and story format.');
    title = field(title, 'title', 120);
    body = field(body, 'body', formats.get(format), { multiline: true });
    check(Array.isArray(pictures) && pictures.length <= 6, 'Too many images.');
    // Decode serially so a single post cannot allocate six full-sized pixel buffers at once.
    const images = [];
    for (const pic of pictures) {
      const caption = field(pic?.caption ?? '', 'caption', 150, { optional: true, multiline: true });
      images.push({ caption, jpeg: await photo(pic?.data) });
    }
    return { title, body, topic, format, images };
  }
  return { profileInput, storyInput };
}

export function excerpt(body) {
  const segments = [...chars.segment(body.replace(/\s+/gu, ' '))];
  return segments.slice(0, 120).map(s => s.segment).join('') + (segments.length > 120 ? '…' : '');
}
