// The headless collector has no Apple language, Vision or OCR models.
// Its only inputs are the allowlisted publisher feeds. It cannot review UGC.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import { sources, readingArticle } from '../feeds/sources.mjs'
import { detectPlatform, publisherLink } from '../feeds/social.mjs'

const young=/\b(?:child(?:ren)?|underage|juveniles?|kids?|school\w*|infants?|toddlers?|bab(?:y|ies)|minors?|girls?|boys?|teens?|youngsters?|teenagers?|students?|youths?|newborns?|pupils?|kindergarten|criancas?|meninos?|meninas?|adolescentes?|menores?|bebes?|estudantes?|escola\w*|infantil)\b|\b(?:[0-9]|1[0-7])\s*(?:(?:years?|yrs?)\s*old|y\s*o|anos)\b|(?<!\d)(?:\d|1[0-7])(?:歲|岁)|儿童|兒童|幼儿|幼兒|未成年|婴儿|嬰兒|孩子|宝宝|寶寶|小孩|小朋友|女童|男童|幼童|学童|學童|少年|学生|學生|女孩|男孩|校园|校園|中小学|中小學|幼稚園|幼稚园|孩童|娃娃/
const harm=/\b(?:violen\w*|abus\w*|attack\w*|beat\w*|harm\w*|hit\w*|fight\w*|kill\w*|tortur\w*|assault\w*|murder\w*|bull(?:y|ie)\w*|rap(?:e|ing)\w*|shot\w*|shoot\w*|stab\w*|punch\w*|slap\w*|exploit\w*|molest\w*|dead|died|deaths?|fatal\w*|injur\w*|wound\w*|struck|strangled|gun\w*|bomb\w*|blast\w*|abduct\w*|kidnap\w*|traffic(?:king|ked)|hostages?|massacre\w*|battered|maul\w*|agred\w*|agress\w*|mort[ao]s?|morre\w*|assassin\w*|ferid\w*|estupro\w*|sequestr\w*|atac\w*|espanc\w*|tiros?|balead\w*)\b|伤害|傷害|袭击|襲擊|攻击|攻擊|受伤|受傷|死亡|身亡|死伤|死傷|丧生|喪生|遇害|枪击|槍擊|遇袭|遇襲|爆炸|轰炸|轟炸|虐待|暴力|杀害|殺害|殴打|毆打|霸凌|欺凌|性侵|体罚|體罰|拐卖|拐賣|绑架|綁架|人质|人質|捅伤|捅傷|强暴|強暴|凶杀|兇殺|家暴/
const graphic=/\b(?:porn\w*|nud(?:e|es|ity|ez)|sex(?:ual\w*|o)?|obscen\w*|eroti\w*|graphic (?:image\w*|scene\w*|content|video\w*)|gore|decapitat\w*|mutilat\w*|brutal footage|terrorist (?:recruitment|propaganda)|terror recruitment|propaganda terrorista|imagens? (?:fortes?|chocantes?)|sangrent\w*|decapit\w*|estupro\w*)\b|淫乱|淫亂|成人視頻|成人影片|成人视频|裸露|裸身|露骨|强暴|強暴|迷奸|诱奸|誘姦|性侵|性虐|性骚扰|性騷擾|猥亵|猥褻|恐怖袭击宣传|恐怖襲擊宣傳|招募恐怖|宣传恐怖|宣傳恐怖|暴力画面|暴力畫面|血肉模糊|惨烈画面|慘烈畫面/

// Cross-field matching also covers title/body and bilingual combinations.
export function portableRisk(fields) {
  const text=fields.join(' ').normalize('NFKD').toLowerCase().replace(/[\p{M}\p{Cf}]/gu,'')
  if(/[\p{L}--[\p{Script=Latin}\p{Script=Han}]]/v.test(text)) return true
  const words=text.replace(/[\s\p{P}\p{S}]+/gu,' ')
  const compact=words.replaceAll(' ','')
  return graphic.test(words) || graphic.test(compact) ||
    ((young.test(words) || young.test(compact)) && (harm.test(words) || harm.test(compact)))
}

