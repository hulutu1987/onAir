import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseFeed,parseSina} from './parse.mjs'
import {allowedPublisherImage,deniesImages,publisherPageImage,publisherPageImages} from './publisher-images.mjs'
import {sources} from './sources.mjs'

const publisher=name=>sources.find(s=>s.source===name)
const now=Date.parse('2026-12-22T08:00:00Z')
const date=new Date(now).toUTCString()
const bbc='https://ichef.bbci.co.uk/ace/standard/240/cpsprodpb/landing.jpg'
const thumb='<media:thumbnail width="240" height="135" url="'+bbc+'"/>'
const item=(host,extra='',n=1)=>'<item><title>New train line opens</title><link>https://'+host+'/news/'+n+
  '</link><description>Trains will run between the two towns hourly.</description><pubDate>'+date+'</pubDate>'+extra+'</item>'
const rss=(...parts)=>'<rss><channel>'+parts.join('')+'</channel></rss>'
function parse(name,extra,channel='') {
  const pub=publisher(name)
  return parseFeed(rss(channel,item(pub.host,extra)),pub,now)[0]
}

test('RSS thumbnail, enclosure and grouped images use their own article and publisher-specific credit',()=>{
  const british=parse('BBC News',thumb)
  assert.equal(british.imageURL,bbc)
  assert.equal(british.imageCredit,'BBC News')
  assert.equal(british.imageSourceURL,british.url)
  const url='https://cdn.i-scmp.com/sites/default/files/styles/1280x720/public/reporter.jpg'
  const enclosure='<enclosure type="image/jpeg" url="'+url+'?itok=a&amp;v=2"/>'
  assert.equal(parse('South China Morning Post',enclosure).imageURL,url+'?itok=a&v=2')
  assert.equal(parse('BBC News',enclosure).imageURL,null)
  const nyt='<media:group><media:content url="https://static01.nyt.com/images/2026/photo.jpg"/>'+
    '<media:credit>Newsroom</media:credit><media:credit role="photographer">A. Photographer</media:credit></media:group>'
  assert.equal(parse('The New York Times',nyt).imageCredit,'A. Photographer')
  const named='<media:content url="'+bbc+'"><media:credit>Local Agency</media:credit>'+
    '<media:license>Public domain</media:license></media:content>'
  const chosen=parse('BBC News',thumb.replace('landing','other')+named)
  assert.equal(chosen.imageURL,bbc)
  assert.equal(chosen.imageCredit,'Local Agency · Public domain')
})

test('non-photos, tracker pixels, logos and cross-publisher or redirect targets are never image sources',()=>{
  assert.ok(allowedPublisherImage('BBC News',new URL(bbc)))
  for(const raw of [bbc.replace('https:','http:'),bbc.replace('.uk/','.uk.invalid/'),bbc.replace('ichef','user@ichef'),
    bbc.replace('.uk/','.uk:8443/'),bbc+'#fragment',bbc+'?redirect=https%3A%2F%2Fexample.invalid',bbc+'?w=1',
    bbc.replace('landing','beacon'),bbc.replace('landing','LOGO'),bbc.replace('landing','default-image'),
    bbc.replace('landing','pixel'),bbc.replace('landing','placeholder'),bbc.replace('.jpg','.svg'),
    bbc.replace('landing','%6CogO'),bbc.replace('landing','../redirect/file')]) {
    assert.equal(allowedPublisherImage('BBC News',raw),false,raw)
  }
  assert.equal(parse('BBC News',thumb.replace('240"','1"')).imageURL,null)
  assert.equal(parse('BBC News','<media:content medium="video" url="'+bbc+'"/>').imageURL,null)
  assert.equal(parse('BBC News','<enclosure type="audio/mpeg" url="'+bbc+'"/>').imageURL,null)
})

test('inline images require a visible editorial tag, sufficient size and the publication CDN',()=>{
  const image='https://img.ithome.com/newsuploadfiles/2026/12/article-photo.png'
  const photo='<img src="'+image+'" data-credit="Publisher photographer" w="1400" h="720">'
  const inline=html=>parse('IT Home','<content:encoded><![CDATA['+html+']]></content:encoded>')
  const valid=inline('<script>'+photo.replace('article','script')+'</script>'+photo.replace('img.ithome.com','other.invalid')+photo)
  assert.equal(valid.imageURL,image)
  assert.equal(valid.imageCredit,'Publisher photographer')
  for(const s of [photo.replace('720','1'),photo.replace('img ','img hidden '),photo.replace('img ','img class="avatar" '),
    '<img src="'+image+'">',photo.replace('w="1400"','style="display:none"')])assert.equal(inline(s).imageURL,null)
})

