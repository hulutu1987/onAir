// Deterministic test data. No publisher text, external media or network calls.
import {createHash} from 'node:crypto'

const topics = ['文化','财经','国际','科技','社会','体育','环境','生活','健康','科学']
const regions = ['全球','亚洲','中东','北美洲','欧洲','非洲','南美洲','大洋洲']
const article = n => ({
  title: 'Local reading room opens for test group ' + n,
  source: 'Test desk ' + (n % 17),
  url: 'https://desk' + (n % 17) + '.example.invalid/reports/' + n,
  publishedAt: new Date(Date.UTC(2026,11,21,13,26-n)).toISOString()
})

export function sampleEdition() {
  return Array.from({length:160}, (_,i) => {
    const story = article(i)
    return {
      id:'feed-'+createHash('sha256').update(story.url).digest('hex').slice(0,24),
      ...story, summary:'Test readers can reserve a seat in room '+i+' this week.',
      body:'This entry exercises the local reader and has no public edition.',
      topic:topics[i%topics.length], region:regions[i%regions.length],country:null,platform:null,handle:null,
      ranking:{version:2,language:'en',scope:'world',position:i+1,headlineOnly:false,
        recentSources:1,networkMomentum:false,readerInterest:false,home:i<10},
      review:{status:'uncertain',sourceStatus:'matched',reason:'Local fixture only',safety:'passed',
        reviewedAt:'2026-12-21T13:27:00.000Z',compared:1,aligned:1},
      englishRank:i<10?i+1:null,score:160-i,related:i%3 ? [] : [article(i+1)],
      imageURL:null,imageCredit:null,imageSourceURL:null
    }
  })
}
