import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { allowedBlueskyImage, collectSocial, detectPlatform, normalizePostURL, platformNames, platformStatus } from './social.mjs'

const now = Date.parse('2026-12-21T12:30:00Z')
const publishedAt = new Date(now - 30000).toISOString()
const title = 'Two weekend bus routes open in the city centre'
const links = {
  X: 'https://x.com/desk/status/123456789',
  Weibo: 'https://m.weibo.cn/detail/123456789',
  TikTok: 'https://www.tiktok.com/@desk/video/123456789',
  Douyin: 'https://www.douyin.com/video/123456789',
  RedNote: 'https://www.xiaohongshu.com/explore/0123456789abcdef01234567',
  Bluesky: 'https://bsky.app/profile/apnews.com/post/3n56gr5kyw62k'
}
const publicResult = {post:{
  uri: 'at://did:plc:a67zdrt4nl2tv2qojpngogbq/app.bsky.feed.post/3n56gr5kyw62k',
  likeCount:2,replyCount:3,repostCount:4,author: {handle: "apnews.com"}, record: {createdAt: publishedAt, text: title},
  embed: {external: {title, description:'See the operating hours, routes and station maps for both bus lines.'}}
}}

test('social permalinks use HTTPS and discard parameters and media overlays', () => {
  for (const platform of platformNames) {
    assert.equal(detectPlatform(links[platform]), platform)
    assert.equal(normalizePostURL(links[platform] + '?tracking=abcd#fragment'), links[platform])
  }
  assert.equal(normalizePostURL('http://twitter.com/Desk/status/123456789/photo/1'), links.X)
  assert.equal(normalizePostURL('https://www.iesdouyin.com/share/video/123456789/'), links.Douyin)
  assert.equal(normalizePostURL(links.RedNote.replace('explore','discovery/item')), links.RedNote)
  assert.equal(detectPlatform('https://weibo.com/1976543210/MyNews678'), 'Weibo')
  for (const bad of [null,'','javascript:alert(1)','https://x.com/desk','https://x.com.evil.example/desk/status/123',
    'https://user@x.com/desk/status/123','https://x.com:1234/desk/status/123','https://x.com/desk/status/123/other',
    'https://www.tiktok.com/@desk','https://www.douyin.com/','https://www.xiaohongshu.com/explore',
    'https://example.org/article?t=https://x.com/desk/status/123','https://v.douyin.com/abc123/']) {
    assert.equal(detectPlatform(bad), null)
    assert.equal(normalizePostURL(bad), null)
  }
})

test('default public feeds are unauthenticated, domain verified, independent and deduplicated', async () => {
  const logs = []
  const request = async (url, options) => {
    assert.equal(new URL(url).hostname,'public.api.bsky.app')
    assert.equal(options.redirect,'error')
    assert.ok(!options.headers.Authorization)
    const actor = new URL(url).searchParams.get('actor')
    if (actor === 'reuters.com') return new Response('',{status:503})
    return Response.json({feed:[publicResult,publicResult,{...publicResult,reason:'repost'},
      {post:{...publicResult.post,labels:[{val:'!hide'}]}}]})
  }
  const rows = await collectSocial({now, request, env:{}, onError: source => logs.push(source.feed)})
  assert.deepEqual(logs, ['Social/Bluesky/reuters.com'])
  assert.equal(rows.length,1)
  assert.equal(rows[0].source,'AP')
  assert.equal(rows[0].socialActions,20)
  assert.equal(rows[0].url,links.Bluesky)
  assert.equal(rows[0].handle,'@apnews.com')
  assert.equal(rows[0].publishedAt,publishedAt)
  assert.equal(rows[0].date,now-30000)
  assert.ok(rows[0].summary.startsWith('See the operating hours'))
  assert.equal(rows[0].imageURL,null)
  assert.match(rows[0].id,/^feed-[0-9a-f]{24}$/)
  assert.deepEqual(platformStatus({}).filter(x=>x.configured).map(x=>x.platform),['Bluesky'])
})