test('explicit channel restrictions override thumbnails and prevent a second attempt through HTML',()=>{
  for(const message of ['ALL RIGHTS RESERVED','For personal use only','may not be reproduced',
    '未经授权不得转载','禁止轉載','版權所有','© Rights managed','Attribution required','Do not redistribute',
    'CC BY-NC','without prior written consent','noimageindex','max-image-preview: none']) {
    assert.equal(deniesImages(message),true,message)
    const article=parse('BBC News',thumb,'<copyright>'+message+'</copyright>')
    assert.equal(article.imageRestricted,true)
    assert.equal(article.imageURL,null)
    assert.equal(publisherPageImage('<meta property="og:image" content="'+bbc+'">','BBC News',article),null)
  }
  assert.equal(deniesImages('index, follow, max-image-preview:large'),false)
  assert.equal(deniesImages('Copyright 2026 BBC News'),false)
  assert.equal(deniesImages('<meta name="copyright" content="Publisher,版权所有">'),true)
  assert.equal(deniesImages('<meta content="For personal use only" property="dc.rights">'),true)
  assert.equal(deniesImages('<meta itemprop="license" content="Private">'),true)
  assert.equal(deniesImages('<meta name="copyright" content="Copyright by Publisher">'),false)
  const abc='<media:group><media:content medium="image" url="https://live-production.wcms.abc-cdn.net.au/'+
    'a'.repeat(32)+'?impolicy=wcms_crop_resize"/></media:group>'
  assert.ok(parse('ABC News Australia',abc).imageURL)
  assert.equal(parse('ABC News Australia',abc,'<copyright>All Rights Reserved.</copyright>').imageURL,null)
})

test('item or media restrictions apply locally and never block the next article',()=>{
  for(const restriction of ['<dc:rights>Unauthorized use prohibited</dc:rights>',
    '<media:content><media:restriction relationship="deny">US</media:restriction></media:content>',
    '<media:license href="https://creativecommons.org/licenses/by/4.0/"/>',
    '<content:encoded><![CDATA[<p>严禁转载</p>]]></content:encoded>']) {
    const [denied,allowed]=parseFeed(rss(item('bbc.co.uk',thumb+restriction),item('bbc.co.uk',thumb,2)),publisher('BBC News'),now)
    assert.equal(denied.imageRestricted,true)
    assert.equal(denied.imageCredit,null)
    assert.equal(allowed.imageURL,bbc)
  }
})

test('article head previews validate original URL, host, restrictions and provenance',()=>{
  const url='https://news.ltn.com.tw/news/world/breakingnews/123'
  const photo='https://img.ltn.com.tw/Upload/news/600/2026/12/22/photo.jpg'
  const tag='<meta content="'+photo+'" itemprop="image" property="og:image">'
  const img=(html,story=url)=>publisherPageImage(html,publisher('Liberty Times'),story)
  assert.deepEqual(img(tag),{imageURL:photo,imageCredit:'Liberty Times',imageSourceURL:url})
  assert.equal(img(tag+'<meta property="og:image:credit" content="Chen">').imageCredit,'Chen')
  assert.equal(img(tag,url.replace('.tw/','.tw.invalid/')),null)
  for(const html of ['</head><body>'+tag,'<script>'+tag+'</script>',tag.replace('img.ltn.com.tw','other.invalid'),
    tag+'<meta name="robots" content="noimageindex">',tag+'<meta property="og:url" content="'+url+'4">',
    tag+'<link href="https://creativecommons.org/licenses/by/4.0/" rel="license">',
    tag+'<meta property="og:image:alt" content="Company logo">'])assert.equal(img(html),null)
})

test('Sina references only matching HTTPS article metadata and observes listing and response restrictions',async()=>{
  const url='https://news.sina.com.cn/w/2026-12-22/doc-a1.shtml'
  const picture='https://n.sinaimg.cn/news/crawl/20261222/cover.jpg'
  const listing='<h2><a href="'+url+'">link</a></h2>'
  const page='<head><meta property="og:title" content="北京新建地铁线路今日正式开通">'+
    '<meta property="og:description" content="旅客可以在站台购买车票，请提前查看最新时刻表。">'+
    '<meta property="og:url" content="'+url+'"><meta property="og:image" content="'+picture+'">'+
    '<meta property="og:published_time" content="2026-12-22 12:00:00"></head>'
  const story=async(body=page,headers={},list=listing)=>(await parseSina(list,publisher('Sina News'),
    async()=>new Response(body,{headers}),now))[0]
  assert.equal((await story()).imageURL,picture)
  assert.equal((await story(page.replace('https://n.sina','http://n.sina'))).imageURL,null)
  assert.equal((await story(page,{'X-Robots-Tag':'noimageindex'})).imageRestricted,true)
  assert.equal((await story(page,{},listing+'<footer>All Rights Reserved</footer>')).imageRestricted,true)
})

