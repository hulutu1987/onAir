import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {Accounts} from '../community/accounts.mjs'
import {Library} from '../community/library.mjs'
import {administer} from '../community/admin.mjs'
import {makeServer} from '../server.mjs'
import {rateStory,sendRatings,pendingRatings} from '../ratings.mjs'
import {acceptRatings,recentRatings,readerScores} from '../trends/ratings.mjs'
import {analyze} from '../trends/engine.mjs'
import {rankNews} from '../feeds/rank.mjs'
import {feedVideo,validVideo} from '../feeds/video.mjs'
import {articleID} from '../feeds/parse.mjs'
import {inspectMP4,maxVideoBytes} from '../mp4.mjs'
import {uploadVideo,submitVideo,readVideo,cleanVideos} from '../videos.mjs'

const video=readFileSync(new URL('fixtures/onair-solid-1s.mp4',import.meta.url))
const content=video.toString('base64')
const draft={title:'A local report',topic:'科技',body:'Open for visitors today.',format:'short',images:[],review:{safety:'passed'}}
function fixture(t){
  const db=new DatabaseSync(':memory:'),s=new Accounts(db),library=new Library(s)
  const trends=new DatabaseSync(':memory:')
  const rpc={ratings:rows=>acceptRatings(trends,rows)}
  t.after(()=>{db.close();trends.close()})
  function reader(verified=true){
    const {token}=s.session(),id=s.identify('Bearer '+token)
    if(verified){
      s.profile(id,{name:'Test Author',contact:id+'@example.invalid',jpeg:Buffer.from('portrait')})
      s.review(db.prepare('SELECT submissionID FROM profiles WHERE userID=?').get(id).submissionID,true)
    }
    return {token,id}
  }
  return {db,s,trends,rpc,library,reader,author:reader(),other:reader(false)}
}
test('RSS extracts only a publisher-selected player and suppresses publisher opt-outs',()=>{
  const enclosure={'@_type':'video/mp4','@_url':'http://video.euronews.com/mp4/EX/01/media.mp4'}
  const clip=feedVideo({enclosure},'Africanews')
  assert.ok(validVideo(clip,'Africanews'))
  assert.ok(clip.url.startsWith('https:'))
  assert.equal(feedVideo({copyright:'All rights reserved',enclosure},'Africanews'),undefined)
  assert.equal(feedVideo({enclosure,description:'<div data-nosnippet>Preview</div>'},'Africanews'),undefined)
  const iframe='<iframe src="https://www.youtube.com/embed/blvm-NcYuoA?feature=oembed"></iframe>'
  assert.equal(feedVideo({description:iframe},'NASA')?.url,'https://www.youtube-nocookie.com/embed/blvm-NcYuoA')
  assert.equal(feedVideo({description:'<a href="https://www.youtube.com/watch?v=blvm-NcYuoA">Review</a>'},'NASA'),undefined)
  assert.equal(feedVideo({description:iframe.replace('.com/', '.com.invalid/')},'NASA'),undefined)
  assert.equal(feedVideo({description:'<div data-nosnippet>'+iframe+'</div>'},'NASA'),undefined)
  assert.equal(feedVideo({description:"&lt;video src='https://video.cgtn.com/news/xyz/2026/path/clip.m3u8'&gt;"},'CGTN')?.kind,'hls')
  for(const invalid of [{...clip,secret:'x'},{...clip,url:clip.url+'?token=x'},{...clip,kind:'constructor'},{...clip,url:'https://video.euronews.com@site.invalid/mp4/abc/1.mp4'}])
    assert.equal(validVideo(invalid,'Africanews'),false)
  assert.equal(validVideo(clip,'NASA'),false)
})
test('MP4 parser requires AVC, single internal references, valid clocks, samples and bounded lengths',()=>{
  assert.equal(inspectMP4(Buffer.from(video)),1)
  for(const [type,offset,mutate] of [
    ['avc1',0,(b,p)=>b.write('hvc1',p)],['mvhd',20,(b,p)=>b.writeUInt32BE(999999999,p)],
    ['mdhd',20,(b,p)=>b.writeUInt32BE(999999999,p)],['url ',4,(b,p)=>b.writeUInt32BE(0,p)],
    ['stsc',12,(b,p)=>b.writeUInt32BE(2,p)],['stsc',20,(b,p)=>b.writeUInt32BE(2,p)],
    ['stco',12,(b,p)=>b.writeUInt32BE(b.indexOf('moov')-5,p)],
    ['stco',12,(b,p)=>b.writeUInt32BE(1,p)],['stts',16,(b,p)=>b.writeUInt32BE(999999,p)],
    ['stsd',8,(b,p)=>b.writeUInt32BE(9,p)]]){
    const b=Buffer.from(video),pos=b.indexOf(type)
    assert.ok(pos>=0);mutate(b,pos+offset)
    assert.throws(()=>inspectMP4(b),e=>e.status===422)
  }
  for(const b of [video.subarray(0,25),Buffer.alloc(0),Buffer.alloc(maxVideoBytes+1),Buffer.alloc(48,255)])
    assert.throws(()=>inspectMP4(b),e=>[422,413].includes(e.status))
})
test('clip id survives same-account sync, remains private and expires only after the draft is gone',t=>{
  const {s,db,library,author,reader,other}=fixture(t)
  assert.throws(()=>uploadVideo(s,other.id,content),e=>e.status===403)
  const clip=uploadVideo(s,author.id,content)
  assert.deepEqual(uploadVideo(s,author.id,content),clip)
  const doc={title:'',topic:'游戏',body:'',format:'short',pictures:[],country:'',autoFormat:true,videoID:clip.id}
  const patch=(uid,draft,baseDraftVersion=0)=>library.patch(uid,{operationID:randomUUID(),deviceID:randomUUID(),draft,baseDraftVersion})
  assert.throws(()=>patch(other.id,doc))
  patch(author.id,doc)
  const linked=s.identify('Bearer '+s.redeem(reader(false).id,s.issue(author.id).code,'test').token)
  assert.deepEqual(library.snapshot(linked).draft,doc)
  assert.throws(()=>readVideo(s,other.id,clip.id))
  assert.equal(readVideo(s,linked,clip.id).body.length,video.length)
  patch(linked,null,1)
  db.exec('UPDATE nm_videos SET staged=1 WHERE staged IS NOT NULL')
  cleanVideos(db)
  assert.throws(()=>readVideo(s,author.id,clip.id))
  assert.equal(db.prepare('SELECT count(*) AS n FROM nm_video_parts').get().n,0)
})
test('moderation precedes visibility, images and points; blocked or removed reports cannot leak videos',t=>{
  const {s,author,other,db}=fixture(t)
  const {id}=uploadVideo(s,author.id,content)
  const jpeg=Buffer.alloc(610000,17)
  assert.throws(()=>submitVideo(s,author.id,id,{...draft,review:{}}))
  assert.ok(submitVideo(s,author.id,id,{...draft,images:[{caption:'Public square',jpeg}]}).pendingVideo)
  assert.throws(()=>submitVideo(s,author.id,id,draft))
  assert.equal(s.me(author.id).points,0)
  assert.equal(s.feed(other.id).stories.length,0)
  assert.throws(()=>readVideo(s,other.id,id))
  assert.equal(administer(s,{action:'list'}).videos.length,1)
  assert.equal(administer(s,{action:'inspect-video',id}).duration,1)
  const {storyID}=administer(s,{action:'approve-video',id})
  assert.throws(()=>administer(s,{action:'approve-video',id}))
  assert.equal(s.story(other.id,storyID).video.url,'/videos/'+id)
  assert.equal(s.me(author.id).points,50)
  assert.deepEqual(Buffer.from(db.prepare('SELECT jpeg FROM photos').get().jpeg),jpeg)
  assert.equal(readVideo(s,other.id,id).status,200)
  s.block(other.id,author.id,true)
  assert.throws(()=>readVideo(s,other.id,id))
  s.remove(storyID,author.id)
  assert.throws(()=>readVideo(s,author.id,id))
  assert.equal(s.me(author.id).points,0)
})
test('decline or account deletion never publishes an attachment',t=>{
  const {s,author,db,other}=fixture(t)
  const {id}=uploadVideo(s,author.id,content)
  submitVideo(s,author.id,id,draft)
  administer(s,{action:'reject-video',id})
  assert.throws(()=>administer(s,{action:'approve-video',id}))
  assert.throws(()=>readVideo(s,other.id,id))
  s.deleteAccount(author.id)
  assert.equal(db.prepare('SELECT count(*) AS n FROM nm_video_parts').get().n,0)
})
test('HTTP upload, private access, byte-range seek, review and rating use the mobile wire format',async t=>{
  const {s,author,other}=fixture(t)
  const app=makeServer(s,{moderate:async()=>draft.review})
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve))
  t.after(()=>app.close())
  const call=(path,who=author,payload=null,headers={})=>fetch('http://127.0.0.1:'+app.address().port+path,{
    method:payload?'POST':'GET',body:payload?JSON.stringify(payload):undefined,
    headers:{Authorization:'Bearer '+who.token,'Content-Type':'application/json',...headers}})
  const clip=await (await call('/videos',author,{data:content})).json()
  assert.ok(clip.id)
  assert.equal((await call(clip.url,other)).status,404)
  for(const [range,size] of [['bytes=-16',16],['bytes=0-3',4],['bytes=1-',video.length-1],['bytes=90000-',0],['bytes=5-4',0],['bytes=0-4,6-10',0]]){
    const response=await call(clip.url,author,null,{Range:range})
    assert.equal(response.status,size?206:416)
    assert.equal((await response.arrayBuffer()).byteLength,size)
    assert.ok(response.headers.get('cache-control').includes('no-store'))
  }
  const result=await (await call('/stories',author,{...draft,videoID:clip.id})).json()
  assert.deepEqual(result,{pendingVideo:true,id:clip.id})
  const {storyID}=administer(s,{action:'approve-video',id:clip.id})
  assert.equal((await call(clip.url,other)).status,200)
  const url='/stories/'+storyID+'/rating'
  assert.equal((await call(url,author,{score:10})).status,403)
  assert.equal((await call(url,other,{score:11})).status,400)
  assert.deepEqual(await (await call(url,other,{score:9})).json(),{average:9,count:1,mine:9})
})
test('canonical repost, self-exclusion, one score per reader, quality limited to verified distinct readers',t=>{
  const {s,author,reader,other}=fixture(t)
  const story=s.publish(author.id,draft)
  const contributors=[reader(),reader(),reader()]
  const copy=s.repost(contributors[0].id,story.id)
  for(const invalid of [11,0,4.1,null,NaN,'6'])assert.throws(()=>rateStory(s,other.id,story.id,invalid))
  assert.throws(()=>rateStory(s,author.id,copy.id,10))
  rateStory(s,other.id,copy.id,1)
  rateStory(s,other.id,story.id,2)
  for(const r of contributors.slice(0,2))rateStory(s,r.id,story.id,10)
  assert.equal(s.me(author.id).pointBreakdown.quality,0)
  rateStory(s,contributors[2].id,story.id,10)
  assert.deepEqual(s.story(other.id,copy.id).rating,{average:8,count:4,mine:2})
  assert.equal(s.story(author.id,story.id).rating.mine,null)
  assert.equal(s.me(author.id).pointBreakdown.quality,20)
  assert.equal(s.me(author.id).points,70)
  rateStory(s,contributors[2].id,story.id,1)
  assert.equal(s.me(author.id).pointBreakdown.quality,8)
  s.deleteAccount(contributors[2].id)
  assert.equal(s.me(author.id).pointBreakdown.quality,0)
  assert.equal(s.story(other.id,copy.id).rating.count,3)
})
test('rating transport retries, prevents stale acknowledgements and handles deletion without reader fields',async t=>{
  const {s,author,other,db,trends,rpc}=fixture(t)
  const story=s.publish(author.id,draft)
  rateStory(s,other.id,story.id,9)
  assert.ok(pendingRatings(db))
  await assert.rejects(sendRatings(s,{ratings(){throw new Error('offline')}}))
  let old
  await sendRatings(s,{ratings(rows){
    old=rows
    assert.deepEqual(Object.keys(rows[0]).sort(),['at','count','id','seq','topic','total','windows'])
    rateStory(s,other.id,story.id,1)
    return true
  }})
  assert.ok(pendingRatings(db))
  await sendRatings(s,rpc)
  assert.equal(pendingRatings(db),false)
  assert.ok(acceptRatings(trends,old))
  assert.equal(recentRatings(trends,Date.now())[0].total,1)
  assert.equal(acceptRatings(trends,[{...old[0],total:11}]),false)
  s.deleteAccount(other.id)
  await sendRatings(s,rpc)
  acceptRatings(trends,old)
  assert.equal(recentRatings(trends,Date.now()).length,0)
})
test('reader signals lift and lower equally fresh news, including capped topic effects from originals',()=>{
  const now=Date.now(),topic='科技'
  const articles=['Orbit observatory sees new nebula','Solar racing competition finishes today'].map((title,i)=>{
    const url='https://www.nasa.gov/press/'+i
    return {id:articleID(url),url,title,summary:'Science',source:'NASA',date:now-1000,topic,region:'全球',publishedAt:new Date(now-1000).toISOString()}
  })
  const rows=articles.map((x,i)=>({id:x.id,topic,n:50,total:i?500:50,at:now}))
  const {rankings}=analyze(articles,{}, {},now,undefined,[],rows)
  const boosts=new Map(rankings.map(({id,readerBoost})=>[id,{readerBoost}]))
  assert.ok(boosts.get(articles[0].id).readerBoost<0)
  assert.ok(boosts.get(articles[1].id).readerBoost>0)
  assert.equal(rankNews(articles,now,160,boosts)[0].id,articles[1].id)
  const f=readerScores([{id:'post-'+randomUUID(),topic,n:1000,total:10000,at:now}],now)
  assert.ok(f(articles[0])>0&&f(articles[0])<1)
  assert.equal(f({...articles[0],topic:'生活'}),0)
})