export function validApproval(photo) {
  return typeof photo?.imageSourceURL==='string' &&
    /^https:\/\/commons\.wikimedia\.org\/wiki\/File%3A[^/?#\s]{1,512}$/.test(photo.imageSourceURL) &&
    /^File photo · [^\r\n]{1,160} · [^\r\n]{1,160} \/ Commons · (CC0|Public domain)$/.test(photo.imageCredit) &&
    /^safe-[a-f0-9]{64}$/.test(photo.id)
}

// Only the operator-provisioned manifest is trusted. No image from a feed,
// including an arbitrary safe- key or a newly changed thumbnail, is fetched.
export function loadApprovals(directory) {
  try {
    return approvedPhotos(JSON.parse(readFileSync(join(directory,'approved.json'),'utf8')))
  } catch { return approvedPhotos(null) }
}

// The hosted collector receives the same trusted manifest without filesystem access.
export function approvedPhotos(data) {
  const bySource=new Map()
  const ids=new Set()
  if(data?.version===1 && Array.isArray(data.photos) && data.photos.length<=100 &&
      data.photos.every(photo=>photo && validApproval(photo))) {
    for(const photo of data.photos) {
      bySource.set(photo.imageSourceURL,photo)
      ids.add(photo.id)
    }
  }
  return {
    has:id=>ids.has(id),
    find(item) {
      const approved=bySource.get(item.imageSourceURL)
      if(!approved || item.imageCredit!==approved.imageCredit) return null
      if(item.imageURL==='/media/'+approved.id) return approved.id
      const url=URL.parse(item.imageURL)
      if(!url || url.protocol!=='https:' || url.username || url.password || url.port ||
          !['thumb.wikimedia.org','upload.wikimedia.org'].includes(url.hostname) ||
          !url.pathname.startsWith('/wikipedia/commons/')) return null
      return approved.id
    }
  }
}

// Shared by the Apple and hosted collectors, with the same publisher and language allowlists.
const chinese=/(?:儿童|兒童|小孩|幼儿|幼兒|未成年|婴儿|嬰兒|孩子|学童|學童|少年|学生|學生|女孩|男孩|女童|男童|幼童|小朋友|宝宝|寶寶|校园|校園|孩童|娃娃)/
const chineseHarm=/(?:暴力|虐待|伤害|傷害|打死|殴打|毆打|打伤|打傷|霸凌|欺凌|虐杀|虐殺|强奸|強姦|性侵|谋杀|謀殺|杀害|殺害|残害|殘害|施暴|被打|挨打|虐童|打骂|打罵|攻击|攻擊|体罚|體罰|打架|互殴|互毆|鞭打|拳打|脚踢|腳踢)/
const children=/\b(?:child(?:ren)?|underage|juveniles?|kids?|school(?:children|girls?|boys?)|infants?|toddlers?|bab(?:y|ies)|minors?|girls?|boys?|teens?|youngsters?|teenagers?|students?)\b/i
const violence=/\b(?:violen(?:t|ce)|abus(?:e[ds]?|ing|ive)|attack(?:ing|s|ed)?|beat(?:ing|en|s)?|hitt?ing|hit|harm(?:ed|ing|s)?|fight(?:ing|s)?|kill(?:ing|ed|s)?|tortur(?:e|ed|ing)|assault(?:ed|s|ing)?|murder(?:ed|s|ing)?|bull(?:y|ied|ying)|rap(?:e|ing|ed)|shot|shoot(?:s|ing)?|stab(?:s|bed|bing)?|punch(?:ed|es|ing)?|slap(?:ped|ping)?|exploit(?:ation|ed|ing)?|molest(?:ed|ing|ation)?)\b/i
const explicit=/色情|情色|淫秽|淫穢|裸照|裸图|裸圖|成人视频|成人影片|成人視頻|性行为|性行為|性交|裸体|裸體|黄片|黃片|约炮|約炮|招嫖|强奸|強姦|虐童|儿童暴力|兒童暴力|恐怖照片|恐怖画面|恐怖畫面|血腥|斩首|斬首|肢解|断肢|斷肢|血淋淋|恐怖组织宣传|恐怖組織宣傳|暴恐|招募恐怖分子|恐怖分子招募|恐怖视频|恐怖圖片|恐怖图片/
const adult=/\b(?:porn(?:ography|ographic|hub)?|hentai|nsfw|xxx|nudes?|nudity|erotica|erotic|obscene|sexual(?:ly)? explicit|explicit (?:sex|content)|adult (?:videos?|films?|content|photos?)|sex (?:videos?|clips?|tape|acts?|photos?|scenes?)|gore|gory|dismember(?:ment|ed|ing)|behead(?:ing|ed)|graphic (?:violence|injuries|photos?|imagery|footage)|horror (?:images?|photos?|videos?)|gruesome (?:images?|photos?|footage)|terror(?:ist|ism) (?:photos?|images?|videos?|recruitment|propaganda))\b/i
export function unsafeText(raw) {
  const text=String(raw).normalize('NFKC').replace(/[\p{Cf}\p{Mn}]/gu,'').toLowerCase()
  const flat=text.replace(/[\s\p{P}\p{S}_]+/gu,'')
  const words=text.replace(/[\p{P}\p{S}_]+/gu,' ')
  if(explicit.test(flat)||adult.test(words)||/\bp\s*o\s*r\s*n\b/.test(words)||/(?:pornograph|childabuse|childviolence|childporn|gorevideo|sexvideo|terroristpropaganda)/.test(flat)) return true
  if(chinese.test(flat)&&chineseHarm.test(flat)) return true
  return children.test(words)&&violence.test(words)
}
const publicAccounts={ 'reuters.com':'Reuters','apnews.com':'AP','theguardian.com':'The Guardian' }
export function sourceOf(entry) {
  const url=URL.parse(entry.url)
  if(!url || url.protocol!=='https:' || url.username || url.password || url.port) return 'unverified'
  if(entry.original===true && !entry.platform) {
    const host=url.hostname.replace(/^www\./,'')
    return publicAccounts[host]===entry.source && publisherLink(host,entry.url)===entry.url?'matched':'unverified'
  }
  if(entry.platform && entry.platform!=='Sina') {
    if(detectPlatform(entry.url)!==entry.platform) return 'unverified'
    const handle=entry.handle?.replace(/^@/,'').toLowerCase()
    if(entry.platform==='Bluesky' && Object.hasOwn(publicAccounts,handle) && publicAccounts[handle]===entry.source &&
        url.pathname.split('/')[2]===handle) return 'matched'
    return 'unverified'
  }
  return sources.some(p=>p.source===entry.source && (p.platform??null)===(entry.platform??null) &&
      (p.scope==='reading' ? readingArticle(p.source,entry.url) :
        url.hostname===p.host || url.hostname.endsWith('.'+p.host))) ? 'matched' : 'unverified'
}
function passages(text) {
  // Overlap adjacent windows so a boundary cannot hide a phrase.
  const output=[]
  const chars=Array.from(text)
  for(let i=0;i<chars.length;i+=124) {
    output.push(chars.slice(i,i+160).join(''))
    if(i+160>=chars.length) break
  }
  return output
}
export function sample(item, publisherOnly=false) {
  const fields=[item.title,item.summary,item.body,item.handle,item.source,item.imageCredit,
    ...(item.images??[]).map(x=>x.caption),...(item.related??[]).flatMap(x=>[x.title,x.source])].filter(Boolean)
  if(!fields.length || fields.join('').length>18000 || fields.some(x=>typeof x!=='string'||unsafeText(x)) ||
      unsafeText(fields.join(' '))) return null
  if(publisherOnly && portableRisk(fields)) return null
  const evidence=(item.related??[]).filter(x=>x.source!==item.source && sourceOf(x)==='matched').map(x=>x.title)
  const [title,...rest]=passages(fields[0])
  return {title,passages:rest.concat(fields.slice(1).flatMap(passages)),evidence}
}

export function screenPublisherText(items) {
  const selected=[]
  for(const item of items) {
    if(item.kind || item.author || item.forwardedBy || item.submittedBy || item.linkShared ||
        item.images || item.originalID || !item.title || sourceOf(item)!=='matched' ||
        item.ranking?.language && !['en','zh','pt'].includes(item.ranking.language) ||
        (item.related??[]).some(ref=>!ref.title || sourceOf(ref)!=='matched')) continue
    if(sample(item,true)) selected.push(item)
  }
  return selected.map(item=>({...item,review:{
    status:'uncertain', sourceStatus:'matched', safety:'passed', reviewedAt:new Date().toISOString(),
    compared:0, aligned:0,
    reason:'The source matches our publisher list. Automated text filters ran without AI fact-checking. The facts remain unverified.'
  }}))
}

export function orderScreened(output) {
  // A withheld item can let an otherwise fresher reserve move into the ten.
  const front=output.slice(0,10).sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt))
  for (let index=0;index<front.length;index++) {
    output[index]=front[index]
  }
  for(const [i,item] of output.entries()) if(Number.isFinite(item.score)) item.score=output.length-i
  return output
}