const story='https://www.bbc.co.uk/news/articles/sample'
const tag=(property,url)=>'<meta property="'+property+'" content="'+url+'">'
const schema=data=>'<script type="application/ld+json">'+JSON.stringify(data)+'</script>'
const previews=head=>publisherPageImages(head,'BBC News',story)

test('same-article head previews retain ordered alternatives and reject conflicting publisher notices',()=>{
  const secure=bbc.replace('landing','secure')
  const twitter=bbc.replace('landing','twitter')
  const head=tag('og:image',bbc)+tag('og:image:secure_url',secure)+tag('og:image:url',bbc)+
    tag('twitter:image:src',twitter.slice(6))+'<link rel="image_src" href="'+twitter+'">'
  const results=previews(head)
  assert.deepEqual(results.map(x=>x.imageURL),[secure,bbc,twitter])
  assert.deepEqual(results[0],publisherPageImage(head,publisher('BBC News'),{url:story}))
  assert.ok(results.every(x=>x.imageSourceURL===story))
  for(const before of ['<link rel="canonical" href="/news/articles/another">',tag('og:url',story+'/else'),
    tag('copyright','No redistribution'),tag('license','Private'),tag('robots','noimageindex')]) {
    assert.deepEqual(previews(before+head),[])
  }
  assert.deepEqual(previews('<!--'+head+'--><template>'+head+'</template>'),[])
})

test('JSON-LD selects an identified news article and respects its image and article rights',()=>{
  const photo={'@type':'ImageObject',contentUrl:bbc,creator:{name:'Reporter'}}
  const article={'@type':'NewsArticle',mainEntityOfPage:{'@id':story},image:[photo]}
  const other={...article,mainEntityOfPage:story+'/other',image:bbc.replace('landing','unrelated')}
  const organization={'@type':'Organization',image:bbc.replace('landing','brand')}
  const ld=schema({'@graph':[organization,other,article]})
  assert.deepEqual(previews(ld),[{imageURL:bbc,imageCredit:'Reporter',imageSourceURL:story}])
  assert.deepEqual(previews(schema([organization,other])),[])
  assert.deepEqual(previews(schema({...article,image:{...photo,width:30}})),[])
  for(const restricted of [{...article,image:{...photo,license:'https://example.org/terms'}},
    {...article,image:{...photo,creditText:'All rights reserved'}},
    {...article,copyrightNotice:'Do not distribute'}]){
    assert.deepEqual(previews(tag('og:image',bbc)+schema(restricted)),[])
  }
})

test('same-page JSON-LD references preserve the matching photographer and block restricted originals',()=>{
  const article={'@type':'NewsArticle',url:story,image:{'@id':'#lead'}}
  const photo={'@type':'ImageObject','@id':story+'#lead',url:bbc,creditText:'Field photographer'}
  const unrelated={...photo,'@id':'#related',url:bbc.replace('landing','other')}
  const graph=(...nodes)=>schema({'@graph':[article,unrelated,...nodes]})
  const og=tag('og:image',bbc)
  assert.deepEqual(previews(og+graph(photo)),[{imageURL:bbc,imageCredit:photo.creditText,imageSourceURL:story}])
  assert.deepEqual(previews(og+graph({...photo,license:'Private'})),[])
  assert.deepEqual(previews(graph({...photo,'@id':story+'/other#lead'})),[])
  assert.deepEqual(previews(graph(photo,{...photo,url:unrelated.url})),[])
})

test('direct newsroom images stay on the corresponding publisher hosts and known URL formats',()=>{
  const guardian='https://i.guim.co.uk/img/media/'+'a'.repeat(40)+'/1_2_1350_765/master/1350.jpg?width=1200&s='+'b'.repeat(32)
  const ap='https://assets.apnews.com/c6/d2/'+'a'.repeat(28)+'/news.jpg'
  const reuters='https://www.reuters.com/resizer/v2/'+'R'.repeat(26)+'.jpg?auth='+'b'.repeat(64)+'&width=900'
  for(const [source,url,host] of [['The Guardian',guardian,'theguardian.com'],['AP',ap,'apnews.com'],['Reuters',reuters,'reuters.com']]){
    const page='https://www.'+host+'/news/article'
    assert.equal(publisherPageImage(tag('og:image',url),source,page)?.imageURL,url)
    assert.equal(publisherPageImage(tag('og:image',url),source,page.replace('www.','other.')),null)
    assert.equal(allowedPublisherImage(source,url.split('?')[0]+'?url=remote'),false)
    assert.equal(allowedPublisherImage(source,bbc),false)
    assert.equal(allowedPublisherImage('BBC News',url),false)
  }
  const project='https://apnews.com/projects/election-results/'
  const lead=tag('og:image',project+'lead.jpg')
  assert.equal(publisherPageImage(lead,'AP',project)?.imageURL,project+'lead.jpg')
  assert.equal(publisherPageImage(lead,'AP',project+'other'),null)
})