test('video card boilerplate does not promote a headline-only post as a full report', async () => {
  const post = {...publicResult.post,embed:{external:{title,description:'YouTube video by AP'}}}
  const request = async () => Response.json({feed:[{post}]})
  const [article] = await collectSocial({now, request, env:{}})
  assert.equal(article.headlineOnly,true)
  assert.doesNotMatch(article.summary,/YouTube/)
  assert.match(article.summary,/@apnews\.com/)
  post.record = {createdAt:'2026-12-20T24:00:00Z',text:title}
  assert.deepEqual(await collectSocial({now, request, env:{}}),[])
})

test('optional X search, Weibo CLI, TikTok Display and Douyin search retain author, link and source date', async () => {
  const env = {NEWSMAN_BLUESKY:'0', NEWSMAN_X_TOKEN:'test-X', NEWSMAN_X_QUERY:'from:desk',
    NEWSMAN_TIKTOK_TOKEN:'test-TikTok', NEWSMAN_DOUYIN_TOKEN:'test-Douyin',
    NEWSMAN_DOUYIN_KEYWORD:'news', NEWSMAN_DOUYIN_DEVICE_ID:'12345', NEWSMAN_WEIBO_CLI:'/test/weibo'}
  const legacy = Object.fromEntries(Object.entries(env).map(([key, value]) => [key.replace('NEWSMAN_', 'NEWSMAKER_'), value]))
  assert.deepEqual(platformStatus(legacy), platformStatus(env))
  assert.equal(platformStatus({...legacy, NEWSMAN_X_TOKEN:''}).find(x => x.platform === 'X').configured, false)
  const create_time = (now - 30000) / 1000
  const request = async (url, options) => {
    assert.ok(!url.includes('test-'))
    assert.equal(options.redirect,'error')
    switch (new URL(url).hostname) {
      case 'api.x.com': {
        assert.equal(options.headers.Authorization, 'Bearer test-X')
        const post = {id:'123456789',text:title,created_at:publishedAt,author_id:'5'}
        return Response.json({includes:{users:[{username:'desk',id:'5'}]},data:[post,{...post,id:'2',possibly_sensitive:true}]})
      }
      case 'open.tiktokapis.com':
        assert.equal(options.headers.Authorization, 'Bearer test-TikTok')
        assert.equal(options.method,'POST')
        return Response.json({data:{videos:[{share_url:links.TikTok,create_time,title}]}})
      case 'open.douyin.com':
        assert.equal(options.headers['access-token'],'test-Douyin')
        assert.equal(new URL(url).searchParams.get('sort_type'),'2')
        return Response.json({err_no:0,data:{data:{video_list:[{title,link:links.Douyin,create_time,nickname:'@desk'}]}}})
      default: throw Error('Unexpected request')
    }
  }
  const run = async (file,args,opts) => {
    assert.equal(file,'/test/weibo')
    assert.ok(!JSON.stringify(opts.env).includes('test-'))
    assert.deepEqual(args,['statuses','user_timeline/biz','--count','20','--output','json'])
    const post = {user:{screen_name:'desk'},visible:{type:0},idstr:'123456789',text:title,
      created_at:'Mon Dec 21 20:29:30 +0800 2026'}
    return {stdout:JSON.stringify({data:{statuses:[post,{...post,visible:{type:1},idstr:'234567891'}]}})}
  }
  const rows = await collectSocial({env,request,run,now})
  assert.equal(rows.length,4)
  for (const row of rows) {
    assert.equal(row.url,links[row.platform])
    assert.equal(row.publishedAt,publishedAt)
    assert.equal(row.handle,'@desk')
  }
  const report = []
  await collectSocial({env,now,request:async()=>{ throw Error('test-TikTok') },run:async()=>{throw Error('test-X')},
    onError:(source,err)=>report.push(source.feed+' '+err.message)})
  assert.equal(report.length,4)
  assert.ok(!JSON.stringify([rows,report,platformStatus(env)]).includes('test-'))
})

