import test from 'node:test'
import assert from 'node:assert/strict'
import {sampleEdition} from '../test/fixtures/sample.mjs'
import { collectNews } from './index.mjs'
import { uniqueCovers } from './covers.mjs'
import { parseFeed, parseSina } from './parse.mjs'
import { rankNews } from './rank.mjs'

const feed = {source: '地方日报', feed: 'https://sample.test/feed', host: 'sample.test', region: '亚洲', topic: '国际', scope: 'world'}
const date = Date.parse('2026-11-01T08:30:00Z')
const rss = content => '<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>' + content + '</channel></rss>'
const item = ({title = '新建地铁明日正式通车', path = 'https://sample.test/news', time = date, extra = ''} = {}) =>
  `<item><title><![CDATA[${title}]]></title><link>${path}</link>
    <pubDate>${new Date(time).toUTCString()}</pubDate>
    <description><![CDATA[<p>新闻稿第一段 &amp; 簡報，提醒旅客记得提前查看官方网站提供的最新时刻表。</p>]]></description>
    ${extra}</item>`
const story = (opts, source = feed.source) => parseFeed(rss(item(opts)), {...feed, source}, date)[0]

test('normalise RSS text, strip HTML and tracking while retaining stable article IDs', () => {
  const result = story({path: 'http://sample.test/news?id=8&amp;utm_source=feed#link'})
  assert.equal(result.url, 'https://sample.test/news?id=8')
  assert.equal(result.summary, '新闻稿第一段 & 简报，提醒旅客记得提前查看官方网站提供的最新时刻表。')
  assert.equal(result.publishedAt, '2026-11-01T08:30:00.000Z')
  assert.equal(result.id, story({path: result.url}).id)
  assert.match(result.id, /^feed-[a-f0-9]{24}$/)
  assert.equal(result.imageURL, null)
})

test('skip stale, late, off-publisher links and reject DTD markup', () => {
  assert.equal(story({time: date - 8*86_400_000}), undefined)
  assert.equal(story({time: date + 6*60_000}), undefined)
  for (const path of ['file:///tmp/photo', 'https://notsample.test/', 'https://sample.test@wrong.test/', 'https://sample.test:8080/']) {
    assert.equal(story({path}), undefined)
  }
  assert.throws(() => parseFeed('<!DOCTYPE rss>' + rss(item()), feed, date), /Unsupported/)
})

test('RSS dates require an explicit timezone and a real calendar time', () => {
  const stamp = new Date(date).toUTCString()
  const parse = time => parseFeed(rss(item().replace(stamp, time)), feed, date)[0]
  for (const invalid of ['2026-10-31T23:00:00', '01 Nov 2026 08:00:00', 'Sun, 32 Oct 2026 08:00:00 GMT',
    'Sat, 31 Oct 2026 24:00:00 GMT', 'Sun, 1 Nov 2026 09:00:00 +9960', '2026-10-31T24:00:00Z']) {
    assert.equal(parse(invalid), undefined, invalid)
  }
  const march = Date.parse('2026-03-02T18:00:00Z')
  for (const invalid of ['Sun, 29 Feb 2026 08:00:00 GMT', '2026-02-30T10:00:00Z']) {
    assert.deepEqual(parseFeed(rss(item().replace(stamp,invalid)), feed, march), [])
  }
  for (const valid of ['Sun, 1 Nov 2026 03:30:00 EST', '01 Nov 2026 16:30 +0800',
    '2026-11-01T16:30:00+08:00','Sun, 01 Nov 2026 08:30:00 Z']) {
    assert.equal(parse(valid)?.date, date, valid)
  }
})

test('editing one article across multiple feeds retains the earliest publication and latest wording', () => {
  const before = story({title:'Airport suspends flights',time:date-600_000})
  const update = story({title:'Airport starts to resume flights'})
  for (const items of [[before,update],[update,before]]) {
    const rows = rankNews(items,date)
    assert.equal(rows.length,1)
    assert.equal(rows[0].publishedAt,before.publishedAt)
    assert.equal(rows[0].title,update.title)
  }
})

