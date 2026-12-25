import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {Accounts} from '../community/accounts.mjs'
import {Library} from '../community/library.mjs'
import {PushQueue, pushPreferences} from '../community/push.mjs'
import {readerFeedResponse} from '../community/reader-feed.mjs'
import {route} from '../routes.mjs'
import {rateStory} from '../ratings.mjs'
import {sampleEdition} from './fixtures/sample.mjs'
import {preferences, importantAlerts, personalize} from '../community/recommendations.mjs'
import {valueScore, diversify} from '../community/x-value.mjs'

const now = Date.parse('2026-12-21T13:27:00Z'), day = 86_400_000
const ids = items => items.map(item => item.id)
function fixture(t) {
  t.mock.timers.enable({apis:['Date'], now})
  const db = new DatabaseSync(':memory:'), store = new Accounts(db), library = new Library(store)
  t.after(() => db.close())
  const queue = new PushQueue(store)
  function account() {
    const authorization = 'Bearer ' + store.session().token
    const id = store.identify(authorization)
    return {
      id,
      update(fields) {
        library.patch(id, {operationID:randomUUID(), deviceID:randomUUID(), ...fields})
      },
      async response(tag) {
        const req = {method:'GET', headers:{authorization, 'if-none-match':tag}}
        const feed = await route(store, req, '/feed')
        return readerFeedResponse({store,library},req,id,feed,{})
      },
      async feed() { return (await this.response()).json() },
      connect(platform) {
        queue.register(id, {platform,enabled:true,installation:randomUUID(),timeZone:'UTC',
          environment:platform==='ios'?'sandbox':'production',
          token:platform==='ios'?randomUUID().replaceAll('-','').repeat(2):'registered:'+randomUUID()},now-60_000)
      }
    }
  }
  const media = sampleEdition().slice(0,50)
  const wire = [0,1,3,5,8].map((n,i) => {
    const {id,source,topic,title} = media[n]
    return {id,source,topic,title,priority:i===4?'breaking':'important',publishedAt:new Date(now-i*1000).toISOString()}
  })
  store.importNews(media,new Date(now).toISOString(),{homeSince:new Date(now).toISOString()},wire)
  return {db,store,library,queue,media,wire,a:account(),b:account(),cold:account()}
}

test('additive port applies negative offset, stable pool counts and geometric diversity', () => {
  const weights = {save:2, low:-4}
  assert.equal(valueScore({save:0.5},weights),1.001)
  assert.equal(valueScore({save:0.5,low:1},weights),1/6*0.001)
  assert.equal(valueScore({save:NaN,low:1},weights),0)
  assert.equal(valueScore({},{}),0)
  const pool = ['a','b','a','a','c'].map((publisher,item) => ({publisher,item,score:[4,3,6,4,3][item]}))
  assert.deepEqual(diversify(pool,0.5,0.25),[2,1,4,0,3])
  assert.deepEqual(diversify(pool,1,0),[2,0,3,1,4])
})

test('authenticated feeds separate two readers and preserve both top tens, wire and private validators', async t => {
  const {a,b,cold,store,media,wire} = fixture(t)
  const before = await a.response(), original = await before.json()
  a.update({add:[{id:media[13].id}]})
  rateStory(store,b.id,media[15].id,10)
  const changed = await a.response(before.headers.get('etag'))
  assert.equal(changed.status,200)
  const tech = await changed.json(), sport = await b.feed(), neutral = await cold.feed()
  assert.equal(tech.stories[0].topic,'科技')
  assert.equal(sport.stories[0].topic,'体育')
  assert.deepEqual(ids(neutral.stories),ids(original.stories))
  const english = feed => ids(feed.stories.filter(x=>x.englishRank).sort((x,y)=>x.englishRank-y.englishRank))
  for (const feed of [tech,sport,neutral]) {
    assert.deepEqual(ids(feed.top),ids(original.top))
    assert.deepEqual(english(feed),english(original))
    assert.deepEqual(ids(feed.wire),ids(wire))
    assert.deepEqual(ids(feed.stories).sort(),ids(original.stories).sort())
    assert.equal(JSON.stringify(feed).includes('affinity'),false)
    assert.deepEqual(Object.keys(feed).sort(),Object.keys(original).sort())
  }
  assert.equal((await a.response(changed.headers.get('etag'))).status,304)
  assert.equal((await b.response(changed.headers.get('etag'))).status,200)
})

