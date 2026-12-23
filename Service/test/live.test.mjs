import {databaseURL,projectID} from '../firebase-target.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {formatEdition} from '../edition.mjs'
import {changes,target} from '../live.mjs'
import {bootstrap,importShared} from '../server.mjs'
import {Store} from '../store.mjs'
import {articleID} from '../feeds/parse.mjs'
import {refreshEdition} from '../community/edition.mjs'

function collection() {
  const updatedAt=new Date().toISOString()
  const url=i=>'https://www.bbc.co.uk/news/articles/'+i
  const stories=Array.from({length:11},(_,i)=>({
    id:articleID(url(i)), title:'Report '+i, source:'BBC News',topic:'国际',
    summary:'From the publisher',body:'',region:'全球', url:url(i), publishedAt:updatedAt,
    review:{safety:'passed',status:'uncertain',reason:'Not assessed',sourceStatus:'matched',token:'private'},
    score:11-i,ranking:{version:2,home:i<10,contact:'private'}, englishRank:i<10?i+1:undefined,
    related:i?[{title:'Related',url:'https://www.euronews.com/context',source:'Euronews',publishedAt:updatedAt,token:'private'}]:[],
    vote:'private',comments:['private'],avatarURL:'private',imageURL:'https://example.org/unreviewed.jpg'
  }))
  return {updatedAt,lastAttemptAt:updatedAt,stories,feedCount:4}
}

test('mobile edition exports only publisher fields, retaining empty arrays and clock',()=>{
  const feed=formatEdition(collection())
  const {change}=changes(feed)
  assert.equal(change.edition.updatedAt,feed.updatedAt)
  assert.deepEqual(JSON.parse(change.edition.payload).stories[0].related,[])
  assert.equal(feed.stories[0].imageURL,undefined)
  assert.equal(feed.top.length,10)
  assert.deepEqual(feed.me,{id:'',status:'guest',points:0})
  assert.doesNotMatch(change.edition.payload,/private|unreviewed\.jpg/)
  assert.equal(feed.editionStatus.coverCount,0)
  assert.deepEqual(feed.editionStatus.sources,[{name:'BBC News',count:11}])
})

test('rejects unsafe, personal, duplicate, future and incomplete editions before any network access',()=>{
  for(const invalid of [{review:{safety:'blocked'}},{kind:'original'},{submittedBy:{}},{author:{}},
      {url:'http://example.org/bad'},{url:'https://www.bbc.co.uk/news/articles/2'},{publishedAt:'2999-01-01T00:00:00Z'},
      {ranking:{home:false}},{id:'post-8'}]) {
    const data=collection()
    Object.assign(data.stories[0],invalid)
    assert.throws(()=>formatEdition(data))
  }
})

test('cloud updates use one narrow path and only prune unreferenced, expired photo keys',()=>{
  const base=databaseURL
  const path='/v1/'+'a'.repeat(48)
  assert.deepEqual(target(base+path),{project:projectID,path})
  for(const invalid of [base,base+'/v1',base+path+'/edition',base+path+'?x',base+path+'#x',
      base.replace(projectID,'other-'+projectID)+path,base.replace('https','http')+path])
    assert.throws(()=>target(invalid))
  const old='safe-'+'b'.repeat(64),keep='safe-'+'a'.repeat(64)
  const feed=formatEdition(collection())
  const {manifest,change}=changes(feed,{[old]:new Date(0).toISOString(),[keep]:feed.updatedAt,'../edition':''})
  assert.deepEqual(manifest,{[keep]:feed.updatedAt})
  assert.equal(change['photos/'+old],null)
  assert.deepEqual(Object.keys(change).filter(k=>!k.startsWith('channels/')),['edition','photos/'+old])
})

test('empty boot waits for live news, failed or stale updates preserve the last good edition',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'newsman-import-'))
  const store=new Store(':memory:')
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  bootstrap(store)
  assert.equal(store.updatedAt,undefined)
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM stories').get().n,0)
  const feed=formatEdition(collection())
  const file=join(dir,'current.json')
  writeFileSync(file,JSON.stringify(feed))
  assert.equal(await importShared(store,dir,Date.parse(feed.updatedAt)+601000),false)
  assert.equal(await importShared(store,dir),true)
  bootstrap(store)
  assert.equal(store.edition.editionOrigin,'live')
  const id=store.identify('Bearer '+store.session().token)
  assert.equal(store.feed(id).top.length,10)
  store.recordFetchFailure()
  assert.equal(store.edition.editionStatus.lastSuccessAt,feed.updatedAt)
  assert.ok(store.edition.editionStatus.lastFailureAt)
  assert.throws(()=>store.importNews([...feed.stories,feed.stories[1]],'2027-01-01T01:01:00Z'))
  assert.equal(store.updatedAt,feed.updatedAt)
  assert.equal(store.edition.editionStatus.lastSuccessAt,feed.updatedAt)
  feed.stories[2].review.safety='failed'
  writeFileSync(file,JSON.stringify(feed))
  assert.equal(await importShared(store,dir),false)
  assert.equal(store.feed(id).stories[2].review.safety,'passed')
})