test('CC0 follows the image node only and an uncredited preview names the publisher', () => {
  const url='https://ichef.bbci.co.uk/ace/standard/240/photo.jpg'
  const record=extra=>parseFeed(rss(item({path:'https://www.bbc.co.uk/news/item',extra})),
    {...feed,source:'BBC News',host:'bbc.co.uk'},date)[0]
  const original = '<media:content url="'+url+'"><media:license href="https://creativecommons.org/publicdomain/zero/1.0/"/>'+
    '<media:credit>City Desk</media:credit></media:content>'
  const article=record(original)
  assert.equal(article.imageURL,url)
  assert.equal(article.imageSourceURL,article.url)
  assert.equal(article.imageCredit,'City Desk · CC0')
  assert.equal(record(original.replace('City Desk','')).imageCredit,'BBC News · CC0')
  assert.equal(record('<media:license>Public domain</media:license><media:thumbnail url="'+url+'"/>').imageCredit,'BBC News')
  for(const extra of [original.replace('ichef.bbci.co.uk','unknown.test'),original.replace('publicdomain/zero/1.0','licenses/by/4.0')])
    assert.equal(record(extra).imageURL,null)
})

test('published images must belong to the story and each digest appears at most once',()=>{
  const cover={imageURL:'/media/safe-'+'a'.repeat(64),imageCredit:'Example · CC0'}
  const listed=(n,more={})=>({...cover,url:'https://paper.test/'+n,imageSourceURL:'https://paper.test/'+n,...more})
  const rows=[listed(1),listed(2,{englishRank:1}),listed(3,{imageSourceURL:'https://other.test/'}),
    listed(4,{imageURL:'x',imageCredit:'File photo · Subject · Name / Commons · CC0'})]
  assert.equal(uniqueCovers(rows),rows)
  assert.deepEqual(rows.map(s=>s.imageURL),[undefined,cover.imageURL,undefined,undefined])
  assert.ok(rows.every(s=>s.imageURL||!s.imageCredit&&!s.imageSourceURL))
})

test('NASA article photos require a named first-party credit on the same figure',()=>{
  const source={...feed,source:'NASA',host:'nasa.gov'}
  const path='https://www.nasa.gov/article/mission/'
  const image='https://www.nasa.gov/wp-content/uploads/2026/11/launch123.jpg'
  const figure='<figure><img alt="Launch" src="'+image+'?w=2048"></figure><figcaption><div class="hds-credits">NASA/Jane Doe</div></figcaption>'
  const parse=html=>parseFeed(rss(item({path,extra:'<content:encoded><![CDATA['+html+']]></content:encoded>'})),source,date)[0]
  assert.equal(parse(figure).imageURL,image+'?w=960')
  assert.equal(parse(figure).imageCredit,'NASA/Jane Doe')
  assert.equal(parse(figure).imageSourceURL,path)
  for (const html of [figure.replace('NASA/','NASA/Partner/'),figure.replace('www.nasa.gov','example.org'),
      figure+' Copyright',figure.replace('Launch','Logo'),'<p><!DOCTYPE html>'+figure]) {
    assert.equal(parse(html).imageURL,null)
  }
  assert.throws(()=>parseFeed('<!DOCTYPE rss>'+rss(item({path})),source,date))
})

test('cross-language coverage aggregates URLs and separate publishers without counting syndication twice', () => {
  const a = story({title:'美国出台人工智能芯片出口政策',path:'https://sample.test/chip'})
  const b = story({title:'US lawmakers restrict AI chip exports',path:'https://sample.test/chip2'}, 'City News')
  const c = story({title:'US hosts sports event',path:'https://sample.test/sport'}, 'Sports News')
  const ranked = rankNews([a, a, b, c], date)
  assert.equal(ranked.length, 2)
  assert.equal(ranked[0].title, b.title)
  assert.deepEqual(ranked[0].related, [{title: a.title, source: a.source, url: a.url, publishedAt: a.publishedAt}])
  assert.ok(ranked[0].score > ranked[1].score)
  assert.equal(ranked[1].related.length, 0)
  assert.equal('position' in ranked[0], false)
})

