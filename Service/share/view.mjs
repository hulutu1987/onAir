import {topicSlugs} from '../topics.mjs'
import {css,behavior} from './design.mjs'

export const html=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const link=raw=>{
  if(typeof raw!=='string'||!/^https:\/\//i.test(raw))return null
  const u=URL.parse(raw)
  return u?.protocol==='https:'&&!u.username&&!u.password&&!u.port?u:null
}
const arrow='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19 19 5M6 5h13v13"/></svg>'
export const pageHeaders=(nonce,{document=false,form=false}={})=>({
  'X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow',
  'Content-Type':'text/html; charset=utf-8',
  'Content-Security-Policy':`default-src 'none'; img-src 'self'; style-src 'nonce-${nonce}'; script-src '${document?'none':'nonce-'+nonce}'; base-uri 'none'; form-action '${form?'self':'none'}'; frame-ancestors 'none'`,
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()'
})
export function install(ctx){
  const {env,zh}=ctx,ios=link(env.IOS_DOWNLOAD),android=link(env.ANDROID_DOWNLOAD)
  const stores=[]
  if(ios&&((ios.hostname==='apps.apple.com'&&/^\/(?:[a-z]{2}\/)?app\/(?:[^/]+\/)?id\d+\/?$/i.test(ios.pathname))||
    (env.STORE!=='1'&&ios.hostname==='testflight.apple.com'&&/^\/join\/\w+/.test(ios.pathname)))){
    if(env.STORE==='1'){ios.search='';ios.hash=''}
    stores.push(`<a class="button" href="${html(ios.href)}">${ios.hostname==='apps.apple.com'?'App Store':'TestFlight'}${arrow}</a>`)
  }
  if(android?.hostname==='play.google.com'&&android.pathname==='/store/apps/details'&&android.searchParams.get('id')===ctx.packageID){
    if(env.STORE==='1'){android.search='?id='+ctx.packageID;android.hash=''}
    stores.push(`<a class="button" href="${html(android.href)}">Google Play${arrow}</a>`)
  }
  const note=stores.length?'':env.STORE==='1'?
    (zh?'目前没有可用的商店下载链接。':'No public store links are available yet.'):
    (zh?'onAir 正在内测，暂未开放公开下载。':'onAir is in private testing. Public downloads are coming later.')
  return {links:`<div class="links">${stores.join('')}</div>`,note}
}
export function shell(ctx,{title,description,path,meta='',action='',content,document=false}){
  const {zh,origin,nonce}=ctx
  return `<!doctype html>
<html lang="${zh?'zh-Hans':'en'}" prefix="og: https://ogp.me/ns#">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${html(title)} · onAir</title>
<meta name="description" content="${html(description)}">
<link rel="icon" href="/eagle.jpg" type="image/jpeg"><link rel="apple-touch-icon" href="/eagle.jpg">
<link rel="canonical" href="${origin}${path}">
<meta property="og:site_name" content="onAir">
<meta property="og:url" content="${origin}${path}">
<meta property="og:title" content="${html(title)}">
<meta property="og:description" content="${html(description)}">
<meta name="twitter:title" content="${html(title)}">
<meta name="twitter:description" content="${html(description)}">
${meta}
<style nonce="${nonce}">${css}</style></head>
<body><header><nav class="wrap"><a class="brand" href="/"><img src="/eagle.jpg" alt="" width="41" height="41">onAir</a>${action}</nav></header>
<main class="wrap">${content}</main>
<footer class="wrap">${ctx.env.STORE==='1'?`<nav class="footlinks" lang="en" aria-label="About onAir">
<a href="/download">Get onAir</a><a href="/support">Support</a><a href="/privacy">Privacy policy</a>
<a href="/terms">Community rules</a><a href="/copyright">Copyright</a><a href="/delete-account">Delete account</a></nav>`:''}
onAir &nbsp; · &nbsp; ${zh?'全球新闻与即时快讯':'Global news &amp; live updates'}</footer>
${document?'':`<script nonce="${nonce}">${behavior}</script>`}</body></html>`
}
export function info(ctx,status){
  const {zh,origin}=ctx
  const {links,note}=install(ctx)
  const [title,description]=status===404?
    (zh?['报道无法查看','分享链接可能已过期，或报道已撤回。']:['Story unavailable','This link may have expired or the story may have been withdrawn.']):
    status===503?(zh?['暂时无法连接','请稍后刷新页面重试。']:['Connection interrupted','Refresh the page in a moment to try again.']):
    (zh?['下载 onAir','阅读全球十大热点，跟进 24 小时快讯，分享身边的新闻。']:['Get onAir','Read the global top ten, follow the live wire and report on your world.'])
  return shell(ctx,{title,description,path:'/download',meta:`<meta property="og:type" content="website"><meta property="og:image" content="${origin}/eagle.jpg">`,
    content:`<div class="landing"><img class="large" src="/eagle.jpg" width="91" height="91" alt="onAir">
    <h1>${title}</h1><p>${description}</p>${status===200?links+(note?`<div class="details">${note}</div>`:''):`<a class="button" href="/download">${zh?'了解 onAir':'About onAir'}</a>`}</div>`})
}
export function render(ctx,story){
  const {origin,packageID,zh}=ctx
  // Both editions consume only the anonymous PublicStory projection.
  const {title,summary,source,id,author,submittedBy,forwardedBy,correction,imageCredit}=story
  const {links,note}=install(ctx)
  const lang=['en','zh','pt'].includes(story.language)?story.language:/\p{Script=Han}/u.test(title)?'zh':'en'
  const path='/s/'+id, web=origin+'/read/'+id+'?install=1'
  const custom='onair://story/'+id
  const intent=`intent://story/${id}#Intent;scheme=onair;package=${packageID};S.browser_fallback_url=${encodeURIComponent(web)};end`
  const photo=imageCredit?'/cover/'+id+'.jpg':'/eagle.jpg'
  const alt=imageCredit?title:'onAir'
  const publication=new Date(story.publishedAt)
  const published=publication.toLocaleString(zh?'zh-CN':'en-GB',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'UTC'})+' UTC'
  const attribution=author||source
  const description=Array.from(attribution+' · '+(correction?.note||summary||title)).slice(0,230).join('')
  const category=story.kind==='wire'?(zh?'24 小时快讯':'24h Live'):(zh?story.topic:topicSlugs[story.topic])||'onAir'
  const open=zh?'在 onAir 中打开':'Open in onAir'
  const download=zh?'下载 onAir':'Get onAir'
  const metadata=`<meta property="og:type" content="article">
<meta property="article:published_time" content="${publication.toISOString()}">
<meta property="og:image" content="${origin}${photo}">
<meta property="og:image:secure_url" content="${origin}${photo}">
<meta property="og:image:type" content="image/jpeg">
<meta property="og:image:alt" content="${html(alt)}">
<meta name="twitter:card" content="${imageCredit?'summary_large_image':'summary'}">
<meta name="twitter:image" content="${origin}${photo}">
<meta name="twitter:image:alt" content="${html(alt)}">
<meta property="al:ios:url" content="${custom}">
<meta property="al:ios:app_name" content="onAir">
<meta property="al:android:url" content="${custom}">
<meta property="al:android:package" content="${packageID}">
<meta property="al:android:app_name" content="onAir">
<meta property="al:web:url" content="${origin}/read/${id}">
<meta property="al:web:should_fallback" content="true">`
  const opener=`<a class="button" id="launch" href="${custom}" data-intent="${html(intent)}" data-desktop="${download}">${open}${arrow}</a>`
  const url=link(story.url)
  const evidence=link(correction?.sourceURL)
  const license=imageCredit?`<figure><img src="${photo}" alt="${html(title)}"><figcaption>${html(imageCredit)}</figcaption></figure>`:''
  const copy=author&&story.paragraphs?.length?story.paragraphs:[summary]
  const body=copy.filter(t=>t&&t.trim()!==title.trim()).map(t=>`<p>${html(t)}</p>`).join('')
  const credit=[submittedBy&&(zh?'投稿人 ':'Submitted by ')+submittedBy,forwardedBy&&(zh?'转发人 ':'Shared by ')+forwardedBy].filter(Boolean)
  return shell(ctx,{title,description,path,meta:metadata,action:opener,
    content:`<section id="help" class="help" ${ctx.showInstall?'':'hidden'}><p>${zh?'如果未能打开，请用系统浏览器重试。也可以继续阅读网页，或':'If the app didn’t open, try your phone’s browser. You can also keep reading here or '}<a href="#get"><u>${zh?'查看下载方式':'check download options'}</u></a>${zh?'。':'.'}</p>
<button id="copy" data-done="${zh?'链接已复制':'Link copied'}">${zh?'复制链接':'Copy link'}</button><input hidden readonly id="address" aria-label="URL"></section>
<article><div class="kicker">${html(category)}</div>
<h1 lang="${lang}" dir="auto">${html(title)}</h1>
<div class="meta"><b dir="auto">${html(attribution)}</b><time datetime="${publication.toISOString()}">${html(published)}</time></div>
${credit.length?`<div class="byline">${html(credit.join(' · '))}</div>`:''}
${correction?`<aside>${html(correction.note)} ${evidence?`<a href="${html(evidence.href)}" rel="noopener noreferrer">${zh?'查看依据':'View source'}</a>`:''}</aside>`:''}
${license}
${body?`<div class="copy" lang="${lang}" dir="auto">${body}</div>`:''}
${url?`<a class="original" rel="noopener noreferrer" href="${html(url.href)}">${zh?'阅读原文':'Read the original'}${arrow}</a>`:''}
</article>
<section class="brand-panel" id="get">
<div class="row"><img width="54" height="54" src="/eagle.jpg" alt="">
<div class="intro"><strong class="brand">${download}</strong><p>${zh?'全球十大热点和 24 小时快讯':'The global top ten and the 24-hour wire.'}</p></div></div>
${links}${note?`<p class="details">${note}</p>`:''}
</section>`})
}
