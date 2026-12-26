import test from 'node:test'
import assert from 'node:assert/strict'
import {articleID} from '../feeds/parse.mjs'
import {reference,validReadingSources,primaryPage,localReadingSources} from '../feeds/reading.mjs'
import {planReading} from '../edge/coverage.mjs'
import {readingReports,sameEventReports} from '../edge/event-match.mjs'
import {screenWire} from '../feeds/wire.mjs'

const now=Date.now()-5000, hour=3600000
const diary='https://www.theguardian.com/sport/2026/dec/24/'
const daily='https://www.independent.co.uk/sport/athletics/'
function story(source,url,title,summary='',hours=0) {
  return {id:articleID(url),source,title,summary,url,date:now-hours*hour,
    publishedAt:new Date(now-hours*hour).toISOString(),topic:'体育',region:'全球',
    review:{safety:'passed',sourceStatus:'matched',status:'uncertain'}}
}
const runner=story('BBC Sport','https://www.bbc.co.uk/sport/athletics/articles/runner',
  'South African sprinter Morgan dies aged 42',
  "South Africa's 200m record holder Rachel Morgan dies at the age of 42.")
const obituary=story('The Independent',daily+'runner-b1234567.html',
  'South Africa 200m record holder Rachel Morgan dies aged 42','',18)
const roundup=story('BBC Sport','https://www.bbc.co.uk/sport/american-football/articles/games',
 'Sharks seal play-off spot as Falcons close in on AFC top seed',
 'The Sharks secure a play-off spot as the Falcons move closer to an AFC top seed on Christmas Day.')
const games=story('The Guardian',diary+'football-games',
 'NFL Christmas roundup: Lee lifts Falcons past Hawks as Sharks clinch playoff spot','',13)
const accept=(a,b)=>validReadingSources({...a,readingSources:[reference(b)]},now)

test('the main lead can establish full identity and age without exporting another publisher’s summary',()=>{
  const link={...obituary,imageRestricted:true}
  assert.deepEqual(readingReports(runner,[link]),[link])
  assert.deepEqual(sameEventReports(runner,[link]),[])
  assert.equal(primaryPage(link),undefined)
  assert.ok(accept(runner,link))
  assert.equal(accept({...runner,summary:''},link),false)
  assert.equal(accept({...runner,summary:'Another athlete with the same surname.'},link),false)
  const edited=title=>({...link,title})
  for(const bad of [edited(link.title.replace('Rachel','Anna')),edited(link.title.replace('42','43')),
    edited(link.title.replace('dies','retires')),edited('False: '+link.title),
    {...link,publishedAt:new Date(now-24*hour-1).toISOString()},
    {...link,url:link.url+'?access=yes'},{...link,url:link.url.replace('sport/','opinion/')}])
    assert.ok(!accept(runner,bad),bad.title)
  assert.equal(accept({...runner,source:'BBC News'},link),false)
  assert.deepEqual(localReadingSources([runner],[{...link,review:undefined}],now)[0].readingSources,[reference(link)])
})
test('a game-day digest requires both teams, the same qualifying team, the same league and day',()=>{
  assert.ok(accept(roundup,games))
  assert.ok(!sameEventReports(roundup,[games]).length)
  for(const title of ['Sharks clinch playoff spot against Hawks','NFL Christmas roundup: Sharks seal playoff spot',
    games.title.replace('Falcons','Kings'),games.title.replace('Sharks','Hawks'),
    games.title.replace('Christmas','Thanksgiving'),games.title.replace('NFL','NBA'),
    games.title.replace('clinch','miss'),games.title.replace('Falcons past Hawks','Falcons lost to Hawks'),
    games.title.replace('Falcons','Sharks').replace('Sharks clinch','Falcons clinch')])
    assert.ok(!accept(roundup,{...games,title}),title)
  assert.ok(!accept(roundup,{...games,url:diary+'games#live'}))
})
test('a dedicated RSS route can rescue an unreachable page, never an untested link or a photo',async()=>{
  const held={...roundup},alt={...games,scope:'reading',imageRestricted:true,review:undefined}
  for(const readable of [true,false]){
    const item={...roundup}
    const result=await planReading({stories:[item],candidates:[alt],now,previous:{rows:[held],since:roundup.publishedAt},holdMs:2*hour,
      check:async pages=>pages.map(page=>page.url===games.url&&readable?{characters:3500,paragraphs:13}:null)})
    assert.equal(result.exported(item),readable)
    assert.equal(result.exported(held),readable)
    assert.deepEqual(item.readingSources,readable?[reference(games)]:undefined)
    assert.equal(item.source,'BBC Sport')
    assert.equal(item.fullText,undefined)
  }
  assert.deepEqual(await screenWire([{...alt,language:'en',summary:'A report from two professional football fixtures'}],[],now),[])
})
test('a warning on the same embassy can have different wording but not a different party or decision',()=>{
  const row=story('BBC News','https://www.bbc.co.uk/news/articles/warning',
    'Baghdad group warns residents near US embassy to move away')
  const event=story('Al Jazeera','https://www.aljazeera.com/news/decision',
    'Security increases as Baghdad group warns people to avoid US embassy')
  const specific={...row,title:row.title.replace('Baghdad group','Baghdad Coalition')}
  const other={...event,title:event.title.replace('Baghdad group','Baghdad Coalition')}
  assert.ok(accept(specific,other))
  for(const title of [other.title.replace('Baghdad','Damascus'),other.title.replace('warns','denies'),
    other.title.replace('avoid','visit'),other.title.replace('US embassy','French consulate')])
    assert.ok(!accept(specific,{...other,title}),title)
})

