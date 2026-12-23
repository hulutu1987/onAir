import './fixtures/publisher-runtime.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {articleID} from '../feeds/parse.mjs'
import {prioritizeWire,publicWire,screenWire,validWire} from '../feeds/wire.mjs'

const now=Date.parse('2026-12-22T06:40:00Z')
const minute=60_000
const at=minutes=>new Date(now-minutes*minute).toISOString()
function row(title,minutes=1,source='BBC News'){
  const host=source==='NPR'?'www.npr.org':'www.bbc.co.uk'
  const url='https://'+host+'/news/articles/'+minutes
  return {id:articleID(url),publishedAt:at(minutes),title,source,url,topic:'国际',region:'全球',
    summary:'The local office provided additional details in statement '+minutes+'.'}
}
const urgent=row('Breaking: Search underway for a missing plane near Brisbane')
const museum=row('School opens a new history museum',4)
const earthquake=row('Magnitude 7.3 earthquake strikes near Tokyo')
const tsunami=row('Tsunami warning issued in Tokyo after 7.3 magnitude quake',12,'NPR')
const reviewed=item=>({...item,review:{safety:'passed',sourceStatus:'matched'}})
const labels=rows=>prioritizeWire(rows,now).map(row=>row.priority)

test('explicit alerts become important at 90 minutes and previous labels are never trusted',()=>{
  assert.deepEqual(labels([urgent,row('Just in — City closes its waterfront',89),
    {...urgent,publishedAt:at(90)},{...urgent,publishedAt:at(1439)},{...urgent,publishedAt:at(1440)},
    {...urgent,publishedAt:at(-1)},{...urgent,publishedAt:'invalid'},{...museum,priority:'breaking'}]),
    ['breaking','breaking','important','important',undefined,undefined,undefined,undefined])
  const input=Object.freeze([Object.freeze(urgent),Object.freeze(museum)])
  const marked=prioritizeWire(input,now)
  assert.deepEqual(marked,[{...urgent,priority:'breaking'},museum])
  assert.deepEqual(prioritizeWire(marked,now+90*minute),[{...urgent,priority:'important'},museum])
})

test('a new, high-impact development needs distinct coverage for a derived breaking marker',()=>{
  assert.deepEqual(labels([earthquake]),['important'])
  assert.deepEqual(labels([earthquake,tsunami]),['breaking','breaking'])
  for(const changed of [
    {title:'Tsunami warning issued in Manila after 7.3 magnitude quake'},
    {title:earthquake.title}, {summary:earthquake.summary}, {source:'BBC News'}, {source:'BBC Sport'},
    {publishedAt:at(62)}
  ]) assert.deepEqual(labels([earthquake,{...tsunami,...changed}]),['important','important'])
  assert.deepEqual(labels([{...earthquake,summary:'Reuters reported a quake.'},
    {...tsunami,summary:'Authorities confirmed a warning, Reuters reported.'}]),['important','important'])
  assert.deepEqual(labels([{...earthquake,summary:'Associated Press reported a quake.'},
    {...tsunami,summary:'AP reported a warning.'}]),['important','important'])
  assert.deepEqual(labels([{...earthquake,publishedAt:at(40)},{...tsunami,publishedAt:at(90)}]),['important','important'])
})

test('multiple reports of a summit can be important without becoming a breaking alert',()=>{
  const first=row('Malta hosts Valletta climate summit with Italy')
  const second=row('Italy joins climate summit in Valletta, Malta',10,'NPR')
  assert.deepEqual(labels([first]),[undefined])
  assert.deepEqual(labels([first,second]),['important','important'])
  assert.deepEqual(labels([{...first,source:'NPR'},second]),[undefined,undefined])
})

test('routine coverage, hypothetical warnings, old events and news analysis do not trigger alerts',()=>{
  for(const title of [
    'Breaking down the new interest rates', 'How a magnitude 7.2 earthquake changed the coastline',
    'Breaking: Analysis of the emergency declared in May', 'Earthquake anniversary: 100 dead remembered',
    'Tsunami warning lifted following Alaska earthquake', 'Will the president resign?',
    'A magnitude 7.5 quake could hit the coast', 'Tsunami warning drill held in Tokyo',
    'Breaking: Unconfirmed reports of a 7.5 magnitude quake in Manila',
    'Emergency crews attend local charity event', 'Disaster movie takes top spot at festival'
  ]) assert.equal(labels([row(title)])[0],undefined,title)
  assert.deepEqual(labels([row('Central bank cuts interest rates by half a point'),
    row('US Congress passes a major infrastructure bill'),row('Hundreds of thousands lose power after winter storm')]),
    ['important','important','important'])
})

test('the wire schema accepts older editions and two priority values without opening extra fields',()=>{
  assert.ok(validWire([urgent,museum],now))
  assert.ok(validWire([{...urgent,priority:'breaking'},{...museum,priority:'important'}],now))
  for(const priority of [null,undefined,'urgent','normal','BREAKING','',0,['breaking'],{name:'important'}]){
    assert.equal(validWire([{...urgent,priority}],now),false)
  }
  assert.equal(validWire([{...urgent,priority:'breaking',secret:true}],now),false)
})

test('priority is computed after screening, preserves order, and respects the first publication time',async()=>{
  const marked=publicWire([reviewed(tsunami),reviewed(earthquake),reviewed({...museum,priority:'breaking'})],now)
  assert.deepEqual(marked,[{...earthquake,priority:'breaking'},museum,{...tsunami,priority:'breaking'}])
  assert.ok(validWire(marked,now))
  assert.deepEqual(publicWire([reviewed(earthquake),tsunami],now),[{...earthquake,priority:'important'}])
  const previous=publicWire([reviewed(urgent)],now)
  const later=now+90*minute
  const archive=await screenWire([{...urgent,publishedAt:new Date(later).toISOString(),language:'en'}],previous,later)
  assert.deepEqual(publicWire(archive,later),[{...urgent,priority:'important'}])
})
