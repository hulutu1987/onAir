import { AsyncLocalStorage } from 'node:async_hooks'
import { Buffer } from 'node:buffer'
import { check, decodePhoto, formInputs, RequestError } from '../fields.mjs'
export { topics, formats, maxImageBytes, RequestError, check, field, excerpt } from '../fields.mjs'

// Every request gets its own binding, including when different users upload concurrently.
const images = new AsyncLocalStorage()
export const withImages = (env, work) => images.run(env?.IMAGES, work)
export const maxStoredImageBytes = 1_800_000
const invalid = 'Choose a JPEG or PNG photo up to 24 megapixels.'
const unavailable = () => new RequestError(503, 'Photo processing is unavailable. Nothing was posted. Please try again later.')

function checkPNG(bytes) {
  check(bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', invalid)
  // Cloudflare can extract the first frame of APNG. Don't silently replace an animation.
  for (let pos = 8; pos + 12 <= bytes.length;) {
    const type = bytes.toString('ascii', pos + 4, pos + 8)
    check(type !== 'acTL', invalid)
    if (type === 'IDAT') return
    pos += bytes.readUInt32BE(pos) + 12
  }
  throw new RequestError(400, invalid)
}

// Never persist the original upload. Strip optional metadata from the transformed
// JPEG too, including EXIF location, embedded previews, XMP, comments and trailers.
function sanitizedJPEG(bytes, side) {
  const verify = valid => { if (!valid) throw unavailable() }
  verify(bytes[0] === 255 && bytes[1] === 216)
  const segments = [bytes.subarray(0, 2)]
  let frame = false, scan = false
  for (let pos = 2; pos + 1 < bytes.length;) {
    verify(bytes[pos++] === 255)
    while (bytes[pos] === 255) pos++
    const marker = bytes[pos++]
    const start = pos - 2
    if (marker === 217) {
      verify(scan)
      segments.push(bytes.subarray(start, pos))
      return Buffer.concat(segments)
    }
    verify(pos + 2 <= bytes.length)
    const length = bytes.readUInt16BE(pos)
    verify(length >= 2 && pos + length <= bytes.length)
    if (marker === 192 || marker === 193 || marker === 194) {
      verify(!frame && length >= 8)
      const height = bytes.readUInt16BE(pos + 3), width = bytes.readUInt16BE(pos + 5)
      verify(height && width && height <= side && width <= side)
      frame = true
    }
    pos += length
    if (marker >= 224 && marker <= 239 || marker === 254) continue
    if (marker === 218) {
      verify(frame)
      // Preserve the encoded scan verbatim, including byte stuffing and restart markers.
      const first = pos
      while (pos < bytes.length) {
        pos = bytes.indexOf(255, pos)
        verify(pos >= 0)
        const next = bytes[pos + 1]
        if (next !== 0 && !(next >= 208 && next <= 215)) break
        pos += 2
      }
      verify(pos > first)
      scan = true
    }
    segments.push(bytes.subarray(start, pos))
  }
  throw unavailable()
}

export function publisherJPEG(env, bytes) {
  return withImages(env, () => photo(bytes,false,true))
}

async function photo(data, avatar = false, cover = false) {
  const bytes = cover ? data : decodePhoto(data)
  if (bytes[0] === 137) checkPNG(bytes)
  const api = images.getStore()
  if (!api) throw unavailable()
  try {
    const { width, height, format } = await api.info(new Response(bytes).body)
    const supported = cover ? /^(?:image\/)?(?:jpe?g|png|webp|avif)$/i : /^(?:image\/)?(?:jpe?g|png)$/i
    check(supported.test(format) &&
      Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
      width * height <= 24_000_000, invalid)
    if (cover) check(width >= 200 && height >= 110 && width/height >= 0.45 && width/height <= 3, invalid)
    for (const [side, quality] of cover ? [[900,78]] : avatar ? [[600, 86]] : [[2048, 86], [1440, 74]]) {
      const result = await api.input(new Response(bytes).body)
        .transform({ width: side, height: side, fit: 'scale-down', background: '#ffffff' })
        .output({ format: 'image/jpeg', quality, anim: false, background: '#ffffff' })
      const response = result.response()
      if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/jpeg') throw unavailable()
      const encoded = Buffer.from(await response.arrayBuffer())
      if (encoded.length <= maxStoredImageBytes) return sanitizedJPEG(encoded, side)
    }
    throw new RequestError(413, 'Reduce the image size and try again.')
  } catch (error) {
    if (error instanceof RequestError) throw error
    if (error?.code === 9412) throw new RequestError(400, invalid)
    throw unavailable()
  }
}

export const { profileInput, storyInput } = formInputs(photo)
