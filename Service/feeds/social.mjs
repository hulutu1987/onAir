// Social providers are opt-in except for the public, domain-identified Bluesky accounts.
// A reader's submitted URL is only parsed. It is never fetched by the service.
import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { decode } from 'he'
import { deniesImages, imagesRestrictedByHeaders } from './publisher-images.mjs'
import { classify } from './parse.mjs'
import { publicationTime } from './publication.mjs'

export const platformNames = Object.freeze(['X', 'Weibo', 'TikTok', 'Douyin', 'RedNote', 'Bluesky'])

function postLink(value) {
  if (typeof value !== 'string' || value.length > 3000 || !/^https?:\/\//i.test(value) ||
      /[\s\\\x00-\x1f\x7f]/.test(value)) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.username || url.password || url.port) return null
  const host = url.hostname.replace(/^www\./, '')
  const path = url.pathname.replace(/\/$/, '')
  const link = (platform, dest) => ({platform, url: 'https://' + dest})
  if (['x.com', 'mobile.x.com', 'twitter.com', 'mobile.twitter.com'].includes(host)) {
    const m = path.match(/^\/([a-z0-9_]{1,15}|i\/web)\/status\/(\d{1,25})(?:\/(?:photo|video)\/\d)?$/i)
    if (m) return link('X', 'x.com/' + m[1].toLowerCase() + '/status/' + m[2])
  }
  if (host==='truthsocial.com') {
    const status=path.match(/^\/@realDonaldTrump\/(?:posts\/)?([1-9]\d{17})$/)
    if(status)return link('Truth Social','truthsocial.com/@realDonaldTrump/posts/'+status[1])
  }
  if (['weibo.com', 'weibo.cn', 'm.weibo.cn'].includes(host)) {
    const m = path.match(/^\/(?:detail|status)\/([a-zA-Z0-9]{5,25})$/)
    if (m) return link('Weibo', 'm.weibo.cn/detail/' + m[1])
    if (/^\/\d{1,22}\/[a-zA-Z0-9]{5,25}$/.test(path)) return link('Weibo', 'weibo.com' + path)
  }
  if (host === 'tiktok.com' && /^\/@[a-zA-Z0-9._]{1,40}\/(video|photo)\/\d{1,25}$/.test(path)) {
    return link('TikTok', 'www.tiktok.com' + path.toLowerCase())
  }
  if (host === 'douyin.com' && /^\/(video|note)\/\d{1,25}$/.test(path)) return link('Douyin', 'www.douyin.com' + path)
  if (host === 'iesdouyin.com') {
    const m = path.match(/^\/share\/video\/(\d{1,25})$/)
    if (m) return link('Douyin', 'www.douyin.com/video/' + m[1])
  }
  if (['xiaohongshu.com', 'rednote.com'].includes(host)) {
    const m = path.match(/^\/(?:explore|discovery\/item|user\/profile\/[a-f0-9]{24})\/([a-f0-9]{24})$/i)
    if (m) return link('RedNote', 'www.xiaohongshu.com/explore/' + m[1].toLowerCase())
  }
  if (host === 'bsky.app' && /^\/profile\/(?:[a-z0-9.-]{3,253}|did:plc:[a-z2-7]{24})\/post\/[a-z0-9_-]{3,64}$/i.test(path)) {
    return link('Bluesky', 'bsky.app' + path)
  }
  return null
}

export const normalizePostURL = value => postLink(value)?.url ?? null
export const detectPlatform = value => postLink(value)?.platform ?? null

function socialConfig(env) {
  const config = {PATH:env.PATH, HOME:env.HOME, LANG:env.LANG}
  for (const key of ['X_TOKEN','X_QUERY','WEIBO_CLI','TIKTOK_TOKEN','DOUYIN_TOKEN',
                     'DOUYIN_KEYWORD','DOUYIN_DEVICE_ID','BLUESKY','SOCIAL_FILE']) {
    config['NEWSMAN_'+key] = env['NEWSMAN_'+key] ?? env['NEWSMAKER_'+key]
  }
  return config
}

// Configuration is not a health check. Never put credentials in status, errors or query strings.
export function platformStatus(env = process.env) {
  return providerStatus(socialConfig(env))
}

