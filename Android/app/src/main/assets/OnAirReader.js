(function () {
  'use strict'
  const young=/\b(?:child(?:ren)?|underage|juveniles?|kids?|school\w*|infants?|toddlers?|bab(?:y|ies)|minors?|girls?|boys?|teens?|youngsters?|teenagers?|students?|youths?|newborns?|pupils?|kindergarten|criancas?|meninos?|meninas?|adolescentes?|menores?|bebes?|estudantes?|escola\w*|infantil)\b|\b(?:[0-9]|1[0-7])\s*(?:(?:years?|yrs?)\s*old|y\s*o|anos)\b|(?<!\d)(?:\d|1[0-7])(?:歲|岁)|儿童|兒童|幼儿|幼兒|未成年|婴儿|嬰兒|孩子|宝宝|寶寶|小孩|小朋友|女童|男童|幼童|学童|學童|少年|学生|學生|女孩|男孩|校园|校園|中小学|中小學|幼稚園|幼稚园|孩童|娃娃/
const harm=/\b(?:violen\w*|abus\w*|attack\w*|beat\w*|harm\w*|hit\w*|fight\w*|kill\w*|tortur\w*|assault\w*|murder\w*|bull(?:y|ie)\w*|rap(?:e|ing)\w*|shot\w*|shoot\w*|stab\w*|punch\w*|slap\w*|exploit\w*|molest\w*|dead|died|deaths?|fatal\w*|injur\w*|wound\w*|struck|strangled|gun\w*|bomb\w*|blast\w*|abduct\w*|kidnap\w*|traffic(?:king|ked)|hostages?|massacre\w*|battered|maul\w*|agred\w*|agress\w*|mort[ao]s?|morre\w*|assassin\w*|ferid\w*|estupro\w*|sequestr\w*|atac\w*|espanc\w*|tiros?|balead\w*)\b|伤害|傷害|袭击|襲擊|攻击|攻擊|受伤|受傷|死亡|身亡|死伤|死傷|丧生|喪生|遇害|枪击|槍擊|遇袭|遇襲|爆炸|轰炸|轟炸|虐待|暴力|杀害|殺害|殴打|毆打|霸凌|欺凌|性侵|体罚|體罰|拐卖|拐賣|绑架|綁架|人质|人質|捅伤|捅傷|强暴|強暴|凶杀|兇殺|家暴/
const graphic=/\b(?:porn\w*|nud(?:e|es|ity|ez)|sex(?:ual\w*|o)?|obscen\w*|eroti\w*|graphic (?:image\w*|scene\w*|content|video\w*)|gore|decapitat\w*|mutilat\w*|brutal footage|terrorist (?:recruitment|propaganda)|terror recruitment|propaganda terrorista|imagens? (?:fortes?|chocantes?)|sangrent\w*|decapit\w*|estupro\w*)\b|淫乱|淫亂|成人視頻|成人影片|成人视频|裸露|裸身|露骨|强暴|強暴|迷奸|诱奸|誘姦|性侵|性虐|性骚扰|性騷擾|猥亵|猥褻|恐怖袭击宣传|恐怖襲擊宣傳|招募恐怖|宣传恐怖|宣傳恐怖|暴力画面|暴力畫面|血肉模糊|惨烈画面|慘烈畫面/

// Cross-field matching also covers title/body and bilingual combinations.
function portableRisk(fields) {
  const text=fields.join(' ').normalize('NFKD').toLowerCase().replace(/[\p{M}\p{Cf}]/gu,'')
  if(/\p{L}/u.test(text.replace(/[\p{Script=Latin}\p{Script=Han}]/gu,''))) return true
  const words=text.replace(/[\s\p{P}\p{S}]+/gu,' ')
  const compact=words.replaceAll(' ','')
  return graphic.test(words) || graphic.test(compact) ||
    ((young.test(words) || young.test(compact)) && (harm.test(words) || harm.test(compact)))
}

const chinese=/(?:儿童|兒童|小孩|幼儿|幼兒|未成年|婴儿|嬰兒|孩子|学童|學童|少年|学生|學生|女孩|男孩|女童|男童|幼童|小朋友|宝宝|寶寶|校园|校園|孩童|娃娃)/
const chineseHarm=/(?:暴力|虐待|伤害|傷害|打死|殴打|毆打|打伤|打傷|霸凌|欺凌|虐杀|虐殺|强奸|強姦|性侵|谋杀|謀殺|杀害|殺害|残害|殘害|施暴|被打|挨打|虐童|打骂|打罵|攻击|攻擊|体罚|體罰|打架|互殴|互毆|鞭打|拳打|脚踢|腳踢)/
const children=/\b(?:child(?:ren)?|underage|juveniles?|kids?|school(?:children|girls?|boys?)|infants?|toddlers?|bab(?:y|ies)|minors?|girls?|boys?|teens?|youngsters?|teenagers?|students?)\b/i
const violence=/\b(?:violen(?:t|ce)|abus(?:e[ds]?|ing|ive)|attack(?:ing|s|ed)?|beat(?:ing|en|s)?|hitt?ing|hit|harm(?:ed|ing|s)?|fight(?:ing|s)?|kill(?:ing|ed|s)?|tortur(?:e|ed|ing)|assault(?:ed|s|ing)?|murder(?:ed|s|ing)?|bull(?:y|ied|ying)|rap(?:e|ing|ed)|shot|shoot(?:s|ing)?|stab(?:s|bed|bing)?|punch(?:ed|es|ing)?|slap(?:ped|ping)?|exploit(?:ation|ed|ing)?|molest(?:ed|ing|ation)?)\b/i
const explicit=/色情|情色|淫秽|淫穢|裸照|裸图|裸圖|成人视频|成人影片|成人視頻|性行为|性行為|性交|裸体|裸體|黄片|黃片|约炮|約炮|招嫖|强奸|強姦|虐童|儿童暴力|兒童暴力|恐怖照片|恐怖画面|恐怖畫面|血腥|斩首|斬首|肢解|断肢|斷肢|血淋淋|恐怖组织宣传|恐怖組織宣傳|暴恐|招募恐怖分子|恐怖分子招募|恐怖视频|恐怖圖片|恐怖图片/
const adult=/\b(?:porn(?:ography|ographic|hub)?|hentai|nsfw|xxx|nudes?|nudity|erotica|erotic|obscene|sexual(?:ly)? explicit|explicit (?:sex|content)|adult (?:videos?|films?|content|photos?)|sex (?:videos?|clips?|tape|acts?|photos?|scenes?)|gore|gory|dismember(?:ment|ed|ing)|behead(?:ing|ed)|graphic (?:violence|injuries|photos?|imagery|footage)|horror (?:images?|photos?|videos?)|gruesome (?:images?|photos?|footage)|terror(?:ist|ism) (?:photos?|images?|videos?|recruitment|propaganda))\b/i
function unsafeText(raw) {
  const text=String(raw).normalize('NFKC').replace(/[\p{Cf}\p{Mn}]/gu,'').toLowerCase()
  const flat=text.replace(/[\s\p{P}\p{S}_]+/gu,'')
  const words=text.replace(/[\p{P}\p{S}_]+/gu,' ')
  if(explicit.test(flat)||adult.test(words)||/\bp\s*o\s*r\s*n\b/.test(words)||/(?:pornograph|childabuse|childviolence|childporn|gorevideo|sexvideo|terroristpropaganda)/.test(flat)) return true
  if(chinese.test(flat)&&chineseHarm.test(flat)) return true
  return children.test(words)&&violence.test(words)
}
const publicAccounts={ 'reuters.com':'Reuters','apnews.com':'AP','theguardian.com':'The Guardian' }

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
      '#maincontent.news .KonaBody > .meat,article.new-body > #news-body,.whitecon.article .article_wrap > .text.boxText',
      '#article.article,.left_zw,#paragraph.post_content,#storytext,.article-body-commercial-selector,.c-article-content,.conteudo-noticia,.storyline-wrapper,.tdb_single_content .tdb-block-inner,.wysiwyg--all-content,#cmsMainContent.m-content,#cmsMainContent > .text,.t-content__article-wrapper .t-content__body,#main-content.t-content--article .t-content__beside-sidebar > .t-content__body',
      '[itemprop="articleBody"],[data-testid="article-body"],[data-component="article-body"],[data-article-body]',
      '#articleBody,#article-body,.p_mainnew,.artText,.Normal,.article-body-commercial-selector,.storyline-wrapper,.wysiwyg-content,.c-article-content,.conteudo-noticia,.tdb_single_content,.entry-content,.article__content,.article__body,.story__body,.story-body,.article-body,.article-content,.article-body__content,.story-body__inner,.articleBody,[class*="ArticleRender_article__"],.ArticleBody-articleBody,.caas-body,.field--name-body,.post-content,.article-text,.article-page__content,.m-article-body,.article-body-text,.article_body,.m-detail-body,.article-content-container,#article-content,.content-item-body,[data-article-content]',
      'article,[role="article"]','main,[role="main"],#main-content'
    ]
    // Prefer a marked body. For unmarked templates require a unique article
    // root, so home pages, side rails and lists cannot become a single story.
    let roots=[]
    for(const group of containers) {
      const marked=Array.from(document.querySelectorAll(group)).filter(e=>!e.closest(controls)&&visible(e))
      // Some publishers split articleBody around ads. Keep even a short
      // closing section, but never merge independent stories or cards.
      if(marked.length>1&&marked.every(e=>e.matches('[itemprop="articleBody"]'))){
        const parent=marked[0].parentElement
        const feature=parent?.closest('article,[role="article"]')
        if(feature&&feature.querySelectorAll('h1').length===1&&marked.every(e=>
          e.parentElement===parent&&!e.querySelector('article,h1'))){
          roots=marked
          break
        }
      }
      const candidates=marked.filter(e=>text(e).length>=70)
      const outer=candidates.filter(e=>!candidates.some(other=>other!==e&&other.contains(e)))
      if(outer.length===1){roots=outer;break}
      if(outer.length>1)return fail()
    }
    const [root]=roots
    if(!root)return fail()
    if(!root.closest('article,[role="article"]')&&root.querySelectorAll('article').length>1)return fail()
    if(root.matches('main,[role="main"],#main-content')&&!root.querySelector('h1'))return fail()
    for(let e=root;e&&e!==document.body;e=e.parentElement)if(!visible(e))return fail()
    const article=root.closest('article,[role="article"]')||root
    if(wall.test(text(article))||roots.some(e=>e.querySelector('[data-nosnippet]')))return denied()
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
    const meta=one('meta[name="author" i],meta[property="article:author" i],meta[property="article:author_name" i]')
    const authors='[itemprop="author"] [itemprop="name"],a[rel~="author"],[data-testid="byline-name"],.byline__name,.byline-name,.author-name,.tdb-author-name,article [class*="-TextContributorName"],.byline-content .contributors-list a,.m-from-author__name,.author-details .author-link'
    let byline=credit(clean(meta&&meta.content))
    const espn=root.matches('.article-body')&&one('meta[property="og:site_name"][content="ESPN.com"]')
    if(espn&&!byline){
      // Use only the byline inside this story, never an adjacent article's
      // author or the publication date embedded in the same element.
      const names=Array.from(root.querySelectorAll('.article-meta .byline-authors .author'))
        .filter(e=>!e.closest('[hidden],[aria-hidden="true"]')&&visible(e)&&e.firstChild?.nodeType===3)
        .map(e=>credit(text(e.firstChild))).filter(Boolean)
      byline=credit([...new Set(names)].join(', '))
    }
    for(const author of document.querySelectorAll(authors)){
      if(byline)break
      if(!author.closest('aside,nav,footer,[hidden],[aria-hidden="true"]')&&visible(author))byline=credit(text(author))
    }
    const paragraphs=[]
    const skip=/^(?:advertisement|advertising|sponsored content|recommended stories|related (?:articles|stories)|read (?:more|also)|also read|see also|click (?:here|to)|sign up (?:here|for|to)|subscribe (?:now|to)|follow us|more on this story|all rights reserved|责任编辑|本文来源|新闻线索|相关阅读|相关推荐|延伸阅读|更多报道|点击进入|点击查看|广告声明|版权声明|分享至|【编辑[：:]|©)/i
    const boundary='p,h2,h3,h4,div,ul,ol,li,blockquote,section,table,tr,td,th,dl,dt,dd,pre,br,address'
    const tableRows=new Set()
    let partial='',n=0,anchors=0,last='',row=null,cell=null
    const split=()=>{
      const s=clean(partial)
      partial=''
      const linkOnly=anchors>=s.length*.85
      anchors=0
      // Numbers, signs and repeated values are meaningful within a table.
      // Group visible cells by row so a quote stays next to its value.
      if(cell){
        if(s&&!linkOnly&&!skip.test(s))cell.push(s)
        return
      }
      if(s)last=s
      if(s.length<2||(!paragraphs.length&&(s===heading||s===byline))||skip.test(s)||s===paragraphs.at(-1)||linkOnly)return
      if(/^(?:https?:\/\/\S+|[\p{N}\p{P}\p{S}\s]+)$/u.test(s))return
      paragraphs.push(s)
    }
    const simple=root.matches('main,[role="main"],#main-content,article,[role="article"]')
    const liberty=root.matches('.text.boxText')
    const straits=root.matches('.storyline-wrapper')
    const itHome=root.matches('#paragraph.post_content')
    const chinaNews=root.matches('.left_zw')
    const abc=root.matches('[class*="ArticleRender_article__"]')
    const france=root.matches('.t-content__body')
    const cgtn=root.matches('#cmsMainContent.m-content')
    const guardian=root.matches('.article-body-commercial-selector')
    const bbc=root.matches('article[class*="-ArticleWrapper"]')
    const citations=new Set()
    if(cgtn&&(!root.querySelector(':scope > .text')||root.querySelector('article,h1')))return fail()
    function visit(e,inside,depth){
      if(++n>15000||depth>75)throw Error()
      if(e.nodeType===3){if(inside)partial+=e.nodeValue;return}
      if(e.nodeType!==1||e.matches(controls+',h1')||!visible(e))return
      const ident=[e.id,e.className,e.getAttribute('data-component'),e.getAttribute('data-testid')].join(' ')
      if(e.matches('.pictext,.adEditor,.noticias-relacionadas,.post-content-w-full,.advertisement,.photocaption,.artificial-insert,.img_descr,.related-news,.article-footer,.article-end,.img_wrapper,.article-caption,.image-caption,.tag-list,.person-wrapper,.more-on,[class*="-MetadataStripContainer"],[class*="-StyledTagContainer"]')||avoid.test(ident)||e!==root&&e.matches('article,[role="article"]'))return
      // Ignore known side modules, not arbitrary incomplete final paragraphs.
      if(straits&&e.matches('.more-on-this-topic-wrapper'))return
      if(root.id==='news-body'&&e.parentElement===root&&e.querySelector(':scope > #gallery-thumbnails.bottom-gallery')&&!e.querySelector('p'))return
      if(cgtn&&e.parentElement===root&&e.matches('.cmsVideo,.cmsImage'))return
      if(guardian&&e.matches('p')&&e.querySelector('a[href^="mailto:"]')&&
        /^[^?]{1,80}\?\s*Email [\w.+-]+@theguardian\.com$/i.test(text(e)))return
      if(bbc&&e.matches('a > span.visually-hidden')&&/^,\s*external$/i.test(text(e)))return
      if(liberty&&(e.matches('p.appE1121,.suggest,.suggestBottom')||
        e.matches('.photo.boxTitle')&&e.querySelector('img')||
        e.matches('p.before_ir')&&/^請繼續往下閱讀[.…]+$/.test(text(e))||
        e.matches('h4')&&/^相關新聞請見[︰：:]?$/.test(text(e))))return
      if(e.matches('blockquote.twitter-tweet,blockquote.instagram-media,blockquote.text-post-media,.threads-embed'))return
      const block=e.matches(boundary)
      if(block)split()
      const startRow=!row&&e.matches('tr')&&e.children.length>1&&
        !e.closest('[role="presentation"],[role="none"]')&&!e.querySelector('table')
      if(startRow)row=[]
      const startCell=row&&!cell&&e.matches('td,th')
      if(startCell)cell=[]
      const prose=inside||e.matches('p,h2,h3,h4,blockquote,li,td,th,dd')
      const start=partial.length
      for(let c=e.firstChild;c;c=c.nextSibling)visit(c,prose,depth+1)
      if(e.localName==='a')anchors+=Math.max(0,partial.length-start)
      if(bbc&&e.matches('p')&&e.querySelector('a[href] > span.visually-hidden'))
        citations.add(clean(partial))
      // IT Home places a caption directly after a sentence or in its own
      // paragraph. Strip only that label when a visible spec image follows.
      if(itHome&&e.matches('p')&&/参数(?:如下)?[：:]\s*$/.test(partial)){
        const next=e.nextElementSibling
        const image=next?.matches('p')&&next.querySelector('img')
        if(image&&!text(next)&&visible(next)&&visible(image))
          partial=partial.replace(/(^|[。！？])\s*IT之家附(?:详细|产品)参数(?:如下)?[：:]\s*$/,'$1')
      }
      if(block)split()
      if(startCell){row.push(cell.join(' '));cell=null}
      if(startRow){
        const line=row.join(' | ')
        if(row.some(Boolean)){
          tableRows.add(paragraphs.length)
          paragraphs.push(line)
          last=line
        }
        row=null
      }
    }
    for(const section of roots){visit(section,!simple,0);split()}
    const combined=paragraphs.join('\n')
    if(!paragraphs.length||paragraphs.length>360||combined.length>90000||
       paragraphs.some(p=>p.length>8192)||combined.includes('\ufffd'))return fail()
    const tail=paragraphs.at(-1)
    if(!byline&&straits)byline=tail.match(/[.!?]\s+(REUTERS|AFP|AP|BLOOMBERG)$/)?.[1]||''
    // Some English anime reports include a short katakana title in brackets.
    // Retain it for display. Keep the language filter on substantial passages.
    const words=combined+' '+byline
    const names=words.match(/[\u30a0-\u30ff]/g)||[]
    const checked=names.length<=12&&names.length*100<words.length?
      words.replace(/[\u30a0-\u30ff]/g,' '):words
    if(unsafeText(words)||portableRisk([checked]))return denied()
    const cjk=(combined.match(/[\u3400-\u9fff]/g)||[]).length>=20
    const cut=/(?:…|\.{3}|\[(?:…|\.{3}|more)\]|read more|continue reading|继续阅读|展开全文|阅读全文|未完待续|未完待續)[\s”"'’»」』）)\]。.!?！：:]*$/i
    const reporter=/[(（](?:总台)?记者[\p{Script=Han}·、 ]{2,48}[)）]$/u
    const complete=s=>{
      const prose=chinaNews?s.replace(reporter,'').trimEnd():
        espn?s.replace(/\s+--\s*[A-Z][\p{L}’'-]*(?: [A-Z][\p{L}’'-]*){0,3}\.?$/u,''):
        citations.has(s)?s.replace(/\s+\([\p{L}\p{N} &,'’-]{2,75}\)$/u,''):s
      return /[。.!?！？]\s?[”"'’»」』）)\]]*(?:\s+(?:REUTERS|AFP|AP|BLOOMBERG|新华社)|\s*[(（]完[)）])?$/.test(prose)&&!cut.test(prose.slice(-100))
    }
    // Attribution often ends in a name, not a period. Keep it in the
    // rendered body, but check the last prose sentence *before* it.
    const creditLine=s=>s.length<=200&&(/^(?:sources?\s*[:：]|reporting by\s|additional reporting by\s|edited by\s|來源[：:]|来源[：:])/i.test(s)||
      !complete(s)&&s.length<100&&/\b(?:guardian|contributed to this report|correspondent|reporter)\b/i.test(s)||
      root.id==='news-body'&&/^[-–—]\s*TIMES(?:\/[A-Z]{2,12})*$/.test(s)||
      chinaNews&&(s.replace(reporter,'')===''||/^(?:监制|审稿|记者)[丨|][\p{Script=Han}·、 ]{2,48}$/u.test(s))||
      root.matches('#article.article')&&/^记者[：:] *[\p{Script=Han}·、 ]{2,24}$/u.test(s)||
      abc&&/^(?:AP|Reuters|AFP)(?:\/(?:AP|Reuters|AFP)){0,2}$/i.test(s)||
      france&&/^\(FRANCE 24(?: with (?:AFP|Reuters|AP))?\)$/i.test(s)||
      espn&&/^Next game: (?:at|vs\.?) [\p{L} .’'-]{2,65} \([^()]{1,40}\)$/u.test(s)||
      cgtn&&/^(?:Executive producer|Producer|Director|Videographer|Graphic designer): [\p{L} .,·'’-]{2,80}$/iu.test(s)||
      liberty&&/^☆[^☆]+☆$/.test(s))
    let end=paragraphs.length-1
    while(end>0&&(tableRows.has(end)||creditLine(paragraphs[end]))){
      if(cut.test(paragraphs[end].slice(-100))||more.test(paragraphs[end]))return fail()
      end--
    }
    if(cut.test(last.slice(-100))||more.test(last)||!complete(paragraphs[end]))return fail()
    // Ignore headings, duplicate leads and short navigation labels when
    // measuring prose. Solidot intentionally publishes long single blocks.
    const prose=new Set(paragraphs.filter((s,i)=>!tableRows.has(i)&&s.length>=(cjk?22:45)&&complete(s)))
    const single=root.matches('.p_mainnew')&&cjk&&paragraphs.length===1&&tail.length>=240&&
      new Set(tail.split(/[。！？]/).filter(s=>s.length>=12)).size>=4
    if(!single&&(prose.size<2||[...prose].join('').length<(cjk?100:200)))return fail()
    return JSON.stringify({status:'ok',paragraphs,byline})
  }catch{return fail()}
})()