test('partial network failure leaves usable feeds; no refresh on fewer than 10 distinct stories', async () => {
  const stories = ['早市恢复营业','机场新增航线','图书馆延时开放','大型展览揭幕','越野大赛报名','交通管制调整','高山植物普查','美术馆新馆开门','手机系统升级','海边露营指南','校车试点启动']
  const text = rss(stories.map((title,i) => item({title,path: 'https://sample.test/' + i,time: Date.now()})).join(''))
  const request = async url => url === feed.feed ? new Response(text) : new Response('offline', {status:503})
  const errors = [], counts = []
  const result = await collectNews({request,feeds:[feed,{...feed,feed:'https://offline.test/'}],
    onFeed: (f,count) => counts.push([f.feed,count]), onError: f => errors.push(f.feed)})
  assert.equal(result.length, 11)
  assert.deepEqual(counts,[[feed.feed,11]])
  assert.deepEqual(errors,['https://offline.test/'])
  const earlier = new Date(Date.now()-3600_000).toISOString()
  const expired = Date.now()-8*86_400_000
  const history = new Map([[result[0].id,earlier],[result[1].id,expired]])
  const next = await collectNews({request,feeds:[feed],publishedAtById:history,
    onFeed: (f,count) => counts.push([f.feed,count])})
  assert.equal(next.length,10)
  assert.equal(next.find(x=>x.id===result[0].id).publishedAt,earlier)
  assert.ok(!next.some(x=>x.id===result[1].id))
  assert.deepEqual(counts.at(-1),[feed.feed,10])
  await assert.rejects(collectNews({request: async () => new Response(rss(item({time: Date.now()}))), feeds:[feed]}), /Not enough/)
})

test('timeout retry is bounded and observation includes candidates before ranking', async () => {
  const text=rss(item({time:Date.now()}))
  let calls=0
  const seen=new Map()
  const request=async()=>{
    if(++calls===1) throw new DOMException('Slow','TimeoutError')
    return new Response(text)
  }
  await assert.rejects(collectNews({request,feeds:[feed],onObserved:(id,at)=>seen.set(id,at)}),/Not enough/)
  assert.equal(calls,2)
  assert.equal(seen.size,1)
  calls=0
  await assert.rejects(collectNews({request:async()=>{calls++;return new Response('',{status:429})},feeds:[feed]}),/Not enough/)
  assert.equal(calls,1)
})