function providerStatus(env) {
  const enabled = {
    X: env.NEWSMAN_X_TOKEN && env.NEWSMAN_X_QUERY,
    Weibo: isAbsolute(env.NEWSMAN_WEIBO_CLI || ''),
    TikTok: env.NEWSMAN_TIKTOK_TOKEN,
    Douyin: env.NEWSMAN_DOUYIN_TOKEN && env.NEWSMAN_DOUYIN_KEYWORD &&
      /^\d{1,19}$/.test(env.NEWSMAN_DOUYIN_DEVICE_ID ?? ''),
    Bluesky: env.NEWSMAN_BLUESKY !== '0'
  }
  return platformNames.map(platform => ({
    platform, configured: Boolean(enabled[platform]),
    mode: !enabled[platform] ? 'import' : platform === 'Bluesky' ? 'public' : 'api'
  }))
}

const clean = value => typeof value === 'string'
  ? decode(value.slice(0, 3000)).replace(/<[^>]*>|https?:\/\/\S+|[\x00-\x1f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gi, ' ')
    .replace(/\s+/g, ' ').trim()
  : ''

function brief(value, max) {
  const chars = Array.from(value)
  const slice = chars.slice(0, max).join('').split(' ').slice(0, 20).join(' ')
  if (slice === value) return slice
  const boundary = slice.lastIndexOf(' ')
  return (boundary > slice.length * .65 ? slice.slice(0, boundary) : slice) + '…'
}

// Use only provider counters, never numbers declared in an import file.
function actions(likes, replies, shares) {
  if (![likes,replies,shares].some(Number.isSafeInteger)) return
  return [likes,replies,shares].reduce((total,n,i) =>
    total + (Number.isSafeInteger(n) && n>0 ? Math.min(n,1e8)*(i+1) : 0),0)
}

// A social card may be a second distribution of an existing publisher URL.
// Keep the post as its own item, but expose the direct byline link for readers.
// Never request the embedded URL and never accept a link shortener or a redirect.
export function publisherLink(actor, href) {
  if (!Object.hasOwn(sources,actor) || typeof href!=='string' || href.length>1600) return null
  const u=URL.parse(href)
  if (!u || u.protocol!=='https:' || u.port || u.username || u.password ||
      ![actor,'www.'+actor].includes(u.hostname) || u.pathname.length<12 ||
      /\/(?:redirect|out|login|auth)(?:\/|$)/i.test(u.pathname)) return null
  u.hash=''
  u.search=''
  return u.href
}

function record(raw, position, now, live) {
  if (!raw || typeof raw !== 'object') return
  const link = postLink(raw.url)
  if (!link || raw.platform !== link.platform || !raw.publishedAt) return
  const date = /^\d{4}-\d\d-\d\dT/.test(raw.publishedAt) ? publicationTime(raw.publishedAt) : NaN
  if (!Number.isFinite(date) || date > now || now - date > 24 * 3600_000) return
  const handle = clean(raw.handle)
  const headline = clean(raw.title)
  const intro = clean(raw.summary)
  if (!handle || handle.length > 100 || Math.max(intro.length, headline.length) < 6) return
  let title = brief(headline || intro, 100)
  let summary = intro && !intro.startsWith(title.replace(/…$/, '')) && intro !== headline ? brief(intro, 165) : ''
  // For text-only posts, split at a real sentence boundary, never invent an abstract.
  if (!summary) {
    const sentences = (headline || intro).match(/^(.{12,98}?(?:[.!?](?=\s)|[。！？]))\s*(.{12,})$/u)
    if (sentences) {
      title = brief(sentences[1],100)
      summary = brief(sentences[2],165)
    }
  }
  const headlineOnly = !summary
  const direct=live && link.platform==='Bluesky' &&
    publisherLink(handle.replace(/^@/,''),raw.articleURL)
  // Rich link descriptions may contain unrelated names deep in the article.
  // Classify the headline and excerpt a reader sees, before adding any UI hint.
  const section = classify(summary ? title + ' ' + summary : title)
  if (headlineOnly) summary = 'Open the original post by ' + handle + ' on ' + link.platform + '.'
  return {
    id: 'feed-' + createHash('sha256').update(link.url).digest('hex').slice(0, 24),
    ...(live && Number.isSafeInteger(raw.actions) ? {socialActions:raw.actions} : {}),
    ...(direct && {articleURL:direct}),
    title, summary, headlineOnly, ...section, publishedAt: new Date(date).toISOString(),
    ...link, handle, source: clean(raw.source).slice(0, 80) || handle,
    imageURL: live && raw.thumbnail || null, imageCredit: live && raw.thumbnail ? raw.source+' · Bluesky' : null,
    imageSourceURL: live && raw.thumbnail ? link.url : null, body: '', related: [],
    ...(live && raw.imageRestricted && {imageRestricted:true}),
    ...(live && raw.imageAlternatives?.length && {imageAlternatives:raw.imageAlternatives}),
    date, position, zh: /\p{Script=Han}/u.test(title), scope: 'regional'
  }
}

const maxBytes = 2_000_000
async function json(request, endpoint, params, headers = {}, body) {
  const url = new URL(endpoint)
  url.search = new URLSearchParams(params)
  const response = await request(url.href, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: {'User-Agent': 'newsman/1.0 (news reader)', Accept: 'application/json', ...headers},
    redirect: 'error', signal: AbortSignal.timeout(6500)
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('Source unavailable')
  }
  const parts = []
  let bytes = 0
  for await (const part of response.body) {
    bytes += part.length
    if (bytes > maxBytes) throw Error('Oversize response')
    parts.push(part)
  }
  const parsed=JSON.parse(Buffer.concat(parts).toString('utf8'))
  if (url.hostname==='public.api.bsky.app' && imagesRestrictedByHeaders(response.headers)) parsed.imageRestricted=true
  return parsed
}

const sources = {'reuters.com':'Reuters', 'apnews.com':'AP', 'theguardian.com':'The Guardian'}
const resolved=new Map()
async function resolveByline(actor,href,request) {
  const direct=publisherLink(actor,href)
  if(direct) return direct
  const domain={'reuters.com':'reut.rs','apnews.com':'bit.ly'}[actor]
  const link=URL.parse(href)
  if(!domain || !link || link.origin!=='https://'+domain || link.username || link.password ||
      link.search || link.hash || !/^\/[A-Za-z0-9]{4,18}$/.test(link.pathname))return
  const last=resolved.get(link.href)
  if(last && Date.now()-last.at<3600000)return last.value
  try {
    const response=await request(link.href,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(3500),
      headers:{'User-Agent':'newsman/1.0 (publisher attribution)'}})
    // Inspect a single public Location header. Never follow arbitrary redirect chains.
    if(![301,302,307,308].includes(response.status))return
    const value=publisherLink(actor,response.headers.get('location'))
    if(value) {
      if(resolved.size>=128)resolved.delete(resolved.keys().next().value)
      resolved.set(link.href,{value,at:Date.now()})
    }
    return value
  } catch {return}
}
// Only URLs returned by the public API. Do not manufacture larger variants
// or use the image of a quoted post, a profile avatar or a video playlist.
export function allowedBlueskyImage(url,did) {
  if(typeof url!=='string'||url.length>300||/\s/.test(url))return false
  const photo=/^https:\/\/cdn\.bsky\.app\/img\/feed_(?:thumbnail|fullsize)\/plain\/(did:plc:[a-z2-7]{24})\/b[a-z2-7]{40,85}(?:@jpeg)?$/.exec(url)
  const video=/^https:\/\/video\.bsky\.app\/watch\/did%3Aplc%3A([a-z2-7]{24})\/b[a-z2-7]{40,85}\/thumbnail\.jpg$/.exec(url)
  const owner=photo?.[1] ?? (video && 'did:plc:'+video[1])
  return !!owner && (did===undefined || did===owner)
}

