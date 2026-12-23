import test from 'node:test'
import assert from 'node:assert/strict'
import {serve,origin,packageID} from '../share/worker.mjs'

const get=(path,env={},method='GET')=>serve(new Request(origin+path,{method,headers:{'accept-language':'zh'}}),{STORE:'1',...env})
const pages=['/','/download','/privacy','/terms','/support','/copyright','/delete-account']
const email='reader@example.invalid'
const send=(path,fields,support,headers={})=>serve(new Request(origin+path,{
  method:'POST',headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','CF-Connecting-IP':'192.0.2.100',...headers},
  body:fields instanceof URLSearchParams?fields:new URLSearchParams({email,confirm:'yes',website:'',...fields})
}),{STORE:'1',STORIES:{support}})
const id='post-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

test('store documents are public, English, script-free and accessible without the private binding',async()=>{
  for(const path of pages){
    const res=await get(path)
    assert.equal(res.status,200)
    assert.equal(res.headers.get('cache-control'),'no-store')
    assert.equal(res.headers.has('set-cookie'),false)
    assert.match(res.headers.get('content-security-policy'),/script-src 'none'/)
    const page=await res.text()
    assert.match(page,/<html lang="en"/)
    assert.match(page,/onAir editorial desk \(independent individual publisher\)/)
    assert.doesNotMatch(page,/<script|mailto:|<iframe|\.js"/i)
    for(const target of pages.slice(1))assert.ok(page.includes('href="'+target+'"'),target)
    const head=await get(path,{},'HEAD')
    assert.equal(head.status,200)
    assert.equal(await head.text(),'')
    if(!['/','/download'].includes(path))assert.equal((await get(path,{STORE:undefined})).status,404)
  }
  const privacy=await (await get('/privacy')).text()
  assert.match(privacy,/Cloudflare Workers AI/)
  assert.match(privacy,/30 days/)
  const remove=await (await get('/delete-account')).text()
  assert.match(remove,/Delete permanently/)
  assert.match(remove,/without installing the app/)
  assert.match(remove,/What deletion removes/)
  assert.match(remove,/cannot prove ownership/)
  assert.match(remove,/Never include a password, recovery key, pairing code/)
  assert.doesNotMatch(remove,/type="(?:file|password)"/)
})

test('configured public operator is escaped and download buttons accept only public store links',async()=>{
  const bad=await (await get('/',{ONAIR_OPERATOR:'<b>Desk</b>',ONAIR_CONTACT:'bad@example.invalid?cc=x',
    IOS_DOWNLOAD:'https://testflight.apple.com/join/abcdef',ANDROID_DOWNLOAD:'https://play.google.com/store/apps/details?id=other'})).text()
  assert.match(bad,/&lt;b&gt;Desk&lt;\/b&gt;/)
  assert.match(bad,/No public store links/)
  assert.doesNotMatch(bad,/mailto:|testflight|play.google.com/i)
  const good=await (await get('/download',{ONAIR_CONTACT:email,IOS_DOWNLOAD:'https://apps.apple.com/app/id123?campaign=ad',
    ANDROID_DOWNLOAD:'https://play.google.com/store/apps/details?id='+packageID+'&campaign=ad#test'})).text()
  assert.ok(good.includes('href="mailto:'+email+'"'))
  assert.ok(good.includes('href="https://apps.apple.com/app/id123"'))
  assert.ok(good.includes('href="https://play.google.com/store/apps/details?id='+packageID+'"'))
  assert.doesNotMatch(good,/campaign|#test/)
})

test('association files fail closed without configured release credentials',async()=>{
  const play='/.well-known/assetlinks.json'
  const config=async (path,vars)=>(await get(path,vars)).json()
  assert.deepEqual(await config(play,{STORE:undefined,ANDROID_APP_SIGNING_SHA256:Array(32).fill('fa').join(':')}),[])
  for(const entry of [undefined,'','ab:00'])assert.deepEqual(await config(play,{ANDROID_APP_SIGNING_SHA256:entry}),[])
  const fingerprint=Array(32).fill('fa').join(':')
  const release=await config(play,{ANDROID_APP_SIGNING_SHA256:fingerprint})
  assert.equal(release[0].target.package_name,packageID)
  assert.deepEqual(release[0].target.sha256_cert_fingerprints,[fingerprint.toUpperCase()])
  for(const path of ['/.well-known/apple-app-site-association','/apple-app-site-association']){
    for(const invalid of [undefined,'AB','*','a'.repeat(10)]){
      assert.deepEqual((await config(path,{APPLE_APP_ID_PREFIX:invalid})).applinks.details,[])
    }
    const [entry]=(await config(path,{APPLE_APP_ID_PREFIX:'ABCDEFGHIJ'})).applinks.details
    assert.deepEqual(entry.appIDs,['ABCDEFGHIJ.'+packageID])
    assert.deepEqual(entry.components,[{'/':'/s/*'}])
    const custom={APPLE_BUNDLE_ID:'example.test.news',APPLE_APP_ID_PREFIX:'ABCDEFGHIJ'}
    assert.deepEqual((await config(path,custom)).applinks.details[0].appIDs,['ABCDEFGHIJ.example.test.news'])
    assert.deepEqual((await config(path,{APPLE_BUNDLE_ID:custom.APPLE_BUNDLE_ID})).applinks.details,[])
    assert.deepEqual((await config(path,{...custom,APPLE_BUNDLE_ID:'example.*'})).applinks.details,[])
    assert.deepEqual(await config(path,{STORE:undefined,...custom}),await config(path,{STORE:undefined}))
  }
})

test('support, copyright and deletion pass only the agreed fields to the private binding',async()=>{
  const calls=[]
  const support=async (...args)=>{calls.push(args);return {ok:true}}
  for(const [path,kind,message] of [['/support','support','Hello\r\nworld'],['/copyright','copyright','Review the photo'],
    ['/delete-account','deletion',''],['/delete-account','deletion','Renée'],['/delete-account','deletion',origin+'/s/'+id]]){
    const res=await get(path)
    assert.equal(res.headers.get('referrer-policy'),'same-origin')
    assert.match(res.headers.get('content-security-policy'),/form-action 'self'/)
    assert.ok((await res.text()).includes('method="post" action="'+path+'"'))
    const answer=await send(path,{message},support,{Cookie:'ignored=1'})
    assert.equal(answer.status,200)
    const [form,bucket]=calls.at(-1)
    assert.deepEqual(form,{kind,email,message:message.replace('\r\n','\n')})
    assert.match(bucket,/^[a-f\d]{64}$/)
    const page=await answer.text()
    assert.doesNotMatch(page,/reader@example\.invalid|Review the photo|Renée|<form|ignored=1/)
    if(kind==='deletion')assert.match(page,/Your account has not been deleted/)
  }
  assert.equal(calls.length,5)
  await send('/delete-account',{},support,{'CF-Connecting-IP':'192.0.2.101'})
  assert.notEqual(calls[0][1],calls.at(-1)[1])
})

test('untrusted forms, duplicate fields, malformed requests and common credentials do not reach the desk',async()=>{
  let calls=0
  const support=async()=>{calls++;return {ok:true}}
  for(const fields of [{message:''},{message:'ok',email:'a@b'},{message:'ok',confirm:''},{message:'ok',website:'bot'},
    {message:'ok',recovery:'x'},{message:'x'.repeat(1601)},{message:'12345 67890'},{message:'１２３４５６７８９０'},
    {message:'a'.repeat(32)},{message:'a'.repeat(43)},{message:'recovery key: value'},{message:'https://example.invalid/?token=x'},
    new URLSearchParams({email,message:'ok',confirm:'yes'}).toString()+'&message=duplicate']){
    assert.equal((await send('/support',typeof fields==='string'?new URLSearchParams(fields):fields,support)).status,400)
  }
  for(const message of ['https://example.invalid/s/'+id,origin+'/s/'+id+'?preview=1','contact@example.invalid']){
    assert.equal((await send('/delete-account',{message},support)).status,400)
  }
  for(const [path,status,headers] of [['/support',403,{Origin:'https://example.invalid'}],['/support',403,{Origin:'null'}],
    ['/support',403,{'Sec-Fetch-Site':'cross-site'}],['/support',415,{'Content-Type':'application/json'}],
    ['/support?recipient=wrong',403],['/privacy',405],['/download',405],['/terms',405]]){
    assert.equal((await send(path,{message:'ok'},support,headers)).status,status)
  }
  assert.equal((await send('/support',{message:'x'.repeat(25000)},support)).status,413)
  assert.equal(calls,0)
})

test('queue limits, missing bindings and failures never display a false receipt',async()=>{
  for(const [fn,status] of [[undefined,503],[async()=>({ok:false,status:400}),400],[async()=>({ok:false,status:429}),429],
    [async()=>{throw Error('internal failure')},503]]){
    const res=await send('/delete-account',{},fn)
    assert.equal(res.status,status)
    const page=await res.text()
    assert.match(page,/Request not confirmed/)
    assert.doesNotMatch(page,/internal failure|reader@example\.invalid|request received/i)
  }
})

test('store cards restore summaries, credits, original community copy and deep links for both reader paths',async()=>{
  const media='feed-'+'a'.repeat(24)
  const sample={title:'A <headline>',source:'Source outlet',publishedAt:'2026-12-23T05:20:00Z',language:'en',
    summary:'Reporting & context',url:'https://example.invalid/article',topic:'国际',
    contact:'Private contact',avatarID:'Private profile',body:'Private body',ticket:'Private ticket'}
  for(const kind of ['media','wire','link','repost','original']){
    const ref=kind==='original'?id:kind==='link'?id.replace('post-','link-'):kind==='repost'?id.replace('post-','share-'):media
    const original=kind==='original',hasCover=kind==='media'||kind==='repost'
    const story={...sample,kind,id:ref,...(hasCover&&{imageCredit:'Newsroom & agency'}),
      ...(kind==='link'&&{submittedBy:'Contributor'}),...(kind==='repost'&&{forwardedBy:'Forwarder'}),
      ...(original&&{url:null,author:'Community author',paragraphs:['Paragraph one','Paragraph <two>'],
        correction:{note:'Updated <note>',sourceURL:'https://example.invalid/correction'}})}
    const env={STORIES:{getStory:async()=>story}}
    for(const prefix of ['/s/','/read/']){
      const res=await get(prefix+ref,env)
      assert.equal(res.status,200)
      const page=await res.text()
      assert.match(page,/A &lt;headline&gt;/)
      assert.match(page,/2026-12-23T05:20:00/)
      assert.ok(page.includes('href="onair://story/'+ref+'"'))
      assert.ok(page.includes('intent://story/'+ref+'#Intent;scheme=onair;package='+packageID+';'))
      assert.ok(page.includes(encodeURIComponent(origin+'/read/'+ref+'?install=1')))
      assert.ok(page.includes('href="/copyright"'))
      assert.doesNotMatch(page,/Private (contact|profile|ticket|body)/)
      if(original){
        assert.match(page,/Community author/)
        assert.match(page,/Paragraph one<\/p><p>Paragraph &lt;two&gt;/)
        assert.match(page,/Updated &lt;note&gt;/)
        assert.ok(page.includes('href="https://example.invalid/correction"'))
      }else{
        assert.match(page,/Source outlet · Reporting &amp; context/)
        assert.match(page,/<p>Reporting &amp; context<\/p>/)
        assert.ok(page.includes('href="'+sample.url+'"'))
      }
      if(kind==='link')assert.match(page,/Contributor/)
      if(kind==='repost')assert.match(page,/Forwarder/)
      const photo=hasCover?'/cover/'+ref+'.jpg':'/eagle.jpg'
      assert.ok(page.includes('property="og:image" content="'+origin+photo+'"'))
      assert.ok(page.includes('name="twitter:image" content="'+origin+photo+'"'))
      assert.equal(page.includes('<figcaption>Newsroom &amp; agency</figcaption>'),hasCover)
      assert.equal(page.includes('summary_large_image'),hasCover)
    }
  }
})

test('store covers come only from rechecked public JPEGs and disappear after withdrawal',async()=>{
  const ref='feed-'+'b'.repeat(24),path='/cover/'+ref+'.jpg'
  let bytes=new Uint8Array([255,216,255,217]),requested=[]
  const env={STORIES:{getCover:async storyID=>{requested.push(storyID);return bytes?.buffer}}}
  const ok=await get(path,env)
  assert.equal(ok.status,200)
  assert.equal(ok.headers.get('content-type'),'image/jpeg')
  assert.equal(ok.headers.get('cache-control'),'no-store')
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()),bytes)
  assert.equal((await get(path,env,'HEAD')).body,null)
  for(bytes of [new Uint8Array(8),new Uint8Array(260001),null])assert.equal((await get(path,env)).status,404)
  assert.deepEqual(requested,Array(5).fill(ref))
  assert.equal((await get('/cover/not-public.jpg',env)).status,404)
  assert.equal(requested.length,5)
})

test('public notices explain on-device retrieval, external playback, exports and rights',async()=>{
  const privacy=await (await get('/privacy')).text()
  for(const term of ['extract readable text','IP address','YouTube','MP4','HLS','watermarked PDFs','media hosts'])
    assert.ok(privacy.includes(term),term)
  const terms=await (await get('/terms')).text()
  assert.match(terms,/does not grant permission to republish/)
  assert.ok(terms.includes('href="/copyright"'))
  const download=await (await get('/download')).text()
  for(const term of ['original photos','related reports','YouTube','MP4','HLS','watermarks','PDF'])
    assert.ok(download.includes(term),term)
})
