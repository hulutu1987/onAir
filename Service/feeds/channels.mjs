import {createHash} from 'node:crypto'
import {topicSlugs} from '../topics.mjs'

const digest=s=>createHash('sha256').update(s).digest('hex').slice(0,24)
const slugs=Object.entries(topicSlugs)

// Scoping each channel separately lets clients check one revision and download
// only that part of an edition. Updating the server clock is not new content.
export function buildChannels(feed) {
  const channels={}
  const byTime=(a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)||a.id.localeCompare(b.id)
  function add(key,items) {
    const entries=items.map(item=>{
      const {id,title,summary,body,source,platform,handle,region,topic,publishedAt,url,related,imageURL,imageCredit,imageSourceURL,imagePublisher}=item
      const {status,safety,reason,sourceStatus}=item.review
      const {recentSources,networkMomentum,searchMarkets,version}=item.ranking
      return {id,title,summary,body,...(item.video&&{video:item.video}),...(item.fullText&&{fullText:item.fullText}),
        ...(item.readingSources&&{readingSources:item.readingSources}),source,platform,handle,region,topic,publishedAt,url,related,imageURL,imageCredit,imageSourceURL,imagePublisher,
        review:{status,safety,reason,sourceStatus},ranking:{recentSources,networkMomentum,searchMarkets,version}}
    })
    const payload=JSON.stringify(entries)
    channels[key]={revision:digest(payload),count:items.length,payload}
  }
  const order=feed.stories.toSorted(byTime)
  add('global',feed.top)
  add('english',feed.stories.filter(x=>x.englishRank).sort((a,b)=>a.englishRank-b.englishRank))
  for(const [topic,slug] of slugs) add('topic-'+slug,order.filter(x=>x.topic===topic))
  const versions=Object.fromEntries(Object.entries(channels).map(([key,v])=>[key,v.revision]))
  return {channels,versions}
}

export function channelChanges(feed,previous={}) {
  const {channels,versions}=buildChannels(feed)
  const change={}
  for(const [key,value] of Object.entries(channels)) {
    if(previous[key]!==value.revision) change['channels/'+key]=value
  }
  return {change,versions}
}