function postImages(post,embed,blocked) {
  const did=post.author.did, card=embed?.external
  const images=Array.isArray(embed?.images)?embed.images.slice(0,4):[]
  const notices=[post.record.text,card?.title,card?.description,embed?.alt,...images.map(i=>i?.alt)]
  if(blocked || notices.some(deniesImages) || embed?.labels?.length || post.embed?.labels?.length ||
      images.some(i=>i?.labels?.length) || post.record.labels?.values?.length)return {imageRestricted:true}
  if(typeof did!=='string' || !/^did:plc:[a-z2-7]{24}$/.test(did) ||
      !post.uri.startsWith('at://'+did+'/app.bsky.feed.post/') ||
      !/\/app\.bsky\.feed\.post\/[a-z0-9_-]{3,64}$/i.test(post.uri))return {imageRestricted:true}
  const candidates=images.flatMap(i=>[i?.fullsize,i?.thumb])
  if(card?.thumb)candidates.push(card.thumb)
  if(embed?.$type==='app.bsky.embed.video#view' && typeof embed.cid==='string' &&
      typeof embed.thumbnail==='string' && embed.thumbnail.endsWith('/'+embed.cid+'/thumbnail.jpg'))candidates.push(embed.thumbnail)
  const [thumbnail,...imageAlternatives]=new Set(candidates.filter(url=>allowedBlueskyImage(url,did)))
  return {thumbnail,imageAlternatives}
}

