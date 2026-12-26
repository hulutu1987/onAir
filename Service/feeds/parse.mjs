import { createHash } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'
import { decode } from 'he'
import { deniesImages, imagesRestrictedByHeaders, publisherFeedImage, publisherPageImage, restrictedImages } from './publisher-images.mjs'
import { Converter } from 'opencc-js'
import { publicationTime } from './publication.mjs'
import { readingArticle } from './sources.mjs'
import { feedText } from './text.mjs'
import {feedVideo} from './video.mjs'
import { feedFigureLinks } from './figure-links.mjs'

const xml = new XMLParser({
  processEntities: false, parseTagValue: false, ignoreAttributes: false,
  htmlEntities: false, maxNestedTags: 64
})
const simplified = Converter({ from: 't', to: 'cn' })
export const comparableHeadline = value => /\p{Script=Han}/u.test(value) ? simplified(value) : value
const regionHints = [
  ['中东', /黎巴嫩|贝鲁特|伊朗|伊拉克|德黑兰|以色列|巴勒斯坦|加沙|沙特|也门|叙利亚|约旦|中东(?!呼吸)|海湾|土耳其|卡塔尔|lebanon|beirut|iran|iraq|syria|israel|gaza|saudi|yemen|palestin|middle east|turkey|qatar/i],
  ['非洲', /非洲|刚果|尼日利亚|埃及|肯尼亚|苏丹|埃塞俄比亚|摩洛哥|乌干达|africa|congo|malawi|rwanda|senegal|somalia|nigeria|egypt|kenya|sudan|ethiopia|morocco|uganda/i],
  ['欧洲', /欧洲|欧盟|乌克兰|乌军|俄军|俄国|俄罗斯|莫斯科|塞尔维亚|德[国媒军]|柏林|英国|伦敦|法国|巴黎|意大利|西班牙|北约|荷兰|瑞士|波兰|奥地利|克里米亚|基辅|europe|\be\.?u\.?\b|ukrain|russia|moscow|serbi|iceland|sloveni|german|berlin|britain|british|\bu\.?k\b|london|france|paris|italy|spain|nato|netherlands|swiss|poland|crimea|kyiv/i],
  ['大洋洲', /澳大利亚|澳洲|新西兰|纽西兰|悉尼|斐济|australi|new zealand|sydney|fiji/i],
  ['南美洲', /巴西|阿根廷|智利|哥伦比亚|委内瑞拉|秘鲁|南美|brazil|brasil|argentin|chile|colombia|venezuel|peru/i],
  ['北美洲', /美国|华盛顿|白宫|特朗普|川普|纽约|加拿大|墨西哥|海地|古巴|美军|美参院|美众院|united states|\bu\.?s\b|america|washington|white house|trump|new york|canada|mexic|haiti|cuba/i],
  ['亚洲', /亚洲|中国|台湾|北京|上海|香港|新疆|日本|东京|朝鲜|韩国|南韩|南北韩|印度|巴基斯坦|阿富汗|东盟|哈萨克|马来西亚|印度航空|印航|菲律宾|泰国|泰警|越南|缅甸|柬埔寨|柬泰|新加坡|印尼|asia|china|chinese|taiwan|beijing|hong kong|japan|tokyo|korea|india|pakistan|afghan|asean|malaysia|philippin|thai|vietnam|myanmar|singapore|indonesia/i]
]
// Look for a specific beat before broad words such as "company", "market",
// "technology" or "league". A game in a sports fixture is not a video game.
// Distinguish original and adapted works from games in the same franchise.
const animation = /动漫|动画(?:片|剧集|电影|短片|新番|工作室|制作|改编|版|化|师|系列|产业|节|开播|上映|预告|定档|续集)|漫画|漫展|国漫|日漫|番剧|新番|二次元|轻小说|漫改|声优|宫崎骏|吉卜力|\b(?:anime|mangas?|mangaka|manhwa|donghua|webtoons?|comic books?|comic[- ]con|animated (?:series|features?|films?|movies?|shorts?|adaptations?)|animation (?:studio|festival|film)|studio ghibli|crunchyroll|anim[eê]s?|mangás?)\b/i
const showbiz = /娱乐圈|演艺圈|影视|电影|票房|电视剧|剧集|网剧|综艺|影后|影帝|影展|影星|影评|上映|首映|导演|演员|演唱会|歌手|歌星|乐队|偶像团体|新歌|新专辑|音乐节|奥斯卡|格莱美|金球奖|金马奖|金像奖|红毯|\b(?:celebrit(?:y|ies)|showbiz|entertainment|hollywood|bollywood|box office|movies?|filmmakers?|film (?:premiere|festival|studio|director|awards?|trailer|release)|(?:new|upcoming|feature|hit|debut) film|cinemas?|screenwriters?|actresses|actress|(?:film|tv|stage|voice|award-winning|oscar-winning) actors?|actors? (?:dies|wins|joins|stars|reveals)|(?:tv|television|drama|reality|comedy|streaming) (?:show|series|drama|star|premiere|host)|sitcoms?|netflix|season finale|post-credits scene|singers?|songwriters?|rappers?|pop stars?|concerts?|albums?|music (?:festival|awards?|video|charts?)|k-pop|grammys?|oscars?|academy awards|golden globes?|emmys?|filmes?|novelas?)\b/i
const specialistTopics = [
  ['动漫',animation],
  ['加密币', /加密(?:货币|币|资产|市场|交易所)|数字货币|虚拟货币|加密幣|比特幣|比特币|以太(?:坊|币)|稳定币|区块链|币安|币圈|\b(?:bitcoin|crypto(?:currency|currencies|assets?)?|ethereum|ether prices?|blockchains?|stablecoins?|tokeni[sz]ed assets|altcoins?|memecoins?|coinbase|binance|defi|solana|btc|eth|xrp|usdt|usdc|criptoativos?|criptomoedas?)\b/i],
  ['游戏', /电子游戏|网络游戏|主机游戏|单机游戏|手机游戏|热门游戏|款游戏|游戏(?:机|开发|行业|公司|厂商|玩家|产业|发行|上线|版号|平台|主机|大作|市场|工作室)|手游|网游|端游|电竞|电子竞技|任天堂|索尼游戏|宝可梦|英雄联盟|王者荣耀|原神|黑神话|\b(?:video ?games?|pc games?|game studios?|game consoles?|game developers?|game pass|gaming|gamers?|esports?|playstation|ps[45]|xbox|nintendo|steam (?:deck|games?)|roblox|fortnite|minecraft|pokémon|league of legends|jogos eletrônicos)\b/i],
  ['金融', /股市|股价|股指|股债|美股|港股|沪指|深证成指|恒生指数|标普|纳斯达克|道琼斯|证券|债市|国债|债券|期货|期权|金融|银行业|商业银行|央行|美联储|货币政策|降息|加息|利率|汇率|外汇|基金|金价|\b(?:stock (?:exchange|markets?|index|prices?)|stocks?|equities|shares? (?:rise|fall|jump|drop|rally|plunge|surge|slip|gain)s?|wall street|nasdaq|s&p 500|dow jones|bond (?:markets?|yields?)|treasur(?:ies|y yields?)|etfs?|ipos?|hedge funds?|mutual funds?|interest rates?|central banks?|federal reserve|fed rate|monetary policy|finance|banking|foreign exchange|forex|currency markets?|gold prices?|financial markets?|mercado financeiro|bolsa de valores|banco central)\b/i],
  ['政治', /政治|政党|执政党|在野党|大选|选举|选民|投票站|选票|国会|议会|议员|参议院|众议院|议长|内阁|白宫|总统|首相|总理|政府改组|弹劾|公投|外交部长|\b(?:politic(?:s|ians?|al)|elections?|electoral|voters?|ballots?|referendum|lawmakers?|legislators?|parliaments?|parliamentary|senators?|senate|congressional|congress|cabinet reshuffle|coalition government|prime minister|presidential|president[- ]elect|president (?:signs|vetoes|appoints|nominates|orders|meets)|white house|foreign minister|impeach(?:ed|ment)?|democrats?|republicans?|eleições|eleitoral|senado|governo federal)\b/i],
  ['娱乐',showbiz]
]
const specialists = new Set(specialistTopics.map(([name])=>name))
const topics = [
  ...specialistTopics,
  ['体育', /奥运|世界杯|联赛|冠军|球员|赛季|足球|篮球|网球|马拉松|体育|曼联|曼城|英超|cricket|arsenal|man united|swans|league|football|soccer|rugby|world cup|olympic|champion|tennis|futebol/i],
  ['健康', /世卫|疫情|病例|确诊|疫苗|疾病|病毒|癌症|埃博拉|流感|医疗|药物|睡眠|抑郁|\b(?:MERS|health|covid|virus|cancer|ebola|vaccine|outbreak|saúde)\b/i],
  ['环境', /暴雨|洪灾|洪水|冰川|森林|生态|物种|环保|风暴|气候|冷空气|低温|野生动物|减排|温室|地震|台风|寒流|极地|降雪|高温|寒潮|山火|climate|weather|cold snap|polar bear|heatwave|heat wave|snowfall|winter storm|wildlife|conservation|pollution|storm|flood|earthquake|typhoon|wildfire|environment|chuvoso|meio ambiente|el niño|chuvas|calor excessivo/i],
  ['科学', /天文|航天|宇宙|星系|太空|火星|月球|量子|物理|化石|考古|黑洞|基因|科研|卫星|\b(?:space|nasa|quantum|telescope|scientists?)\b/i],
  ['财经', /董事会|股东|证券|市值|经济体|财报|投资者|\b(?:development model|shareholders?|boardroom|investors?|earnings|bond yields?|interest rates?|economi(?:c|es|st)|central bank|gdp|stock exchange|nasdaq|merger|profit|revenue|debt|currency|retail sales)\b/i],
  ['科技', /科技|OpenAI|人工智能|模型|智能体|机器人|晶片|芯片|英伟达|辉达|半导体|量产|网络安全|谷歌|微软|翻墙|网络攻击|\b(?:ai|gpu|nvidia|chatgpt|meta|chips?|cyber|google|microsoft|tech)\b/i],
  ['财经', /经济|财经|央行|股市|股价|汇率|通胀|通货膨胀|企业|公司|石油|原油|贸易|利率|出口|进口|关税|金融|市场|金价|股指|基金|\b(?:oil|markets?|stocks?|shareholders?|tariffs?|inflation|trade|economy|exports?|economia)\b/i],
  ['文化', /音乐|文学|电影|艺术|戏剧|展览|作家|演员|导演|博物馆|音乐会|文旅|文化|\b(?:culture|film|singer|author|actor|festival|museum|cinema|music|art|cultura)\b/i],
  ['生活', /旅游|美食|饮食|烹饪|穿搭|旅行|居家|\b(?:travel|food|cooking|recipe|tourism)\b/i],
  ['社会', /教育|学校|学生|大学|交通|工人|罢工|事故|火灾|爆炸|谋杀|调查|警方|嫌犯|被捕|逮捕|判刑|\b(?:students?|police|arrested|court|crime|victims?|explosion|investigators?|inquest|protests?|murder|strike notice|teachers?|violence|university|educação)\b/i]
]

