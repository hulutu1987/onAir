import test from 'node:test'
import assert from 'node:assert/strict'
import {articleID} from '../feeds/parse.mjs'
import {sameEventReports} from '../edge/event-match.mjs'

const title='SpaceX successfully catches booster after Starship rocket launch'
const hosts={'BBC News':'www.bbc.co.uk','BBC Sport':'www.bbc.co.uk','France 24':'www.france24.com',
  'Al Jazeera':'www.aljazeera.com','The Straits Times':'www.straitstimes.com',CNA:'www.channelnewsasia.com',
  'China News Service':'www.chinanews.com.cn'}
const story=(source,headline=title,minutes=0,extra={})=>{
  const url='https://'+hosts[source]+'/news/science/article-'+minutes
  return {source,url,id:articleID(url),title:headline,summary:'',
    publishedAt:new Date(Date.UTC(2026,11,22,12,-minutes)).toISOString(),review:{safety:'passed',sourceStatus:'matched'},...extra}
}
const matches=(a,b)=>sameEventReports(story('BBC News',a),[story('France 24',b)]).length

test('same event reports return the exact donor objects, strongest match first, once per article',()=>{
  const target=Object.freeze(story('CNA',title,0,{imageRestricted:true}))
  const exact=Object.freeze(story('BBC News',title,100))
  const earlier=story('The Straits Times',title,300)
  const related=story('France 24', "SpaceX launches world's largest rocket, successfully catches booster",5)
  const list=Object.freeze([related,earlier,exact,{...exact}])
  const result=sameEventReports(target,list)
  assert.deepEqual(result,[exact,earlier,related])
  assert.equal(result[0],exact)
  assert.equal(list.length,4)
})

test('other outlets must be individually screened, correctly attributed and recent',()=>{
  const target=story('BBC News')
  const untrusted=story('France 24')
  const falseLink='https://www.france24.com.invalid/page'
  const denied=[story('BBC Sport',title,2),story('BBC News',title,7),story('CNA',title,721),null,
    ...[{imageRestricted:true},{kind:'author'},{submittedBy:'reader'},{author:'Other'},
      {source:'BBC News'},{url:falseLink,id:articleID(falseLink)},{id:'feed-unrelated'},{publishedAt:'2026-12-22'},
      {review:null},{review:{safety:'passed',sourceStatus:'unverified'}},{review:{...untrusted.review,safety:'blocked'}},
      {review:{...untrusted.review,status:'flagged'}},{correction:{verdict:'no'}},{oversight:{correction:{verdict:'no'}}}]
      .map(patch=>({...untrusted,...patch}))]
  assert.deepEqual(sameEventReports(target,denied),[])
  assert.deepEqual(sameEventReports({...target,review:null},[untrusted]),[])
  assert.deepEqual(sameEventReports({...target,kind:'post'},[untrusted]),[])
})

test('a verified newsroom post is eligible, an account impersonating that outlet is not',()=>{
  const target=story('CNA')
  const url='https://bsky.app/profile/reuters.com/post/3n5b2ocbl232b'
  const post={...story('BBC News'),source:'Reuters',url,id:articleID(url),platform:'Bluesky',handle:'@reuters.com'}
  assert.deepEqual(sameEventReports(target,[{...post,handle:'@apnews.com'},post]),[post])
  assert.deepEqual(sameEventReports(target,[{...post,handle:'@apnews.com'}]),[])
})

test('a topic or a person alone is insufficient, even if the trend cluster links the reports',()=>{
  const target=story('CNA','China and US hold talks on AI chip export controls')
  const other=story('BBC News','US and China chip companies announce new AI systems')
  target.related=[other]
  assert.deepEqual(sameEventReports(target,[other]),[])
  assert.equal(matches('Donald Trump meets French leaders in Paris','Donald Trump meets Japanese leaders in Tokyo'),0)
  assert.equal(matches('Latest news from the US and China','Latest news from the US and China'),0)
  assert.equal(matches(title,'Analysis: '+title),0)
})

test('a vote, market reaction, rejection and conflicting figures cannot supply one another’s photos',()=>{
  const approval='US House approves chip export controls'
  for(const candidate of [
    'US House rejects chip export controls',
    'US House does not approve chip export controls',
    'Chip stocks fall after House passes bill tightening AI export controls',
    'China calls new U.S. chip export restrictions egregious'
  ])assert.equal(matches(approval,candidate),0,candidate)
  assert.equal(matches('US Fed cuts interest rates by 25 basis points','US Fed raises interest rates by 25 basis points'),0)
  assert.equal(matches('Fed cuts interest rates by 25 basis points','Fed cuts interest rates by 50 basis points'),0)
  assert.equal(matches('Magnitude 6.1 earthquake hits near Tokyo in Japan','Magnitude 6.1 earthquake hits near Osaka in Japan'),0)
  assert.equal(matches('Magnitude 6.1 earthquake hits Tokyo','Magnitude 6.2 earthquake hits Tokyo'),0)
})

test('near-identical headline templates cannot swap actors, objects, or the direction of an attack',()=>{
  assert.equal(matches('Japan launches surveillance satellite Akari','Japan launches surveillance satellite Fuji'),0)
  assert.equal(matches('Trump signs tax reform bill in Washington','Trump signs education reform bill in Washington'),0)
  assert.equal(matches('US House approves chip export controls','US Senate approves chip export controls'),0)
  assert.equal(matches('Trump meets Modi in Washington for trade talks','Trump meets Xi in Washington for trade talks'),0)
  assert.equal(matches('Iran launches missile attack on US consulate in Kuwait',
    'US launches missile attack on Iran consulate in Kuwait'),0)
})

test('bilingual corroboration can identify the event independently of topic or source labels',()=>{
  assert.equal(matches('Fed cuts interest rates by 25 basis points','美联储降息25个基点'),1)
  assert.equal(matches('Fed cuts interest rates by 25 basis points','美联储加息25个基点'),0)
  assert.equal(matches('US Congress passes AI chip export restrictions','美国国会通过AI晶片出口管制法案'),1)
})

test('a new title, withdrawal, or replacement in a previously indexed batch invalidates prior evidence',()=>{
  const target=story('CNA')
  const batch=[story('BBC News')]
  assert.equal(sameEventReports(target,batch).length,1)
  batch[0].imageRestricted=true
  assert.equal(sameEventReports(target,batch).length,0)
  batch[0].imageRestricted=false
  batch[0].title='The European Parliament elects its president'
  assert.equal(sameEventReports(target,batch).length,0)
  batch[0]=story('France 24')
  assert.deepEqual(sameEventReports(target,batch),batch)
})
