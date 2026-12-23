import test from 'node:test'
import assert from 'node:assert/strict'
import {XMLParser} from 'fast-xml-parser'
import {sources} from './sources.mjs'
import {parseFeed} from './parse.mjs'
import {feedText,validText} from './text.mjs'

const publisher=name=>sources.find(p=>p.source===name)
const nasa=publisher('NASA'), brasil=publisher('Agência Brasil')
const url='https://www.nasa.gov/news-release/lunar-archive-opens/'
const brazilURL='https://agenciabrasil.ebc.com.br/cultura/noticia/2026-12/novo-arquivo'
const cc0='https://creativecommons.org/publicdomain/zero/1.0/'
const row={source:nasa.source,url}
const paragraphs=['A new lunar archive will open in the morning.','The collection includes science & engineering records.']
const html='<p>A new <strong>lunar archive</strong> will open in the morning.</p>'+
  '<p>The collection includes <a href="https://example.test">science</a> &amp; engineering records.</p>'
const release=html+'<p class="wp-block-paragraph">–end–</p><p>Media inquiries<br>press@example.test</p>'
const nasaItem={link:url,'dc:creator':'Jessica Taveau','content:encoded':release}
const brasilItem={link:brazilURL,'dc:creator':'Ana Silva – Repórter da Agência Brasil',
  description:'<p>O acervo abre amanhã.</p><p>Os ingressos são gratuitos.</p>'}
const extract=(item=nasaItem,p=nasa,channel={})=>feedText(item,p,item.link,channel)
const expected={paragraphs,byline:nasaItem['dc:creator'],license:'NASA Media Usage Guidelines',
  licenseURL:'https://www.nasa.gov/nasa-brand-center/images-and-media/'}

test('NASA staff releases retain all paragraphs and credit, leaving out figures, contacts and navigation',()=>{
  const image='<div><figure><img src="https://example.test/cover.jpg"></figure>'+
    '<figcaption><div>Credit: NASA</div></figcaption></div>'
  const channel=new XMLParser({processEntities:false,parseTagValue:false,ignoreAttributes:false}).parse(
    '<rss><channel><atom:link href="'+nasa.feed+'"/><item><link>'+url+'</link>'+
    '<dc:creator><![CDATA[Jessica Taveau]]></dc:creator><description>Short summary…</description>'+
    '<content:encoded><![CDATA['+image+release+'<section>Related</section>]]></content:encoded>'+
    '</item></channel></rss>').rss.channel
  assert.deepEqual(extract(channel.item,nasa,channel),expected)
  assert.equal(validText(expected,row),true)
  for(const change of [
    {'dc:creator':'Jet Propulsion Laboratory'},{'dc:creator':'Unknown contributor'},{'dc:creator':''},
    {'dc:creator':['NASA','Partner']},{link:url.replace('news-release','blog')},
    {link:url.replace('www.','science.')},{link:url.replace('www.','contributor.')},
    {'content:encoded':html},{'content:encoded':undefined,description:release}
  ])assert.equal(extract({...nasaItem,...change}),undefined)
})

