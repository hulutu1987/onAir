import test from 'node:test'
import assert from 'node:assert/strict'
import {classify,parseFeed} from './parse.mjs'
import {sources} from './sources.mjs'
import {topicSlugs} from '../topics.mjs'
import {topics} from '../fields.mjs'
import {buildChannels} from './channels.mjs'
import {screenPublisherText} from '../safety/portable.mjs'
import {publicWire,validWire} from './wire.mjs'
import {allowedPublisherImage} from './publisher-images.mjs'

const now = Date.parse('2026-12-22T08:00:00Z')
const added = {'政治':'politics','金融':'finance','游戏':'gaming','加密币':'crypto','娱乐':'entertainment','动漫':'anime'}
const rss = (publisher,title,extra='')=>'<rss><channel><item><title>'+title+'</title>'+
  '<description>The newsroom has released an update on the story.</description>'+
  '<link>https://'+publisher.host+'/news/'+topicSlugs[publisher.topic]+'/item</link><pubDate>'+new Date(now).toUTCString()+
  '</pubDate>'+extra+'</item></channel></rss>'

test('general headlines distinguish specialist coverage from sports, business and technology',()=>{
  for(const [topic,titles] of Object.entries({
    '政治':['Parliament to debate the election schedule','首相公布新一届内阁名单','Senado debate eleições'],
    '金融':['Central bank cuts interest rates','Bond yields rise after Fed meeting','美联储议息前港股高开'],
    '游戏':['Microsoft expands Xbox Game Pass','League of Legends esports championship','任天堂推出新游戏机'],
    '加密币':['New Bitcoin ETFs start trading','Ethereum blockchain upgrade','香港发布稳定币市场监管意见'],
    '娱乐':['电影票房创新高','歌手公布演唱会日期','New album wins Grammy','Box office breaks record'],
    '动漫':['New Pokémon anime trailer released','新番动画定档','人气漫画宣布动画化','Webtoon gets a second season','Animated film wins Oscar'],
    '文化':['故宫博物馆举办文物展览','Museum of Modern Art opens overseas'],
    '体育':['Football league postpones its first game','篮球联赛第二场比赛延期'],
    '财经':['Company earnings rise on retail sales','晶片公司财报出炉'],
    '科技':['New encryption technology announced by Microsoft','新一代芯片采用多层加密技术']
  })) for(const title of titles)assert.equal(classify(title).topic,topic,title)
})

test('each additional publisher section has an independent channel and can enter text bulletins',()=>{
  assert.equal(topics.size,16)
  assert.equal(topicSlugs['财经'],'business')
  assert.equal(new Set(Object.values(topicSlugs)).size,topics.size)
  assert.equal(new Set(sources.map(s=>s.feed)).size,sources.length)
  const reports=[]
  for(const [topic,slug] of Object.entries(added)) {
    assert.ok(topics.has(topic))
    assert.equal(topicSlugs[topic],slug)
    const listings=sources.filter(x=>x.topic===topic&&x.scope==='topic'&&x.language==='en')
    assert.ok(new Set(listings.map(x=>x.source)).size>=2)
    for(const pub of listings) {
      const [item]=parseFeed(rss(pub,'Latest '+slug+' developments from '+pub.source),pub,now)
      assert.equal(item.topic,topic)
      reports.push(item)
    }
  }
  const stories=screenPublisherText(reports).map(row=>({...row,ranking:{}}))
  assert.equal(stories.length,reports.length)
  const {channels}=buildChannels({stories,top:[]})
  assert.equal(Object.keys(channels).length,18)
  for(const [name,slug] of Object.entries(added)){
    const items=JSON.parse(channels['topic-'+slug].payload)
    assert.ok(items.length>=2 && items.every(x=>x.topic===name))
  }
  const wire=publicWire(stories,now)
  assert.equal(wire.length,reports.length)
  assert.ok(validWire(wire,now))
  assert.ok(!validWire([{...wire[0],topic:'unsupported'}],now))
})

