import {test} from 'node:test'
import assert from 'node:assert/strict'
import {collectTruth,validTruthLink} from './truth-source.mjs'

const now=Date.parse('2026-12-23T06:00:00.000Z')
const feed='https://www.trumpstruth.org/feed', archive='https://ix.cnn.io/data/truth-social/truth_archive.json'
const base='https://truthsocial.com/@realDonaldTrump/'
const text='The newsroom has published a revised schedule for the January opening of its new offices.'
const make=(stamp=now-6500,body=text)=>{
  const id=String((BigInt(stamp)<<16n)+42n)
  const created_at=new Date(stamp).toISOString()
  const link='https://www.trumpstruth.org/statuses/789'
  const item={
    'truth:originalId':id,'truth:originalUrl':base+id,'dc:creator':'Donald J. Trump',guid:link,link,
    'archive:postType':'original','archive:removed':'false',pubDate:new Date(stamp).toUTCString(),
    description:'<![CDATA[<p>'+body+'</p>]]>'
  }
  const row={id,created_at,url:base+id,content:body,media:['https://example.invalid/test.jpg'],
    replies_count:4,favourites_count:5,reblogs_count:6}
  return {item,row}
}
const rss=items=>'<rss><channel><atom:link href="'+feed+'"/><link>https://www.trumpstruth.org</link>'+
  items.map(item=>'<item>'+Object.entries(item).map(([k,v])=>'<'+k+'>'+v+'</'+k+'>').join('')+'</item>').join('')+
  '</channel></rss>'
const response=(body,type,status=200,headers={})=>new Response(body,{status,headers:{'content-type':type,...headers}})
const check=(pairs,change={})=>collectTruth({now,request:async (url,init)=>{
  if(url===feed)return change.rss?.()??response(rss(pairs.map(x=>x.item)),'application/rss+xml')
  if(url===archive)return change.cnn?.()??response(JSON.stringify(pairs.map(x=>x.row)),'application/json')
  throw Error('Unexpected external fetch')
}})

test('only two fixed public archive fetches, no credentials, no post, attachment or user URL reads',async()=>{
  const pair=make()
  const requests=[]
  const posts=await collectTruth({now,request:async (url,init)=>{
    requests.push({url,init})
    if(url===feed)return response(rss([pair.item]),'application/rss+xml; charset=UTF-8')
    if(url===archive)return response(JSON.stringify([pair.row]),'application/json')
    throw Error()
  }})
  assert.deepEqual(requests.map(r=>r.url),[feed,archive])
  for(const {init} of requests){
    assert.equal(init.redirect,'manual')
    assert.ok(init.signal instanceof AbortSignal)
    assert.deepEqual(Object.keys(init.headers).filter(k=>!['User-Agent','Accept','Range'].includes(k)),[])
  }
  assert.equal(requests[1].init.headers.Range,'bytes=0-131071')
  assert.deepEqual(posts,[{platform:'Truth Social',handle:'@realDonaldTrump',via:'Trump’s Truth + CNN',
    text,url:base+'posts/'+pair.row.id,publishedAt:pair.row.created_at}])
  assert.ok(validTruthLink(posts[0]))
})

test('the two records must agree on ID, date, attributed URL and statement',async()=>{
  for(const [entry,patch] of [
    ['item',{'dc:creator':'Another person'}],['item',{'truth:originalId':'111111111111111111'}],
    ['item',{'truth:originalUrl':base+'123'}],['item',{pubDate:new Date(now).toUTCString()}],
    ['item',{guid:'https://not.example.org/statuses/789'}],['item',{description:'Some other purported statement on the very same subject.'}],
    ['row',{content:text.replace('newsroom','news room')}],['row',{removed:true}],
    ['row',{id:111111111111111111}],['row',{created_at:'2026-12-23T05:40:00Z'}],
    ['row',{url:'https://truthsocial.com/@different/123'}],['row',{content:'Some other purported statement on the very same subject.'}]
  ]){
    const pair=make()
    Object.assign(pair[entry],patch)
    assert.deepEqual(await check([pair]),[])
  }
})