test('account switch opts out of ranking and filtering, including on a legacy account with no other settings',async t => {
  const {a,cold,db,library,media} = fixture(t)
  assert.equal(library.snapshot(a.id).supportsPersonalizedNews,true)
  a.update({add:[{id:media[13].id}]})
  assert.ok(preferences(db,a.id,now))
  a.update({settings:{personalizedNews:false}})
  assert.equal(preferences(db,a.id,now),null)
  assert.equal(library.snapshot(a.id).settings.personalizedNews,false)
  const feed = await a.feed(), baseline = await cold.feed()
  assert.deepEqual(ids(feed.stories),ids(baseline.stories))
  assert.deepEqual(feed.wire,baseline.wire)
  a.update({settings:{personalizedNews:true}})
  assert.equal((await a.feed()).stories[0].topic,'科技')
  assert.throws(()=>a.update({settings:{personalizedNews:'false'}}))
})

test('mobile and remote important choices agree, with shared devices, quiet time, cold start and escalation',async t => {
  const {a,b,cold,store,media,queue,wire} = fixture(t)
  a.update({add:[{id:media[13].id}]})
  rateStory(store,b.id,media[15].id,10)
  a.connect('ios')
  a.connect('android')
  b.connect('android')
  cold.connect('ios')
  const chosen = feed => ids(feed.wire.filter(s=>s.recommendAlert!==false)).sort()
  const tech = chosen(await a.feed()), sport = chosen(await b.feed())
  assert.ok(tech.includes(wire[2].id) && !tech.includes(wire[3].id))
  assert.ok(sport.includes(wire[3].id) && !sport.includes(wire[2].id))
  assert.equal(queue.enqueue(wire,now),14)
  assert.equal(queue.enqueue(wire,now),0)
  const messages = []
  await queue.drain(async (device,m) => { messages.push({os:device.platform,...m});return 'sent' },now)
  const remote = (account,os) => ids(messages.filter(m=>m.os===os&&m.account===account.id)).sort()
  assert.deepEqual(remote(a,'ios'),tech)
  assert.deepEqual(remote(a,'android'),tech)
  assert.deepEqual(remote(b,'android'),sport)
  assert.deepEqual(remote(cold,'ios'),ids(wire).sort())
  assert.equal(messages.some(m=>'recommendAlert' in m || 'profile' in m),false)
  // A previously filtered important item can still break. Quiet hours win.
  a.update({push:{...pushPreferences(null),quiet:true,start:790,end:820}})
  const upgraded = wire.map((x,i)=>i===3?{...x,priority:'breaking'}:x)
  assert.equal(queue.enqueue(upgraded,now+500),0)
  a.update({push:pushPreferences(null)})
  assert.equal(queue.enqueue(upgraded,now+1000),0)
  assert.equal(queue.enqueue(wire.map((x,i)=>i===1?{...x,priority:'breaking'}:x),now+1500),3)
})

