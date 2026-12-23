import {test} from 'node:test'
import assert from 'node:assert/strict'
import {isAllowedRequest} from '../edge/collect.mjs'
import {withReviewed,readCover,reviewEdition} from '../edge/safety.mjs'
import {platformStatus,collectSocial} from '../edge/social.mjs'
import {sources} from '../feeds/sources.mjs'

test('hosted collector limits outbound reads to publisher feeds and named cards',async()=>{
  for(const {feed} of sources) assert.ok(isAllowedRequest(feed,{redirect:'error'}),feed)
  const direct='https://news.sina.com.cn/w/2026-11-15/doc-adbc567.shtml'
  const short='https://reut.rs/3AneWx'
  assert.ok(isAllowedRequest(direct))
  assert.ok(isAllowedRequest(short,{method:'HEAD',redirect:'manual'}))
  for(const address of [
    short,'https://reut.rs.evil.example/3AneWx',direct+'?next=target',direct+'.exe',
    'https://127.0.0.1/', 'http://news.sina.com.cn/world/', 'https://feeds.bbci.co.uk/news/local/',
    'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=evil.example&limit=8&filter=posts_no_replies',
    'https://commons.wikimedia.org/w/api.php?action=edit',
  ]) assert.equal(isAllowedRequest(address),false)
  for(const init of [{method:'POST'},{redirect:'follow'},{body:'body'},{method:'HEAD'}])
    assert.equal(isAllowedRequest(sources[0].feed,init),false)
  assert.equal(isAllowedRequest(short,{method:'HEAD',redirect:'follow'}),false)

})

test('only the three designated public Bluesky bylines run, even if overrides supply other providers',async()=>{
  const calls=[]
  const env={NEWSMAN_BLUESKY:'0',NEWSMAN_WEIBO_CLI:'/unused',NEWSMAN_X_TOKEN:'fixture',NEWSMAN_X_QUERY:'news'}
  const request=async(url,init)=>{
    calls.push({url,allowed:isAllowedRequest(url,init)})
    return Response.json({feed:[]})
  }
  assert.deepEqual(platformStatus(env).filter(x=>x.mode==='public').map(x=>x.platform),['Bluesky'])
  assert.deepEqual(platformStatus(env).filter(x=>x.configured&&x.mode==='trends').map(x=>x.platform),['X','Truth Social'])
  await collectSocial({request,env})
  assert.ok(calls.every(c=>c.allowed))
  assert.deepEqual(calls.map(c=>new URL(c.url).searchParams.get('actor')).sort(),
    ['apnews.com','reuters.com','theguardian.com'])
})

test('simultaneous hosted editions isolate image checks and reject unverified text and source',async()=>{
  const item={source:'BBC News',title:'Community events return',url:'https://www.bbc.co.uk/news/article',
    imageURL:'/media/safe-'+'f'.repeat(64)}
  const id='safe-'+'b'.repeat(64)
  const versions=await Promise.all([new Set([id]),new Set()].map(ids=>withReviewed(ids,async()=>{
    await Promise.resolve()
    const results=await reviewEdition([item,{...item,body:'Graphic violence'},{...item,author:{}},
      {...item,url:'https://bbc.co.uk.example.org/report'}])
    assert.equal(results.length,1)
    assert.equal(results[0].review.sourceStatus,'matched')
    assert.equal(results[0].imageURL,null)
    return readCover(id)
  })))
  assert.deepEqual(versions,[true,false])
  assert.equal(readCover(id),false)
})
