import {decode} from 'he'
import {sources} from './sources.mjs'
import {nasaPhoto} from './covers.mjs'

// Exact, publisher-specific image origins observed in feeds or article metadata.
// No arbitrary subdomains, URL shorteners, remote fetch proxies or tracking hosts.
const origins = new Map(Object.entries({
  'Crunchyroll News':'a.storyblok.com',
  'BBC News':'ichef.bbci.co.uk', 'BBC Sport':'ichef.bbci.co.uk',
  'The Straits Times':'cassette.sphdigital.com.sg',
  Euronews:'images.euronews.com', Africanews:'images.euronews.com',
  'South China Morning Post':'cdn.i-scmp.com', 'The Hindu':'th-i.thgim.com',
  'Al Jazeera':'www.aljazeera.com', 'France 24':'s.france24.com',
  CNA:'dam.mediacorp.sg', DW:'static.dw.com', 'UN News':'global.unitednations.entermediadb.net',
  CGTN:'news.cgtn.com', 'The New York Times':'static01.nyt.com',
  'The Japan Times':'www.japantimes.co.jp', 'ABC News Australia':'live-production.wcms.abc-cdn.net.au',
  'Buenos Aires Times':'fotos.perfil.com', CNBC:'image.cnbcfm.com', RFI:'s.rfi.fr',
  WHO:'cdn.who.int', 'Liberty Times':'img.ltn.com.tw', 'IT Home':'img.ithome.com',
  'Sina News':'n.sinaimg.cn', 'Agência Brasil':'imagens.ebc.com.br',
  'The Economic Times':'img.etimg.com', GameSpot:'www.gamespot.com',
  'PC Gamer':'cdn.mos.cms.futurecdn.net', 'The Block':'www.tbstat.com',
  Decrypt:'cdn.decrypt.co', 'The Guardian':'i.guim.co.uk', AP:'assets.apnews.com', Reuters:'www.reuters.com'
}))
// These names correspond to the domain-verified newsroom accounts. A direct
// article may be read only after the social collector validates its byline.
const issuerHosts=new Map([['The Guardian','theguardian.com'],['AP','apnews.com'],['Reuters','reuters.com']])

const publisherName = source => typeof source==='string' ? source : source?.source
const decoration = /(?:^|[^\p{L}\d])(?:ads?|banner|logo(?:s)?|icon(?:s)?|favicon|avatar|pixel|tracking|track|beacon|spacer|transparent|blank|placeholder|no[-_ ]?(?:image|photo|picture)|1x1|default(?:[-_ ]?(?:img|image|photo|og|share|social))?|og[-_ ]?default|feedbackpics|qrcode|qr[-_ ]?code|promo|advert(?:orial|isement)?)(?:$|[^\p{L}\d])/iu
const tiny = (width,height) => Number.parseInt(width,10)<200 || Number.parseInt(height,10)<110

