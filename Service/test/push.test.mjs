import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {sampleEdition} from './fixtures/sample.mjs'
import {Accounts} from '../community/accounts.mjs'
import {Library} from '../community/library.mjs'
import {PushQueue, pushPreferences} from '../community/push.mjs'
import {topics} from '../fields.mjs'

const now = Date.parse('2026-12-22T14:00:00Z')
const minute = 60_000
const media = sampleEdition()
function story(index, priority = 'breaking', topic = '国际', timestamp = now) {
  const {id, title, source} = media[index]
  return {id, title, source, topic, priority, publishedAt:new Date(timestamp).toISOString()}
}
function phone(platform = 'android', timeZone = 'UTC') {
  const token = platform === 'ios' ? randomUUID().replaceAll('-', '').repeat(2) : 'registration:' + randomUUID()
  return {installation:randomUUID(), enabled:true, platform, environment:platform === 'ios' ? 'sandbox' : 'production',
    token, timeZone}
}
function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = new Accounts(db)
  const library = new Library(store)
  const queue = new PushQueue(store)
  const create = () => store.identify('Bearer ' + store.session().token)
  const user = create(), other = create()
  const register = (p = phone(), owner = user, time = now - minute) => {
    assert.deepEqual(queue.register(owner, p, time), {ok:true})
    return p
  }
  const preferences = (changes, interests = null, owner = user) => {
    const patch = {operationID:randomUUID(), deviceID:randomUUID(), push:{...pushPreferences(null), ...changes}}
    if (interests !== null) patch.topics = interests
    assert.equal(library.patch(owner, patch), true)
  }
  const deliveries = []
  const send = async (device, message) => { deliveries.push({device, message}); return 'sent' }
  return {db, store, library, queue, user, other, register, preferences, deliveries, send}
}

test('notification preferences require explicit booleans, valid times and a set of known topics', () => {
  const defaults = pushPreferences(null)
  assert.deepEqual(defaults, {breaking:true, important:true, topics:[...topics], quiet:false, start:1320, end:420})
  for (const bad of [{quiet:true, start:60, end:60}, {start:1440}, {end:2.5}, {start:-1}, {topics:['bad']},
    {topics:['健康','健康']}, {topics:null}, {timeZone:'UTC'}, {breaking:'true'}, {important:0}, {quiet:1}]) {
    assert.throws(() => pushPreferences({...defaults, ...bad}), {status:400})
  }
  assert.deepEqual(pushPreferences({...defaults, topics:[]}).topics, [])
  assert.throws(() => pushPreferences({}), {status:400})
})

test('linked devices share preferences privately without erasing older settings or leaking tokens', t => {
  const {user, other, library, store, register} = fixture(t)
  const global = store.revision
  const device = register()
  const key = patch => ({operationID:randomUUID(), deviceID:randomUUID(), ...patch})
  const before = library.snapshot(user)
  assert.throws(() => library.patch(user, key({push:{}})), {status:400})
  assert.deepEqual(library.snapshot(user), before)
  const preferences = {...pushPreferences(null), quiet:true, topics:['科技']}
  const operation = key({push:preferences, topics:['财经']})
  assert.equal(library.patch(user, operation), true)
  assert.equal(library.patch(user, operation), false)
  const linked = store.identify('Bearer ' + store.redeem(other, store.issue(user).code, 'test').token)
  library.patch(linked, key({settings:{preferEnglish:false}}))
  library.patch(linked, key({migrate:true, push:pushPreferences(null)}))
  const current = library.snapshot(linked)
  assert.deepEqual(current.push, preferences)
  assert.deepEqual(current.topics, ['财经'])
  assert.deepEqual(current.settings, {preferEnglish:false})
  assert.equal(current.revision, 3)
  assert.ok(!JSON.stringify(current).includes(device.token))
  assert.equal(library.snapshot(other).push, undefined)
  assert.equal(store.revision, global)
})

