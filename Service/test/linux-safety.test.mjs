import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import sharp from 'sharp'
import {loadApprovals} from '../safety/portable.mjs'

// Exercise the exact portable path on any CI host, including the screening Mac.
const dir=mkdtempSync(join(tmpdir(),'newsman-covers-'))
process.on('exit',()=>rmSync(dir,{recursive:true,force:true}))
const jpeg=await sharp({create:{width:10,height:10,channels:3,background:'grey'}}).jpeg().toBuffer()
const id='safe-'+createHash('sha256').update(jpeg).digest('hex')
const file=join(dir,'covers',id)
const metadata={
  imageCredit:'File photo · Test · Photographer / Commons · CC0',
  imageSourceURL:'https://commons.wikimedia.org/wiki/File%3AExample.jpg'
}
mkdirSync(join(dir,'covers'))
writeFileSync(join(dir,'approved.json'),JSON.stringify({version:1,photos:[{id,...metadata}]}))
writeFileSync(file,jpeg)
process.env.NEWSMAN_PORTABLE_MEDIA='1'
process.env.NEWSMAN_APPROVED_DIR=dir
const {reviewEdition,readCover,checkSubmission}=await import('../safety.mjs')
const story={
  title:'Schools reopen after the holiday',summary:'Students returned to class.',body:'',
  source:'BBC News',url:'https://www.bbc.co.uk/news/test',ranking:{language:'en'},related:[]
}
const creator={title:'Lunchtime concerts begin on Friday',body:'A community group is organizing the first performance.'}
const post={...story,platform:'Bluesky',handle:'@reuters.com',source:'Reuters',url:'https://bsky.app/profile/reuters.com/post/abcde'}

test('headless reviews only matched publisher and public account items and never certify a claim',async()=>{
  const output=await reviewEdition([story,post,{...post,handle:'@random.com'},
    {...story,url:'https://bbc.co.uk.example.org/news/test'}, {...story,kind:'creator'},
    {...story,submittedBy:{}}, {...story,linkShared:true}, {...story,ranking:{language:'unknown'}},
    {...story,related:[{title:'Another report',source:'BBC News',url:'https://example.org'}]}])
  assert.equal(output.length,2)
  for(const {review} of output) {
    assert.equal(review.status,'uncertain')
    assert.equal(review.sourceStatus,'matched')
    assert.equal(review.safety,'passed')
    assert.equal(review.aligned,0)
    assert.equal(review.compared,0)
    assert.match(review.reason,/facts remain unverified/)
  }
  assert.equal(story.review,undefined)
})

test('headless text screening covers all rendered fields and cross-language risk combinations',async()=>{
  const blocked=[
    {title:'一宗儿童暴力案件'}, {summary:'色\u200b情'}, {summary:'schoolchildren',body:'遭遇袭击'},
    {body:'A 14-year-old was injured.'}, {title:'Crianças',summary:'foram agredidas'},
    {summary:'ＡＤＵＬＴ　ＶＩＤＥＯＳ'}, {imageCredit:'恐怖照片'}, {summary:'Graphic violence'},
    {related:[{...story,title:'图文包含血腥画面'}]}, {title:'Заголовок'}
  ]
  assert.deepEqual(await reviewEdition(blocked.map(input=>({...story,...input}))),[])
  assert.equal((await reviewEdition([{...story,title:'学生为社区种树',summary:'春日公益活动'}])).length,1)
})

test('portable media screening does not enable publishing without native moderation',async()=>{
  await assert.rejects(checkSubmission({...creator,title:'儿童暴力'}),{status:422})
  if(process.platform!=='darwin') await assert.rejects(checkSubmission(creator),{status:503})
})

test('only a provisioned JPEG with exact source, credit and digest survives, with no image requests',async()=>{
  let calls=0
  const request=async()=>{calls++;throw Error('Unexpected network access')}
  const item={...story,...metadata,imageURL:'https://upload.wikimedia.org/wikipedia/commons/test.jpg'}
  const output=await reviewEdition([item,{...item,imageURL:'https://unknown.example/photo'},
    {...item,imageCredit:'Different credit'}, {...item,imageSourceURL:'https://example.org'},
    {...item,imageURL:'/media/safe-'+'1'.repeat(64)}],{request})
  assert.equal(output[0].imageURL,'/media/'+id)
  assert.deepEqual(readCover(id),jpeg)
  for(const unavailable of output.slice(1)) {
    assert.equal(unavailable.imageURL,null)
    assert.equal(unavailable.imageSourceURL,null)
    assert.equal(unavailable.imageCredit,null)
  }
  writeFileSync(file,Buffer.from('bad bytes'))
  assert.equal(readCover(id),null)
  assert.equal((await reviewEdition([item],{request}))[0].imageURL,null)
  assert.equal(calls,0)
  assert.equal(loadApprovals(join(dir,'missing')).find(item),null)
  assert.equal(loadApprovals(join(dir,'missing')).has(id),false)
})