export function allowedPublisherImage(source, url) {
  const name=publisherName(source)
  const raw=url instanceof URL ? url.href : url
  if(typeof raw!=='string' || raw.length>2048 || !/^https:\/\/[a-z0-9.-]+\//i.test(raw) ||
     /[\x00-\x20\x7f\\#<>"']|%0[ad]|%25(?:2f|5c)|\/\.{1,2}\//i.test(raw))return false
  const u=URL.parse(raw)
  const projectPhoto=name==='AP' && u?.hostname==='apnews.com'
  if(!u || (u.hostname!==origins.get(name) && !projectPhoto) || u.username || u.password || u.port)return false
  let path
  try { path=decodeURIComponent(u.pathname) } catch { return false }
  if(/\/\/|[\\?#\x00-\x1f]|(?:^|\/)(?:redirect|proxy|fetch|out|click|track|go)(?:\.|\/)/i.test(path) ||
     decoration.test(path.replace('/sites/default/files/','/').replace('/images/default-source/','/')))return false
  for(const [key,value] of u.searchParams) {
    if(/^(?:url|uri|referrer|target|src|redirect|dest(?:ination)?|next|link|callback|utm_.+)$/i.test(key) ||
       /https?:|\/\/|\\|%(?:2f|5c|3a)/i.test(value))return false
  }
  if(tiny(u.searchParams.get('width')??u.searchParams.get('w'),u.searchParams.get('height')??u.searchParams.get('h')))return false
  // For shared CDNs, accept only the publisher's own media directory.
  if(name==='Crunchyroll News')return !u.search && /^\/f\/178900\/\d{3,5}x\d{3,5}\/[a-f0-9]{8,20}\/[\w.-]+\.(?:jpe?g|png|webp)$/i.test(path)
  if(name==='The Straits Times')return /^\/image\/straitstimes\/[a-f0-9]{64}$/.test(path)
  if(name==='ABC News Australia')return /^\/[a-f0-9]{32}$/.test(path) && u.searchParams.get('impolicy')==='wcms_crop_resize'
  if(name==='The Economic Times')return /^\/photo\/msid-\d{5,16}(?:,imgsize-\d{1,10})?\.cms$/.test(path) && !u.search
  if(name==='The Guardian')return /^\/img\/media\/[a-f0-9]{40}\/(?:\d{1,6}_){3}\d{1,6}\/master\/\d{1,6}\.(?:jpg|png|webp)$/.test(path) &&
    /^[a-f0-9]{32}$/.test(u.searchParams.get('s')) &&
    [...u.searchParams.keys()].every(key=>/^(?:width|height|quality|auto|fit|precrop|overlay-align|overlay-width|overlay-base64|enable|s)$/.test(key)) &&
    (!u.searchParams.has('overlay-base64') || /^L2ltZy9zdGF0aWMvb3ZlcmxheXMv[A-Za-z0-9_-]{4,100}={0,2}$/.test(u.searchParams.get('overlay-base64')))
  if(name==='AP')return !u.search && (projectPhoto?
    /^\/projects\/[a-z0-9-]{4,150}\/[\w-]{3,180}\.(?:jpe?g|webp|png)$/i.test(path):
    /^\/[a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{28}\/[\w-]{3,180}\.(?:jpe?g|webp|png)$/i.test(path))
  if(name==='Reuters')return /^\/resizer\/v2\/[A-Z0-9]{26}\.(?:jpg|png)$/.test(path) &&
    /^[a-f0-9]{64}$/.test(u.searchParams.get('auth')) &&
    [...u.searchParams.keys()].every(key=>/^(?:auth|width|height|quality|smart|fit|format)$/.test(key))
  if(name==='PC Gamer' && !/^\/[a-zA-Z0-9_-]{12,120}\./.test(path))return false
  if(name==='The Block' && !/^\/(?:cdn-cgi\/image\/width=\d+,height=\d+,fit=cover,format=jpeg,quality=\d+\/)?wp\/uploads\/\d{4}\/\d{2}\//.test(path))return false
  if((name==='GameSpot'||name==='Decrypt') && !path.startsWith('/wp-content/uploads/'))return false
  return /\.(?:jpe?g|png|webp|avif)$/i.test(path)
}

// Explicit channel, item and media restrictions override a usable URL.
// A bare copyright/byline never becomes a public-domain grant.
const restrictions = [
  /\b(?:noimageindex|noindex|nosnippet|noarchive|max image preview\s*:\s*none)\b/i,
  /\b(?:all rights reserved|rights managed|syndication (?:denied|forbidden|not allowed)|(?:personal|private|editorial|internal|non commercial|licensed) use only|used (?:with|by) permission)\b/i,
  /\b(?:permission|attribution|credit|licen[cs]e) (?:is )?required\b|\b(?:must|requires?) (?:be )?(?:credited|attributed|attribution)\b/i,
  /\b(?:may not|must not|can ?not|shall not|not to) (?:be )?(?:copied|used|reprinted|reproduced|republished|redistributed|published|shared|distributed)\b/i,
  /\b(?:not for|do not|no|unauthori[zs]ed) (?:commercial )?(?:reuse|re use|reproduction|reproduce|redistribut\w*|reprint\w*|republish\w*|republication|distribut\w*|use|copy\w*|sharing|download\w*|syndication)\b/i,
  /\bwithout (?:prior |express |written )*(?:permission|consent|authori[zs]ation)\b|\b(?:republication|redistribution|reproduction|reuse|copying) (?:is )?(?:prohibited|forbidden)\b/i,
  /creativecommons\.org\/licenses\/|\bcc by\b|(?:attribution|share alike) (?:noncommercial|sharealike)/i,
  /todos os direitos reservados|reprodução proibida|desde que citada a fonte|tous droits réservés/i
]

export function imagesRestrictedByHeaders(headers) {
  // A named crawler's archive directive is scoped to that crawler. Keep
  // unscoped directives and all publisher rights statements in force.
  const robots=(headers?.get('x-robots-tag')??'').split(',')
    .filter(s=>!/^\s*(?:bingbot|googlebot)\s*:\s*noarchive\s*$/i.test(s)).join(',')
  return deniesImages(robots) || ['x-copyright','copyright','x-rights','x-usage-rights']
    .some(name=>deniesImages(headers?.get(name)))
}

export function deniesImages(text) {
  if(typeof text!=='string' || !text)return false
  const raw=(text.includes('&')?decode(text):text).normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'')
  if(/<meta\b[^>]{0,512}(?:noimageindex|noindex|nosnippet|noarchive|max-image-preview\s*:\s*none)/i.test(raw))return true
  // Retain explicit copyright notices when removing HTML tags. A feed
  // fallback must also respect the publisher's page-level opt-out.
  const notices=[]
  for(const [tag] of raw.matchAll(/<meta\s[^>]{1,4096}>/gi)) {
    const a=attrs(tag)
    const name=a.property??a.name??a.itemprop??''
    if(!a.content)continue
    if(/(?:^|[.:])licen[sc]e$/i.test(name) && !license(a.content))return true
    if(/(?:copyright|rights|usage|restriction|robots)/i.test(name))notices.push(a.content)
  }
  const value=(raw.replace(/<[^>]{1,512}>/g,' ')+' '+notices.join(' ')).replace(/[\s_-]+/g,' ')
  if(restrictions.some(rule=>rule.test(value)))return true
  if(!/[\p{Script=Han}]/u.test(value))return false
  const compact=value.replace(/\s+/g,'')
  return /版[权權]所有|保留(?:一切|所有|全部)[权權]利|[仅僅]供.{0,9}(?:使用|[阅閱][读讀])/u.test(compact) ||
    /(?:禁止|不得|不可|不允[许許]|[严嚴]禁|未[经經].{0,14}(?:授[权權]|[许許]可|同意)).{0,20}(?:[转轉][载載发發用贴貼]|[复複]制|摘[编編]|[传傳]播|刊[载載登]|使用|[盗盜]用|引用)/u.test(compact) ||
    /(?:[转轉][载載发發]|引用|使用).{0,8}(?:必[须須]|需[经經]|[须須需]注|[须須]获|[须須]授[权權]|禁止|不允[许許])/u.test(compact)
}

const list = value => value==null ? [] : Array.isArray(value) ? value : [value]
const plain = value => typeof value==='string' ? value : typeof value?.['#text']==='string' ? value['#text'] : ''
function license(node) {
  const text=node?.['@_href'] ?? node?.['@_url'] ?? plain(node)
  if(!/^(?:CC0(?: 1\.0)?|Public domain|https?:\/\/creativecommons\.org\/publicdomain\/(?:zero|mark)\/1\.0\/?)$/i.test(text.trim()))return
  return /CC0|\/zero\//i.test(text)?'CC0':'Public domain'
}

export function restrictedImages(node) {
  if(!node || typeof node!=='object')return deniesImages(node)
  for(const [key,value] of Object.entries(node)) {
    // Never let one article's notice become a channel-wide restriction.
    if(key==='item')continue
    if(/(?:^|:)restriction$/i.test(key))return true
    if(/(?:^|:)licen[sc]e$/i.test(key) && list(value).some(v=>!license(v)))return true
    if(/^(?:media:(?:group|content|thumbnail)|enclosure)$/i.test(key)) {
      if(list(value).some(restrictedImages))return true
    } else if(/(?:copyright|rights|description|encoded|credit|notice|terms|robots|restriction|usage|title)/i.test(key) &&
        list(value).some(v=>deniesImages(plain(v))||deniesImages(v?.['@_content'])))return true
  }
  return false
}

function credit(value) {
  const names=list(value)
  const primary=names.find(n=>/^(?:photographer|photo)$/i.test(n?.['@_role']))
  for(const node of primary?[primary,...names]:names) {
    const name=decode(plain(node)).replace(/<[^>]*>/g,'').replace(/[\x00-\x1f\u200b-\u200f\u202a-\u202e]/g,' ')
      .replace(/\s+/g,' ').trim()
    if(name && name.length<=160 && !/https?:\/\/|^file photo\b/i.test(name))return name
  }
}
function photo(source, article, raw, author, rights) {
  if(typeof raw!=='string' || raw.length>2048)return
  const candidate=decode(raw.trim())
  const imageURL=candidate.startsWith('//')?'https:'+candidate:candidate
  if(!allowedPublisherImage(source,imageURL))return
  if(source==='AP' && new URL(imageURL).hostname==='apnews.com' &&
      new URL(imageURL).pathname.split('/').slice(0,-1).join('/')!==new URL(article).pathname.replace(/\/$/,''))return
  const name=credit(author) || source
  return {imageURL:new URL(imageURL).href,imageSourceURL:article,imageCredit:rights?name+' · '+rights:name}
}

function attrs(tag) {
  const fields=Object.create(null)
  for(const m of tag.matchAll(/\s+([a-z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=]+))/gi)) {
    fields[m[1].toLowerCase()]=m[2]??m[3]??m[4]
  }
  return fields
}
const markup = value => value.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'')

// These publishers include a rights restriction on their article pages even
// when their RSS feed omits it. Never try a page photo as a fallback.
const textOnly = new Set(['Anime News Network','Anime Corner','AnimeTV'])

export function publisherFeedImage(item,publisher,article,channelRestricted=false) {
  const none={imageURL:null,imageCredit:null,imageSourceURL:null}
  if(textOnly.has(publisherName(publisher)) || channelRestricted || restrictedImages(item))return {...none,imageRestricted:true}
  const source=publisher.source
  if(source==='NASA')return publisher.host==='nasa.gov' && nasaPhoto(item,article) || {...none,imageRestricted:true}
  if(!origins.has(source))return none
  // Prefer a directly licensed photo. Never inherit CC0 from a feed or article.
  let first
  const groups=[item,...list(item['media:group'])]
  for(const key of ['media:content','enclosure','media:thumbnail']) {
    for(const group of groups)for(const node of list(group?.[key])) {
      // The Block uses image/* on media:content. Its exact CDN host, path,
      // file extension and received image bytes are still checked separately.
      const generic=source==='The Block' && node?.['@_type']==='image/*' && node['@_medium']==='image'
      if(!node?.['@_url'] || node['@_medium'] && node['@_medium']!=='image' ||
          node['@_type'] && !generic && !/^image\/(?:jpe?g|png|webp|avif)$/i.test(node['@_type']) ||
          tiny(node['@_width'],node['@_height']) || decoration.test(plain(node['media:title'])))continue
      const rights=license(list(node['media:license'])[0])
      const result=photo(source,article,node['@_url'],node['media:credit']??group['media:credit']??item['media:credit'],rights)
      if(result && rights)return result
      first??=result
    }
  }
  if(first)return first
  for(const field of [item.description,item['content:encoded']]) {
    const html=plain(field)
    if(!/<img\s|&lt;img\s/i.test(html))continue
    const body=markup(html.includes('<img') ? html : decode(html))
    for(const [tag] of body.matchAll(/<img\s[^>]{1,4096}>/gi)) {
      const a=attrs(tag)
      if(tiny(a.width??a.w,a.height??a.h) || decoration.test([a.alt,a.title,a.class,a.id].join(' ')) ||
          /\bhidden\b|display\s*:\s*none|aria-hidden=["']true/i.test(tag))continue
      if(!a.width && !a.w && !a.alt && !a.title && !a['data-credit'])continue
      const result=photo(source,article,a['data-src']??a.src,a['data-credit']??a['data-photographer']??item['media:credit'])
      if(result)return result
    }
  }
  return none
}

function sameStory(raw,page) {
  if(typeof raw!=='string' || !raw.trim() || raw.length>2048)return false
  const u=URL.parse(decode(raw.trim()),page)
  return !!u && u.protocol==='https:' && !u.username && !u.password && !u.port &&
    u.hostname.replace(/^www\./,'')===page.hostname.replace(/^www\./,'') &&
    u.pathname.replace(/\/$/,'')===page.pathname.replace(/\/$/,'')
}

const schemaType=(node,re)=>list(node?.['@type']).some(t=>typeof t==='string' && re.test(t.replace(/^https?:\/\/schema\.org\//,'')))
const articleType=/^(?:Article|NewsArticle|AnalysisNewsArticle|OpinionNewsArticle|ReportageNewsArticle|BlogPosting|LiveBlogPosting)$/
function schemaRights(node) {
  if(!node || typeof node!=='object')return false
  return ['license','acquireLicensePage','usageInfo','copyrightNotice','creditText','description','caption','rights'].some(key=>
    list(node[key]).some(value=>{
      const raw=typeof value==='string'?value:value?.['@id']??value?.url
      if(key==='license')return !license(raw)
      return key==='acquireLicensePage' || deniesImages(raw)
    }))
}

// Read only the primary news article's image field. Never traverse publisher
// logos, local advertisements, breadcrumbs or related-story lists.
function schemaImages(head,page) {
  const images=[]
  for(const [tag,body] of head.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)){
    if(attrs(tag.slice(0,tag.indexOf('>')+1)).type?.toLowerCase()!=='application/ld+json' || body.length>96000)continue
    let root
    try{root=JSON.parse(body)}catch{continue}
    const graph=root?.['@graph']
    const nodes=list(graph??root).filter(n=>schemaType(n,articleType))
    if(!nodes.length)continue
    // Resolve only local references explicitly named by the story's image
    // field. A publisher may also include unrelated ImageObjects in @graph.
    const byId=new Map()
    for(const image of list(graph)){
      const id=image?.['@id']
      if(!schemaType(image,/^ImageObject$/) || !sameStory(id,page))continue
      const key=URL.parse(id,page)?.hash
      if(key)byId.set(key,byId.has(key)?null:image)
    }
    for(const node of nodes){
      const canonical=[node.url,node.mainEntityOfPage].map(v=>typeof v==='string'?v:v?.['@id']??v?.url).filter(Boolean)
      if(canonical.some(link=>!sameStory(link,page)))continue
      if(!canonical.length && (node['@id'] || graph || nodes.length>1) && !sameStory(node['@id'],page))continue
      if(schemaRights(node))return null
      for(const item of list(node.image)) {
        const inline=typeof item==='string'?{url:item}:item
        if(!inline || inline['@type'] && !schemaType(inline,/^ImageObject$/))continue
        const id=typeof item==='string'?item:inline['@id']
        const ref=byId.size && sameStory(id,page)?byId.get(URL.parse(id,page)?.hash):undefined
        if(ref===null || schemaRights(inline) || schemaRights(ref))return null
        const data=ref??inline
        if(tiny(data.width,data.height) || decoration.test([data.caption,data.name].join(' ')))continue
        const author=data.creditText??data.creator?.name??data.author?.name
        for(const url of [data.contentUrl,data.url,data.thumbnailUrl]){
          if(typeof url==='string' && images.length<12)images.push({url,author,rights:license(data.license)})
        }
      }
    }
  }
  return images
}

export function publisherPageImages(html,publisher,article) {
  const source=publisherName(publisher)
  const link=typeof article==='string'?article:article?.url
  const page=URL.parse(link)
  if(!origins.has(source) || !page || page.protocol!=='https:' || page.username || page.password || page.port ||
      article?.imageRestricted || publisher?.imageRestricted)return []
  const issuer=issuerHosts.get(source)
  if(issuer ? ![issuer,'www.'+issuer].includes(page.hostname) :
      !sources.some(s=>s.source===source && (page.hostname===s.host || page.hostname.endsWith('.'+s.host))))return []
  const raw=String(html).slice(0,192000).split(/<\/head>|<body\b/i,1)[0]
    .replace(/<!--[\s\S]*?(?:-->|$)|<(style|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,'')
  const head=raw.replace(/<script\b[^>]*>[\s\S]*?(?:<\/script\s*>|$)/gi,'')
  if(deniesImages(head))return []
  const schema=schemaImages(raw,page)
  if(!schema)return []
  const links=[]
  for(const [tag] of head.matchAll(/<link\s[^>]{1,4096}>/gi)) {
    const {rel,href}=attrs(tag)
    const tokens=rel?.toLowerCase().split(/\s+/)
    if(tokens?.includes('license') && !license(href))return []
    if(tokens?.includes('canonical') && !sameStory(href,page))return []
    if(tokens?.includes('image_src'))links.push({url:href})
  }
  const props=Object.create(null),og=[],twitter=[],inline=[]
  for(const [tag] of head.matchAll(/<meta\s[^>]{1,4096}>/gi)) {
    const a=attrs(tag)
    const name=(a.property??a.name??a.itemprop??'').toLowerCase()
    const value=a.content
    if(!name || !value)continue
    if(deniesImages(value) || name==='license' && !license(value))return []
    if(name==='og:url' && !sameStory(value,page))return []
    if(name==='og:image:secure_url')og.unshift({url:value})
    else if(name==='og:image'||name==='og:image:url')og.push({url:value})
    else if(name==='twitter:image'||name==='twitter:image:src')twitter.push({url:value})
    else if(name==='image'&&a.itemprop)inline.push({url:value})
    props[name]??=value
  }
  // A blocked or decorative OG image must not be reintroduced through
  // another tag, e.g. a Twitter tag that repeats the same logo.
  for(const kind of ['og','twitter']){
    if(tiny(props[kind+':image:width'],props[kind+':image:height']) || decoration.test(props[kind+':image:alt']))return []
  }
  const photos=new Map()
  const metaCredit=props['og:image:credit']??props['image:credit']??props['photo:credit']
  for(const {url,author,rights} of [...og,...twitter,...schema,...inline,...links]){
    if(photos.size>=6 && !author && !rights)continue
    const info=photo(source,link,url,author??metaCredit,rights)
    if(!info)continue
    const previous=photos.get(info.imageURL)
    if(previous ? previous.imageCredit===source : photos.size<6)photos.set(info.imageURL,info)
  }
  return [...photos.values()]
}

export function publisherPageImage(html,publisher,article) {
  return publisherPageImages(html,publisher,article)[0]??null
}
