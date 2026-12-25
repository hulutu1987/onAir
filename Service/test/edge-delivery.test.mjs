import test from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'

// Run the actual publisher alarm and cron paths without a cloud account.
// Replace the collection boundary so the tests cannot publish a real edition.
async function loadWorker(){
  const stubs=new Map([
    ['cloudflare:workers','export class DurableObject {}'],
    ['./webp_dec.wasm','export default null'],
    ['./publisher.mjs','export async function run({env,role,trigger}) {return env.collect(role,trigger)}']
  ])
  const hooks=registerHooks({resolve(name,context,next){
    if(stubs.has(name)&&context.parentURL.endsWith('/edge/worker.mjs'))
      return {url:'data:text/javascript,'+encodeURIComponent(stubs.get(name)),shortCircuit:true}
    return next(name,context)
  }})
  try{return await import('../edge/worker.mjs')}
  finally{hooks.deregister()}
}
const {Publisher}=await loadWorker()
const updatedAt='2026-01-01T00:00:00.000Z'
const publication={updatedAt,payload:'committed'}
const newPhotos={cover:'jpeg'}
const committed={updatedAt,status:'published',publication,newPhotos}
function fixture(t,results=[committed]){
  const calls=[],warnings=[]
  const publisher=new Publisher()
  const record=key=>(...args)=>{calls.push([key,...args]);return true}
  const storage=new Map()
  publisher.ctx={storage:{put:(k,v)=>storage.set(k,v),get:k=>storage.get(k),setAlarm:()=>{}}}
  publisher.env={
    collect:(...args)=>{record('collect')(...args);return results.shift()},
    ALERTS:{published:record('alerts')},
    STORE_ALERTS:{published:record('store')},
    DISTRIBUTION:{sync:(...args)=>{record('regions')(...args);return 6}}
  }
  t.mock.method(console,'log',()=>{})
  t.mock.method(console,'warn',(...values)=>warnings.push(values))
  return {publisher,calls,warnings,env:publisher.env}
}

test('both APIs receive the committed body once, while only regions receive photos',async t=>{
  const {publisher,calls,warnings}=fixture(t)
  await publisher.tick('primary')
  assert.deepEqual(calls,[
    ['collect','primary','cron'],['alerts',updatedAt,publication],
    ['store',updatedAt,publication],['regions',updatedAt,publication,newPhotos]
  ])
  assert.deepEqual(warnings,[])
})

test('a stalled API cannot delay the other API, replication or the next tick',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {publisher,calls,env,warnings}=fixture(t,[committed,{status:'fresh',updatedAt}])
  const started=Promise.withResolvers()
  const original=env.ALERTS.published
  env.ALERTS.published=()=>new Promise(()=>{})
  const sync=env.DISTRIBUTION.sync
  env.DISTRIBUTION.sync=(...args)=>{started.resolve();return sync(...args)}
  const pending=publisher.tick('primary')
  await started.promise
  assert.deepEqual(calls.map(c=>c[0]),['collect','store','regions'])
  t.mock.timers.tick(20_000)
  await pending
  assert.equal(warnings.length,1)
  env.ALERTS.published=original
  await publisher.alarm()
  assert.deepEqual(calls.slice(-4),[
    ['collect','primary','alarm'],['alerts',updatedAt,undefined],
    ['store',updatedAt,undefined],['regions',updatedAt,undefined,undefined]
  ])
})

test('standby replays the timestamp after rejection without leaking RPC errors',async t=>{
  const {publisher,calls,warnings,env}=fixture(t,[committed,{status:'waiting',updatedAt}])
  const original=env.STORE_ALERTS.published
  env.STORE_ALERTS.published=async()=>{throw Error('private RPC details')}
  env.DISTRIBUTION.sync=()=>{throw Error('private RPC details')}
  env.ALERTS.published=()=>false
  await publisher.tick('primary')
  assert.equal(warnings.length,3)
  assert.doesNotMatch(JSON.stringify(warnings),/private RPC details/)
  env.STORE_ALERTS.published=original
  await publisher.tick('standby')
  assert.deepEqual(calls.slice(-2),[['collect','standby','cron'],['store',updatedAt,undefined]])
})

test('a single API deployment still delivers once and skips uncommitted editions',async t=>{
  const results=['probed','busy','changed','failed'].map(status=>({status,updatedAt}))
  results.push(undefined,{status:'published'},committed)
  const {publisher,env,calls,warnings}=fixture(t,results)
  delete env.STORE_ALERTS
  delete env.DISTRIBUTION
  while(results.length)await publisher.tick('primary')
  assert.deepEqual(calls.filter(c=>c[0]!=='collect'),[['alerts',updatedAt,publication]])
  assert.deepEqual(warnings,[])
})