async function blueSky(request, actor) {
  const data = await json(request, 'https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed',
    {actor, limit: 8, filter: 'posts_no_replies'})
  const posts=data.feed.slice(0,8).flatMap(({post, reason, reply}) => {
    if (!post?.record || typeof post.uri!=='string' || reply || reason || post.author?.handle !== actor || post.labels?.length ||
        post.author?.labels?.some(x => x.val === '!no-unauthenticated')) return []
    const embed = post.embed?.$type==='app.bsky.embed.recordWithMedia#view'?post.embed.media:post.embed
    const card = embed?.external
    const description = /^YouTube video by\b/i.test(clean(card?.description)) ? '' : card?.description
    const key = post.uri.split('/').pop()
    return [{
      platform: 'Bluesky', ...postImages(post,embed,data.imageRestricted), url: 'https://bsky.app/profile/' + actor + '/post/' + key,
      source: sources[actor], handle: '@' + actor, publishedAt: post.record.createdAt,
      actions:actions(post.likeCount,post.replyCount,post.repostCount),
      title: card?.title || post.record.text, summary: description || post.record.text, articleURL:card?.uri
    }]
  })
  let next=0
  async function enrich() {
    while(next<posts.length) {
      const post=posts[next++]
      post.articleURL=await resolveByline(actor,post.articleURL,request)
    }
  }
  await Promise.all([enrich(),enrich()])
  return posts
}

async function xPosts(request, env) {
  const data = await json(request, 'https://api.x.com/2/tweets/search/recent',
    {query: env.NEWSMAN_X_QUERY, max_results: 10, 'tweet.fields': 'created_at,author_id,possibly_sensitive,referenced_tweets,public_metrics',
      expansions:'author_id', 'user.fields':'username,protected', sort_order:'recency'},
    {Authorization: 'Bearer ' + env.NEWSMAN_X_TOKEN})
  if (!data.data && data.meta?.result_count !== 0) throw Error('X rejected the query')
  return (data.data ?? []).flatMap(post => {
    const user = data.includes?.users?.find(person => person.id === post.author_id)
    if (!user?.username || user.protected || post.possibly_sensitive || post.referenced_tweets?.length) return []
    return [{platform:'X', handle:'@' + user.username, publishedAt:post.created_at, title:post.text,
      actions:actions(post.public_metrics?.like_count,post.public_metrics?.reply_count,post.public_metrics?.retweet_count),
      url:'https://x.com/' + user.username + '/status/' + post.id}]
  })
}

const seconds = time => Number.isSafeInteger(time) && time > 0 && time < 1e11 ? new Date(time*1000).toISOString() : null
async function tiktok(request, env) {
  const data = await json(request, 'https://open.tiktokapis.com/v2/video/list/',
    {fields:'id,create_time,share_url,title,video_description,like_count,comment_count,share_count'},
    {Authorization:'Bearer ' + env.NEWSMAN_TIKTOK_TOKEN, 'Content-Type':'application/json'}, {max_count: 10})
  return data.data.videos.map(post => ({
    platform:'TikTok', url:post.share_url, handle:normalizePostURL(post.share_url)?.split('/')[3],
    actions:actions(post.like_count,post.comment_count,post.share_count),
    title:post.title, summary:post.video_description, publishedAt:seconds(post.create_time)
  }))
}