test('registration is device-specific, validates providers and exposes no tokens in public results', t => {
  const {queue, user, register, other, preferences} = fixture(t)
  const android = register(), apple = register(phone('ios', 'Asia/Shanghai'))
  register(apple)
  assert.deepEqual({...queue.stats()}, {android:1, ios:1, queued:0, sent:0})
  for (const bad of [{token:'short'}, {enabled:'yes'}, {timeZone:'Not/AZone'}, {installation:'bogus'},
    {token:android.token, platform:'ios'}, {environment:'beta'}, {platform:'wrong'}]) {
    assert.throws(() => queue.register(user, {...android, ...bad}), {status:400})
  }
  preferences({breaking:false, important:false, quiet:true, start:0, end:1439})
  const direct = queue.test(user, apple.installation, now)
  assert.equal(direct.device.token, apple.token)
  assert.equal(direct.message.priority, 'test')
  assert.equal(direct.message.notificationTitle, 'onAir · Test notification')
  assert.equal(direct.message.source, 'onAir')
  assert.equal(direct.message.account, user)
  assert.ok(!JSON.stringify(direct.message).includes(apple.token))
  assert.throws(() => queue.test(other, apple.installation), {status:404})
  queue.register(other, {installation:apple.installation, enabled:false})
  assert.equal(queue.stats().ios, 1)
  queue.register(user, {installation:apple.installation, enabled:false})
  assert.throws(() => queue.test(user, apple.installation), {status:404})
})

test('breaking ignores interests, important intersects both sets, and ordinary items never send', async t => {
  const {queue, register, preferences, send, deliveries, user, other} = fixture(t)
  register()
  register(phone('ios'), other)
  preferences({topics:['科学','科技']}, ['科技','财经'])
  preferences({breaking:false}, [], other)
  const wire = [story(0, 'important', '财经'), story(1, 'important', '科技'), story(2, 'important', '科学'),
    {...story(3), token:'untrusted', email:'untrusted'}, story(4, null), {...story(5), kind:'original'}]
  assert.equal(queue.enqueue(wire, now), 2)
  assert.equal(queue.enqueue(wire, now), 0)
  assert.equal(queue.nextTime(), now)
  assert.equal((await queue.drain(send, now)).sent, 2)
  assert.deepEqual(deliveries.map(r => r.message.id), [wire[3].id, wire[1].id])
  for (const {message} of deliveries) {
    assert.equal(message.account, user)
    assert.equal(message.libraryRevision, '1')
    assert.ok(Object.values(message).every(v => typeof v === 'string'))
    assert.ok(!JSON.stringify(message).includes('untrusted'))
    assert.equal(message.title, message.body)
  }
  assert.equal(queue.nextTime(), null)
  assert.equal(queue.stats().sent, 2)
})

test('previously saved alert categories stay explicit while new topics can be enabled on paired phones',async t=>{
  const {queue,register,library,preferences,send,deliveries,user}=fixture(t)
  register()
  register(phone('ios'))
  const legacy=['国际','财经','科技','社会','文化','体育','健康','环境','科学','生活']
  const added=['政治','金融','游戏','加密币','娱乐','动漫']
  preferences({topics:legacy},legacy)
  assert.deepEqual(library.snapshot(user).push.topics,legacy)
  assert.equal(queue.enqueue(added.map((topic,i)=>story(i,'important',topic)),now),0)
  preferences({topics:added},added)
  assert.equal(queue.enqueue([...added,'财经'].map((topic,i)=>story(10+i,'important',topic)),now),added.length*2)
  assert.equal((await queue.drain(send,now)).sent,added.length*2)
  for(const topic of added)assert.equal(deliveries.filter(x=>x.message.topic===topic).length,2)
})