function clean(value) {
  if (typeof value !== 'string') return ''
  return simplified(decode(decode(value.slice(0, 3500))).replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/gu, ' ').trim())
}

function articleURL(value, host) {
  if (typeof value !== 'string' || value.length > 2500) return
  try {
    const url = new URL(decode(value))
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return
    if (url.hostname !== host && !url.hostname.endsWith('.' + host)) return
    url.protocol = 'https:'
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_|at_|fbclid$|gclid$|maca$)/i.test(key)) url.searchParams.delete(key)
    }
    return url.href
  } catch { return }
}

function excerpt(text, isChinese) {
  const limit = isChinese ? 86 : 190
  const units = [...text]
  if (units.length <= limit && (isChinese || text.split(' ').length <= 24)) return text
  const part = isChinese ? units.slice(0, limit).join('') : text.split(' ').slice(0, 23).join(' ').slice(0, limit)
  const stop = Math.max(...['。','！','？','. ','? ','! '].map(mark => part.lastIndexOf(mark)))
  if (stop > limit / 3) return part.slice(0, stop + 1)
  return part.replace(isChinese ? /[，；、：,;:]$/ : /[ ,;:]+[^ ]*$/, '') + '…'
}

export function classify(title, topic = '国际', region = '全球') {
  const area = regionHints.map(([name, re]) => [name, title.search(re)])
    .filter(([, index]) => index >= 0).sort((a, b) => a[1] - b[1])[0]?.[0] ?? region
  return {topic: topics.find(([,re]) => re.test(title))?.[0] ?? topic, region: area}
}