test('Agência Brasil accepts its own credited RSS stories, preserving the lead and excluding related links',()=>{
  const channel={description:'As notícias podem ser reproduzidas desde que citada a fonte.',
    'atom:link':{'@_href':'https://agenciabrasil.ebc.com.br/feed/ultimasnoticias/feed.xml'}}
  const body='<p><p><a href="/"><img alt="Logo Agência Brasil"></a></p>O acervo abre amanhã.<img src="/pixel"></p>'+
    '<p><h3>Notícias relacionadas:</h3><ul><li><a href="/news">Notícia anterior</a></li></ul>'+
    'Os ingressos são <strong>gratuitos</strong>.</p><h2>Horários</h2>'+
    '<blockquote><p>O espaço abre às oito.</p></blockquote><p> &nbsp; </p>'
  const description=body.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  const text=extract({...brasilItem,description},brasil,channel)
  assert.deepEqual(text?.paragraphs,['O acervo abre amanhã.','Os ingressos são gratuitos.','Horários','O espaço abre às oito.'])
  assert.equal(text.byline,brasilItem['dc:creator'])
  assert.equal(text.licenseURL,'https://agenciabrasil.ebc.com.br/sobre')
  assert.equal(validText(text,{source:brasil.source,url:brazilURL}),true)
  assert.ok(extract({...brasilItem,'dc:creator':'Agência Brasil'},brasil))
  assert.equal(extract(brasilItem,brasil,{description:channel.description+' Reprodução proibida.'}),undefined)
  for(const credit of ['Reuters','Agência Brasil / Reuters','Colaboração especial','Ana Silva – Agência Lusa','']){
    assert.equal(extract({...brasilItem,'dc:creator':credit},brasil),undefined)
  }
  for(const note of ['*Com informações da Agência Lusa.','Proibida a reprodução.','Todos os direitos reservados.']){
    assert.equal(extract({...brasilItem,description:brasilItem.description+'<p>'+note+'</p>'},brasil),undefined)
  }
})

test('only a specific editorial item can supply an explicit CC0 grant',()=>{
  // Synthetic grant, never inferred from the publisher or its feed defaults.
  const p=publisher('UN News')
  const item={link:'https://news.un.org/en/story/2026/12/000000','dc:creator':p.source,'content:encoded':html}
  for(const notice of [{},{'media:license':cc0},{'cc:license':'CC BY'},{'cc:license':cc0+'extra'},
     {'cc:license':{'@_href':cc0,'#text':'no reproduction'}},{'cc:license':[cc0]}]){
    assert.equal(extract({...item,...notice},p,{'cc:license':cc0}),undefined)
  }
  const approved={...item,'cc:license':{'@_rdf:resource':cc0}}
  const text=extract(approved,p)
  assert.deepEqual(text?.paragraphs,paragraphs)
  assert.equal(text.licenseURL,cc0)
  assert.ok(validText(text,{source:p.source,url:item.link}))
  assert.equal(extract({...approved,'dc:creator':'Freelance writer'},p),undefined)
  assert.equal(extract({...approved,link:'https://news.un.org/users/123/article'},p),undefined)
  assert.equal(extract({...approved,'content:encoded':undefined,description:html},p),undefined)
  assert.equal(extract(approved,p,{copyright:'All rights reserved'}),undefined)
})

test('deny mismatched feeds, reader content, restrictions and conflicting sources',()=>{
  assert.equal(feedText(nasaItem,nasa,url+'other',{}),undefined)
  assert.equal(extract(nasaItem,{...nasa,feed:'https://example.test/feed/'}),undefined)
  assert.equal(extract(nasaItem,{...nasa,platform:'X'}),undefined)
  for(const note of [
    {copyright:'All rights reserved'},{'dc:rights':'Internal use only'},
    {'media:restriction':{type:'country'}},{description:'May not be republished.'},
    {'dc:license':'https://creativecommons.org/licenses/by-nc/4.0/'},{robots:'noarchive'}
  ]){
    assert.equal(extract({...nasaItem,...note}),undefined)
    assert.equal(extract(nasaItem,nasa,note),undefined)
  }
  assert.equal(extract(nasaItem,nasa,{'atom:link':{'@_href':'https://example.test/news/'}}),undefined)
  assert.equal(extract(nasaItem,nasa,{link:'https://example.test/'}),undefined)
  assert.equal(extract({...nasaItem,'dc:contributor':'Another publisher'}),undefined)
  for(const data of [{author:{}},{kind:'original'},{userID:1},{submittedBy:{}},{linkShared:true},{platform:'TikTok'},{pictures:['private']}]){
    assert.equal(extract({...nasaItem,...data}),undefined)
    assert.equal(validText(expected,{...row,...data}),false)
  }
  for(const badURL of [url+'?user=guest',url+'#anchor',url.replace('https','http'),
    url.replace('.gov/','.gov.example/'),url.replace('www.','x@www.'),url.replace('.gov/','.gov:999/')]){
    assert.equal(extract({...nasaItem,link:badURL}),undefined)
    assert.equal(validText(expected,{...row,url:badURL}),false)
  }
})

