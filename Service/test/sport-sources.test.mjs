import assert from 'node:assert/strict'
import test from 'node:test'
import {sources} from '../feeds/sources.mjs'
import {collectNews} from '../feeds/index.mjs'
import {parseFeed} from '../feeds/parse.mjs'
import {primaryPage,reference,safePage} from '../feeds/reading.mjs'
import {screenPublisherText,sourceOf} from '../safety/portable.mjs'
import {isAllowedRequest} from '../edge/collect.mjs'

const feeds=sources.filter(p=>p.scope==='reading'&&p.topic==='体育')
const fixtures=new Map([
  ['The Independent','https://www.independent.co.uk/sport/football/city-united-final-b3000001.html'],
  ['ESPN','https://www.espn.com/nfl/story/_/id/50000001/city-united-final'],
  ['The Guardian','https://www.theguardian.com/sport/2026/dec/23/city-united-final']
])
const item=(url,title='City United secures a place in the national final',age=60000,more='')=>
  '<item><title>'+title+'</title><description>A match report from a local correspondent at the stadium.</description>'+
  '<link>'+url+'</link><pubDate>'+new Date(Date.now()-age).toUTCString()+'</pubDate>'+more+'</item>'
const rss=items=>'<rss><channel><copyright>All rights reserved</copyright>'+items+'</channel></rss>'

test('sports desks expose only vetted article links and never supply media or a body',()=>{
  assert.deepEqual(new Set(feeds.map(p=>p.source)),new Set(fixtures.keys()))
  for(const publisher of feeds){
    const url=fixtures.get(publisher.source)
    assert.ok(isAllowedRequest(publisher.feed))
    assert.ok(!isAllowedRequest(url))
    assert.equal(publisher.language,'en')
    const [row]=parseFeed(rss(item(url,undefined,60000,
      '<content:encoded>Do not copy</content:encoded><media:thumbnail url="https://i.guim.co.uk/image.jpg"/>')),publisher)
    assert.equal(row.topic,'体育')
    assert.equal(row.body,'')
    assert.ok(row.imageRestricted&&!row.imageURL&&!row.video&&!row.fullText&&!row.figureLinks)
    assert.equal(primaryPage(row),undefined)
    const [checked]=screenPublisherText([row])
    assert.equal(checked.review.sourceStatus,'matched')
    assert.ok(safePage(reference(checked)))
    assert.deepEqual(Object.keys(reference(checked)).sort(),['publishedAt','source','title','url'])
    assert.deepEqual(screenPublisherText([{...row,title:'Explicit pornography'}]),[])
    for(const bad of [url.replace('www.','untrusted.'),url+'?next=1',url.replace('city-united','betting'),
        'https://www.'+publisher.host+'/video/watch/12345','https://www.'+publisher.host+'/news/general']){
      assert.deepEqual(parseFeed(rss(item(bad)),publisher),[])
      assert.equal(sourceOf({...row,url:bad}),'unverified')
    }
    assert.deepEqual(parseFeed(rss(item(url,'City United free bets and sign-up offer')),publisher),[])
  }
})

test('reading pool cannot affect ranking, wire inputs, publisher counts or minimum edition size',async()=>{
  const normal=sources.find(p=>p.source==='BBC Sport')
  const headlines=['Harbor marathon begins','Chess champions play in Rome','Tokyo hosts swimming','Berlin cup final',
    'Local riders tour Norway','Australian tennis return','Cricket league expansion','French cycling season',
    'Canada announces roster','Ski race postponed']
  const request=async url=>{
    const feed=feeds.find(p=>p.feed===url)
    return new Response(rss(feed?item(fixtures.get(feed.source))+item(fixtures.get(feed.source),undefined,90000000):
      headlines.map((t,i)=>item('https://www.bbc.co.uk/sport/reports/'+i,t)).join('')))
  }
  const counts=new Map()
  let candidates,extra,analyzed
  const stories=await collectNews({feeds:[normal,...feeds],request,onFeed:(p,n)=>counts.set(p.source,n),
    onCandidates:(rows,reading)=>{candidates=rows;extra=reading},analyze:rows=>{analyzed=rows}})
  assert.equal(stories.length,10)
  assert.ok(stories.every(row=>row.source===normal.source&&!row.related.length))
  assert.equal(candidates.length,10)
  assert.equal(analyzed,candidates)
  assert.deepEqual(extra.map(row=>row.source),feeds.map(p=>p.source))
  for(const p of feeds)assert.equal(counts.get(p.source),1)
  await assert.rejects(collectNews({feeds,request}),/Not enough/)
})
