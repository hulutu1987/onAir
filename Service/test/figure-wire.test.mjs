import './fixtures/publisher-runtime.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {articleID} from '../feeds/parse.mjs'
import {addVoiceBulletins,publicWire,screenWire,prioritizeWire,validWire} from '../feeds/wire.mjs'
import {voiceRef} from '../feeds/voices.mjs'

const now=Date.parse('2026-12-22T10:00:00.000Z')
const ago=n=>new Date(now-n*60_000).toISOString()
function story(number,title='Regulators in Washington outline new standards for online services'){
  const url='https://www.bbc.co.uk/news/articles/archive'+number
  return {id:articleID(url),publishedAt:ago(number),title,url,topic:'科技',region:'全球',source:'BBC News',
    summary:'The proposed changes were released by the regulator at a public meeting.'}
}
function ref(truth=false,minutes=3){
  const publishedAt=ago(minutes),time=BigInt(Date.parse(publishedAt))
  const post=truth?{platform:'Truth Social',handle:'@realDonaldTrump',via:'Trump’s Truth + CNN',
    url:'https://truthsocial.com/@realDonaldTrump/posts/'+(time<<16n)}:
    {platform:'X',handle:'@elonmusk',via:'X oEmbed',
      url:'https://x.com/elonmusk/status/'+((time-1288834974657n)<<22n)}
  return voiceRef({...post,publishedAt,text:'Private post contents do not belong in the wire.'},now)
}
const a=story(2),b=story(5,'New funding to support broadband access across the Midwest')
const x=ref(),truth=ref(true,1),choices=[{id:a.id,ref:x},{id:b.id,ref:truth}]
const attach=(rows=[a,b],voices=choices)=>addVoiceBulletins(rows,voices,now)

test('only selected live media receive paired X and Truth Social bulletins with direct attribution',()=>{
  const original=Object.freeze([Object.freeze(a),Object.freeze(b)])
  const wire=attach(original)
  assert.deepEqual(wire.map(r=>r.publishedAt),[ago(1),ago(2),ago(3),ago(5)])
  assert.equal(wire[0].title,'Donald J. Trump on Truth Social | BBC News coverage — '+b.title)
  assert.equal(wire[2].title,'Elon Musk on X | BBC News coverage — '+a.title)
  assert.equal(wire[0].url,truth.url)
  assert.equal(wire[2].url,x.url)
  assert.equal(wire[2].source,x.source)
  assert.deepEqual(wire[2].voice,choices[0])
  assert.match(wire[2].summary,/Personal post by @elonmusk/)
  assert.doesNotMatch(JSON.stringify(wire),/Private post contents/)
  assert.deepEqual(original,[a,b])
  assert.ok(validWire(JSON.parse(JSON.stringify(wire)),now))
  assert.deepEqual(attach(wire),wire)
  assert.deepEqual(attach(wire,[]),[a,b])
  assert.deepEqual(attach([a],[{id:b.id,ref:x}]),[a])
  const long=story(2,'A lengthy headline with more reporting on policy developments '.repeat(3).slice(0,177))
  const entry=attach([long]).find(r=>r.voice)
  assert.ok([...entry.title].length<=180)
  assert.equal(entry.summary,long.title)
})

test('direct, unpaired, stale, duplicate, modified or promoted posts are invalid',()=>{
  const [first,,second]=attach()
  assert.equal(validWire([first],now),false)
  assert.equal(validWire([a,first,b],now),false)
  assert.equal(validWire([a,second,b],now+1437*60_000),false)
  assert.equal(validWire([first,b],now+1435*60_000),false)
  assert.equal(validWire([first,{...b,title:'Changed headline'}],now),false)
  for(const change of [{title:'Substituted text'},{priority:'breaking'},{summary:'New claim'},{id:'invalid'},{source:'Elon Musk'},
    {topic:'游戏'},{region:'南美洲'},{publishedAt:ago(2)},{extra:true},{url:x.url},{voice:undefined},
    {voice:{...first.voice,private:1}},{voice:{id:a.id,ref:truth}}])
    assert.equal(validWire([{...first,...change},a,b],now),false)
  for(const change of [{handle:'@someone'},{title:'Headline'},{source:'Newswire'},{url:x.url+'?s=20'},
    {url:'https://example.com/post'},{platform:'Truth Social'},{text:'post body'},{publishedAt:ago(2)}]){
    const invalid={id:a.id,ref:{...x,...change}}
    assert.equal(validWire([a,{...second,voice:invalid}],now),false)
    assert.deepEqual(attach([a],[invalid]),[a])
  }
  assert.equal(attach([a,b],[...choices,choices[0]]).length,4)
  assert.equal(attach([a,b],[{id:a.id,ref:x},{id:a.id,ref:truth},{id:b.id,ref:x}]).length,3)
  assert.deepEqual(addVoiceBulletins([first,b],choices,now+1435*60_000),[])
  assert.deepEqual(addVoiceBulletins([a,second],choices,now+1437*60_000),[a])
})

test('posts cannot independently corroborate, inherit or trigger alerts, and must requalify each edition',async()=>{
  const report=story(2,'Magnitude 7.3 earthquake strikes near Tokyo')
  const pair=attach([report])
  assert.equal(pair[1].priority,undefined)
  assert.deepEqual(prioritizeWire(pair,now).map(row=>row.priority),['important',undefined])
  const urgent={...pair[1],priority:'breaking',title:'Breaking: Tsunami warning issued in Tokyo after 7.3 magnitude quake'}
  assert.deepEqual(prioritizeWire([report,urgent],now).map(row=>row.priority),['important',undefined])
  const screened=await screenWire([],pair,now)
  assert.deepEqual(publicWire(screened,now),[{...report,priority:'important'}])
  const breaking={...a,priority:'breaking',title:'Breaking: Search underway for missing plane near Brisbane'}
  const result=attach([breaking])
  assert.deepEqual(result.map(x=>x.priority),['breaking',undefined])
  assert.ok(validWire(result,now))
})

test('a hidden, expired or withdrawn parent cannot leave an independent post in the reader or archive',async t=>{
  const [{Store},{route},{wireStory,archiveSchema}]=await Promise.all([
    import('../store.mjs'),import('../routes.mjs'),import('../community/public-story.mjs')])
  const store=new Store(':memory:')
  t.after(()=>store.close())
  store.db.exec(archiveSchema)
  const at=Date.now(),publishedAt=new Date(at-1000).toISOString()
  const ref=voiceRef({platform:'X',handle:'@elonmusk',via:'X oEmbed',publishedAt,
    url:'https://x.com/elonmusk/status/'+((BigInt(at-1000)-1288834974657n)<<22n)},at)
  const source={...a,publishedAt:new Date(at-120_000).toISOString()}
  const wire=addVoiceBulletins([source],[{id:source.id,ref}],at)
  const media=Array.from({length:10},(_,i)=>({...story(i+1),publishedAt,score:12-i,review:{safety:'passed'}}))
  const publish=entries=>store.importNews(media,new Date(at).toISOString(),{wireCount:entries.length},entries)
  publish(wire)
  const authorization='Bearer '+store.session().token
  const read=()=>route(store,{method:'GET',headers:{authorization}},'/feed')
  assert.deepEqual((await read()).wire,wire)
  assert.deepEqual(wireStory(store,wire[0].id,at),wire[0])
  store.report(store.identify(authorization),source.id,'Please review this report')
  assert.deepEqual((await read()).wire,[])
  assert.equal(wireStory(store,wire[0].id,at+86_400_000-120_000),null)
  publish([wire[0]])
  assert.equal(wireStory(store,wire[0].id,at),null)
})