test('parseFeed keeps the licensed text separate and preserves previews on rejection',()=>{
  const date='2026-12-21T15:10:00.000Z'
  const item=(slug,body)=>'<item><link>'+url.replace('archive',slug)+'</link>'+
    '<title>New archive opens on Monday</title><pubDate>'+date+'</pubDate>'+
    '<dc:creator>Jessica Taveau</dc:creator><description>The new archive will be available this week.</description>'+
    '<content:encoded><![CDATA['+body+']]></content:encoded></item>'
  const feed='<rss><channel>'+item('archive',release)+item('museum',html)+
    item('library','<p>All rights reserved.</p>'+release)+'</channel></rss>'
  const rows=parseFeed(feed,nasa,Date.parse(date)+1000)
  assert.equal(rows.length,3)
  assert.deepEqual(rows[0].fullText,expected)
  assert.ok(validText(rows[0].fullText,rows[0]))
  for(const entry of rows){
    assert.equal(entry.body,'')
    assert.equal(entry.summary,'The new archive will be available this week.')
  }
  for(const entry of rows.slice(1))assert.equal(entry.fullText,undefined)
})

test('discard unsafe or incomplete documents as a unit before and after transfer',()=>{
  for(const fragment of [
    '<script>alert(1)</script>','<iframe src="/embed"></iframe>','<p hidden>Draft.</p>',
    '<p style="display:none">Draft.</p>','<img onerror="broken()">','<p>&lt;script&gt;</p>',
    '<p>Opening hours…</p>','<p>Continue reading</p>','<p>All rights reserved.</p>',
    '<p>Additional reporting by Reuters.</p>','<p>Child violence.</p>','<p>Graphic footage of a child attack.</p>',
    '<p>Missing end tag.','<p>Bad markup.</div>','<p>Unfinished sentence'
  ]){
    const body=fragment+release
    assert.equal(extract({...nasaItem,'content:encoded':body}),undefined,fragment)
  }
  assert.equal(extract({...nasaItem,title:'Children visit','content:encoded':'<p>An attack took place.</p>'+release}),undefined)
  assert.equal(extract({...nasaItem,'content:encoded':release.replace('records.','records')}),undefined)
  for(const partial of [null,{},'text',{...expected,license:'Public domain'},{...expected,licenseURL:cc0},
     {...expected,extra:'private'},{...expected,byline:'Partner Press'},{...expected,paragraphs:['Only a teaser.']},
     ...['Not finished…','<script>','&lt;script&gt;','Child violence.','\u202eHidden.','Bad  spacing.',null].map(
       line=>({...expected,paragraphs:[paragraphs[0],line]}))]){
    assert.equal(validText(partial,row),false)
  }
})

test('the UTF-8 budget includes metadata and new data never gets truncated to fit',()=>{
  const credit='Agência Brasil'
  const accepted=extract({...brasilItem,'dc:creator':credit,description:'<p>'+('Á'.repeat(18000))+'.</p><p>Fim.</p>'},brasil)
  assert.equal(accepted.paragraphs[0].length,18001)
  const article={source:brasil.source,url:brazilURL}
  const full=structuredClone(accepted)
  full.paragraphs[0]+='x'.repeat(50000-Buffer.byteLength(JSON.stringify(full)))
  assert.equal(validText(full,article),true)
  full.paragraphs[0]+='Á'
  assert.equal(validText(full,article),false)
  assert.equal(extract({...brasilItem,description:'<p>'+('Á'.repeat(25000))+'.</p><p>Fim.</p>'},brasil),undefined)
})