test('selected topics and negative feedback precede alert selection, changing a rating restores eligibility',async t=>{
  const {a,store,db,media,wire,queue} = fixture(t)
  a.connect('ios')
  a.update({topics:['体育','科技'],push:{...pushPreferences(null),topics:['科技','文化']}})
  rateStory(store,a.id,media[13].id,1)
  assert.equal(importantAlerts(wire,preferences(db,a.id,now),now).size,0)
  assert.equal(queue.enqueue(wire,now),1) // breaking only
  rateStory(store,a.id,media[13].id,10)
  assert.deepEqual([...importantAlerts(wire,preferences(db,a.id,now),now)],[wire[2].id])
  assert.equal(queue.enqueue(wire,now),0)
  const feed = await a.feed()
  assert.equal(feed.wire[4].recommendAlert,undefined)
  assert.equal(feed.wire[2].recommendAlert,undefined)
  assert.equal(feed.wire[3].recommendAlert,false)
})

test('signals fade, ignore stale and untrusted inputs, deduplicate comments and honor removals and reports', t=>{
  const {a,db,store,media} = fixture(t)
  const story = media[13], topic = story.topic
  a.update({add:[{id:story.id}]})
  for(let i=0;i<3;i++) db.prepare('INSERT INTO comments(id,storyID,userID,text,createdAt) VALUES(?,?,?,?,?)')
    .run(randomUUID(),story.id,a.id,'private text',new Date(now-i*1000).toISOString())
  db.prepare("INSERT INTO stories(id,kind,owner,target,publishedAt) VALUES(?,'repost',?,?,?)")
    .run('share-'+randomUUID(),a.id,story.id,new Date(now).toISOString())
  const state = time => preferences(db,a.id,time)?.topics.get(topic)
  assert.equal(state(now).comment,1)
  assert.equal(state(now).repost,1)
  assert.equal(state(now+7*day).comment,0.5)
  assert.equal(state(now+31*day),undefined)
  db.prepare("UPDATE stories SET payload=json_set(payload,'$.review.sourceStatus','unknown') WHERE id=?").run(story.id)
  assert.equal(state(now),undefined)
  db.prepare("UPDATE stories SET payload=json_set(payload,'$.review.sourceStatus','matched') WHERE id=?").run(story.id)
  store.report(a.id,story.id,'Hide')
  assert.deepEqual(state(now),{report:1})
  db.prepare('UPDATE stories SET removed=1 WHERE id=?').run(story.id)
  assert.equal(state(now),undefined)
})

test('no change to creator slots, explicit exclusions, unrelated topics or stale wire eligibility',t=>{
  const {a,media,db,wire} = fixture(t)
  a.update({add:[{id:media[13].id}],topics:['科技','体育']})
  const creator = {...media[2],kind:'original'}, corrected = {...media[3],kind:'media',correction:{verdict:'no'}}
  const stories = media.map(item=>({...item,kind:'media'}))
  stories[2]=creator
  stories[3]=corrected
  const feed = {stories,wire}
  personalize(db,a.id,feed,now+16*60_000)
  assert.equal(feed.stories[2],creator)
  assert.equal(feed.stories[3],corrected)
  assert.equal(feed.stories[0],stories[0])
  assert.equal(feed.wire.every(x=>x.priority==='breaking'||x.recommendAlert===false),true)
  assert.equal(wire.some(x=>x.recommendAlert===false),false)
})

test('a burst of bookmarks leaves room for discovery without overriding single-topic choices', async t=>{
  const {a,store} = fixture(t)
  const media = sampleEdition()
  store.importNews(media,new Date(now).toISOString(),{homeSince:new Date(now).toISOString()})
  a.update({add:[13,23,33].map(n=>({id:media[n].id}))})
  const feed = await a.feed()
  assert.equal(feed.stories[0].topic,'科技')
  assert.equal(feed.stories.slice(0,10).filter(item=>item.topic==='科技').length,6)
  assert.deepEqual(ids(feed.stories).sort(),ids(media).sort())
  a.update({topics:['科技']})
  const selected = await a.feed()
  assert.equal(selected.stories.filter(item=>item.topic==='科技').length,16)
  assert.deepEqual(ids(selected.stories.filter(item=>item.topic!=='科技')),ids(media.filter(item=>item.topic!=='科技')))
})