test('test fixture is sorted, attributed, unique and valid for mobile decoding', () => {
  const stories = sampleEdition()
  assert.ok(stories.length >= 10 && stories.length <= 160)
  assert.equal(new Set(stories.map(x => x.id)).size, stories.length)
  assert.equal(new Set(stories.map(x => x.topic)).size, 10)
  assert.ok(new Set(stories.map(x => x.region)).size >= 6)
  assert.ok(new Set(stories.map(x => x.source)).size >= 10)
  for (const [i,x] of stories.entries()) {
    assert.ok(x.title && x.summary && x.region && x.source && typeof x.body === 'string')
    assert.match(x.url,/^https:\/\//)
    assert.ok(Number.isFinite(Date.parse(x.publishedAt)))
    assert.ok(x.score > 0 && (!i || x.score <= stories[i-1].score))
    assert.ok(Array.isArray(x.related))
    for (const related of x.related) {
      assert.ok(related.source !== x.source && related.title && related.url.startsWith('https://'))
    }
    if (x.imageURL) {
      assert.match(x.imageSourceURL, /^https:\/\//)
      assert.ok(x.imageCredit)
    }
  }
})

test('Sina uses published time (+08) and metadata only, with a strict host and per-refresh cap', async () => {
  const path = i => 'https://news.sina.com.cn/w/2026-11-01/doc-a' + i + '.shtml'
  const header = i => '<h2><a href="' + path(i) + '">link</a></h2>'
  const listing = Array.from({length:10},(_,i)=>header(i)).join('')
  const calls = []
  const fetchMeta = async url => {
    calls.push(url)
    const stamp = url===path(1) ? '18:12:00' : '15:35:42'
    return new Response(`<head>
      <meta property="og:title" content="今天地铁新线全线贯通" />
      <meta property="og:url" content="${url}" />
      <meta property="og:description" content="乘客可以换乘三条线路，通勤时间预计节省近一小时。" />
      <meta property="og:author" content="地方日报" />
      <meta property="og:image" content="https://sample.test/unsupported.jpg"/>
      <meta property="og:published_time" content="2026-11-01 ${stamp}" />
      <meta property="og:updated_time" content="2026-11-02 11:04:00" />
      </head><body>Never replicate this article</body>`)
  }
  const publisher = {...feed, source: 'Sina News', platform: 'Sina'}
  const rows = await parseSina(header(7).replace('news.sina.com.cn','unrelated.example') + listing,publisher,fetchMeta,date)
  assert.deepEqual(calls,[path(0),path(1),path(2),path(3)])
  assert.equal(rows.length,3)
  assert.equal(rows[0].publishedAt,'2026-11-01T07:35:42.000Z')
  assert.equal(rows[0].platform,'Sina')
  assert.equal(rows[0].imageURL,null)
  assert.equal(rows[0].body,'')
  assert.match(rows[0].summary,/地方日报/)
})

test('a new story beats an older viral story and future or missing timestamps are discarded', () => {
  const breaking = story({title:'Major earthquake hits Tokyo',path:'https://sample.test/quake',time: date-60000})
  const news = ['Capitol approves funding for toll roads', 'Capitol approves funding for toll roads'].map((title,i) =>
    story({title,path:'https://sample.test/toll' + i,time:date-20*60000},'Media ' + i))
  const rows = rankNews([breaking,...news,{...breaking,publishedAt:null,url:'https://sample.test/invalid'},
    {...breaking,publishedAt:new Date(date+1).toISOString(),url:'https://sample.test/future'}],date)
  assert.equal(rows.length,2)
  assert.equal(rows[0].title,breaking.title)
  assert.equal(rows[1].related.length,1)
})

test('avoid flooding the front page, retain distinct platform posts, deprioritize ads and stale news', () => {
  const titles = ['Storm forces airport closure','Volcano erupts near island','French president arrives in Rome',
    'London parliament adopts bill','China releases growth figures','Farmers protest in Quito','Power lines down in Ohio',
    'Bangkok transit expands','Inflation eases in Canada','Brazil wins gold','Earthquake strikes near Tokyo','National election begins']
  const rows = titles.map((title,i) => story({title, path:'https://sample.test/article'+i, time:date-i*60000},
    i<4 ? 'Popular Daily' : 'Local Times ' + i))
  const social = {...rows[0],platform:'X',handle:'@city',id:'feed-post',url:'https://x.com/city/status/12345'}
  const ad = story({title:'Best deals for Christmas',path:'https://sample.test/ad'})
  const old = story({title:'Musicians honored in Oslo',path:'https://sample.test/old',time:date-26*3600_000})
  const ranked = rankNews([...rows,ad,old,social],date)
  assert.equal(ranked.filter(x=>x.title===social.title).length,2)
  const top = ranked.slice(0,10)
  assert.equal(new Set(top.map(x=>x.title)).size,10)
  assert.equal(top.filter(x=>x.source==='Popular Daily').length,2)
  assert.equal(top.filter(x=>x.title===ad.title || x.title===old.title).length,0)
})

test('headlines with different number formats and demonyms cluster with both article links', () => {
  const a = story({title: 'Three rare lynx rescued from flooding in Germany',path:'https://sample.test/germany'})
  const b = story({title: 'German rescuers save 3 rare lynx from river',path:'https://sample.test/rescue'},'News Desk')
  const ranked = rankNews([a,b],date)
  assert.equal(ranked.length,1)
  assert.equal(ranked[0].related.length,1)
  assert.notEqual(ranked[0].url, ranked[0].related[0].url)
  assert.equal(story({title: 'Cold snap spreads across town'}).topic,'环境')
  assert.equal(story({title: 'Investor outlook for European economies'}).topic,'财经')
})

test('latest qualifying reports display in chronological order and keep real publisher times', () => {
  const a = story({title:'新加坡交通服务恢复正常', path:'https://sample.test/sg',time:date-60000})
  const b = story({title:'New telescope peers beyond the galaxy',path:'https://sample.test/telescope',time:date-240000})
  assert.deepEqual(rankNews([b,a],date).map(x=>x.publishedAt), [a.publishedAt,b.publishedAt])
})

test('English preference only boosts recent news and retains a global edition', () => {
  const other = {...story({title:'新的区域铁路开通运营',path:'https://sample.test/rail',time:date-12000}),language:'zh'}
  const topics = ['aviation','football','weather','government','gallery','gardening','museum','parks','stations','coastline']
  const english = topics.map((title,i)=>({...story({title:'Latest '+title,path:'https://sample.test/'+i,time:date-(10+i)*60000},'Desk'+i),language:'en'}))
  const both = rankNews([other,...english],date)
  assert.equal(both[0].id,other.id)
  assert.equal(both[0].englishRank,undefined)
  assert.deepEqual(both.filter(x=>x.englishRank).sort((a,b)=>a.englishRank-b.englishRank).map(x=>x.id),english.map(x=>x.id))
  const old = english.map(x=>({...x,publishedAt:new Date(date-7200000).toISOString()}))
  assert.equal(rankNews([other,...old],date)[0].englishRank,1)
})
