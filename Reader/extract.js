(function () {
  'use strict'
  /* onAir review */
  // No network, cookies, storage, HTML output or app bridge. Only the article
  // the reader opened can be read here. Never use metadata as a hidden body.
  const empty=status=>JSON.stringify({status,paragraphs:[],byline:''})
  const denied=()=>empty('restricted')
  const fail=()=>empty('unavailable')
  try {
    const one=s=>document.querySelector(s)
    const clean=s=>String(s||'').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b\u202a-\u202e\u2066-\u2069\ufeff]/g,'').replace(/\s+/g,' ').trim()
    const text=e=>clean(e&&e.textContent)
    const controls='[hidden],[inert],[aria-hidden="true"],[data-nosnippet],template,noscript,script,style,svg,iframe,video,audio,canvas,dialog,form,button,select,input,nav,footer,aside,header,figure,figcaption,[role="navigation"],[role="complementary"],[role="banner"],[role="dialog"],[role="alert"],[role="menu"]'
    const wall=/(?:sign in|subscribe|log in|register|unlock)(?:.{0,25})(?:to (?:continue|keep|finish) (?:reading|this)|to read (?:the |this )?(?:full |rest of )?(?:article|story|report)|the rest of this article)|this (?:article|story) is (?:exclusively )?(?:for|available (?:only )?to) (?:our )?(?:premium |paid )?(?:subscribers|members)|(?:付费|订阅|登录|登入|会员)(?:后|即可|解锁|以|可)?(?:继续阅读|查看全文|阅读全文|阅读更多)|剩余内容需|本文为付费|禁止(?:转[载載]|复制|摘编)|不得(?:转[载載]|复制|摘编)|no (?:republication|reproduction) (?:of|without)/i
    if(!document.body||document.getElementsByTagName('*').length>45000)return fail()
    if(one('meta[property="article:content_tier" i][content="locked" i],[itemprop="isAccessibleForFree"][content="false" i],meta[name="article:access"][content="premium" i]'))return denied()
    for(const meta of document.querySelectorAll('meta[name="robots" i],meta[name="onair" i]')){
      if(/\b(?:nosnippet|noindex|noarchive|noai|notranslate|none|max-snippet\s*:\s*0)\b/i.test(meta.content))return denied()
    }
    for(const e of document.querySelectorAll('script[type="application/ld+json" i]')){
      if(/"isAccessibleForFree"\s*:\s*"?false\b/i.test(e.textContent))return denied()
    }
    const visible=e=>{
      if(!e||e.matches(controls))return false
      const style=getComputedStyle(e)
      return !(style.display==='none'||style.visibility==='hidden'||style.opacity==='0'||style.contentVisibility==='hidden'||style.filter.includes('blur('))
    }
    for(const element of document.querySelectorAll('[id*="paywall" i],[class*="paywall" i],[data-testid*="paywall" i],[class*="subscription-wall" i],#gateway-content,.subscriber-only,.premium-content')){
      if(visible(element)&&(text(element).length||element.children.length))return denied()
    }
    if(wall.test(text(one('footer')))||wall.test(text(one('[role="dialog"]'))))return denied()
    const avoid=/(?:^|[^a-z])(?:ad|ads|adv|advert|advertising|adverts?|advertisement|adslot|adserver|adunit|share|sharing|related|recommended|recommendation|recirc|newsletter|sign[-_]?up|breadcrumb|byline|author|disclaimer|comments?|reaction|caption|credit|sponsor|sponsored|social|promo|copyright|teaser|toolbar|outbrain|widget|sidebar|subscribe|taboola|pagination|more[-_]stories|story[-_]meta|tags|footer|read[-_]more)(?![a-z])/i
    const containers=[
      '#article.article,.left_zw,#paragraph.post_content,#storytext,.article-body-commercial-selector,.c-article-content,.conteudo-noticia,.storyline-wrapper,.tdb_single_content .tdb-block-inner,.wysiwyg--all-content,#cmsMainContent > .text,.t-content__article-wrapper .t-content__body',
      '[itemprop="articleBody"],[data-testid="article-body"],[data-component="article-body"],[data-article-body]',
      '#articleBody,#article-body,.p_mainnew,.artText,.Normal,.article-body-commercial-selector,.storyline-wrapper,.wysiwyg-content,.c-article-content,.conteudo-noticia,.tdb_single_content,.entry-content,.article__content,.article__body,.story__body,.story-body,.article-body,.article-content,.article-body__content,.story-body__inner,.articleBody,[class*="ArticleRender_article__"],.ArticleBody-articleBody,.caas-body,.field--name-body,.post-content,.article-text,.article-page__content,.m-article-body,.article-body-text,.article_body,.m-detail-body,.article-content-container,#article-content,.content-item-body,[data-article-content]',
      'article,[role="article"]','main,[role="main"],#main-content'
    ]
    // Prefer a marked body. For unmarked templates require a unique article
    // root, so home pages, side rails and lists cannot become a single story.
    let root
    for(const group of containers) {
      const candidates=Array.from(document.querySelectorAll(group)).filter(e=>!e.closest(controls)&&visible(e)&&text(e).length>=70)
      const outer=candidates.filter(e=>!candidates.some(other=>other!==e&&other.contains(e)))
      if(outer.length===1){root=outer[0];break}
      if(outer.length>1)return fail()
    }
    if(!root)return fail()
    if(!root.closest('article,[role="article"]')&&root.querySelectorAll('article').length>1)return fail()
    if(root.matches('main,[role="main"],#main-content')&&!root.querySelector('h1'))return fail()
    for(let e=root;e&&e!==document.body;e=e.parentElement)if(!visible(e))return fail()
    const article=root.closest('article,[role="article"]')||root
    if(wall.test(text(article))||root.querySelector('[data-nosnippet]'))return denied()
    // An apparent ending on page 1 is still incomplete. Do not follow an
    // arbitrary URL supplied by a page or try to expand gated fragments.
    if(one('head link[rel~="next" i],head link[rel~="prev" i],.article-pagination a,.article-pager a,[data-article-pagination]')||
       article.querySelector('a[rel~="next" i],a[rel~="prev" i],.pagination a,.page-numbers,.slideshowPackage'))return fail()
    const more=/^(?:continue (?:reading|to (?:the )?next page)|(?:read|show|view) (?:the )?(?:full (?:article|story|report)|rest(?: of (?:this |the )?(?:article|story))?)|next page|page \d+ *(?:of|\/) *\d+|下(?:一)?[页頁]|继续阅读|继续看|展开全文|查看全文|阅读全文|显示全部|繼續閱讀|展開全文|閱讀全文|leia (?:a )?(?:matéria|notícia) completa)[\s\p{P}\p{S}]*$/iu
    for(const link of article.querySelectorAll('a,button,[role="button"],.read-more,.continue-reading')){
      const label=text(link)||clean(link.getAttribute('aria-label'))
      if(more.test(label)||more.test(clean(link.getAttribute('aria-label')))||
        (link.matches('button,[role="button"],.read-more')&&/^(?:read|show) more\b/i.test(label)))return fail()
    }
    const heading=text(one('h1'))
    const credit=s=>s.length<=140&&!/https?:|@|[<>]/i.test(s)?s:''
    const meta=one('meta[name="author" i],meta[property="article:author" i]')
    const authors='[itemprop="author"] [itemprop="name"],a[rel~="author"],[data-testid="byline-name"],.byline__name,.byline-name,.author-name,.tdb-author-name,article [class*="-TextContributorName"],.byline-content .contributors-list a,.m-from-author__name,.author-details .author-link'
    let byline=credit(clean(meta&&meta.content))
    for(const author of document.querySelectorAll(authors)){
      if(byline)break
      if(!author.closest('aside,nav,footer,[hidden],[aria-hidden="true"]')&&visible(author))byline=credit(text(author))
    }
    const paragraphs=[]
    const skip=/^(?:advertisement|advertising|sponsored content|recommended stories|related (?:articles|stories)|read (?:more|also)|also read|see also|click (?:here|to)|sign up (?:here|for|to)|subscribe (?:now|to)|follow us|more on this story|reporting by|all rights reserved|责任编辑|本文来源|新闻线索|相关阅读|相关推荐|延伸阅读|更多报道|点击进入|点击查看|广告声明|版权声明|分享至|【编辑[：:]|©)/i
    const boundary='p,h2,h3,h4,div,ul,ol,li,blockquote,section,table,tr,td,th,dl,dt,dd,pre,br,address'
    let partial='',n=0,anchors=0,last=''
    const split=()=>{
      const s=clean(partial)
      partial=''
      const linkOnly=anchors>=s.length*.85
      anchors=0
      if(s)last=s
      if(s.length<2||s===heading||s===byline||skip.test(s)||s===paragraphs.at(-1)||linkOnly)return
      if(/^(?:https?:\/\/\S+|[\p{N}\p{P}\p{S}\s]+)$/u.test(s))return
      paragraphs.push(s)
    }
    const simple=root.matches('main,[role="main"],#main-content,article,[role="article"]')
    function visit(e,inside,depth){
      if(++n>15000||depth>75)throw Error()
      if(e.nodeType===3){if(inside)partial+=e.nodeValue;return}
      if(e.nodeType!==1||e.matches(controls+',h1')||!visible(e))return
      const ident=[e.id,e.className,e.getAttribute('data-component'),e.getAttribute('data-testid')].join(' ')
      if(e.matches('.pictext,.adEditor,.noticias-relacionadas,.post-content-w-full,.advertisement,.photocaption,.artificial-insert,.img_descr,.related-news,.article-footer,.article-end,.img_wrapper,.article-caption,.image-caption,.tag-list,.person-wrapper,.more-on,[class*="-MetadataStripContainer"],[class*="-StyledTagContainer"]')||avoid.test(ident)||e!==root&&e.matches('article,[role="article"]'))return
      const block=e.matches(boundary)
      if(block)split()
      const prose=inside||e.matches('p,h2,h3,h4,blockquote,li,td,th,dd')
      const start=partial.length
      for(let c=e.firstChild;c;c=c.nextSibling)visit(c,prose,depth+1)
      if(e.localName==='a')anchors+=Math.max(0,partial.length-start)
      if(block)split()
    }
    visit(root,!simple,0)
    split()
    const combined=paragraphs.join('\n')
    if(!paragraphs.length||paragraphs.length>360||combined.length>90000||
       paragraphs.some(p=>p.length>8192)||combined.includes('\ufffd'))return fail()
    const tail=paragraphs.at(-1)
    if(!byline&&root.matches('.storyline-wrapper'))byline=tail.match(/[.!?]\s+(REUTERS|AFP|AP|BLOOMBERG)$/)?.[1]||''
    // Some English anime reports include a short katakana title in brackets.
    // Retain it for display. Keep the language filter on substantial passages.
    const words=combined+' '+byline
    const names=words.match(/[\u30a0-\u30ff]/g)||[]
    const checked=names.length<=12&&names.length*100<words.length?
      words.replace(/[\u30a0-\u30ff]/g,' '):words
    if(unsafeText(words)||portableRisk([checked]))return denied()
    const cjk=(combined.match(/[\u3400-\u9fff]/g)||[]).length>=20
    const cut=/(?:…|\.{3}|\[(?:…|\.{3}|more)\]|read more|continue reading|继续阅读|展开全文|阅读全文|未完待续|未完待續)[\s”"'’»）)\]。.!?！：:]*$/i
    const complete=s=>/[。.!?！？]\s?[”"'’»）)\]]*(?:\s+(?:REUTERS|AFP|AP|BLOOMBERG|新华社)|\s*[(（]完[)）])?$/.test(s)&&!cut.test(s.slice(-100))
    const signed=tail.length<100&&/\b(?:guardian|contributed to this report|correspondent|reporter)\b/i.test(tail)&&complete(paragraphs.at(-2)||'')
    if(cut.test(last.slice(-100))||more.test(last)||cut.test(tail.slice(-100))||(!complete(tail)&&!signed))return fail()
    // Ignore headings, duplicate leads and short navigation labels when
    // measuring prose. Solidot intentionally publishes long single blocks.
    const prose=new Set(paragraphs.filter(s=>s.length>=(cjk?22:45)&&complete(s)))
    const single=root.matches('.p_mainnew')&&cjk&&paragraphs.length===1&&tail.length>=240&&
      new Set(tail.split(/[。！？]/).filter(s=>s.length>=12)).size>=4
    if(!single&&(prose.size<2||[...prose].join('').length<(cjk?100:200)))return fail()
    return JSON.stringify({status:'ok',paragraphs,byline})
  }catch{return fail()}
})()
