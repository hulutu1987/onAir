import test from 'node:test'
import assert from 'node:assert/strict'
import {origin,packageID,serve} from '../share/worker.mjs'
const id='feed-'+'a'.repeat(24)
const path='/s/'+id
const url=origin+path
const post={id,title:'World & City',source:'The News',topic:'国际',summary:'Today’s report',
  url:'https://news.example/article?a=1&b=2',publishedAt:'2026-01-02T00:00:00Z',kind:'media',imageCredit:'Editorial desk'}
function send(p=path,{getStory=async()=>post,getCover=async()=>null,env={},...opts}={}){
  return serve(new Request(p.startsWith('https:')?p:origin+p,opts),{...env,STORIES:{getStory,getCover}},()=>new Uint8Array([255,216,255,217]))
}
test('Public cards are complete before scripts, retain publication and keep a clean canonical link',async()=>{
  const res=await send(path+'?utm_source=abc&token=redacted',{headers:{'User-Agent':'Twitterbot','Accept-Language':'en'}})
  assert.equal(res.status,200)
  const doc=await res.text(),head=doc.split('</head>')[0]
  for(const t of [`<meta property="og:url" content="${url}">`,`content="World &amp; City"`,
    `property="og:image" content="${origin}/cover/${id}.jpg"`,'summary_large_image','2026-01-02T00:00:00.000Z',
    'The News · Today’s report','name="twitter:card"'])assert.ok(head.includes(t),t)
  assert.ok(doc.includes('https://news.example/article?a=1&amp;b=2'))
  assert.ok(!doc.includes('redacted'))
  assert.equal(res.headers.get('Cache-Control'),'no-store')
  assert.equal(res.headers.get('set-cookie'),null)
  const nonce=doc.match(/<script nonce="([^"]+)"/)[1]
  assert.ok(res.headers.get('Content-Security-Policy').includes("script-src 'nonce-"+nonce+"'"))
  assert.ok(doc.includes('onair://story/'+id))
  assert.ok(doc.includes('intent://story/'+id+'#Intent;scheme=onair;package='+packageID+';'))
  assert.ok(doc.includes(encodeURIComponent(origin+'/read/'+id+'?install=1')))
  assert.ok(doc.includes('private testing'))
})
test('Web-only fallback, wire and QR landing have localized controls and a real no-photo image',async()=>{
  const res=await send('/read/'+id+'?install=1',{headers:{'accept-language':'zh-CN,zh;q=0.8'},getStory:async()=>({...post,kind:'wire',imageCredit:null})})
  const s=await res.text()
  for(const t of ['<html lang="zh-Hans"','在 onAir 中打开','下载 onAir','24 小时快讯',origin+'/eagle.jpg',url])assert.ok(s.includes(t))
  assert.doesNotMatch(s,/<figure>|class="help" hidden/)
  assert.equal((await send('/eagle.jpg')).headers.get('content-type'),'image/jpeg')
})
test('Only approved public fields become HTML and external links are HTTPS only',async()=>{
  const raw='</title><script>escape_me()</script>"><img src=x onerror=x>'
  const res=await send(path,{getStory:async()=>({...post,kind:'repost',title:raw,summary:raw,author:'Public Writer',url:'javascript:bad()',
    correction:{note:'Revised <strong>',sourceURL:'https://name:pass@example.org/'},contact:'private-marker',avatar:'secret-id',body:'publisher-body',
    forwardedBy:'Public Reader',paragraphs:['First <p>',raw],imageCredit:raw})})
  const text=await res.text()
  assert.match(text,/Public Writer/);assert.match(text,/Shared by Public Reader/);assert.match(text,/First &lt;p&gt;/)
  assert.match(text,/Revised &lt;strong&gt;/)
  assert.doesNotMatch(text,/<script>escape_me|<img src=x|private-marker|secret-id|publisher-body|javascript:bad|name:pass/)
})
test('Nonpublic IDs, arbitrary hosts, encoded paths and method misuse do not reach the data layer',async()=>{
  let count=0
  const o={getStory:async()=>{count++;return post}}
  for(const p of ['/','/download','/feed','/profile','/s/anonymous','/s/%2F'+id,'/s/'+id+'.jpg',
    '/s/'+id+'/more','/cover/'+id,'https://spoof.example/s/'+id,'/s/a'.repeat(7)]) {
    assert.equal((await send(p,o)).status,['/','/download'].includes(p)?200:404)
  }
  assert.equal((await send(path,{...o,method:'POST'})).status,405)
  assert.equal(count,0)
  assert.equal((await send(path,{getStory:async()=>null})).status,404)
  assert.equal((await send(path,{getStory:async()=>({...post,id:'different'})})).status,404)
  const unavailable=await send(path,{getStory:async()=>{throw Error('secret-id')}})
  assert.equal(unavailable.status,503);assert.doesNotMatch(await unavailable.text(),/secret-id/)
  assert.equal(await(await send(path,{method:'HEAD'})).text(),'')
})
test('Rechecked public JPEG only and no long-lived caching of removed stories',async()=>{
  const cover='/cover/'+id+'.jpg'
  for(const bytes of [null,new Uint8Array(5),new Uint8Array(260001)])
    assert.equal((await send(cover,{getCover:async()=>bytes?.buffer})).status,404)
  const img=await send(cover,{getCover:async key=>key===id?new Uint8Array([255,216,255,217]).buffer:null})
  assert.equal(img.status,200);assert.equal(img.headers.get('Content-Type'),'image/jpeg')
  assert.equal(img.headers.get('Cache-Control'),'no-store')
})
test('OS verification files are anonymous, scoped to the correct application and avoid redirects',async()=>{
  const env={STORE:'1',APPLE_APP_ID_PREFIX:'ABCDEFGHIJ',ANDROID_APP_SIGNING_SHA256:Array(32).fill('ab').join(':')}
  const aasa=await send('/.well-known/apple-app-site-association',{env})
  assert.equal(aasa.status,200);assert.equal(aasa.headers.get('Content-Type'),'application/json')
  const apple=(await aasa.json()).applinks.details[0]
  assert.deepEqual(apple.components,[{'/':'/s/*'}]);assert.ok(apple.appIDs[0].endsWith('.'+packageID))
  const [android]=await(await send('/.well-known/assetlinks.json',{env})).json()
  assert.equal(android.target.package_name,packageID)
  assert.match(android.target.sha256_cert_fingerprints[0],/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/)
})
test('Store buttons are opt-in and cannot redirect the reader to an unrelated package or host',async()=>{
  const s=await(await send('/download',{env:{IOS_DOWNLOAD:'https://apps.apple.com.example.org/app/id123',
    ANDROID_DOWNLOAD:'https://play.google.com/store/apps/details?id=com.unrelated'}})).text()
  assert.doesNotMatch(s,/apps\.apple|play\.google|\.apk/)
  const prod=await(await send(path,{env:{IOS_DOWNLOAD:'https://testflight.apple.com/join/sample',
    ANDROID_DOWNLOAD:'https://play.google.com/store/apps/details?id='+packageID}})).text()
  assert.match(prod,/TestFlight/);assert.match(prod,/Google Play/);assert.doesNotMatch(prod,/private testing/)
})
