import test from 'node:test'
import {strict as assert} from 'node:assert'
import {randomUUID,createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {sampleEdition} from './fixtures/sample.mjs'
import {Accounts} from '../community/accounts.mjs'
import {Library} from '../community/library.mjs'
import {articleID} from '../feeds/parse.mjs'

const hash=b=>createHash('sha256').update(b).digest('hex')
const fixture=t=>{
  const db=new DatabaseSync(':memory:'),store=new Accounts(db),lib=new Library(store)
  t.after(()=>db.close())
  const create=()=>store.identify('Bearer '+store.session().token)
  const user=create(), other=create(),phone=randomUUID(),tablet=randomUUID()
  function apply(fields,deviceID=phone){
    lib.patch(user,{operationID:randomUUID(),deviceID,...fields})
    return lib.snapshot(user)
  }
  return {db,store,lib,user,other,apply,phone,tablet}
}
const draft=(body='  文本\n  with spacing\n',pictures=[])=>({title:'',body,topic:'科技',format:'medium',country:'',autoFormat:false,pictures})
const media=sampleEdition().filter(s=>s.review?.safety==='passed').slice(0,10)
const jpg=Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(800000),Buffer.from([0xff,0xd9])])
const key=hash(jpg)

test('new, paired and unrelated readers have independent library state and revisions',t=>{
  const {user,other,store,lib,apply}=fixture(t)
  const first=lib.snapshot(user)
  assert.deepEqual(first,{supportsPersonalizedNews:true,supportsDismissals:true,dismissedIDs:[],gemmaEditorEnabled:false,revision:0,topics:null,bookmarks:[],settings:{},draft:null,draftVersion:0,history:[]})
  const global=store.revision
  apply({settings:{preferEnglish:false},topics:[],draft:draft(),baseDraftVersion:0})
  const second=store.redeem(other,store.issue(user).code,'test')
  const linked=store.identify('Bearer '+second.token)
  const next=lib.snapshot(linked)
  assert.deepEqual(next.draft,draft())
  assert.deepEqual(next.topics,[])
  assert.equal(next.revision,1)
  assert.equal(store.revision,global)
  assert.deepEqual(lib.snapshot(other),first)
  assert.equal(lib.revision(user),1)
})

test('additional topics round trip in preferences and drafts without changing old selections',t=>{
  const {tablet,apply}=fixture(t)
  const added=['政治','金融','游戏','加密币','娱乐','动漫']
  const old=['国际','财经','科技','社会','文化','体育','健康','环境','科学','生活']
  apply({topics:old})
  assert.deepEqual(apply({migrate:true,topics:[...old,...added]},tablet).topics,old)
  let version=0
  for(const topic of added) {
    const current=apply({topics:[...old,...added],draft:{...draft(),topic},baseDraftVersion:version})
    assert.deepEqual(current.topics,[...old,...added])
    assert.equal(current.draft.topic,topic)
    version=current.draftVersion
  }
})

test('initial migration never overwrites a cloud draft or an explicit topic selection',t=>{
  const {tablet,apply}=fixture(t)
  apply({settings:{preferEnglish:false},topics:['环境'],draft:draft('cloud'),baseDraftVersion:0})
  const next=apply({migrate:true,settings:{preferEnglish:true,autoRefresh:false},topics:['科技'],draft:draft('local'),baseDraftVersion:0},tablet)
  assert.deepEqual(next.topics,['环境'])
  assert.deepEqual(next.settings,{preferEnglish:false,autoRefresh:false})
  assert.equal(next.draft.body,'cloud')
  assert.equal(next.history[0].draft.body,'local')
  const cleared=apply({draft:null,baseDraftVersion:next.draftVersion})
  const migrated=apply({migrate:true,draft:draft('legacy'),baseDraftVersion:0},tablet)
  assert.equal(cleared.draft,null)
  assert.equal(migrated.draft,null)
  assert.equal(migrated.history[0].draft.body,'legacy')
})

test('cross-device changes are recoverable, stale clears are harmless and retries apply once',t=>{
  const {user,lib,tablet,apply}=fixture(t)
  const initial=apply({draft:draft('v1'),baseDraftVersion:0})
  apply({draft:draft('v2'),baseDraftVersion:1})
  const op={operationID:randomUUID(),deviceID:tablet,draft:draft('from offline'),baseDraftVersion:initial.draftVersion}
  assert.ok(lib.patch(user,op))
  assert.equal(lib.snapshot(user).history[0].draft.body,'v2')
  assert.equal(apply({draft:null,baseDraftVersion:1}).draft.body,'from offline')
  const current=apply({draft:draft('v2'),baseDraftVersion:3})
  assert.equal(lib.patch(user,op),false)
  assert.deepEqual(lib.snapshot(user),current)
  for(let i=0;i<8;i++)apply({draft:draft('writer '+i),baseDraftVersion:0})
  assert.deepEqual(lib.snapshot(user).history.map(x=>x.draft.body),['writer 6','writer 5','writer 4','writer 3','writer 2'])
})