test('both importers reject archived editions and fabricated sources even if labeled as reviewed',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'newsman-publisher-'))
  const local=new Store(':memory:'), community=new Store(':memory:')
  t.after(()=>{local.close();community.close();rmSync(dir,{recursive:true,force:true})})
  const env={NEWSMAN_ENDPOINT:databaseURL+'/v1/'+'a'.repeat(48)}
  let feed
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,env.NEWSMAN_ENDPOINT+'/edition.json')
    return Response.json({updatedAt:feed.updatedAt,payload:JSON.stringify(feed)})
  })
  const url='https://www.bbc.co.uk.example.invalid/article'
  const invalid=[
    f=>{f.editionOrigin='archive'},
    f=>{Object.assign(f.stories[0],{url,id:articleID(url)})},
    f=>{f.stories[0].id='feed-'+'0'.repeat(24)},
    f=>{f.stories[0].source='Test publisher'},
    f=>{f.stories[1].related[0].url='https://example.invalid/reference'},
    f=>{f.stories[0].publishedAt='2999-01-01T00:00:00Z'},
    f=>{f.stories[0].review.sourceStatus='unverified'},
    f=>{f.stories[0].kind='original'},
    f=>{f.stories[10]=f.stories[0]}
  ]
  for(const mutate of invalid) {
    feed=formatEdition(collection())
    mutate(feed)
    writeFileSync(join(dir,'current.json'),JSON.stringify(feed))
    assert.equal(await importShared(local,dir),false)
    await assert.rejects(refreshEdition(env,community),/Invalid edition/)
    assert.equal(local.updatedAt,undefined)
    assert.equal(community.updatedAt,undefined)
  }
  feed=formatEdition(collection())
  assert.equal(await refreshEdition(env,community),true)
  assert.equal(community.updatedAt,feed.updatedAt)
})

test('wire is atomic with edition, narrow on export and independent of rankings and channel revisions',async t=>{
  const data=collection()
  const url='https://www.bbc.co.uk/news/articles/sample'
  const bulletin={...data.stories[0],id:articleID(url),url,source:'BBC News',title:'New museum opens',language:'en'}
  const initial=formatEdition(data)
  const feed=formatEdition({...data,bulletins:[bulletin]})
  assert.equal(feed.wire.length,1)
  assert.deepEqual(Object.keys(feed.wire[0]).sort(),['id','publishedAt','region','source','summary','title','topic','url'])
  assert.deepEqual(feed.top,initial.top)
  const {change}=changes(feed,{},changes(initial).versions)
  assert.deepEqual(Object.keys(change),['edition'])
  assert.deepEqual(JSON.parse(change.edition.payload).wire,feed.wire)
  const dir=mkdtempSync(join(tmpdir(),'newsman-wire-'))
  const db=new Store(':memory:')
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  const file=join(dir,'current.json')
  for(const partial of [{imageURL:'unreviewed'},{publishedAt:'2999-01-01T00:00:00Z'},{source:'Other'}]) {
    writeFileSync(file,JSON.stringify({...feed,wire:[{...feed.wire[0],...partial}]}))
    assert.equal(await importShared(db,dir),false)
    assert.equal(db.wire,null)
  }
  writeFileSync(file,JSON.stringify(feed))
  assert.ok(await importShared(db,dir))
  assert.deepEqual(db.wire,feed.wire)
})

