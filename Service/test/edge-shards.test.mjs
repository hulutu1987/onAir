import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fetchBatch,partitionedRequest} from '../edge/shards.mjs'
import {sources} from '../feeds/sources.mjs'

test('all publisher inputs are split into bounded batches and untrusted response headers are discarded',async()=>{
  const batches=[]
  const request=partitionedRequest((rows,index)=>{
    batches.push(index)
    assert.ok(rows.length<=5)
    return fetchBatch(rows,async (url,init)=>{
      assert.equal(init.redirect,'manual')
      assert.equal(new Headers(init.headers).has('Authorization'),false)
      return new Response(url,{headers:{'Set-Cookie':'omit',Authorization:'omit'}})
    })
  })
  const replies=await Promise.all(sources.map(({feed})=>request(feed,{headers:{Authorization:'omit'}})))
  for(const [i,res] of replies.entries()) {
    assert.ok(!res.headers.has('Set-Cookie') && !res.headers.has('Authorization'))
    assert.equal(await res.text(),sources[i].feed)
  }
  assert.deepEqual(batches,Array.from({length:Math.ceil(sources.length/5)},(_,i)=>i))
})

test('publisher restrictions survive feed sharding without transmitting original headers',async()=>{
  const request=partitionedRequest(rows=>fetchBatch(rows,async()=>new Response('news',{
    headers:{'X-Usage-Rights':'No redistribution','Set-Cookie':'omit'}
  })))
  const response=await request(sources[0].feed)
  assert.equal(response.headers.get('X-Robots-Tag'),'noimageindex')
  assert.ok(!response.headers.has('X-Usage-Rights') && !response.headers.has('Set-Cookie'))
  assert.equal(await response.text(),'news')
})

test('shards block arbitrary links, cap body size and only relay the location for approved HEAD requests',async()=>{
  let calls=0
  const [blocked,tooLarge,head,redirect]=await fetchBatch([
    {url:'https://example.org',method:'GET'},
    {url:sources[2].feed,method:'GET'},
    {url:'https://reut.rs/sample',method:'HEAD'},
    {url:sources[3].feed,method:'GET'}
  ],async(url,init)=>{
    calls++
    assert.equal(init.redirect,'manual')
    if(url===sources[2].feed) return new Response(new Uint8Array(2_500_001))
    return Response.redirect('https://www.reuters.com/news/report')
  })
  assert.equal(calls,3)
  assert.equal(blocked.error,'Denied')
  assert.equal(tooLarge.error,'Oversize')
  assert.equal(head.location,'https://www.reuters.com/news/report')
  assert.equal(redirect.location,null)
  assert.throws(()=>fetchBatch(new Array(6)))
  const request=partitionedRequest(()=>{throw Error('Do not leak remote details')})
  await assert.rejects(request(sources[0].feed),/^Error: Shard unavailable$/)
  await assert.rejects(request('https://example.org'),/^Error: Read unavailable$/)
})