test('ordinary links survive an RSS rotation only for the original report, while still approved',async()=>{
  const {snapshot}=await import('../edge/front.mjs')
  const item={...runner,readingSources:[{...reference(obituary),summary:'unpublished extra field'}]}
  const previous=snapshot({stories:[item],editionStatus:{homeSince:runner.publishedAt}})
  assert.equal(previous.rows.length,0)
  assert.deepEqual(Object.values(previous.routes),[[reference(obituary)]])
  assert.ok(!JSON.stringify(previous.routes).includes('unpublished'))
  const read=async(patch={},candidates=[],accessible=true,clock=now)=>{
    const main={...runner,...patch}
    await planReading({stories:[main],candidates,previous,now:clock,holdMs:2*hour,
      check:async pages=>pages.map(p=>p.url===obituary.url&&accessible?{characters:1100,paragraphs:5}:null)})
    return main.readingSources
  }
  assert.deepEqual(await read(),[reference(obituary)])
  assert.equal(await read({title:runner.title+' revised'}),undefined)
  assert.equal(await read({summary:'A different report.'}),undefined)
  assert.equal(await read({},[{...obituary,review:{safety:'blocked',sourceStatus:'matched'}}]),undefined)
  assert.equal(await read({},[],false),undefined)
  assert.equal(await read({},[],true,now+6*hour),undefined)
})

test('injury scares must agree on player, team and role, with no conflicting injury or later update',()=>{
  const main=story('BBC Sport','https://www.bbc.co.uk/sport/cricket/articles/one',
    'England captain Taylor suffers injury scare in second Test',
    'England have a concern over Alex Taylor after the captain hurt his knee on the first day.')
  const report=story('The Independent',daily+'captain-b1234567.html',
    'England given Alex Taylor worry as captain suffers bizarre injury against South Africa','',1)
  assert.ok(accept(main,report))
  for(const title of [report.title.replace('Alex','Daniel'),report.title.replace('England','Australia'),
    report.title.replace('captain','spinner'),report.title.replace('bizarre','elbow'),
    'England captain Taylor suffers injury scare in second Test as Alex Wilson watches',
    'England captain Alex Taylor confirms injury to teammate'])
    assert.ok(!accept(main,{...report,title}),title)
  assert.ok(!accept(main,{...report,publishedAt:new Date(now-3*hour-1).toISOString()}))
})

test('a race start needs the identical entrant, course, and phase of the event',()=>{
  const main=story('BBC News','https://www.bbc.co.uk/news/articles/race',
    'Ocean Dawn first out of harbor in annual Sydney to Hobart yacht race')
  const report=story('The Guardian',diary+'racing',
    'Ocean Dawn leads Sydney to Hobart yacht race out of heads as weather passes','',9)
  assert.ok(accept(main,report))
  for(const title of [report.title.replace('Dawn','Wave'),report.title.replace('Sydney','Perth'),
    report.title.replace('leads','wins'),report.title.replace('leads','finishes'),
    report.title.replace('leads','might lead')])
    assert.ok(!accept(main,{...report,title}),title)
})