async function douyin(request, env) {
  const data = await json(request, 'https://open.douyin.com/dy_open_api/v1/search/video/',
    {keyword:env.NEWSMAN_DOUYIN_KEYWORD, device_id:env.NEWSMAN_DOUYIN_DEVICE_ID, count:10, sort_type:2, publish_time:1},
    {'access-token':env.NEWSMAN_DOUYIN_TOKEN, 'Content-Type':'application/json'})
  if (data.err_no !== 0) throw Error('Douyin rejected the query')
  return data.data.data.video_list.map(post => ({
    platform:'Douyin', url:post.link, handle:post.nickname, title:post.title, publishedAt:seconds(post.create_time)
  }))
}

async function weibo(env, run) {
  // Only a specifically enabled local installation of the official CLI may query this account.
  const {stdout} = await run(env.NEWSMAN_WEIBO_CLI, ['statuses','user_timeline/biz','--count','20','--output','json'],
    {timeout:6500, maxBuffer:maxBytes, env:{PATH:env.PATH, HOME:env.HOME, LANG:env.LANG}})
  const data = JSON.parse(stdout)
  const items = data?.data?.statuses ?? data?.statuses ?? data?.data ?? data
  return items.flatMap(post => {
    if (!post.user?.screen_name || post.retweeted_status || post.visible?.type !== 0 ||
        typeof post.idstr !== 'string' || !/\d{2}:\d{2}:\d{2} [+-]\d{4} \d{4}$/.test(post.created_at)) return []
    const date = Date.parse(post.created_at)
    if (!Number.isFinite(date)) return []
    return [{platform:'Weibo', url:'https://m.weibo.cn/detail/' + post.idstr, handle:'@' + post.user.screen_name,
      actions:actions(post.attitudes_count,post.comments_count,post.reposts_count),
      title:post.text_raw || post.text, publishedAt:new Date(date).toISOString()}]
  })
}

async function authorizedFile(file) {
  const info = await stat(file)
  if (!info.isFile() || info.size > maxBytes) throw Error('Invalid social export')
  const items = JSON.parse(await readFile(file, 'utf8'))
  if (!Array.isArray(items) || items.length > 200) throw Error('Invalid social export')
  return items.filter(item => item?.public === true && item?.authorized === true)
}

function publicJobs(request) {
  return Object.keys(sources).map(actor=>['Bluesky/' + actor, () => blueSky(request, actor)])
}

// The cloud bundle imports only this public path. It cannot read configured
// provider tokens, invoke a private CLI, or merge a file of submissions.
export function collectBluesky({request = fetch, onError = () => {}, now = Date.now()} = {}) {
  return runSocialJobs(publicJobs(request),now,onError)
}

export async function collectSocial({request = fetch, onError = () => {}, now = Date.now(),
    env = process.env, run = promisify(execFile)} = {}) {
  env = socialConfig(env)
  const providers = new Map(providerStatus(env).map(entry => [entry.platform, entry.configured]))
  const jobs = providers.get('Bluesky') ? publicJobs(request) : []
  if (providers.get('X')) jobs.push(['X', () => xPosts(request, env)])
  if (providers.get('TikTok')) jobs.push(['TikTok', () => tiktok(request, env)])
  if (providers.get('Douyin')) jobs.push(['Douyin', () => douyin(request, env)])
  if (providers.get('Weibo')) jobs.push(['Weibo', () => weibo(env, run)])
  if (env.NEWSMAN_SOCIAL_FILE) jobs.push(['Import', () => authorizedFile(env.NEWSMAN_SOCIAL_FILE)])
  return runSocialJobs(jobs,now,onError)
}

async function runSocialJobs(jobs,now,onError) {
  const rows = await Promise.all(jobs.map(async ([name, load]) => {
    try {
      return (await load()).map((item, i) => record(item, i, now, name!=='Import')).filter(Boolean)
    } catch {
      onError({feed:'Social/' + name}, new Error('Social source unavailable or unauthorized'))
      return []
    }
  }))
  // A live post takes precedence over an imported copy.
  return [...new Map(rows.flat().reverse().map(item => [item.url,item])).values()].sort((a,b) => b.date - a.date)
}