test('only a changed topic or home list gets a new content version',()=>{
  const feed=formatEdition(collection())
  const {versions,change}=changes(feed)
  assert.equal(Object.keys(versions).length,18)
  assert.equal(change['channels/english'].count,10)
  assert.equal(change['channels/topic-world'].count,11)
  assert.deepEqual(JSON.parse(change['channels/topic-sports'].payload),[])
  const again=structuredClone(feed)
  again.updatedAt=new Date(Date.now()+1).toISOString()
  again.stories[2].review.reviewedAt=again.updatedAt
  assert.deepEqual(Object.keys(changes(again,{},versions).change),['edition'])
  again.stories[10].title='Updated sports report'
  again.stories[10].topic='体育'
  assert.deepEqual(Object.keys(changes(again,{},versions).change).sort(),
    ['channels/topic-sports','channels/topic-world','edition'])
})

test('paired reader imports a complete edition, checks only its version thereafter, and rejects a torn update',async t=>{
  const {importPublished}=await import('../server.mjs')
  const dir=mkdtempSync(join(tmpdir(),'newsman-cloud-'))
  const store=new Store(':memory:')
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const endpoint=databaseURL+'/v1/'+'a'.repeat(48)
  writeFileSync(join(dir,'newsman-cloud.json'),JSON.stringify({endpoint}))
  const feed=formatEdition(collection())
  const {change}=changes(feed)
  let version=feed.updatedAt
  let full=0
  const get=async (url,options)=>{
    assert.equal(options.redirect,'error')
    assert.equal(options.headers,undefined)
    if(url===endpoint+'/edition/updatedAt.json')return Response.json(version)
    assert.equal(url,endpoint+'/edition.json')
    full++
    return Response.json(change.edition)
  }
  const time=Date.now()+10000
  assert.equal(await importPublished(store,dir,time,get),true)
  assert.equal(await importPublished(store,dir,time,get),true)
  assert.equal(full,1)
  version=new Date(time-1).toISOString()
  assert.equal(await importPublished(store,dir,time,get),false)
  assert.equal(store.updatedAt,feed.updatedAt)
  assert.equal(full,2)
})

test('a licensed article survives export and SQL, stays out of the wire and cards, and can be withdrawn',async t=>{
  const {parseFeed}=await import('../feeds/parse.mjs')
  const {sources}=await import('../feeds/sources.mjs')
  const {validPublishedEdition}=await import('../published.mjs')
  const {publicStory}=await import('../community/public-story.mjs')
  const data=collection()
  const [article]=parseFeed(`<rss><channel><item>
    <link>https://www.nasa.gov/news-release/lunar-archive-opens/</link>
    <title>Lunar archive opens to new researchers</title>
    <description>Researchers now have a new way to study data from early missions.</description>
    <pubDate>${new Date(data.updatedAt).toUTCString()}</pubDate>
    <dc:creator>NASA</dc:creator>
    <content:encoded><![CDATA[<p>A team opened a new archive on Monday.</p>
      <p>The full catalogue will be searchable.</p><p>–end–</p>]]></content:encoded>
    </item></channel></rss>`,sources.find(s=>s.source==='NASA'))
  assert.equal(article.fullText.paragraphs.length,2)
  const row=Object.assign(data.stories[0],article,{body:'Related report\nAnother source reported the opening.'})
  data.bulletins=[row]
  const feed=formatEdition(data)
  assert.equal(validPublishedEdition(feed),true)
  assert.deepEqual(feed.top[0].fullText,article.fullText)
  assert.deepEqual(JSON.parse(changes(feed).change['channels/global'].payload)[0].fullText,article.fullText)
  assert.equal(feed.wire[0].fullText,undefined)
  const db=new Store(':memory:')
  t.after(()=>db.close())
  const reader=db.identify('Bearer '+db.session().token)
  db.importNews(feed.stories,feed.updatedAt,feed.editionStatus,feed.wire)
  const get=()=>db.feed(reader).stories.find(r=>r.id===row.id)
  assert.deepEqual(get().fullText,article.fullText)
  assert.equal(get().body,row.body)
  const card=publicStory(db,row.id)
  assert.ok(card)
  assert.deepEqual(card.paragraphs,[])
  assert.equal(card.fullText,undefined)
  const altered=structuredClone(feed)
  altered.top[0]={...altered.top[0],fullText:{...article.fullText,byline:'Unknown partner'}}
  assert.equal(validPublishedEdition(altered),false)
  const invalid=structuredClone(data)
  invalid.stories[0].fullText.session='private'
  assert.equal(formatEdition(invalid).stories[0].fullText,undefined)
  delete row.fullText
  const next=formatEdition(data)
  db.importNews(next.stories,next.updatedAt,next.editionStatus,next.wire)
  assert.equal(get().fullText,undefined)
  assert.equal(get().summary,row.summary)
})
