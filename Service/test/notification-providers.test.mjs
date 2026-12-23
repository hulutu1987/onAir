import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {apnsRequest,fcmRequest,classify,Providers} from '../community/providers.mjs'
import {Library} from '../community/library.mjs'
import {Accounts} from '../community/accounts.mjs'
import {pushPreferences} from '../community/push.mjs'

const time=Date.UTC(2026,11,22,21,59,45)
const item={id:'feed-'+'0'.repeat(24),title:'Test bulletin',topic:'科技',account:randomUUID(),
  source:'newsman',libraryRevision:'4',publishedAt:new Date(time).toISOString(),
  body:'Test bulletin',kind:'wire',notificationTitle:'newsman',priority:'breaking',
  expiresAt:new Date(time+15000).toISOString()}

test('FCM uses high priority data for breaking, local filter metadata and the correct package',()=>{
  const device={platform:'android',token:randomUUID()}
  const {message}=fcmRequest(device,item,time)
  assert.equal(message.token,device.token)
  assert.equal(message.notification,undefined)
  assert.deepEqual(message.data,item)
  assert.equal(message.android.restricted_package_name,'com.example.onair')
  assert.equal(message.android.priority,'HIGH')
  assert.equal(message.android.ttl,'15s')
  assert.equal(fcmRequest(device,item,time+15000),null)
  assert.equal(fcmRequest(device,{...item,priority:'important'},time).message.android.priority,'NORMAL')
})

test('APNs uses a visible alert, short delivery window, per-item collapse and separate environments',()=>{
  const device={platform:'ios',token:randomUUID(),environment:'sandbox'}
  const {url,headers,payload}=apnsRequest(device,item,time)
  assert.equal(new URL(url).hostname,'api.sandbox.push.apple.com')
  assert.equal(headers['apns-topic'],'com.example.onair')
  assert.equal(headers['apns-push-type'],'alert')
  assert.equal(headers['apns-priority'],'10')
  assert.equal(headers['apns-collapse-id'],item.id)
  assert.equal(Number(headers['apns-expiration'])*1000,time+15000)
  assert.deepEqual(payload.aps.alert,{title:item.notificationTitle,body:item.body})
  assert.equal(payload.account,item.account)
  assert.equal(payload.aps['interruption-level'],undefined)
  assert.equal(apnsRequest(device,item,time+15000),null)
  assert.equal(new URL(apnsRequest({...device,environment:'production'},item,time).url).hostname,'api.push.apple.com')
})
test('provider failures distinguish unregistered tokens from transient failures and rejected payloads',()=>{
  assert.equal(classify('ios',410,{}),'invalid')
  assert.equal(classify('ios',400,{reason:'BadDeviceToken'}),'invalid')
  assert.equal(classify('android',404,{error:{details:[{errorCode:'UNREGISTERED'}]}}),'invalid')
  assert.equal(classify('android',400,{}),'drop')
  for(const status of [429,500,503])assert.equal(classify('android',status,{}),'retry')
  assert.equal(classify('android',200,{}),'sent')
  assert.equal(new Providers({}).available('ios'),false)
})
test('existing library migrates in place, keeps revision, draft and settings, then accepts preferences',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close())
  const store=new Accounts(db)
  const user=store.identify('Bearer '+store.session().token)
  db.exec("CREATE TABLE library_state(owner TEXT PRIMARY KEY, revision INTEGER, topics TEXT, settings TEXT, draftVersion INTEGER, draft TEXT, writer TEXT, updatedAt TEXT) STRICT")
  db.prepare("INSERT INTO library_state VALUES(?,7,NULL,'{}',1,?,NULL,NULL)").run(user,JSON.stringify({title:'Keep me'}))
  const library=new Library(store)
  assert.equal(library.snapshot(user).revision,7)
  const push={...pushPreferences(null),quiet:true}
  library.patch(user,{push,deviceID:randomUUID(),operationID:randomUUID()})
  const restored=new Library(store).snapshot(user)
  assert.equal(restored.revision,8)
  assert.equal(restored.draft.title,'Keep me')
  assert.deepEqual(restored.push,push)
})
