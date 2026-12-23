import test from 'node:test'
import assert from 'node:assert/strict'
import {parseFeed} from '../feeds/parse.mjs'
import {fetchFeed} from '../feeds/index.mjs'
import {sources} from '../feeds/sources.mjs'
import {probe} from '../edge/probe.mjs'

const publisher=sources.find(p=>p.source==='PC Gamer')
const title='Regulators outline plans for a new set of online standards'
const url='https://www.pcgamer.com/software/platforms/updates/'
const page={source:publisher.source,url,title}
const post='https://x.com/davidbaszucki/status/2135424482957533219'
const alias='https://twitter.com/DavidBaszucki/status/2135424482957533219?s=46'
const another='https://x.com/elonmusk/status/2135424482957533220'
const link=href=>'<a href="'+href+'">his public post</a>'
const paragraph=href=>'<p>The company executive replied to the announcement in '+link(href)+' earlier this morning.</p>'
const embed=href=>'<blockquote class="twitter-tweet"><p>Public quotation.</p>— Author '+link(href)+'</blockquote>'
const feed=(html,opts={})=>'<rss><channel>'+(opts.channel??'')+'<item><title>'+title+
  '</title><link>'+(opts.url??url)+'</link><pubDate>'+new Date(Date.now()-5000).toUTCString()+'</pubDate>'+
  '<description><![CDATA['+(opts.description??'The new plan was presented by regulators at a public meeting this morning.')+
  ']]></description>'+(opts.meta??'')+'<content:encoded><![CDATA['+html+']]></content:encoded></item></channel></rss>'
function parse(html,opts={}){
  const items=parseFeed(feed(html,opts),opts.publisher??publisher)
  assert.equal(items.length,1)
  return items[0]
}
const content=Array.from({length:6},(_,n)=>'<p>Section '+n+' outlines detailed policy proposals unveiled by the agency. Market participants are reviewing the announcement and the new forecast published this evening.</p>').join('')
const document=(html,meta='')=>'<html><head>'+meta+'</head><body><article><h1>'+title+'</h1>'+content+html+'<p>The committee will meet again next week.</p></article></body></html>'
const check=(html,meta='',headers={})=>probe(page,async target=>{
  assert.equal(target,url)
  return new Response(document(html,meta),{headers:{'Content-Type':'text/html',...headers}})
})

test('approved RSS and visible article paragraphs yield canonical person URLs only',async()=>{
  const markup=paragraph(alias)+paragraph(post)+embed(another)
  assert.deepEqual(parse(markup).figureLinks,[post,another])
  assert.deepEqual(parse('',{description:paragraph(alias)}).figureLinks,[post])
  assert.deepEqual(parse('',{description:paragraph(alias).slice(3,-4)}).figureLinks,[post])
  assert.deepEqual(parse('<figure>'+embed(alias)+'</figure>').figureLinks,[post])
  assert.deepEqual(parse(markup.replaceAll('<','&lt;').replaceAll('>','&gt;')).figureLinks,[post,another])
  const result=await check(markup)
  assert.deepEqual(result.figureLinks,[post,another])
  assert.deepEqual(Object.keys(result),['paragraphs','characters','figureLinks'])
  assert.doesNotMatch(JSON.stringify(result),/quotation|Section|announcement|\?s=/)
  assert.deepEqual((await check('<figure>'+embed(alias)+'</figure>')).figureLinks,[post])
})

test('optional discovery rejects hidden, recommended, scripted and unrelated content in feeds and pages',async()=>{
  const ignored=[
    '<aside>'+paragraph(post)+'</aside>','<div class="relatedStories">'+paragraph(post)+'</div>',
    '<div class="most-read">'+paragraph(post)+'</div>','<div role="complementary">'+embed(post)+'</div>',
    '<div data-testid="recommended-post">'+embed(post)+'</div>','<div hidden>'+paragraph(post)+'</div>',
    '<div style="opacity: 0!important">'+paragraph(post)+'</div>','<div aria-hidden="true">'+paragraph(post)+'</div>',
    '<div class="sr-only">'+paragraph(post)+'</div>','<template>'+paragraph(post)+'</template>',
    '<script>'+paragraph(post)+'</script>','<!-- '+paragraph(post)+' -->','<p>Read also '+link(alias)+'</p>',
    '<div>'+link(post)+'</div>','<p>'+link(post)+'</p>',paragraph(post+'?redirect=https://outside.example/'),
    paragraph(post).replace('<a ','<a rel="nofollow" '),paragraph(post).replace('<a ','<a onclick="go()" '),
    paragraph(post+'0'),paragraph(post.replace('davidbaszucki','nottrusted')),paragraph(post.replace('x.com','x.com.evil.example')),
    paragraph('https://news.example/redirect?url='+post),paragraph(post.replace('https:','http:')),
    paragraph(post)+paragraph(post.replace('davidbaszucki','elonmusk'))]
  for(const html of ignored){
    assert.equal(parse(html).figureLinks,undefined,html)
    assert.equal((await check(html))?.figureLinks,undefined,html)
  }
})

test('publisher opt-outs, unapproved feeds and pages, ambiguous and oversized fragments never contribute links',async()=>{
  const html=paragraph(post)
  for(const opts of [{channel:'<robots>nofollow</robots>'},{meta:'<copyright>No reproduction</copyright>'},
    {channel:'<copyright>All rights reserved</copyright>'},{url:'https://members.pcgamer.com/story'},
    {url:'https://www.pcgamer.com/profile/story'},{url:'https://www.pcgamer.com/share/story'},
    {publisher:{...publisher,feed:'https://outside.example/rss'}}])assert.equal(parse(html,opts).figureLinks,undefined)
  for(const bad of [html+'<div>',html+'<p>Subscribe to continue reading</p>',html+'x'.repeat(80001),
    '<div>'.repeat(50)+html+'</div>'.repeat(50)])assert.equal(parse(bad).figureLinks,undefined)
  assert.equal(await check(html,'<meta name="robots" content="noindex">'),null)
  assert.equal(await check(html+'<p>Subscribe to continue reading</p>'),null)
  assert.equal((await check(html,'<meta name="robots" content="nofollow">')).figureLinks,undefined)
  for(const headers of [{'X-Robots-Tag':'nofollow'},{'X-Rights':'No reproduction'}])
    assert.deepEqual(Object.keys(await check(html,'',headers)),['paragraphs','characters'])
  assert.equal(await probe({...page,url:'https://example.org/story'},()=>assert.fail()),null)
})

test('restricted HTTP 200 and a later 304 both withdraw cached discovery without discarding ordinary stories',async t=>{
  const responses=[
    new Response(feed(paragraph(post)),{headers:{'X-Robots-Tag':'nofollow'}}),
    new Response(feed(paragraph(post)),{headers:{etag:'test'}}),
    new Response(null,{status:304,headers:{'X-Rights':'No reproduction'}}),
    new Response(null,{status:304})]
  const original=globalThis.fetch
  t.after(()=>{globalThis.fetch=original})
  globalThis.fetch=async target=>{
    assert.equal(target,publisher.feed)
    return responses.shift()
  }
  for(const expected of [undefined,[post],undefined,undefined]){
    const rows=await fetchFeed(publisher,fetch)
    assert.equal(rows.length,1)
    assert.deepEqual(rows[0].figureLinks,expected)
  }
})