test('quiet hours cross midnight per receiving device and suppressed alerts never replay', async t => {
  const {queue, register, preferences, send, deliveries} = fixture(t)
  const china = register(phone('ios', 'Asia/Shanghai'))
  const utc = register(phone())
  preferences({quiet:true})
  const first = [story(0), story(1, 'important')]
  assert.equal(queue.enqueue(first, now), 2)
  await queue.drain(send, now)
  assert.deepEqual(deliveries.map(x => x.device.token), [utc.token, utc.token])
  preferences({quiet:false})
  assert.equal(queue.enqueue(first, now + minute), 0)
  preferences({quiet:true})
  const morning = now + 9 * 60 * minute
  assert.equal(queue.enqueue([story(2, 'breaking', '生活', morning)], morning), 1)
  await queue.drain(send, morning)
  assert.equal(deliveries.at(-1).device.token, china.token)
})

test('provider storage respects daytime quiet boundaries, fixed-offset phones and a skipped DST hour', async t => {
  const {queue, register, preferences, send, deliveries} = fixture(t)
  register(phone('ios','GMT+03:00'))
  preferences({quiet:true, start:17 * 60 + 1, end:18 * 60})
  const items = [story(0), story(1, 'important')]
  assert.equal(queue.enqueue(items, now), 2)
  await queue.drain((device, message) => message.priority === 'breaking' ? send(device, message) : 'retry', now)
  assert.equal(Date.parse(deliveries[0].message.expiresAt), now + minute)
  assert.equal((await queue.drain(send, now + minute)).dropped, 1)
  const beforeDST = Date.parse('2027-03-14T06:59:00Z')
  const eastern = register(phone('android','America/New_York'))
  preferences({quiet:true, start:180, end:210})
  queue.enqueue([story(2, 'breaking', '生活', beforeDST)], beforeDST)
  await queue.drain(send, beforeDST)
  assert.equal(Date.parse(deliveries.find(x => x.device.token === eastern.token).message.expiresAt), beforeDST + minute)
})

test('recent enrollment skips backlog and escalations do not repeat a previously delivered alert', async t => {
  const {queue, register, preferences, send, deliveries, user, other} = fixture(t)
  register()
  register(phone('ios'), other)
  preferences({}, [], other)
  const first = story(0, 'important')
  const stale = story(1, 'breaking', '体育', now - 20 * minute)
  const predates = story(2, 'breaking', '体育', now - 5 * minute)
  const wire = [first, stale, predates, story(3, null)]
  assert.equal(queue.enqueue(wire, now), 1)
  await queue.drain(send, now)
  assert.equal(deliveries[0].message.account, user)
  const later = now + 45 * minute
  assert.equal(queue.enqueue([story(0), story(3)], later), 3)
  await queue.drain(send, later)
  const received = deliveries.filter(x => x.message.id === first.id)
  assert.deepEqual(received.map(x => x.message.account), [user, other])
  assert.equal(queue.enqueue([first, story(3)], later + minute), 0)
  assert.equal(queue.enqueue([story(0), story(3)], later + 2 * minute), 0)
  assert.equal(queue.enqueue([story(0)], now + 90 * minute), 0)
  assert.equal(queue.stats().sent, 0)
})

test('a breaking update supersedes an important retry without waiting for the backoff timer', async t => {
  const {queue, register, send, deliveries} = fixture(t)
  register()
  assert.equal(queue.enqueue([story(1, 'important')], now), 1)
  assert.equal((await queue.drain(() => 'retry', now)).retry, 1)
  assert.equal(queue.nextTime(), now + 15_000)
  assert.equal(queue.enqueue([story(1)], now + 1_000), 1)
  assert.equal(queue.nextTime(), now + 1_000)
  assert.equal((await queue.drain(send, now + 1_000)).sent, 1)
  assert.equal(deliveries[0].message.priority, 'breaking')
  assert.equal(queue.nextTime(), null)
})