export function articleID(url) {
  return 'feed-' + createHash('sha256').update(url).digest('hex').slice(0, 24)
}

function promotion(item,title,topic) {
  if (['cf:isSponsored','cf:isPaid','metadata:sponsored'].some(key=>/^(?:true|1|yes)$/i.test(item[key]))) return true
  if (/^(?:sponsored(?: content)?|paid post|advertorial|partner content|press release)\s*[:|–-]/i.test(title)) return true
  if (['娱乐','动漫'].includes(topic) &&
      /^(?:crunchyroll news puzzles|giveaway|shop now|merch roundup)\b|\b(?:gift guide|coupon codes?|best deals?|where to buy|on sale now)\b/i.test(title))return true
  return [item.category].flat().some(category=>{
    const value=typeof category==='string'?category:category?.['#text']
    return /^(?:sponsored(?: content)?|advertorial|paid content|partner content|press releases?)$/i.test(value) ||
      (['游戏','娱乐','动漫'].includes(topic) && /(?:^|,)\s*deals?\s*(?:,|$)/i.test(value))
  })
}

export function parseFeed(text, publisher, now = Date.now()) {
  // NASA occasionally embeds a whole HTML document inside a CDATA article.
  // Discard that field only. XML declarations outside the CDATA still fail.
  if (publisher.source === 'NASA' && text.includes('<!DOCTYPE')) {
    text = text.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, part => /<!DOCTYPE/i.test(part) ? '' : part)
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('Unsupported feed markup')
  const rss = xml.parse(text).rss?.channel
  if (!rss?.item) return []
  const {source, topic, region, host, scope} = publisher
  const blocked = restrictedImages(rss)
  const articles = Array.isArray(rss.item) ? rss.item : [rss.item]
  return articles.slice(0, 35).flatMap((item, position) => {
    if (!item) return []
    const url = articleURL(item.link, host)
    const date = publicationTime(item.pubDate)
    const title = clean(item.title)
    if (!url || !title || title.length < 5 || title.length > 180 || !Number.isFinite(date)) return []
    if (promotion(item,title,topic)) return []
    if (scope==='reading' && (!readingArticle(source,url) ||
      /\b(?:free bets?|best bets?|betting tips|sign[- ]up offer|promo code|odds|live updates)\b/i.test(title))) return []
    if (date > now || now - date > 7*86_400_000) return []
    if (/^(APOD:|【(?:世界进行时|子午播报)】)/.test(title)) return []
    const zh = /\p{Script=Han}/u.test(title)
    const video=blocked||scope==='reading'?null:feedVideo(item,source)
    let intro = clean(item.description)
      .replace(/^(?:中新网[^。]{0,12}?\d{1,2}月\d{1,2}日电\s*(?:[（(][^）)]{1,35}[）)])?|IT之家 \d+ 月 \d+ 日消息，)\s*/, '')
      .replace(/^\s*(?:©|Foto:) [^\n]{0,90}?Agência Brasil\s*/i, '')
    if (video && source==='CGTN' && (!intro || intro===title)) intro=clean(item['content:encoded'])
    if (!intro || intro === title || intro.length < (zh ? 15 : 28)) return []
    const summary = excerpt(intro, zh)
    const info = classify(title, topic, region)
    // Keep narrow publisher sections authoritative. The broad business and
    // technology feeds also carry finance, crypto and gaming articles.
    const refine = (topic==='财经'||topic==='科技') && specialists.has(info.topic) ||
      (topic==='文化' || topic==='生活') && ['娱乐','动漫'].includes(info.topic) ||
      (topic==='游戏' || topic==='娱乐') && info.topic==='动漫'
    const section = scope === 'reading' || scope === 'topic' && !refine ? topic : info.topic
    // A reading candidate can supply only a reference. Keep any publisher
    // restrictions, even when a feed also contains video, photos or HTML.
    if(scope==='reading')return [{
      id:articleID(url),title,summary,topic:section,region:info.region,publishedAt:new Date(date).toISOString(),
      source,url,body:'',related:[],scope,position,zh,date,language:publisher.language,
      ...(blocked||restrictedImages(item)?{imageRestricted:true}:{})
    }]
    // A separate licensed article can accompany the short, ranked preview.
    // An incomplete or malformed optional field must not lose the news item.
    let fullText
    try { fullText=feedText(item,publisher,url,rss) } catch {}
    const figureLinks=blocked?[]:feedFigureLinks(item,publisher,url,rss)
    return [{
      id: articleID(url),
      title, summary, topic: section, region: info.region, publishedAt: new Date(date).toISOString(),
      source, url, ...publisherFeedImage(item,publisher,url,blocked), body: '', related: [],
      ...(video && {video}), ...(figureLinks.length && {figureLinks}),
      ...(fullText && {fullText}), scope, position, zh, date, language: publisher.language ?? (zh ? 'zh' : 'en')
    }]
  })
}