test('JPEGs stay private, work across chunks, and remain usable in a conflicting version',t=>{
  const {user,other,db,store,lib,apply,tablet}=fixture(t)
  const body=draft('with photo',[{hash:key,caption:'Sunny'}])
  assert.throws(()=>apply({topics:['社会'],draft:body,baseDraftVersion:0}),{status:409})
  assert.equal(lib.revision(user),0)
  assert.throws(()=>lib.upload(user,hash('invalid'),jpg.toString('base64')),{status:400})
  for(let i=0;i<2;i++)lib.upload(user,key,jpg.toString('base64'))
  assert.equal(db.prepare('SELECT count(*) AS n FROM library_chunks').get().n,2)
  assert.throws(()=>lib.photo(other,key),{status:404})
  assert.throws(()=>lib.patch(other,{operationID:randomUUID(),deviceID:tablet,draft:body,baseDraftVersion:0}),{status:409})
  apply({draft:body,baseDraftVersion:0})
  assert.equal(apply({draft:draft('other'),baseDraftVersion:1},tablet).history[0].draft.pictures[0].caption,'Sunny')
  assert.ok(Buffer.from(lib.photo(user,key).data,'base64').equals(jpg))
  store.deleteAccount(user)
  for(const table of ['library_state','library_photos','library_chunks','library_history','library_operations'])
    assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0)
})

test('draft completion removes unreferenced photos and deleted accounts cannot recover them',t=>{
  const {user,lib,apply}=fixture(t)
  lib.upload(user,key,jpg.toString('base64'))
  apply({draft:draft('',[{hash:key,caption:''}]),baseDraftVersion:0})
  apply({draft:null,baseDraftVersion:1})
  assert.throws(()=>lib.photo(user,key),{status:404})
})

test('saved items are ordered, additive, use authoritative content and obey removal rules',t=>{
  const {user,lib,store,apply}=fixture(t)
  store.importNews(media)
  const [a,b,c]=media
  const one=apply({add:[{...a,title:'Spoof'},b]})
  assert.deepEqual(one.bookmarks.map(s=>s.title),[a.title,b.title])
  const two=apply({add:[c],remove:[b.id]})
  assert.deepEqual(two.bookmarks.map(s=>s.id),[c.id,a.id])
  store.report(user,c.id,'Hide')
  assert.deepEqual(lib.snapshot(user).bookmarks.map(s=>s.id),[a.id])
  store.remove(a.id)
  assert.deepEqual(lib.snapshot(user).bookmarks,[])
})

test('old media bookmarks can be restored privately without injecting public articles or credentials',t=>{
  const {user,lib,store,apply}=fixture(t)
  const row={...media[0],url:'https://www.example.org/old',token:'untrusted'}
  row.id=articleID(row.url)
  const result=apply({add:[row]})
  assert.equal(result.bookmarks[0].id,row.id)
  assert.ok(!('token' in result.bookmarks[0]))
  assert.throws(()=>store.story(user,row.id),{status:404})
  apply({remove:[row.id]})
  assert.equal(lib.snapshot(user).bookmarks.length,0)
})

test('malformed patches and device-local settings roll back without changing the library',t=>{
  const {lib,user,apply}=fixture(t)
  for(const bad of [{settings:{cacheMB:20}},{topics:['bad']},{settings:{showComments:0}},{draft:null},
    {add:[{}]},{operationID:'none'},{draft:draft('x'.repeat(65000)),baseDraftVersion:0}])
    assert.throws(()=>apply(bad),{status:400})
  assert.equal(lib.revision(user),0)
})

test('recovery key rotation, single use, pair invalidation and restoration of the same library',t=>{
  const {store,user,other,apply,lib}=fixture(t)
  apply({draft:draft('private'),baseDraftVersion:0})
  const old=store.recovery(user), key=store.recovery(user).key
  assert.match(key,/^[A-Za-z0-9_-]{32}$/)
  assert.throws(()=>store.recover(other,old.key,'test'),{status:400})
  const code=store.issue(user).code
  const newToken=store.recover(other,key,'test').token
  assert.equal(lib.snapshot(store.identify('Bearer '+newToken)).draft.body,'private')
  assert.throws(()=>store.recover(other,key,'test'),{status:400})
  assert.throws(()=>store.redeem(other,code,'test'),{status:400})
  const last=store.recovery(user).key
  store.deleteAccount(user)
  assert.throws(()=>store.recover(other,last,'test'),{status:400})
})
