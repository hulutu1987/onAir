import test from 'node:test'
import assert from 'node:assert/strict'
import {collectX,validXLink,xLink,xPeople} from './x-source.mjs'

const now=Date.UTC(2026,11,23,5)
const post=(actor='elonmusk',ms=now-1000)=>
  'https://x.com/'+actor+'/status/'+(((BigInt(ms)-1288834974657n)<<22n)+1n)
const url=post(),text='A public statement about research & development.'
function embed(link=url){
  const actor=link.split('/')[3],name=xPeople['@'+actor]
  return {
    type:'rich',version:'1.0',provider_name:'X',provider_url:'https://x.com',
    author_name:name,author_url:'https://x.com/'+actor,url:link,
    html:'<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">'+
      'A public statement<br>about research &amp; development. <a href="https://t.co/abc">https://t.co/abc</a>'+
      '</p>&mdash; '+name+' (@'+actor+') <a href="'+link+'?ref_src=twsrc%5Etfw">December 23, 2026</a></blockquote>\n'
  }
}
function run({links=[url],priority=[],html='',robots='',reply=link=>Response.json(embed(link)),at=now}={}){
  const requests=[],lookups=[]
  const request=async(input,options)=>{
    const endpoint=new URL(input)
    requests.push({endpoint,options})
    if(endpoint.hostname!=='publish.x.com')return new Response(html,{headers:{'Content-Type':'text/html','X-Robots-Tag':robots}})
    const link=endpoint.searchParams.get('url')
    lookups.push(link)
    return reply(link)
  }
  return collectX({links,priority,request,now:at}).then(rows=>({rows,requests,lookups}))
}

test('accept only watchlisted public status links and discard tracking',()=>{
  for(const key of Object.keys(xPeople))assert.equal(xLink(post(key.slice(1))),post(key.slice(1)))
  assert.equal(xLink(url.replace('x.com/elonmusk','mobile.twitter.com/ElonMusk')+'/photo/1?s=20#text'),url)
  for(const v of [null,{},0,'',url.replace('https:','http:'),url.replace('x.com','x.com.evil.test'),
    url.replace('x.com','x.com@evil.test'),url.replace('x.com','evil.test@x.com'),url.replace('x.com','www.x.com:8443'),
    post('elonmusk2'),post('unknown'),post('elonmuſk'),post('i'),post('%65lonmusk'),post('test/../elonmusk'),
    url.slice(0,-1),url+'0',url+'/analytics',url+'/photo/5',url+'\n',url+'?x=\u200e'])assert.equal(xLink(v),null)
})

test('oEmbed lookup is restricted to known endpoints, checks author and Snowflake time',async()=>{
  const alias=url.replace('x.com/elonmusk','twitter.com/ElonMusk')
  const {rows,requests,lookups}=await run({links:[alias+'?s=20',url,post('unknown')],reply:()=>{
    const data=embed()
    return Response.json({...data,author_url:'https://x.com/ElonMusk',url:alias,html:data.html.replaceAll('elonmusk','ElonMusk')})
  }})
  assert.deepEqual(lookups,[url])
  assert.deepEqual(requests.map(r=>r.endpoint.origin+r.endpoint.pathname),
    ['https://www.techmeme.com/','https://mediagazer.com/','https://publish.x.com/oembed'])
  assert.deepEqual(Object.fromEntries(requests[2].endpoint.searchParams),{url,omit_script:'true',dnt:'true'})
  for(const {options} of requests){
    assert.equal(options.redirect,'manual')
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','User-Agent'])
    assert.ok(options.signal instanceof AbortSignal)
  }
  assert.deepEqual(rows,[{platform:'X',handle:'@elonmusk',url,publishedAt:new Date(now-1000).toISOString(),text,via:'X oEmbed'}])
  assert.equal(validXLink(rows[0]),true)
  for(const change of [{publishedAt:new Date(now).toISOString()},{handle:'@sama'},{url:url+'?s=20'},
    {platform:'Other'},{via:'untrusted'},{url:post('sama')}])assert.equal(validXLink({...rows[0],...change}),false)
  assert.equal(validXLink(null),false)
})

test('resolve a public news citation independently, never fetch arbitrary targets',async()=>{
  const html='<A HREF="'+url+'">source</A><a href="https://evil.test/">ignore</a>'
  const {lookups,rows}=await run({links:[],html})
  assert.deepEqual(lookups,[url])
  assert.equal(rows.length,1)
})

test('respect source discovery restrictions and skip ineligible citations',async()=>{
  const html='<a href="'+url+'">source</a>'
  for(const source of [{html,robots:'nofollow'},{html:'<meta name="robots" content="none">'+html},
    {html:html.replace('href','data-href')},{html:html.replace('href','rel="ugc" href')},
    {html:html.replace('">','" rel="nofollow">')},{html:html.replace('href','hidden href')}]){
    assert.deepEqual((await run({links:[],...source})).lookups,[])
  }
})

test('reject unrelated, unavailable, modified, sensitive, or promotional post data',async()=>{
  const data=embed()
  for(const change of [{provider_name:'Other'},{provider_url:'https://evil.test'},{author_name:'Elon Musk news'},
    {author_url:'https://x.com/sama'},{url:post('elonmusk',now)},{type:'photo'},{protected:true},{possibly_sensitive:true},
    ...[['December 23','December 22'],[url,post('sama')],['@elonmusk','@sama'],['Elon Musk','Elon Musk Fan'],
      ['<br>','<script>text</script>'],['<br>','</p><p>'],['<br>','<a hidden="true">secret</a>'],
      ['A public','RT @source'],['A public','@source'],['A public','#ad'],['A public','&#8238;'],
      ['A public','a'.repeat(2001)]].map(([a,b])=>({html:data.html.replace(a,b)}))]){
    const {rows}=await run({reply:()=>Response.json({...data,...change})})
    assert.deepEqual(rows,[])
  }
})

test('fail closed on redirects, rejected requests, invalid or oversized payloads without losing the next author',async()=>{
  for(const bad of [()=>Response.redirect('https://example.com'),()=>new Response('',{status:429}),
    ()=>Response.json(embed(),{headers:{'content-type':'text/html'}}),()=>Response.json({...embed(),extra:'a'.repeat(33000)}),
    ()=>new Response('{',{headers:{'Content-Type':'application/json'}}),()=>{throw new Error('timeout')}]){
    const {rows}=await run({links:[url,post('sama',now-2000)],reply:link=>link===url?bad():Response.json(embed(link))})
    assert.deepEqual(rows.map(r=>r.handle),['@sama'])
  }
})

test('24 hour cutoff, duplicate IDs and per-author cap apply before requesting data',async()=>{
  const {lookups}=await run({links:[url,post('elonmusk',now-2000),post('sama'),post('tim_cook',now-86_400_000),post('gdb',now+1)]})
  assert.deepEqual(lookups,[url])
})

test('ten request budget preserves priorities and rotates extra candidates',async()=>{
  const people=Object.keys(xPeople).slice(0,15)
  const links=people.map((key,i)=>post(key.slice(1),now-i))
  const options={links,priority:[people.at(-1).toUpperCase()]}
  const one=await run(options),two=await run({...options,at:now+600000})
  for(const {requests,lookups,rows} of [one,two]){
    assert.equal(requests.length,10)
    assert.equal(lookups[0],links.at(-1))
    assert.equal(rows.length,8)
    assert.ok(rows.every(validXLink))
  }
  assert.notDeepEqual(one.lookups.slice(-2),two.lookups.slice(-2))
})