test('broad RSS categories refine by headline and paid content is filtered',()=>{
  const tech=sources.find(x=>x.source==='BBC News'&&x.topic==='科技')
  const business=sources.find(x=>x.source==='BBC News'&&x.topic==='财经')
  const games=sources.find(x=>x.source==='GameSpot')
  const culture=sources.find(x=>x.topic==='文化'&&x.scope==='topic')
  for(const [pub,title,topic] of [
    [business,'Stocks rise in early trading','金融'],[tech,'Xbox announces console update','游戏'],
    [culture,'导演分享新电影预告','娱乐'],[games,'RPG gets anime adaptation','动漫'],
    [business,'Bitcoin market expands','加密币'],[business,'Company dividend announced','财经']
  ]) assert.equal(parseFeed(rss(pub,title),pub,now)[0].topic,topic)
  for(const flag of ['<metadata:sponsored>true</metadata:sponsored>','<cf:isPaid>1</cf:isPaid>',
    '<category>Deals,Gaming,News</category>','<category>Paid content</category>']) {
    assert.deepEqual(parseFeed(rss(games,'New game for consoles',flag),games,now),[])
  }
  assert.equal(parseFeed(rss(games,'Console news','<cf:isPaid>false</cf:isPaid>'),games,now).length,1)
})

test('specialist media use only their own allowed image routes and respect image restrictions',()=>{
  const photo='https://www.tbstat.com/cdn-cgi/image/width=1600,height=900,fit=cover,format=jpeg,quality=80/wp/uploads/2026/10/photo.jpg'
  const pub=sources.find(x=>x.source==='The Block')
  const tag='<media:content type="image/*" medium="image" url="'+photo+'"/>'
  assert.equal(parseFeed(rss(pub,'Asset market opens',tag),pub,now)[0].imageURL,photo)
  assert.ok(!parseFeed(rss(pub,'Asset market opens',tag+'<dc:rights>No redistribution</dc:rights>'),pub,now)[0].imageURL)
  assert.ok(!allowedPublisherImage(pub,photo.replace('/wp/uploads/','/other/')))
  for(const [source,url] of [
    ['Crunchyroll News','https://a.storyblok.com/f/178900/960x540/0670a40c7e/the-crow.jpg'],
    ['The Economic Times','https://img.etimg.com/photo/msid-123456789,imgsize-283919.cms'],
    ['PC Gamer','https://cdn.mos.cms.futurecdn.net/DG4sjRctE27r-1920-80.png'],
    ['GameSpot','https://www.gamespot.com/wp-content/uploads/2026/12/cover.png?w=300'],
    ['The Block',photo],['Decrypt','https://cdn.decrypt.co/wp-content/uploads/2026/02/cover.jpg']
  ]){
    assert.ok(allowedPublisherImage(source,url))
    assert.ok(!allowedPublisherImage('BBC News',url))
    assert.ok(!allowedPublisherImage(source,url.replace('.com/','.com.example.org/').replace('.net/','.net.example.org/').replace('.co/','.co.example.org/').replace('.me/','.me.example.org/')))
  }
})

test('respect publisher page restrictions and isolate the Crunchyroll image tenant',()=>{
  for(const [source,url] of [
    ['Anime Corner','https://static.animecorner.me/2026/12/1797945525-83e86a1582092e9e04cea79f4e6fe307-1024x576.png'],
    ['Anime News Network','https://www.animenewsnetwork.com/thumbnails/crop600x315gF3/cms/news.10/245050/images-12.jfif.jpeg'],
    ['AnimeTV','https://animetv-jp.net/wp-content/uploads/2026/12/640.jpg'],
  ]){
    const pub=sources.find(x=>x.source===source)
    const [item]=parseFeed(rss(pub,'Upcoming anime announced','<media:thumbnail url="'+url+'"/>'),pub,now)
    assert.equal(item.imageRestricted,true)
    assert.equal(item.imageURL,null)
    assert.ok(!allowedPublisherImage(pub,url))
    assert.deepEqual(parseFeed(rss(pub,'Giveaway: new anime bundle'),pub,now),[])
  }
  const pub=sources.find(x=>x.source==='Crunchyroll News')
  const url='https://a.storyblok.com/f/178900/960x540/0670a40c7e/the-crow.jpg'
  const [item]=parseFeed(rss(pub,'Upcoming anime announced','<media:thumbnail url="'+url+'"/>'),pub,now)
  assert.equal(item.imageURL,url)
  assert.ok(!allowedPublisherImage(pub,url.replace('/178900/','/555555/')))
})
