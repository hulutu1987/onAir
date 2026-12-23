import test from 'node:test'
import {strict as assert} from 'node:assert'
import {DatabaseSync} from 'node:sqlite'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {Accounts,pairTTL} from '../community/accounts.mjs'
import {administer} from '../community/admin.mjs'
import {DurableDatabase} from '../community/sqlite.mjs'
import {schema} from '../queries.mjs'

function fixture(t){
  const db=new DatabaseSync(':memory:')
  const accounts=new Accounts(db)
  t.after(()=>db.close())
  const start=()=>{const auth='Bearer '+accounts.session().token;return {auth,user:accounts.identify(auth)}}
  return {accounts,db,a:start(),b:start()}
}

test('one-time codes replace older codes, expire and cannot change the original device identity',t=>{
  const {accounts:s,a,b}=fixture(t)
  const first=s.issue(a.user,1000),next=s.issue(a.user,1100)
  assert.match(next.code,/^\d{10}$/)
  assert.equal(Date.parse(next.expiresAt),1100+pairTTL)
  assert.throws(()=>s.redeem(b.user,first.code,'test',1200),{status:400})
  assert.throws(()=>s.redeem(b.user,next.code,'test',1100+pairTTL),{status:400})
  const code=s.issue(a.user).code
  assert.throws(()=>s.redeem(a.user,code,'test'),{status:400})
  const granted=s.redeem(b.user,code,'test')
  assert.throws(()=>s.redeem(b.user,code,'test'),{status:400})
  assert.equal(granted.userID,a.user)
  const linked='Bearer '+granted.token
  assert.equal(s.identify(linked),a.user)
  assert.notEqual(linked,a.auth)
  s.deleteAccount(a.user)
  assert.throws(()=>s.identify(linked),{status:401})
  assert.throws(()=>s.identify(a.auth),{status:401})
  assert.equal(s.identify(b.auth),b.user)
})

test('rate limits survive unsuccessful redemptions and reset after the time window',t=>{
  const {accounts:s,b}=fixture(t)
  for(let i=0;i<6;i++)assert.throws(()=>s.redeem(b.user,'0000000000','client',100),{status:400})
  assert.throws(()=>s.redeem(b.user,'0000000000','client',101),{status:429})
  assert.throws(()=>s.redeem(b.user,'0000000000','client',100+pairTTL),{status:400})
})

test('legacy credentials survive one atomic import and can never be reimported after deletion',t=>{
  const {accounts:s}=fixture(t)
  const token=randomBytes(32).toString('base64url'),row={id:randomUUID(),hash:createHash('sha256').update(token).digest('hex')}
  assert.throws(()=>s.migrate([row,{id:'missing'}]))
  assert.equal(s.countMatching([row]),0)
  assert.equal(s.migrate([row]).imported,1)
  assert.equal(s.identify('Bearer '+token),row.id)
  assert.equal(s.countMatching([row]),1)
  s.deleteAccount(row.id)
  assert.throws(()=>s.migrate([row]),{status:409})
  assert.equal(s.countMatching([row]),0)
})

test('admin queue hides contacts until inspection and a stale application cannot be approved',t=>{
  const {accounts:s,a}=fixture(t)
  const submit=()=>s.profile(a.user,{name:'Reviewer Test',contact:'qa@example.invalid',jpeg:Buffer.from([1,2,3])})
  submit()
  const [item]=administer(s,{action:'list'}).profiles
  assert.ok(!item.contact&&!item.jpeg)
  assert.equal(administer(s,{action:'inspect',id:item.submissionID}).contact,'qa@example.invalid')
  submit()
  assert.throws(()=>administer(s,{action:'approve',id:item.submissionID}),{status:404})
  assert.equal(s.me(a.user).status,'pending')
})

test('storage adapter preserves repeated named bindings, JSON paths and exact byte views',()=>{
  let sent
  const storage={sql:{exec:(query,...args)=>{sent={query,args};return {toArray:()=>[],rowsWritten:1}}}}
  const db=new DurableDatabase(storage)
  const b=Buffer.from([10,20,30,40]).subarray(1,3)
  const out=db.prepare("SELECT $reader,$reader,json_extract($doc,'$.author'),$b").run({reader:'a',doc:'{}',b})
  assert.equal(sent.query,"SELECT ?,?,json_extract(?,'$.author'),?")
  assert.deepEqual(sent.args.slice(0,3),['a','a','{}'])
  assert.deepEqual([...new Uint8Array(sent.args[3])],[20,30])
  assert.equal(out.changes,1)
  assert.ok(schema.includes('REFERENCES users ON DELETE CASCADE'))
})
