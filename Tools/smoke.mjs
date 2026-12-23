// In-memory smoke check for a new checkout. No feed requests or disk database.
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {makeServer} from '../Service/server.mjs'
import {Store} from '../Service/store.mjs'

const store = new Store(':memory:')
const server = makeServer(store)
try {
  server.listen(0,'127.0.0.1')
  await once(server, 'listening')
  const base='http://127.0.0.1:'+server.address().port
  const health=await fetch(base+'/health')
  assert.equal(health.status,200)
  assert.equal((await health.json()).ok,true)
  const session=await fetch(base+'/session',{method:'POST'})
  assert.equal(session.status,200)
  const {token}=await session.json()
  assert(token)
  const request=await fetch(base+'/feed',{headers:{authorization:'Bearer '+token}})
  assert.equal(request.status,200)
  const feed=await request.json()
  assert.deepEqual(feed.stories,[])
  assert.deepEqual(feed.top,[])
  console.log('OK · Local API, reader session and empty feed. No external requests.')
} finally {
  server.close()
  store.close()
}
