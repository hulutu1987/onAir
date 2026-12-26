// Static allowlist. No reader-supplied URL is used for source discovery.
const feeds = [
  // Publisher, feed, permitted article host, fallback topic, fallback region, scope, optional platform.
  ['Sina News', 'https://news.sina.com.cn/world/', 'news.sina.com.cn', '国际', '全球', 'world', 'Sina'],
  ['BBC News', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'bbc.co.uk', '国际', '全球', 'world'],
  ['The Straits Times', 'https://www.straitstimes.com/news/world/rss.xml', 'straitstimes.com', '国际', '全球', 'world'],
  ['Euronews', 'https://www.euronews.com/rss?format=xml', 'euronews.com', '国际', '欧洲', 'world'],
  ['South China Morning Post', 'https://www.scmp.com/rss/91/feed/', 'scmp.com', '国际', '亚洲', 'world'],
  ['The Hindu', 'https://www.thehindu.com/news/international/feeder/default.rss', 'thehindu.com', '国际', '全球', 'world'],
  ['Al Jazeera', 'https://www.aljazeera.com/xml/rss/all.xml', 'aljazeera.com', '国际', '全球', 'world'],
  ['France 24', 'https://www.france24.com/en/rss', 'france24.com', '国际', '全球', 'world'],
  ['CNA', 'https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml&category=6311', 'channelnewsasia.com', '国际', '全球', 'world'],
  ['NPR', 'https://feeds.npr.org/1004/rss.xml', 'npr.org', '国际', '全球', 'world'],
  ['DW', 'https://rss.dw.com/xml/rss-en-world', 'dw.com', '国际', '全球', 'world'],
  ['UN News', 'https://news.un.org/feed/subscribe/en/news/all/rss.xml', 'news.un.org', '国际', '全球', 'world'],
  ['CGTN', 'https://www.cgtn.com/subscribe/rss/section/world.xml', 'cgtn.com', '国际', '全球', 'world'],
  ['CBC News', 'https://www.cbc.ca/webfeed/rss/rss-world', 'cbc.ca', '国际', '全球', 'world'],
  ['The New York Times', 'https://rss.nytimes.com/services/xml/rss/nyt/World.xml', 'nytimes.com', '国际', '全球', 'world'],
  ['The Japan Times', 'https://www.japantimes.co.jp/feed/', 'japantimes.co.jp', '社会', '亚洲', 'regional'],
  ['Africanews', 'https://www.africanews.com/feed/rss', 'africanews.com', '国际', '非洲', 'regional'],
  ['ABC News Australia', 'https://www.abc.net.au/news/feed/51120/rss.xml', 'abc.net.au', '社会', '大洋洲', 'regional'],
  ['Buenos Aires Times', 'https://www.batimes.com.ar/feed', 'batimes.com.ar', '社会', '南美洲', 'regional'],
  ['Los Angeles Times', 'https://www.latimes.com/world-nation/rss2.0.xml', 'latimes.com', '国际', '北美洲', 'regional'],
  ['CNBC', 'https://www.cnbc.com/id/100727362/device/rss/rss.html', 'cnbc.com', '财经', '全球', 'regional'],
  ['NASA', 'https://www.nasa.gov/feed/', 'nasa.gov', '科学', '全球', 'topic'],
  ['The New York Times', 'https://rss.nytimes.com/services/xml/rss/nyt/Travel.xml', 'nytimes.com', '生活', '全球', 'topic'],
  ['BBC Sport', 'https://feeds.bbci.co.uk/sport/rss.xml', 'bbc.co.uk', '体育', '全球', 'topic'],
  ...Object.entries({business: '财经', technology: '科技', health: '健康', science_and_environment: '科学'})
    .map(([slug, topic]) => ['BBC News', `https://feeds.bbci.co.uk/news/${slug}/rss.xml`, 'bbc.co.uk', topic, '全球', 'topic']),
  ['BBC News', 'https://feeds.bbci.co.uk/zhongwen/trad/rss.xml', 'bbc.com', '国际', '全球', 'world'],
  ['DW', 'https://rss.dw.com/xml/rss-chi-all', 'dw.com', '国际', '全球', 'world'],
  ['RFI', 'https://www.rfi.fr/cn/rss', 'rfi.fr', '国际', '全球', 'world'],
  ['UN News', 'https://news.un.org/feed/subscribe/zh/news/all/rss.xml', 'news.un.org', '国际', '全球', 'world'],
  ['WHO', 'https://www.who.int/rss-feeds/news-chinese.xml', 'who.int', '健康', '全球', 'topic'],
  ['Liberty Times', 'https://news.ltn.com.tw/rss/world.xml', 'news.ltn.com.tw', '国际', '全球', 'world'],
  ['Solidot', 'https://www.solidot.org/index.rss', 'solidot.org', '科技', '全球', 'regional'],
  ['IT Home', 'https://www.ithome.com/rss/', 'ithome.com', '科技', '亚洲', 'topic'],
  ...Object.entries({world: '国际', finance: '财经', sports: '体育', culture: '文化', society: '社会', life: '生活'})
    .map(([slug, topic]) => ['China News Service', `https://www.chinanews.com.cn/rss/${slug}.xml`, 'chinanews.com.cn',
      topic, slug === 'world' ? '全球' : '亚洲', slug === 'world' ? 'world' : 'topic']),
  ['Agência Brasil', 'https://agenciabrasil.ebc.com.br/rss/ultimasnoticias/feed.xml', 'agenciabrasil.ebc.com.br', '社会', '南美洲', 'regional'],
  ['BBC News', 'https://feeds.bbci.co.uk/news/politics/rss.xml', 'bbc.co.uk', '政治', '欧洲', 'topic'],
  ['The New York Times', 'https://rss.nytimes.com/services/xml/rss/nyt/Politics.xml', 'nytimes.com', '政治', '北美洲', 'topic'],
  ['CNBC', 'https://www.cnbc.com/id/10000664/device/rss/rss.html', 'cnbc.com', '金融', '全球', 'topic'],
  ['The Economic Times', 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms', 'economictimes.indiatimes.com', '金融', '亚洲', 'topic'],
  ['PC Gamer', 'https://www.pcgamer.com/rss/', 'pcgamer.com', '游戏', '全球', 'topic'],
  ['GameSpot', 'https://www.gamespot.com/feeds/news/', 'gamespot.com', '游戏', '全球', 'topic'],
  ['The Block', 'https://www.theblock.co/rss.xml', 'theblock.co', '加密币', '全球', 'topic'],
  ['Decrypt', 'https://decrypt.co/feed', 'decrypt.co', '加密币', '全球', 'topic'],
  ['BBC News', 'https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml', 'bbc.co.uk', '娱乐', '全球', 'topic'],
  ['Deadline', 'https://deadline.com/feed/', 'deadline.com', '娱乐', '全球', 'topic'],
  ['The Hollywood Reporter', 'https://www.hollywoodreporter.com/feed/', 'hollywoodreporter.com', '娱乐', '全球', 'topic'],
  ['Anime News Network', 'https://www.animenewsnetwork.com/news/rss.xml?ann-edition=us', 'animenewsnetwork.com', '动漫', '全球', 'topic'],
  ['Anime Corner', 'https://animecorner.me/feed/', 'animecorner.me', '动漫', '全球', 'topic'],
  ['Crunchyroll News', 'https://cr-news-api-service.prd.crunchyrollsvc.com/v1/en-US/rss', 'crunchyroll.com', '动漫', '全球', 'topic'],
  ['AnimeTV', 'https://animetv-jp.net/feed/', 'animetv-jp.net', '动漫', '全球', 'topic'],
  // Only for links to independent reporting. These do not enter the rankings or wire.
  ['The Independent', 'https://www.independent.co.uk/sport/rss', 'independent.co.uk', '体育', '全球', 'reading'],
  ['ESPN', 'https://www.espn.com/espn/rss/news', 'espn.com', '体育', '全球', 'reading'],
  ['The Guardian', 'https://www.theguardian.com/uk/sport/rss', 'theguardian.com', '体育', '全球', 'reading']
]

// The Guardian's verified social account is a separate input. An RSS link
// must point directly at a dated sports article, not an arbitrary post.
export function readingArticle(source,url) {
  if(typeof url!=='string'||url.length>2500||/\b(?:betting|bets?|sportsbook|fantasy|odds|live-updates|sponsored|advertorial)\b/i.test(url))return false
  if(source==='The Independent')return /^https:\/\/www\.independent\.co\.uk\/sport\/(?:[a-z0-9-]+\/)*[a-z0-9-]+-b\d{6,10}\.html$/.test(url)
  if(source==='ESPN')return /^https:\/\/www\.espn\.com\/[a-z-]+\/story\/_\/id\/\d{6,12}\/[a-z0-9-]+$/.test(url)
  if(source==='The Guardian')return /^https:\/\/www\.theguardian\.com\/(?:football|sport)\/20\d\d\/(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\/(?:0[1-9]|[12]\d|3[01])\/[a-z0-9-]+$/.test(url)
  return false
}

export const sources = feeds.map(([source, feed, host, topic, region, scope, platform]) => ({
  source, feed, host, topic, region, scope, platform,
  language: source === 'Agência Brasil' ? 'pt' :
    /rss-chi|zhongwen|\/zh\/|\/cn\/|chinese|sina\.com|ltn\.com|solidot|ithome|chinanews/.test(feed) ? 'zh' : 'en'
}))