// Sina's old RSS directory can still return HTTP 200 with years-old stories.
// Use only the dated item links on the public listing. Read the publisher's
// metadata in <head>, including the source's image only when allowed.
async function sinaHead(url, request, publisher, blocked) {
  const res = await request(url, {
    headers: { 'User-Agent': 'newsman/1.0 (link previews)', Accept: 'text/html' },
    redirect: 'error', signal: AbortSignal.timeout(4000)
  })
  if (!res.ok) { await res.body?.cancel(); return }
  const decoder = new TextDecoder('utf-8')
  let text = ''
  for await (const chunk of res.body) {
    text += decoder.decode(chunk, {stream: true})
    if (/<\/head>/i.test(text) || text.length > 64000) break
  }
  const head=text.slice(0,64000).split(/<\/head>/i)[0]
  const restricted=blocked || imagesRestrictedByHeaders(res.headers) || deniesImages(head)
  const meta = {photo:restricted ? {imageRestricted:true} : publisherPageImage(head,publisher,url)}
  for (const match of head.matchAll(
    /<meta\s+property="og:(title|description|author|url|published_time)"\s+content="([^"]*)"/gi
  )) meta[match[1].toLowerCase()] = clean(match[2])
  return meta
}

export async function parseSina(text, publisher, request = fetch, now = Date.now()) {
  const matches = text.matchAll(/<h2>\s*<a\s+href="(https:\/\/news\.sina\.com\.cn\/[a-z]+\/\d{4}-\d\d-\d\d\/doc-[a-z0-9]+\.shtml)"/gi)
  const links = [...new Set(Array.from(matches, m => m[1]))].slice(0,4)
  const blocked = deniesImages(text)
  const items = await Promise.allSettled(links.map(async (url, position) => {
    const meta = await sinaHead(url, request, publisher, blocked)
    const stamp = meta?.published_time
    if (!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp) || meta.url !== url || !url.includes('/' + stamp.slice(0,10) + '/')) return
    const date = publicationTime(stamp.replace(' ', 'T') + '+08:00')
    const title = meta.title
    if (!(date <= now && now - date <= 24*3600_000) || !title || title.length > 180 ||
        !meta.description || meta.description.length < 15 || meta.description === title) return
    const credit = meta.author && meta.author.length < 45 ? meta.author + ' · ' : ''
    return {
      id:articleID(url), title, summary: credit + excerpt(meta.description, true),
      ...classify(title, publisher.topic, publisher.region), date, publishedAt:new Date(date).toISOString(),
      source: publisher.source, platform: 'Sina', url, language: 'zh', zh:true,
      imageURL:null, imageCredit:null, imageSourceURL:null, ...meta.photo, body:'', related:[], scope:publisher.scope, position
    }
  }))
  return items.flatMap(result => result.value ? [result.value] : [])
}