test('a new score never revives older scores in the ranking or erases the public average',async t=>{
  const {s,author,other,reader,db,rpc,trends}=fixture(t)
  const story=s.publish(author.id,draft)
  rateStory(s,other.id,story.id,10)
  db.prepare('UPDATE nm_ratings SET updatedAt=?').run(Date.now()-14*86400000)
  rateStory(s,reader(false).id,story.id,1)
  assert.equal(s.story(author.id,story.id).rating.average,5.5)
  await sendRatings(s,rpc)
  const rows=recentRatings(trends,Date.now())
  assert.equal(rows[0].n,1)
  assert.equal(rows[0].total,1)
  assert.ok(readerScores(rows,Date.now())(story)<0)
  const now=Date.now()
  rows[0].windows.push([now-6*86400000,3,30])
  assert.ok(readerScores(rows,now)(story)<0)
  assert.equal(recentRatings(trends,now+8*86400000).length,0)
})

test('restoring a prior manuscript reuses its private video without losing or altering the public copy',t=>{
  const {s,db,author,other,library}=fixture(t)
  const {id}=uploadVideo(s,author.id,content)
  const doc={title:'Draft',topic:'游戏',body:'',format:'short',pictures:[],country:'',autoFormat:true,videoID:id}
  const save=(draft,baseDraftVersion)=>library.patch(author.id,{draft,baseDraftVersion,deviceID:randomUUID(),operationID:randomUUID()})
  save(doc,0)
  save({...doc,videoID:null},1)
  assert.equal(library.snapshot(author.id).history[0].draft.videoID,id)
  submitVideo(s,author.id,id,draft)
  const {storyID}=administer(s,{action:'approve-video',id})
  const next=submitVideo(s,author.id,id,{...draft,body:'Different account of the same event'})
  assert.notEqual(next.id,id)
  assert.throws(()=>readVideo(s,other.id,next.id))
  assert.equal(readVideo(s,other.id,id).status,200)
  administer(s,{action:'reject-video',id:next.id})
  s.remove(storyID,author.id)
  assert.throws(()=>readVideo(s,other.id,id))
  assert.equal(readVideo(s,author.id,id).status,200)
  assert.equal(db.prepare('SELECT state FROM nm_videos WHERE id=?').get(id).state,'draft')
})
