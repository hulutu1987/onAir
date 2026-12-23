import test from 'node:test'
import assert from 'node:assert/strict'
import {sources} from '../feeds/sources.mjs'
import {articleID} from '../feeds/parse.mjs'
import {reference,localReadingSources} from '../feeds/reading.mjs'

// Run the standalone collector with the same dependencies as a clean install.
process.env.NEWSMAN_PORTABLE_MEDIA='1'
process.env.NEWSMAN_BLUESKY='0'
for(const key of ['WEIBO_CLI','X_TOKEN','TIKTOK_TOKEN','DOUYIN_TOKEN','SOCIAL_FILE'])
  process.env['NEWSMAN_'+key]=''
const {makeNewsRefresh}=await import('../server.mjs')
const {Store}=await import('../store.mjs')

const title='Fed cuts interest rates by 25 basis points'
const now=Date.now()
const iso=minutes=>new Date(now-minutes*60_000).toISOString()
const report=(source,index,age=index+1,headline=title)=>{
  const site=sources.find(s=>s.source===source&&s.language==='en')
  const url='https://www.'+site.host+'/news/articles/story-'+index
  return {source,feed:site.feed,url,title:headline,publishedAt:iso(age)}
}
const item=r=>`<item><title>${r.title}</title><link>${r.url}</link>
  <pubDate>${r.publishedAt}</pubDate><description>Reporting from the newsroom of ${r.source} with further details.</description>
  <content:encoded>Private feed markup is never a fallback.</content:encoded></item>`

test('standalone refresh retains independent reports after clustering and leaves page loads to the device',async t=>{
  const main=report('BBC News',0)
  const nearest=report('The Straits Times',1)
  const second=report('Euronews',3)
  const entries=[
    main,nearest,report('The Straits Times',2),second,report('The Hindu',4),
    ...['climate','orchestra','museum','health','university','summit','satellite','football','energy','basketball','exhibition']
      .map((word,i)=>report('BBC News',i+10,15+i,word+' '+String.fromCharCode(97+i).repeat(5)))
  ]
  const requested=new Set()
  t.mock.method(globalThis,'fetch',async url=>{
    requested.add(url)
    const items=entries.filter(r=>r.feed===url).map(item)
    return new Response('<rss version="2.0"><channel>'+items.join('')+'</channel></rss>')
  })
  const db=new Store(':memory:')
  t.after(()=>db.close())
  await makeNewsRefresh(db,{shared:''})()
  assert.deepEqual(requested,new Set(sources.map(s=>s.feed)))
  const reader=db.identify('Bearer '+db.session().token)
  const id=articleID(main.url),feed=db.feed(reader)
  const expected=[nearest,second].map(reference)
  assert.equal(feed.top.length,10)
  assert.ok(!feed.stories.some(s=>s.url===nearest.url))
  for(const story of [feed.stories.find(s=>s.id===id),db.story(reader,id),db.savedStories(reader,[id]).get(id)]){
    assert.deepEqual(story.readingSources,expected)
    assert.equal(story.source,main.source)
    assert.ok(!story.fullText)
  }
  assert.ok(db.wire.every(row=>!row.readingSources))
  assert.doesNotMatch(JSON.stringify(feed),/Private feed markup/)
})

test('local fallback rejects unsafe, stale, conflicting or invalid alternatives and stale input links',()=>{
  const direct=(source,index,extra={})=>{
    const row={...report(source,index),...extra}
    return {...row,id:articleID(row.url)}
  }
  const review={safety:'passed',sourceStatus:'matched'}
  const first=direct('BBC News',1)
  const main=direct('The Hindu',0,{review,readingSources:[reference(first)]})
  const invalid=[
    {kind:'original'},{owner:'reader'},{originalID:'story'},{submittedBy:{}},{platform:'X'},
    {review:{...review,status:'flagged'}},{review:{...review,safety:'blocked'}},{imageRestricted:true},
    {publishedAt:iso(-1)},{publishedAt:iso(730)},{title:'Fed raises interest rates by 25 basis points'},
    {summary:'graphic violence'},{url:'https://www.bbc.co.uk/redirect?url=abc'},
    {url:'https://www.bbc.co.uk.invalid/news/articles/story-1'}
  ]
  for(const extra of invalid){
    const [story]=localReadingSources([main],[direct('BBC News',1,extra)],now)
    assert.equal(story.readingSources,undefined,JSON.stringify(extra))
  }
  const second=direct('Euronews',3)
  const pool=[first,direct('BBC Sport',2),second]
  const [result]=localReadingSources([main],pool,now)
  assert.deepEqual(result.readingSources,[reference(first),reference(second)])
  assert.deepEqual(main.readingSources,[reference(first)])
  for(const extra of [{kind:'original'},{submittedBy:{}},{correction:{verdict:'no'}}]){
    assert.equal(localReadingSources([{...main,...extra}],pool,now)[0].readingSources,undefined)
  }
})