test('synchronized preferences, opt-out, reports, removals and withdrawal are enforced on dispatch', async t => {
  const {queue, user, register, preferences, send, deliveries, store} = fixture(t)
  store.importNews(media.slice(0,10))
  const device = register()
  const wire = [story(0), story(1), story(2), story(3, 'important')]
  assert.equal(queue.enqueue(wire, now), 4)
  store.report(user, wire[0].id, 'Hide')
  store.remove(wire[1].id)
  preferences({}, [])
  assert.equal(queue.enqueue([wire[0], wire[1], wire[3]], now + minute), 0)
  assert.equal((await queue.drain(send, now + minute)).dropped, 4)
  assert.equal(queue.enqueue([...wire, story(4)], now + minute), 1)
  queue.register(user, {installation:device.installation, enabled:false})
  assert.equal(queue.nextTime(), null)
  await queue.drain(send, now + minute)
  assert.equal(deliveries.length, 0)
})

test('device or token movement cannot leak an old account queue, and account deletion cascades', t => {
  const {queue, register, user, other, store} = fixture(t)
  const device = register()
  assert.equal(queue.enqueue([story(0)], now), 1)
  const old = queue.test(user, device.installation).device
  register(device, other)
  assert.equal(queue.invalidate(old), 0)
  assert.equal(queue.nextTime(), null)
  assert.throws(() => queue.test(user, device.installation), {status:404})
  assert.equal(queue.enqueue([story(0), story(1)], now), 1)
  register({...device, installation:randomUUID()}, user)
  assert.equal(queue.stats().android, 1)
  assert.equal(queue.nextTime(), null)
  store.deleteAccount(user)
  assert.equal(queue.stats().android, 0)
})

test('durable retries recover after restart, recheck quiet time and replace a revoked token safely', async t => {
  const {queue, register, preferences, send, store} = fixture(t)
  const device = register()
  preferences({})
  assert.equal(queue.enqueue([story(0)], now), 1)
  assert.equal((await queue.drain(() => { throw Error('network') }, now)).retry, 1)
  const resumed = new PushQueue(store)
  assert.equal(resumed.nextTime(), now + 15_000)
  assert.equal((await resumed.drain(send, now + 14_000)).sent, 0)
  preferences({quiet:true, start:840, end:845})
  assert.equal((await resumed.drain(send, now + 15_000)).dropped, 1)
  preferences({})
  resumed.enqueue([story(1)], now + minute)
  const rotated = {...device, token:phone().token}
  const replace = () => { register(rotated); return 'invalid' }
  assert.equal((await resumed.drain(replace, now + minute)).retry, 1)
  assert.equal((await resumed.drain(() => 'invalid', now + minute + 15_000)).invalid, 1)
  assert.equal(resumed.stats().android, 0)
})

test('concurrent drains do not double-send, leases recover, and work per event is bounded', async t => {
  const {queue, register, send, deliveries, store} = fixture(t)
  register()
  assert.equal(queue.enqueue(Array.from({length:25}, (_, i) => story(i)), now), 25)
  const claimed = queue.claim(now)
  const resumed = new PushQueue(store)
  assert.equal((await resumed.drain(send, now)).sent, 20)
  assert.equal(queue.nextTime(), now)
  await Promise.all([queue.drain(send, now), resumed.drain(send, now)])
  assert.equal(new Set(deliveries.map(x => x.message.id)).size, 24)
  assert.equal(deliveries.length, 24)
  assert.equal(queue.nextTime(), now + minute)
  assert.equal((await queue.drain(send, now + minute)).sent, 1)
  assert.equal(deliveries.at(-1).message.id, claimed.message.id)
  assert.equal(queue.nextTime(), null)
})

test('personal posts cannot enqueue a lock-screen alert even with a stray priority field',t=>{
  const {register,queue,db}=fixture(t)
  register()
  assert.equal(queue.enqueue([{...story(0),voice:{id:story(1).id}}],now),0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM push_items').get().n,0)
})