test('authorized imports require a matching platform, public permission and a timestamp in the prior 24 hours', async t => {
  const dir = await mkdtemp(join(tmpdir(),'newsman-social-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const file = join(dir,'posts.json')
  const items = platformNames.map(platform=>({platform,url:links[platform],title,handle:'@desk',publishedAt,authorized:true,public:true}))
  const invalid = [{authorized:false},{public:false},{platform:'X'},{publishedAt:'unavailable'},{publishedAt:undefined},
    {publishedAt:'2026-12-20T12:29:59Z'}, {publishedAt:'2026-12-21T12:30:01Z'}, {publishedAt:'2026-12-21T12:29:59'}]
  await writeFile(file,JSON.stringify([...items,...invalid.map((edit,i)=>({...items[4],
    url:links.RedNote.slice(0,-2)+'1'+i,...edit}))]))
  const rows = await collectSocial({now, env:{NEWSMAN_BLUESKY:'0', NEWSMAN_SOCIAL_FILE:file}})
  assert.deepEqual(rows.map(r=>r.platform).sort(),Object.keys(links).sort())
})

test('social headlines and descriptions are distinct and keep the original source wording', async () => {
  const post = {...publicResult.post, embed:undefined,record:{createdAt:publishedAt,text:title + '. Service begins on Sunday.'}}
  const single = {...post,uri:post.uri+'a',record:{createdAt:publishedAt,text:title}}
  const request = async () => Response.json({feed:[{post},{post:single}]})
  const rows = await collectSocial({env:{},now,request})
  const complete = rows.find(row => !row.headlineOnly)
  assert.equal(complete.title,title+'.')
  assert.equal(complete.summary,'Service begins on Sunday.')
  assert.equal(rows.filter(row => row.headlineOnly).length,1)
})

test('only domain-bound public posts may carry the publisher link, without trackers', async()=>{
  for(const [uri,expected] of [
    ['https://apnews.com/article/a-title?utm_source=bluesky#x','https://apnews.com/article/a-title'],
    ['https://apnews.com.example.com/article/a-title',undefined],
    ['https://apnews.com/redirect/?url=foo',undefined],
    ['https://apnews.com@news.example.org/article/a-title',undefined],
    ['https://www.reuters.com/markets/a-title',undefined]
  ]) {
    const item=structuredClone(publicResult)
    item.post.embed.external.uri=uri
    const rows=await collectSocial({now,env:{},request:async()=>Response.json({feed:[item]})})
    assert.equal(rows.length,1)
    assert.equal(rows[0].url,links.Bluesky)
    assert.equal(rows[0].articleURL,expected)
  }
})

test('resolve only a single attribution hop to the exact issuer, preserving the post link',async()=>{
  for(const [i,host] of ['apnews.com','example.com'].entries()) {
    const item=structuredClone(publicResult)
    const short='https://bit.ly/public'+i
    item.post.embed.external.uri=short
    const calls=[]
    const rows=await collectSocial({now,env:{},request:async(url,options)=>{
      if(url.startsWith('https://public.api.bsky.app/'))return Response.json({feed:[item]})
      calls.push([url,options.method,options.redirect])
      return new Response(null,{status:301,headers:{Location:'https://'+host+'/article/public-story?utm_source=a'}})
    }})
    assert.deepEqual(calls,[[short,'HEAD','manual']])
    assert.equal(rows[0].articleURL,i===0?'https://apnews.com/article/public-story':undefined)
    assert.equal(rows[0].url,links.Bluesky)
  }
})

test('public network previews must belong to the verified account and cannot override opt-outs',async()=>{
  const did='did:plc:a67zdrt4nl2tv2qojpngogbq'
  const thumb='https://cdn.bsky.app/img/feed_thumbnail/plain/'+did+'/b'+'a'.repeat(55)
  async function observe(url,label=title,headers={}) {
    const post=structuredClone(publicResult.post)
    post.author.did=did
    post.record.text=label
    post.embed.external.thumb=url
    return (await collectSocial({env:{},now,request:async()=>Response.json({feed:[{post}]},{headers})}))[0]
  }
  const row=await observe(thumb)
  assert.equal(row.imageURL,thumb)
  assert.equal(row.imageSourceURL,links.Bluesky)
  assert.equal((await observe(thumb.replace('a67z','zzzz'))).imageURL,null)
  assert.equal((await observe(thumb.replace('cdn.bsky.app','example.com'))).imageURL,null)
  for(const row of [await observe(thumb,title+' All rights reserved.'),
      await observe(thumb,title,{'X-Usage-Rights':'No redistribution'})]) {
    assert.equal(row.imageURL,null)
    assert.equal(row.imageRestricted,true)
  }
})

const issuer='did:plc:a67zdrt4nl2tv2qojpngogbq'
const cid='b'+'a'.repeat(55)
const thumb='https://cdn.bsky.app/img/feed_thumbnail/plain/'+issuer+'/'+cid+'@jpeg'
const fullsize=thumb.replace('feed_thumbnail','feed_fullsize')
async function attachment(embed,author=issuer) {
  const post=structuredClone(publicResult.post)
  post.author.did=author
  post.embed=embed
  return (await collectSocial({env:{},now,request:async()=>Response.json({feed:[{post}]})}))[0]
}

test('newsroom photo albums retain original and thumbnail alternatives without borrowing quoted images',async()=>{
  const images=[{fullsize,thumb},{thumb:thumb.replace(cid,cid+'b')},{thumb}]
  const media={$type:'app.bsky.embed.images#view',images}
  const record={images:[{thumb:thumb.replace(cid,cid+'c')}]}
  const nested={$type:'app.bsky.embed.recordWithMedia#view',media,record}
  for(const embed of [media,nested]) {
    const row=await attachment(embed)
    assert.equal(row.imageURL,fullsize)
    assert.deepEqual(row.imageAlternatives,[thumb,images[1].thumb])
    assert.equal(row.imageSourceURL,links.Bluesky)
  }
  assert.equal((await attachment({record})).imageURL,null)
  for(const row of [await attachment({...nested,labels:[{val:'!hide'}]}),
      await attachment({images:[images[0],{thumb,alt:'Do not redistribute'}]}),
      await attachment(media,issuer.replace('a67z','zzzz'))]) {
    assert.equal(row.imageRestricted,true)
    assert.equal(row.imageURL,null)
    assert.equal(row.imageAlternatives,undefined)
  }
})

test('video thumbnails use the original video CID and author and never fetch playlists',async()=>{
  const thumbnail='https://video.bsky.app/watch/'+encodeURIComponent(issuer)+'/'+cid+'/thumbnail.jpg'
  const clip={$type:'app.bsky.embed.video#view',thumbnail,cid}
  assert.equal((await attachment(clip)).imageURL,thumbnail)
  assert.equal((await attachment({...clip,cid:cid+'b'})).imageURL,null)
  for(const value of [thumbnail+'?u=1',thumbnail.replace('thumbnail.jpg','playlist.m3u8'),
      thumbnail.replace('a67z','zzzz'),thumb.replace('cdn.bsky.app','cdn.bsky.app.invalid'),
      fullsize.replace('feed_fullsize','avatar'),fullsize.replace('https:','http:')]) {
    assert.equal(allowedBlueskyImage(value,issuer),false)
  }
})

test('social topics use the visible excerpt and ignore incidental mentions later in a link description', async()=>{
  const item=structuredClone(publicResult)
  const card=item.post.embed.external
  const request=async()=>Response.json({feed:[item]})
  card.title='London park cancels its annual holiday swim'
  card.description='People living near the pond are asking local officials to restore a beloved winter tradition for families across the city. The park has also attracted celebrities and anime fans.'
  const [event]=await collectSocial({now,env:{},request})
  assert.doesNotMatch(event.summary,/celebrities|anime/)
  assert.equal(event.topic,'国际')
  for(const [description,topic] of [
    ['The annual film festival takes place in May.','娱乐'],
    ['The festival will feature a new manga adaptation.','动漫']
  ]) {
    card.title='Local festival announces the programme'
    card.description=description
    const [story]=await collectSocial({now,env:{},request})
    assert.equal(story.topic,topic)
  }
})
