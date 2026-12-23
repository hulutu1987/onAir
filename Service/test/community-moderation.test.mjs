import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { storyInput as localStory, RequestError } from '../inputs.mjs'
import { profileInput, storyInput, withImages, maxStoredImageBytes } from '../community/inputs.mjs'
import { moderate } from '../community/moderation.mjs'

const story = { title: 'Museum reopens', body: 'The museum opens at ten.', topic: '文化', format: 'short' }
test('local and cloud submissions accept each new category without merging Business into Finance',async()=>{
  for(const topic of ['财经','政治','金融','游戏','加密币','娱乐','动漫']) {
    assert.equal((await localStory({...story,topic})).topic,topic)
    assert.equal((await storyInput({...story,topic})).topic,topic)
  }
})
const profile = { name: 'Example Author', contact: 'X@example.COM', declaration: true }
const images = sharp({ create: { width: 960, height: 720, channels: 3, background: '#222299' } })
const jpeg = await images.clone().jpeg().toBuffer()
const png = await images.clone().png().toBuffer()
const png64 = png.toString('base64')
const rich = { ...story, pictures: [{ data: png64, caption: 'A photo' }] }
const reply = content => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] })
const ai = (run = () => reply('ALLOW')) => ({ AI: { run } })
const pictures = overrides => ({ IMAGES: {
  async info(stream) {
    const result = await sharp(await new Response(stream).arrayBuffer()).metadata()
    return { width: result.width, height: result.height, format: 'image/' + result.format }
  },
  input(stream) {
    return {
      transform({ width, height, fit }) {
        assert.equal(fit, 'scale-down')
        return {
          async output(options) {
            assert.equal(options.anim, false)
            assert.equal(options.format, 'image/jpeg')
            const data = await sharp(await new Response(stream).arrayBuffer())
              .resize(width, height, { fit: 'inside', withoutEnlargement: true })
              .jpeg({ progressive: true }).withExif({ IFD0: { ImageDescription: 'private thumbnail note' } }).toBuffer()
            return { response: () => new Response(Buffer.concat([data, Buffer.from('private trailer')]),
              { headers: { 'content-type': options.format } }) }
          }
        }
      }
    }
  },
  ...overrides
} })

test('cloud forms share validation with local clients, without requiring image services for text', async () => {
  assert.deepEqual(await storyInput(story), await localStory(story))
  await assert.rejects(storyInput({ ...story, body: 'a'.repeat(301) }), { status: 400 })
  await assert.rejects(storyInput({ ...story, pictures: Array(7).fill(rich.pictures[0]) }), { status: 400 })
  await assert.rejects(profileInput({ ...profile, declaration: false }), { status: 400 })
  await assert.rejects(profileInput({ ...profile, contact: 'no contact' }), { status: 400 })
  await assert.rejects(profileInput({ ...profile, avatar: png64 }), e => e instanceof RequestError && e.status === 503)
})

test('cloud pictures are re-encoded, bounded, decodable and free of thumbnail data and location metadata', async () => {
  const [account, post] = await Promise.all([
    withImages(pictures(), () => profileInput({ ...profile, avatar: jpeg.toString('base64') })),
    withImages(pictures(), () => storyInput(rich))
  ])
  assert.equal(account.contact, 'x@example.com')
  assert.equal(post.images[0].caption, 'A photo')
  for (const [image, width] of [[account.jpeg, 600], [post.images[0].jpeg, 960]]) {
    const metadata = await sharp(image).metadata()
    assert.equal(metadata.format, 'jpeg')
    assert.equal(metadata.width, width)
    assert.equal(metadata.exif, undefined)
    assert.ok(image.length <= maxStoredImageBytes && !image.includes('private'))
    await sharp(image).raw().toBuffer()
  }
})

test('the image processor refuses malformed, oversized, animated and unavailable images', async () => {
  for (const data of ['###', 'AAAA', 'abcd'.repeat(1_400_000)]) {
    await assert.rejects(storyInput({ ...story, pictures: [{ data }] }), { status: 400 })
  }
  const animated = Buffer.from(png)
  animated.write('acTL', 12)
  await assert.rejects(storyInput({ ...story, pictures: [{ data: animated.toString('base64') }] }), { status: 400 })
  for (const info of [{ width: 8000, height: 8000, format: 'image/jpeg' },
    { width: 10, height: 10, format: 'image/svg+xml' }]) {
    await assert.rejects(withImages(pictures({ info: () => info }), () => storyInput(rich)), { status: 400 })
  }
  const broken = pictures({ input() { throw new Error('sensitive internal error') } })
  await assert.rejects(withImages(broken, () => storyInput(rich)), e => e.status === 503 && !e.message.includes('sensitive'))
  const corrupt = pictures({ input: () => ({ transform: () => ({
    output: () => ({ response: () => new Response(jpeg.subarray(0, -20), { headers: { 'content-type': 'image/jpeg' } }) })
  }) }) })
  await assert.rejects(withImages(corrupt, () => storyInput(rich)), { status: 503 })
})

