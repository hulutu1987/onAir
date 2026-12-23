import {test} from 'node:test'
import assert from 'node:assert/strict'
import {analyze} from '../trends/engine.mjs'
import {featuresOf,discovery,sampleVoices,retrySample} from '../trends/voices.mjs'
import {voiceRef,validVoiceRef,attachVoices} from '../feeds/voices.mjs'
import {trendScores} from '../edge/trends.mjs'
import {articleID} from '../feeds/parse.mjs'
import {validPublishedEdition} from '../published.mjs'
import {sourceOf,sample as reviewSample} from '../safety/portable.mjs'
import {snapshot,holdMs} from '../edge/front.mjs'
import {planReading,pageCitations} from '../edge/coverage.mjs'
import {formatEdition} from '../edition.mjs'
import {rankScreened} from '../feeds/rank.mjs'

const now=Date.now()-2000,minute=60_000
const iso=n=>new Date(n).toISOString()
const message='The Phoenix semiconductor factory expansion will support skilled workers.'
function post(truth=true,age=8,text=message){
  const time=now-age*minute
  const common={text,publishedAt:iso(time)}
  return truth?{...common,platform:'Truth Social',handle:'@realDonaldTrump',via:'Trump’s Truth + CNN',
    url:'https://truthsocial.com/@realDonaldTrump/posts/'+(BigInt(time)<<16n)}:
    {...common,platform:'X',handle:'@elonmusk',via:'X oEmbed',
      url:'https://x.com/elonmusk/status/'+(BigInt(time-1288834974657)<<22n)}
}
function report(n,title='Phoenix semiconductor factory expansion attracts investment'){
  const url='https://www.bbc.co.uk/news/articles/phoenix'+n,date=now-n*minute
  return {id:articleID(url),url,score:40-n,date,publishedAt:iso(date),title,source:'BBC News',topic:'科技',region:'北美洲',
    review:{status:'uncertain',safety:'passed',sourceStatus:'matched'},ranking:{home:n<=10,version:3},englishRank:n<=10?n:undefined,
    related:[],summary:'Factories are recruiting skilled workers this year.',body:''}
}
const first=report(1)
const second={...report(2,'New investment for Phoenix semiconductor factory expansion'),source:'The Straits Times',
  url:'https://www.straitstimes.com/business/phoenix-factory'}
second.id=articleID(second.url)
const reports=[first,second]
const sample=(...posts)=>({at:now,posts:featuresOf(posts,now)})
const run=(rows,posts,boards={})=>analyze(rows,boards,{},now,sample(...posts))
const board=(geo,label)=>({geo,at:now,provider:'Google Trends',region:'北美洲',
  rows:[{label,related:[],strength:.92}]})

