import {videoDenied} from './video.mjs'
import { imagesRestrictedByHeaders } from './publisher-images.mjs'
import { linksDenied } from './figure-links.mjs'
import { dropCover, uniqueCovers } from './covers.mjs'
import { sources } from './sources.mjs'
import { collectSocial } from './social.mjs'
import { parseFeed, parseSina } from './parse.mjs'
import { reviewEdition } from '../safety.mjs'
import { rankNews, rankScreened } from './rank.mjs'
import { retainPublicationTimes } from './publication.mjs'

const MAX_BYTES = 2_500_000

// Revalidate previously parsed responses when the publisher supplies validators.
// Keep this cache process-local and only for the built-in access list.
const cache = new Map()
export async function fetchFeed(publisher, request) {
  const key = request === fetch && sources.includes(publisher) ? publisher.feed : null
  const last = key && cache.get(key)
  if (last && publisher.platform === 'Sina' && Date.now()-last.fetched < 9*60_000) return last.items
  const headers = {'User-Agent': 'newsman/1.0 (news reader)', Accept: publisher.platform === 'Sina' ?
    'text/html' : 'application/rss+xml, application/xml, text/xml'}
  if (last?.etag) headers['If-None-Match'] = last.etag
  if (last?.modified) headers['If-Modified-Since'] = last.modified
  const response = await request(publisher.feed, {
    headers,
    signal: AbortSignal.timeout(7000), redirect: 'error'
  })
  if (response.status === 304 && last) {
    if (videoDenied(response.headers.get('x-robots-tag'))) for (const row of last.items) delete row.video
    if (linksDenied(response.headers)) for (const row of last.items) { delete row.figureLinks; delete row.video }
    if (imagesRestrictedByHeaders(response.headers)) {
      for (const row of last.items) {
        dropCover(row)
        delete row.figureLinks
        delete row.video
        row.imageRestricted=true
      }
    }
    return last.items
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`HTTP ${response.status}`)
  }
  const parts = []
  let size = 0
  for await (const data of response.body) {
    size += data.length
    if (size > MAX_BYTES) throw new Error('Oversized feed')
    parts.push(data)
  }
  const text = Buffer.concat(parts).toString('utf8')
  const parsed = publisher.platform === 'Sina' ? await parseSina(text, publisher, request) : parseFeed(text, publisher)
  if (videoDenied(response.headers.get('x-robots-tag'))) for (const row of parsed) delete row.video
  if (response.status !== 200 || response.redirected || response.url && response.url !== publisher.feed ||
      linksDenied(response.headers)) for (const row of parsed) { delete row.figureLinks; delete row.video }
  if (imagesRestrictedByHeaders(response.headers)) {
    for (const row of parsed) {
      dropCover(row)
      delete row.fullText
      delete row.figureLinks
      delete row.video
      row.imageRestricted=true
    }
  }
  const items = retainPublicationTimes(parsed, last && new Map(last.items.map(x => [x.id, x.date])))
  if (key && items.length) cache.set(key, {
    etag:response.headers.get('etag'), modified:response.headers.get('last-modified'), items, fetched:Date.now()
  })
  return items
}

export async function collectNews({photos = true, screen = false, request = fetch, feeds = sources,
    social = feeds === sources && request === fetch, publishedAtById, onObserved = () => {},
    onFeed = () => {}, onError = () => {}, onCandidates, analyze} = {}) {
  const batches = new Array(feeds.length)
  let next = 0
  async function read() {
    while (next < feeds.length) {
      const index = next++
      const feed = feeds[index]
      try {
        // One bounded retry only for a timed-out read. Don't retry a publisher's HTTP rejection.
        const fetched=await fetchFeed(feed, request).catch(error=>{
          if(error.name!=='TimeoutError') throw error
          return fetchFeed(feed,request)
        })
        const items = retainPublicationTimes(fetched, publishedAtById)
        const now = Date.now()
        batches[index] = items.filter(x => x.date <= now && (x.scope==='reading' ?
          now - x.date < 86_400_000 : now - x.date <= (x.platform ? 1 : 7)*86_400_000))
        onFeed(feed, batches[index].length)
        if (!batches[index].length) onError(feed, new Error('No valid recent items'))
      } catch (error) {
        onError(feed, error)
      }
    }
  }
  const [posts] = await Promise.all([
    social ? collectSocial({request, onError}) : [],
    ...Array.from({length: 8}, read)
  ])
  const fetched = batches.flat().concat(retainPublicationTimes(posts, publishedAtById))
  for(const item of fetched) onObserved(item.id,item.publishedAt)
  const all = fetched.filter(item=>item.scope!=='reading')
  if (all.length < 10) throw new Error('Not enough recent stories. Preserve the last good edition.')
  onCandidates?.(all,fetched.filter(item=>item.scope==='reading'))
  const trends=await analyze?.(all)
  const ranked = rankNews(all, Date.now(), screen ? 180 : 160, trends)
  if (ranked.length < 10) throw new Error('Not enough distinct stories. Preserve the last good edition.')
  if (!screen) return uniqueCovers(ranked)
  const passed = rankScreened(await reviewEdition(ranked,{photos,request}))
  if(passed.filter(x=>x.ranking.home).length<10 || passed.filter(x=>x.englishRank).length<10)
    throw new Error('Too few distinct screened stories. Retaining the previous edition.')
  return uniqueCovers(passed)
}

if (import.meta.main) {
  const stories = await collectNews({screen:true, onError: (feed, e) => console.warn(feed.feed, e.message)})
  console.table(stories.slice(0, 10).map(({title, source, region, topic, score, related}) =>
    ({title, source, region, topic, score, other: related.length})))
  console.log(stories.length, 'stories from', new Set(stories.map(x => x.source)).size, 'publishers')
}