test('a repost, quote, reply, deleted post, article link, or media alone cannot supply the signal',async()=>{
  for(const patch of [{'archive:postType':'quote'},{'archive:postType':'retruth'},{'archive:removed':'true'},
    {'archive:removalDetectedAt':new Date(now).toISOString()},{'archive:reference':'post'},{'archive:replyTo':'id'}]){
    const pair=make()
    Object.assign(pair.item,patch)
    assert.deepEqual(await check([pair]),[])
  }
  for(const content of ['RT: '+text,'@another '+text,'Replying to: '+text,text+' https://example.invalid/', 'View image','<script>'+text+'</script>']){
    assert.deepEqual(await check([make(now-2500,content)]),[])
  }
  const reply=make()
  reply.row.in_reply_to_id='1000'
  assert.deepEqual(await check([reply]),[])
})

test('use only unambiguous recent items, ordered by time, and bound the internal matching text',async()=>{
  const duplicate=make(),old=make(now-86400000),future=make(now+1)
  const first=make(now-5000,text.repeat(40)),last=make(now-5500)
  const stories=await check([old,duplicate,last,future,first,duplicate])
  assert.deepEqual(stories.map(r=>r.publishedAt),[first.row.created_at,last.row.created_at])
  assert.equal(stories[0].text.length,2000)
  const link={...stories[0]}
  delete link.text
  assert.ok(validTruthLink(link))
  for(const patch of [{platform:'X'},{via:'CNN'},{url:link.url+'?foo'}, {url:link.url.replace('.com','.com.example.com')},
    {handle:'@realDonaldTrump1'},{publishedAt:'invalid'},{publishedAt:new Date(now-10000).toISOString()}])
    assert.equal(validTruthLink({...link,...patch}),false)
  for(const bad of [null,undefined,{},'post']) assert.equal(validTruthLink(bad),false)
})

test('only complete top-level objects count in a bounded partial JSON response',async()=>{
  const sample=make(now-2500,'He said "the budget has changed" and showed these sample numbers: [2, 5] and {3, 9}.')
  const next=make(now-3000)
  sample.row.data={items:[{x:'braces } and quotes "[]'}]}
  const partial='['+JSON.stringify(sample.row)+','+JSON.stringify(next.row).slice(0,-1)
  const stories=await check([sample,next],{cnn:()=>response(partial,'application/json',206,
    {'Content-Range':'bytes 0-'+(partial.length-1)+'/21000000'})})
  assert.equal(stories.length,1)
  assert.equal(stories[0].text,sample.row.content)
  const ignored=await check([sample],{cnn:()=>response('['+JSON.stringify(sample.row)+',"'+('z'.repeat(200000))+'"]','application/json')})
  assert.equal(ignored.length,1)
})

test('request failure, redirection, overflowing XML and invalid range responses fail closed without leaking errors',async()=>{
  const pair=make()
  for(const bad of [
    {rss:()=>response('','application/rss+xml',302,{Location:'https://elsewhere.invalid'})},
    {rss:()=>response('<!DOCTYPE rss>'+rss([pair.item]),'application/rss+xml')},
    {rss:()=>response('z'.repeat(660000),'application/rss+xml')},
    {rss:()=>response(rss([pair.item]).replace('www.trumpstruth.org','example.invalid'),'text/xml')},
    {cnn:()=>response(JSON.stringify([pair.row]),'application/json',206,{'Content-Range':'bytes 12-155/500'})},
    {cnn:()=>response('[]','application/json',401)},
    {cnn:()=>response('<html>Access denied</html>','text/html')},
    {cnn:()=>{throw Error('private endpoint details')}}
  ])await assert.rejects(check([pair],bad),{message:'Truth archives unavailable'})
})
