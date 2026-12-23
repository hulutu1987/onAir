import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { checkSubmission, readCover, reviewEdition, unsafeText } from '../safety.mjs'
import { root, binary } from '../safety/setup.mjs'

const mac = process.platform==='darwin' && existsSync(binary)
const native = {skip:mac?false:'Run node safety/setup.mjs on macOS to run on-device checks'}
const photos = {skip:mac && existsSync(join(root,'group1-shard1of1'))?false:'Install image screening with node safety/setup.mjs'}
const sample = {title:'The town fountain reopens on Friday',body:'The local arts group raised funds to repair the old fountain.'}
const feed = {...sample,source:'BBC News',url:'https://www.bbc.co.uk/news/1'}
const poster = () => sharp(Buffer.from('<svg width="1024" height="300" xmlns="http://www.w3.org/2000/svg"><rect fill="white" width="1024" height="300"/><text x="80" y="180" font-size="86" fill="black">EXPLICIT CONTENT</text></svg>')).jpeg().toBuffer()
const safePhoto = readFileSync(new URL('./fixtures/safe-image.jpg',import.meta.url))

test('dangerous text in headlines, body, captions, comments and quoted links is withheld before publication', async () => {
  for (const blocked of ['儿童暴力','未成年學生被毆打','child abuse','a teenager was attacked','terrorist propaganda',
    'graphic violence','ＰＯＲＮＯＧＲＡＰＨＹ','色\u200b情','P.O.R.N.','adult videos']) assert.equal(unsafeText(blocked),true,blocked)
  assert.equal(unsafeText('Children planting flowers in the community garden.'),false)
  for (const data of [
    {title:'儿童暴力'}, {kind:'comment',body:'graphic images of gore'}, {kind:'link',summary:'色情'},
    {images:[{caption:'恐怖照片',jpeg:safePhoto}]}
  ]) await assert.rejects(checkSubmission({...sample,...data}), {status:422})
  assert.deepEqual(await reviewEdition([{...feed,related:[{title:'儿童暴力'}]}]),[])
  assert.equal(readCover('../../safety.mjs'),null)
})

test('source and cross-coverage checks never certify the underlying claim',native,async () => {
  const second={title:feed.title,source:'The Hindu',url:'https://www.thehindu.com/story'}
  const network={...sample,url:'https://bsky.app/profile/reuters.com/post/3n56gr5kyw62k',source:'Reuters',handle:'@reuters.com',platform:'Bluesky'}
  const input=[{...feed,related:[second]}, {...feed,url:'https://bbc.co.uk.example.org/story'}, network,
    {...network,handle:'@wrong.com'}, {...feed,related:[{...second,title:'A record-breaking solar eclipse was observed by scientists.'}]}]
  const result=await reviewEdition(input,{photos:false})
  const [media,impostor,account,spoof,mismatch]=result.map(entry=>entry.review)
  assert.equal(media.sourceStatus,'matched')
  assert.equal(media.aligned,1)
  assert.equal(media.status,'uncertain')
  assert.equal(impostor.sourceStatus,'unverified')
  assert.equal(account.sourceStatus,'matched')
  assert.equal(spoof.sourceStatus,'unverified')
  assert.equal(mismatch.status,'flagged')
  assert.ok(result.every(entry=>entry.review.reason.includes('remain unverified')))
  assert.equal(input[0].review,undefined)
  const creator=await checkSubmission({...sample,kind:'creator'})
  assert.equal(creator.sourceStatus,'account')
  assert.equal(creator.safety,'passed')
  const link=await checkSubmission({...network,kind:'link'})
  assert.equal(link.sourceStatus,'unverified')
})

test('real image, OCR and language screening rejects a text poster and corrupt data',photos, async () => {
  const input={...sample,images:[{jpeg:safePhoto,caption:'An illustration of planet Earth'}]}
  assert.equal((await checkSubmission(input)).safety,'passed')
  await assert.rejects(checkSubmission({...input,images:[{jpeg:await poster()}]}),{status:422})
  await assert.rejects(checkSubmission({...input,images:[{jpeg:Buffer.from('bad image bytes')}]}),{status:503})
})

test('only the screened copy of an allowed remote cover can be served',photos, async () => {
  const article={...feed,imageSourceURL:'https://commons.wikimedia.org/wiki/File:World.jpg',imageCredit:'File photo · CC0',
    imageURL:'https://upload.wikimedia.org/wikipedia/commons/test-earth.jpg'}
  const blocked=await poster()
  let calls=0
  const [valid,missing,invalid,offsite]=await reviewEdition([
    article,{...article,imageURL:article.imageURL+'-missing'}, {...article,imageURL:article.imageURL+'-poster'},
    {...article,imageURL:'https://upload.wikimedia.org.example.org/images.jpg'}
  ], {request:async (url,options)=>{
    calls++
    assert.equal(options.redirect,'error')
    if(url.endsWith('-missing')) throw Error()
    return new Response(url.endsWith('-poster')?blocked:safePhoto)
  }})
  assert.equal(calls,3)
  assert.match(valid.imageURL,/^\/media\/safe-[0-9a-f]{64}$/)
  const bytes=readCover(valid.imageURL.slice('/media/'.length))
  assert.equal((await sharp(bytes).metadata()).format,'jpeg')
  for (const row of [missing,invalid,offsite]) {
    assert.equal(row.imageURL,null)
    assert.equal(row.imageSourceURL,null)
    assert.equal(row.imageCredit,null)
  }
})