test('community policy screens text and captions before any AI call', async () => {
  let runs = 0
  const env = ai(() => { runs++; return reply('ALLOW') })
  for (const input of [
    { kind: 'comment', body: 'a teenager was attacked' },
    { kind: 'link', summary: 'ＰＯＲＮＯＧＲＡＰＨＹ' },
    { kind: 'creator', ...story, images: [{ caption: '恐怖照片', jpeg }] },
    { kind: 'creator', title: '儿童', body: '受虐待' },
    { kind: 'creator', ...story, images: [{}] }
  ]) await assert.rejects(moderate(env, input), { status: 422 })
  assert.equal(runs, 0)
})

test('private contact data and raw audio never enter model requests, all pictures must be approved', async () => {
  const payloads = []
  const env = ai((model, input) => { payloads.push(input); return reply('ALLOW') })
  const account = await moderate(env, { kind: 'creator', ...profile, title: profile.name, body: 'Profile photo',
    images: [{ jpeg }] })
  const comment = await moderate(env, { kind: 'comment', body: 'The museum is open.', voice: 'sensitive-voice',
    session: 'sensitive-session' })
  const storyReview = await moderate(env, { kind: 'creator', ...story, images: [{ jpeg }, { jpeg }] })
  assert.equal(payloads.length, 4)
  assert.ok(!/Example Author|example\.COM|sensitive/.test(JSON.stringify(payloads)))
  assert.ok(payloads.every(x => x.store === false))
  assert.equal(payloads[0].messages[1].content[1].image_url.url, 'data:image/jpeg;base64,' + jpeg.toString('base64'))
  assert.equal(account.sourceStatus, 'account')
  assert.equal(storyReview.status, 'uncertain')
  assert.equal(comment.sourceStatus, 'unverified')
  assert.equal(comment.safety, 'passed')
  let calls = 0
  await assert.rejects(moderate(ai(() => reply(calls++ ? 'BLOCK' : 'ALLOW')),
    { kind: 'creator', ...story, images: [{ jpeg }, { jpeg }] }), { status: 422 })
})

test('missing, failed, partial or ambiguous model responses prevent publishing', async () => {
  for (const env of [{}, ai(() => undefined), ai(() => { throw new Error('upstream secret') }),
    ai(() => reply('maybe')), ai(() => reply('ALLOW BLOCK')), ai(() => ({
      choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'ALLOW' } }]
    }))]) {
    await assert.rejects(moderate(env, { ...story, kind: 'creator' }), e => e.status === 503 && !e.message.includes('secret'))
  }
  await assert.rejects(moderate(ai(() => reply('BLOCK')), { ...story, kind: 'creator' }), { status: 422 })
})

test('high-detail pictures retry at a smaller size and cannot exceed the storage bound', async () => {
  for (const fallback of [true, false]) {
    const calls = []
    const binding = pictures({ input: () => ({
      transform({ width }) {
        calls.push(width)
        const bytes = fallback && width === 1440 ? jpeg : Buffer.alloc(maxStoredImageBytes + 1)
        return { output: () => ({ response: () => new Response(bytes, { headers: { 'content-type': 'image/jpeg' } }) }) }
      }
    }) })
    const story = withImages(binding, () => storyInput(rich))
    if (fallback) assert.ok((await story).images[0].jpeg.length <= maxStoredImageBytes)
    else await assert.rejects(story, { status: 413 })
    assert.deepEqual(calls, [2048, 1440])
  }
})

test('simultaneous upload requests never reuse another request’s image binding', async () => {
  const unavailable = pictures({ info() { throw new Error('quota exceeded') } })
  const ok = withImages(pictures(), () => storyInput({ ...story, pictures: [...rich.pictures, ...rich.pictures] }))
  const fail = withImages(unavailable, () => storyInput(rich))
  await assert.rejects(fail, { status: 503 })
  assert.equal((await ok).images.length, 2)
  await assert.rejects(storyInput(rich), { status: 503 })
})
