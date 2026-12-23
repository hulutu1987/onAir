import sharp from 'sharp';
import { RequestError, decodePhoto, formInputs } from './fields.mjs';
export { topics, formats, maxImageBytes, RequestError, check, field, excerpt } from './fields.mjs';

async function photo(data, avatar = false) {
  const buffer = decodePhoto(data);
  try {
    // Decode and re-encode every image. This strips EXIF (including GPS) and trailing files.
    const input = sharp(buffer, { limitInputPixels: 24_000_000 });
    const meta = await input.metadata();
    if (!['jpeg', 'png'].includes(meta.format) || (meta.pages ?? 1) !== 1) throw new Error();
    const side = avatar ? 600 : 2048;
    return await input.autoOrient().resize(side, side, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 86 }).toBuffer();
  } catch {
    throw new RequestError(400, 'Choose a JPEG or PNG photo up to 24 megapixels.');
  }
}

export const { profileInput, storyInput } = formInputs(photo);