test('a famous name, its own post, copies and unsupported single-desk stories earn nothing',()=>{
  for(const p of [post(),post(false)]){
    for(const rows of [[],[first],[first,{...second,title:first.title}],
      [first,{...second,source:first.source}],[first,{...second,platform:'Bluesky'}],
      [first,{...second,date:now-361*minute}],[{...first,figureLinks:[p.url]}]]){
      const res=run(rows,[p])
      assert.deepEqual(res.voices,[])
      assert.deepEqual(res.rankings,analyze(rows,{}, {},now).rankings)
    }
  }
  for(const text of ['President Donald Trump and Elon Musk speak at the White House',
    'Phoenix stadium workers enjoyed the basketball championship','RT @abc '+message,
    'Sponsored giveaway! '+message,'Reports of graphic images at a Phoenix semiconductor factory expansion.']){
    assert.deepEqual(run(reports,[post(true,1,text)]).voices,[])
  }
})
test('two independent desks or two topic searches qualify a recent matching post with a bounded lift',()=>{
  for(const p of [post(),post(false)]){
    const baseline=analyze(reports,{}, {},now)
    const result=run(reports,[p,p,post(true,4)])
    assert.equal(result.voices.length,1)
    const {id,ref}=result.voices[0]
    assert.equal(ref.url,p.url)
    assert.equal(id,first.id)
    assert.equal(result.rankings[0].boost,Number((baseline.rankings[0].boost+3).toFixed(2)))
    assert.deepEqual(result.summary.weights,baseline.summary.weights)
    assert.equal(result.summary.events,baseline.summary.events)
    assert.ok(!JSON.stringify(result).includes(message))
    const us=board('US','Phoenix semiconductor factory')
    assert.equal(run([first],[p],{us}).voices.length,0)
    assert.equal(run([first],[p],{us,secondUSA:us}).voices.length,0)
    assert.equal(run([first],[p],{us,ca:board('CA','Phoenix semiconductor factory')}).voices.length,1)
    const name={...first,title:'Donald Trump visits Phoenix semiconductor factory expansion'}
    assert.equal(run([name],[p],{us:board('US','Donald Trump'),ca:board('CA','Donald Trump')}).voices.length,0)
  }
})
test('stale samples, future posts, conflicting amounts, changed account or URL fail closed',()=>{
  const signal=sample(post())
  assert.equal(analyze(reports,{}, {},now,{...signal,at:now-12*minute}).voices.length,0)
  const ref=voiceRef(post(),now)
  for(const changes of [{url:ref.url+'?extra'},{handle:'@impersonator'},{via:'unknown'},{platform:'Bluesky'}]){
    assert.deepEqual(run(reports,[{...post(),...changes}]).voices,[])
  }
  for(const truth of [true,false])for(const age of [-1,1440])assert.equal(voiceRef(post(truth,age),now),null)
  const figures=reports.map(row=>({...row,title:row.title+' of $600 million'}))
  assert.deepEqual(run(figures,[post(false,2,message+' $950 million')]).voices,[])
  assert.equal(validVoiceRef({...ref,token:'private'},now),false)
})
test('a failed archive or unreachable index never replays stale posts or blocks ordinary news',async()=>{
  const failed=await sampleVoices({},now,async()=>new Response(null,{status:503}))
  assert.equal(failed.posts.length,0)
  assert.equal(failed.stats.truthAvailable,false)
  assert.equal(failed.stats.xAvailable,false)
  assert.equal(retrySample(failed,now+minute),false)
  assert.ok(retrySample(failed,now+2*minute))
  for(const mod of [{truthRSS:403},{truthArchive:429},{rechecked:true}]){
    assert.equal(retrySample({...failed,stats:{...failed.stats,...mod}},now+3*minute),false)
  }
  assert.deepEqual(analyze(reports,{}, {},now,failed).rankings,analyze(reports,{}, {},now).rankings)
  assert.equal(JSON.stringify(sample(post())).includes(message),false)
})
test('public RPC forwards checked URLs only, discards unknown posts and isolates personal data',async()=>{
  const p=post(false),row={...first,figureLinks:[p.url+'?tracking=private','https://example.org/private'],token:'private'}
  const {checks}=await planReading({stories:[second],candidates:[second],now,holdMs,
    check:async()=>[{paragraphs:5,characters:880,figureLinks:[p.url,'https://example.org/private']}]})
  assert.deepEqual(pageCitations(second,checks,now),[p.url])
  assert.deepEqual(pageCitations({...second,title:'Changed'},checks,now),[])
  assert.deepEqual(pageCitations(second,checks,now+25*minute),[])
  const env={TRENDS:{rank:async rows=>{
    assert.ok(!JSON.stringify(rows).includes('private'))
    assert.equal(rows.length,2)
    assert.deepEqual(rows.map(r=>r.figureLinks),[[p.url],[p.url]])
    assert.deepEqual(discovery(rows,now).links,[p.url])
    const res=run(rows,[p])
    const choice=res.voices[0]
    res.voices.push({...choice,id:report(8).id},{id:second.id,ref:{...choice.ref,title:'Forged'}},choice)
    return res
  }}}
  const res=await trendScores([row,second,{...report(3),kind:'original',summary:'private'}],env,now,15000,checks)
  assert.equal(res.summary.mode,'live')
  assert.deepEqual(res.voices,[{id:first.id,ref:voiceRef(p,now)}])
})
test('only a canonical link can accompany the exact screened article and it cannot vote or survive the hold',()=>{
  const stories=Array.from({length:10},(_,i)=>report(i+1))
  const choice=run(reports,[post()]).voices
  const ref=choice[0].ref
  assert.equal(sourceOf(ref),'unverified')
  assert.equal(attachVoices(stories,choice,[{...first,title:'Rewritten'}],now),0)
  assert.equal(attachVoices(stories,choice,reports,now),1)
  assert.equal(reviewSample(stories[0],true).evidence.length,0)
  const ranked=rankScreened([stories[0]],now)
  assert.equal(ranked[0].ranking.recentSources,1)
  const feed=formatEdition({stories,updatedAt:iso(now),lastAttemptAt:iso(now-1),feedCount:12})
  feed.editionStatus.homeSince=feed.updatedAt
  assert.ok(validPublishedEdition(feed))
  assert.deepEqual(feed.top[0].related,[ref])
  assert.deepEqual(snapshot(feed).rows[0].related,[])
  for(const forged of [{title:'Unreviewed text'},{url:'https://example.org'},{source:'Associated Press'},{note:'secret'}]){
    const invalid=structuredClone(feed)
    Object.assign(invalid.stories[0].related[0],forged)
    assert.equal(validPublishedEdition(invalid),false)
  }
})

test('reviewed archive can confirm a current event across feed rotations but cannot revive it',async()=>{
  const old={...second,date:now-7*60*minute,publishedAt:iso(now-7*60*minute)}
  const other={...old,title:'Phoenix semiconductor factory expansion brings investment',
    source:'The New York Times',url:'https://www.nytimes.com/phoenix-factory'}
  other.id=articleID(other.url)
  const env={TRENDS:{rank:async (rows,history)=>analyze(rows,{}, {},now,sample(post()),history)}}
  const check=(wire,row=first)=>trendScores([row],env,now,15000,undefined,wire)
  const r=await check([old,other])
  assert.equal(r.voices.length,1)
  assert.equal(r.scores.size,1)
  assert.equal(r.voices[0].id,first.id)
  const held=structuredClone(other)
  assert.equal(attachVoices([held],r.voices,[old,other],now),1)
  assert.ok(validVoiceRef(held.related[0],now))
  const incoming={...first,ranking:{home:false},englishRank:undefined}
  const front=structuredClone(other)
  assert.equal(attachVoices([incoming,front],r.voices,[first,old,other],now),1)
  assert.deepEqual(incoming.related,[])
  assert.equal(front.related[0].url,r.voices[0].ref.url)
  assert.equal(attachVoices([structuredClone(other)],[],[old,other],now),0)
  assert.equal((await check([old,other],{...first,date:now-4*3600000})).voices.length,0)
  for(const edit of [{review:{}},{voice:{}},{publishedAt:iso(now-12*3600000)},{title:old.title},{source:old.source}]){
    assert.equal((await check([old,{...other,...edit}])).voices.length,0)
  }
})
