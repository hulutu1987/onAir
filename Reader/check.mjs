// Run with a local Playwright installation. All requests and document scripts
// are disabled. Test pages contain only synthetic text.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
execFileSync(process.execPath,[fileURLToPath(new URL('../Tools/build-reader.mjs',import.meta.url)),'--check'])
const {chromium}=createRequire(import.meta.url)('playwright-core')
const js=readFileSync(new URL('./OnAirReader.js',import.meta.url),'utf8')
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
try {
  const context=await browser.newContext({javaScriptEnabled:false,serviceWorkers:'block'})
  await context.route('**/*',r=>r.abort())
  const page=await context.newPage()
  const one='The city has opened the new museum and exhibition hall beside the eastern entrance of the park.'
  const two='The first visitors arrived at the entrance in the morning, just before the gates opened.'
  const three='Local historians curated the exhibition using records from the municipal archives and the library.'
  const main='<h1>The museum opens</h1><p>'+one+'</p><p>'+two+'</p><p>'+three+'</p>'
  const wrap=s=>'<article>'+s+'</article>'
  const read=async html=>{
    await page.setContent(html)
    return JSON.parse(await page.evaluate(js))
  }
  const result=await read('<meta name="author" content="Editor">'+wrap(
    '<header><p>Unrelated</p></header><p hidden>Private</p><nav>Menu</nav><p style="display:none">Private</p>'+
    '<script>throw Error()</script><div class="newsletter"><p>Join here</p></div>'+main+
    '<figure><p>Figure</p></figure><aside><p>Sidebar</p></aside><footer>Other items</footer>'))
  assert.deepEqual(result,{status:'ok',paragraphs:[one,two,three],byline:'Editor'})
  const cjk='市图书馆今天在市民广场正式开放，现场工作人员为前来阅读的居民介绍了馆内各个服务区域的具体开放安排和图书借阅的详细流程。'
  const cn2='据文化馆介绍，新的展览将连续举办两个月，参观者可以通过展厅入口的服务台预约每周末的讲解活动。(完)'
  const block=cjk+'展览由本地十所学校共同筹备，主要介绍不同时期的城市规划和生活方式。'+
    '在第一层大厅，参观者可以看到一百多件不同时期的建筑模型，还能近距离观察早期的城市地图。'+
    '二楼设有视听资料区，读者可在这里收听档案馆整理的口述历史录音，也可以在线上预约其他录音资料。'+
    '市民如果有愿意公开的历史照片，也可联系展览负责人提供复印件。'+cn2
  const signed='Source: Regional Museum'
  const splitBody=wrap('<h1>The museum opens</h1><section itemprop="articleBody"><p>'+one+'</p><p>'+two+'</p></section>'+
    '<aside>More stories</aside><section itemprop="articleBody"><p>'+three+'</p></section>'+
    '<section itemprop="articleBody"><p>The exhibit closes in May.</p></section>')
  const table='<table><tr><th>Index</th><th>Change</th><th>Price</th></tr>'+
    '<tr><td><p>A</p></td><td>+1.2%</td><td>0</td></tr>'+
    '<tr><td>B</td><td>-1.2%</td><td>0</td></tr>'+
    '<tr hidden><td>Hidden</td><td>4</td></tr></table>'
  const quote='「'+cjk+'」'
  const zh='<p>'+quote+'</p><p>'+cn2+'</p>'
  const contact='<p>Have a question? Email <a href="mailto:desk@theguardian.com">desk@theguardian.com</a></p>'
  const newsBody=s=>'<div class="left_zw">'+s+'</div>'
  const abc=s=>'<div class="ArticleRender_article__local">'+s+'</div>'
  const it=s=>'<div id="paragraph" class="post_content">'+s+'</div>'
  const france=s=>'<div id="main-content" class="t-content--article"><div class="t-content__beside-sidebar">'+
    '<div class="t-content__body">'+s+'</div></div></div>'
  const splitNews=s=>'<div id="cmsMainContent" class="m-content"><div class="text en"><p>'+one+'</p><p>'+two+'</p></div>'+
    '<div class="cmsImage"><p>Photo caption</p></div><div class="text en">'+s+'</div></div>'
  const bbc=s=>'<article class="s-ArticleWrapper"><p>'+one+'</p><p>'+two+'</p><p>'+s+
    ' (<a href="/source">Local News<span class="visually-hidden">, external</span></a>)</p></article>'
  const nextGame='Next game: vs. City United (Jan. 4, 8:15 p.m. ET)'
  const espn=s=>'<meta property="og:site_name" content="ESPN.com"><aside><div class="author">Wrong</div></aside>'+
    '<article><div class="article-body"><div class="article-meta"><div class="byline-authors">'+
    '<div class="author">Alex Cole<span>8:30 AM</span></div><div class="author">Jay Smith</div></div></div>'+
    '<p>'+one+'</p><p>'+two+'</p><p>'+s+'</p><p>'+nextGame+'</p></div></article>'
  const stories=[
    [espn(three+' -- Jay Smith'),[one,two,three+' -- Jay Smith',nextGame],'Alex Cole, Jay Smith'],
    ['<meta property="article:author_name" content="Jay Smith">'+wrap(main),[one,two,three],'Jay Smith'],
    [abc(main+'<p>AP/Reuters</p>'),[one,two,three,'AP/Reuters'],''],
    [newsBody(zh+'<p>监制丨张三</p><p>审稿丨白明</p><p>记者丨李四</p>'),[quote,cn2,'监制丨张三','审稿丨白明','记者丨李四'],''],
    ['<div id="article" class="article">'+zh+'<p>记者：李四</p></div>',[quote,cn2,'记者：李四'],''],
    [newsBody(zh+'<p>监制丨张三</p><p>记者丨李四</p>'),[quote,cn2,'监制丨张三','记者丨李四'],''],
    [newsBody(zh+'<p>(总台记者 李四)</p>'),[quote,cn2,'(总台记者 李四)'],''],
    [newsBody('<p>'+quote+'</p><p>'+cjk+'(记者张三、李四)</p>'),[quote,cjk+'(记者张三、李四)'],''],
    [it(zh+'<p>IT之家附产品参数：</p><p><img></p>'),[quote,cn2],''],
    [it('<p>'+quote+'</p><p>'+cjk+'IT之家附详细参数如下：</p><p><img></p>'),[quote,cjk],''],
    ['<div class="whitecon article"><div class="article_wrap"><div class="text boxText"><p>'+cn2+'</p>'+
      '<p class="before_ir">請繼續往下閱讀...</p><p>'+quote+'</p><div class="photo boxTitle"><img><p>Caption</p></div></div></div></div>',[cn2,quote],''],
    ['<div class="storyline-wrapper">'+main.replace(three,three+' AFP')+
      '<div class="more-on-this-topic-wrapper"><h2>More on this topic</h2></div></div>',[one,two,three+' AFP'],'AFP'],
    ['<article class="new-body"><div id="news-body">'+main+'<div><h3>Image Gallery</h3>'+
      '<div id="gallery-thumbnails" class="bottom-gallery"><img></div></div></div></article>',[one,two,three],''],
    [france(main+'<p>(FRANCE 24 with Reuters)</p>'),[one,two,three,'(FRANCE 24 with Reuters)'],''],
    [splitNews('<p>'+three+'</p><p>Executive producer: Alex Doe</p>'),[one,two,three,'Executive producer: Alex Doe'],''],
    [bbc(three),[one,two,three+' (Local News)'],''],
    ['<div class="article-body-commercial-selector">'+main+contact+'</div>',[one,two,three],''],
    [wrap(main+table),[one,two,three,'Index | Change | Price','A | +1.2% | 0','B | -1.2% | 0'],''],
    [splitBody,[one,two,three,'The exhibit closes in May.'],''],
    [wrap(main+'<p>'+signed+'</p>'),[one,two,three,signed],''],
    [wrap(main+'<p>Reporting by Jane</p><p>Edited by Alex</p>'),[one,two,three,'Reporting by Jane','Edited by Alex'],''],
    [wrap(main+'<p>The museum opens</p><p>'+one+'</p>'),[one,two,three,'The museum opens',one],''],
    ['<div id="maincontent" class="news"><div class="KonaBody"><div class="meat">'+main+'</div></div></div>',[one,two,three],''],
    ['<article class="new-body"><div id="news-body">'+main+'<p>– TIMES/AFP</p></div></article>'+
      '<article class="group"><p>'+two+'</p></article>',[one,two,three,'– TIMES/AFP'],''],
    ['<div class="whitecon article"><div class="article_wrap"><div class="text boxText">'+main+
      '<h4>相關新聞請見︰</h4><p class="appE1121">Download app</p></div></div></div>',[one,two,three],''],

    ['<div id="cmsMainContent"><div class="text">'+main+'</div></div>',[one,two,three],''],
    ['<div class="wysiwyg--all-content">'+main+'<section class="more-on"><p>Other articles</p></section></div>',[one,two,three],''],
    ['<div class="storyline-wrapper">'+main.replace(three,three+' REUTERS')+'</div>',[one,two,three+' REUTERS'],'REUTERS'],
    ['<meta property="article:author" content="https://example.org"><aside><a rel="author">Other contributor</a></aside>'+
       wrap('<span class="story-TextContributorName">Reporter</span><ul class="article-MetadataStripContainer"><li>3 hours ago</li></ul>'+main+
         '<div class="topic-StyledTagContainer"><h2>Related topics</h2></div>'),[one,two,three],'Reporter'],
    ['<div id="article" class="article"><p>'+cjk+'</p><p>'+cn2+'</p></div>',[cjk,cn2],''],
    ['<div class="p_mainnew">'+block+'</div>',[block],'']
  ]
  for(const [html,paragraphs,byline] of stories)assert.deepEqual(await read(html),{status:'ok',paragraphs,byline})
  const checks=[
    [espn('A preview only… -- Jay Smith'),'unavailable'],
    [espn('Incomplete text -- Jay Smith'),'unavailable'],
    [wrap(main+'<p>'+nextGame+'</p>'),'unavailable'],
    [abc(main+'<p>This story is incomplete</p><p>Reuters</p>'),'unavailable'],
    [newsBody(zh+'<p>报道未完</p><p>审稿丨白明</p>'),'unavailable'],
    ['<div id="article" class="article">'+zh+'<p>未完待续。</p><p>记者：李四</p></div>','unavailable'],
    [newsBody(zh+'<p>「报道未完……」</p><p>记者丨李四</p>'),'unavailable'],
    [newsBody(zh+'<p>报道未完(记者张三)</p>'),'unavailable'],
    [newsBody(zh+'<p>后续内容未完待续。」(记者张三)</p>'),'unavailable'],
    [it(zh+'<p>IT之家附产品参数：</p>'),'unavailable'],
    [it(zh+'<p>IT之家附产品参数：</p><p hidden><img></p>'),'unavailable'],
    [it(zh+'<p>下文如下：</p><p><img></p>'),'unavailable'],
    [france(main+'<p>Subscribe to continue reading</p>'),'restricted'],
    [france(main+'<p>Incomplete</p><p>(FRANCE 24 with Reuters)</p>'),'unavailable'],
    [splitNews('<p>Incomplete</p><p>Director: Alex Doe</p>'),'unavailable'],
    [splitNews('<p>Log in to continue reading</p>'),'restricted'],
    [splitNews('<article>'+main+'</article>'),'unavailable'],
    [bbc('Incomplete'),'unavailable'],
    ['<div class="article-body-commercial-selector">'+main+'<p>Continued…</p>'+contact+'</div>','unavailable'],
    [wrap(main+'<p>Final sentence unfinished</p>'+table),'unavailable'],
    [wrap(main+table.replace('Price','Subscribe to continue reading')),'restricted'],
    [wrap(main+'<p>To be continued…</p><p>'+signed+'</p>'),'unavailable'],
    [wrap(main+'<p>Last sentence unfinished</p><p>Reporting by Jane</p>'),'unavailable'],
    [wrap(main+'<p>Source: More to come…</p>'),'unavailable'],
    [splitBody.replace('The exhibit closes in May.','Continue reading'),'unavailable'],
    [splitBody.replace('The exhibit closes in May.','The exhibit…'),'unavailable'],
    [splitBody.replace('The exhibit closes in May.','Log in to continue reading'),'restricted'],
    [splitBody.replace('The exhibit closes in May.','<span data-nosnippet>Other</span>'),'restricted'],
    [wrap('<section itemprop="articleBody">'+main+'</section>')+wrap('<section itemprop="articleBody">'+main+'</section>'),'unavailable'],
    [wrap('<p>'+one+'</p>'),'unavailable'],
    [wrap(main)+wrap(main),'unavailable'],
    [wrap(main+'<p>Subscribe to continue reading</p>'),'restricted'],
    ['<meta name="robots" content="nosnippet">'+wrap(main),'restricted'],
    ['<script type="application/ld+json">{"isAccessibleForFree":false}</script>'+wrap(main),'restricted'],
    [wrap(main+'<div class="paywall">Sign in</div>'),'restricted'],
    [wrap(main+'<p data-nosnippet>Members only</p>'),'restricted'],
    [wrap(main+'<p>NSFW</p>'),'restricted'],
    [wrap(main+'<p>Read more</p>').replace(three,'A truncated…'),'unavailable'],
    ['<div class="article-body"><p>'+one+two+three+'</p></div>','unavailable'],
    ['<div class="p_mainnew">'+cjk.repeat(5)+'</div>','unavailable'],
    [wrap('<p>'+one+'</p><p>'+one+'</p><p>'+one+'</p>'),'unavailable'],
    [wrap(main+'<p>These are the latest figures…</p>'),'unavailable'],
    [wrap(main+'<p>These are the latest figures...</p>'),'unavailable'],
    [wrap(main+'<p>...</p>'),'unavailable'],
    [wrap(main+'<p>Here is an unfinished sentence</p>'),'unavailable'],
    [wrap(main+'<button>Read more</button>'),'unavailable'],
    [wrap(main+'<a href="/more">Continue reading →</a>'),'unavailable'],
    [wrap(main+'<button aria-label="Next page">→</button>'),'unavailable'],
    [wrap(main+'<div class="pagination"><a href="?page=2">2</a></div>'),'unavailable'],
    ['<link rel="next" href="?page=2">'+wrap(main),'unavailable'],
    ['<link rel="prev" href="?page=1">'+wrap(main),'unavailable'],
    [wrap(main+'<p>未完待续。</p>'),'unavailable'],
    [wrap(main+'<button>展开全文</button>'),'unavailable'],
    [wrap(main+'<a href="/p2">下一页</a>'),'unavailable'],
    [wrap('<div class="article-body">'+main+'</div><div>Log in to read the full article</div>'),'restricted'],
    ['<meta name="robots" content="max-snippet: 0">'+wrap(main),'restricted'],
    ['<meta name="robots" content="noarchive,index,follow">'+wrap(main),'restricted'],
    ['<nav>'+wrap(main)+'</nav>','unavailable']
  ]
  for(const [html,status] of checks)assert.deepEqual(await read(html),{status,paragraphs:[],byline:''})
  console.log('Reader checks passed',checks.length+stories.length+1)
}finally{await browser.close()}
