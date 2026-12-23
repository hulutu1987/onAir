import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {Accounts} from '../community/accounts.mjs'
import {publicStory,publicCover,wireStory,shareID} from '../community/public-story.mjs'
import {articleID} from '../feeds/parse.mjs'
import {correctStory} from '../supervisors.mjs'

const day=86_400_000,now=Date.now()-60000
const iso=(n=now)=>new Date(n).toISOString()
const review={safety:'passed',sourceStatus:'matched',reason:'internal-review-flag'}
const body='The library reopened on Monday.\r\n\r\nLocal residents can visit the new wings.'
const original={title:'Library reopening',body,topic:'文化',format:'short',
  images:[{jpeg:Buffer.from('secret-upload'),caption:'secret-caption'}],review:{...review,sourceStatus:'account'}}
const photoID='safe-'+'9'.repeat(64)
function bulletin(n,time=now){
  const url='https://www.bbc.co.uk/news/articles/'+n
  return {id:articleID(url),url,summary:'The museum welcomes its first visitors this month.',
    publishedAt:iso(time),source:'BBC News',title:'New museum opens in region '+n,region:'欧洲',topic:'文化'}
}
const media=Array.from({length:10},(_,i)=>{
  const item=bulletin(i)
  return {...item,body:'never-share-this-publisher-body',review,score:10-i,imageCredit:'Photo desk',
    imageSourceURL:item.url,imageURL:'/media/'+photoID}
})
function fixture(t){
  const db=new DatabaseSync(':memory:'),store=new Accounts(db)
  t.after(()=>db.close())
  function member(name){
    const user=store.identify('Bearer '+store.session().token)
    store.profile(user,{name,contact:user+'@example.invalid',jpeg:Buffer.from('secret-avatar')})
    store.review(db.prepare('SELECT submissionID FROM profiles WHERE userID=?').get(user).submissionID,true)
    return user
  }
  const publish=(time=now,wire=[],items=media)=>store.importNews(items,iso(time),{lastSuccessAt:iso(time)},wire)
  return {db,store,member,publish}
}
function edit(db,id,key,value){
  db.prepare("UPDATE stories SET payload=json_set(payload,?,?) WHERE id=?").run('$.'+key,value,id)
}
test('public reader projects credited media only, with no votes, private fields or full publisher text',async t=>{
  const {db,store,publish,member}=fixture(t)
  publish()
  const {id,title,url,summary,publishedAt,source,topic}=media[0]
  for(const bad of [null,undefined,{},[],id+'?',id+'\n','feed-fixture','demo-news','post-x','/stories/'+id]){
    assert.equal(shareID(bad),false)
    assert.equal(publicStory(store,bad),null)
  }
  const expected={id,kind:'media',title,url,summary,publishedAt,source,topic,language:'en',
    author:null,submittedBy:null,forwardedBy:null,correction:null,paragraphs:[],imageCredit:'Photo desk'}
  assert.deepEqual(publicStory(store,id),expected)
  const shared=store.repost(member('Mika Ellis'),id)
  assert.deepEqual(publicStory(store,shared.id),{...expected,id:shared.id,kind:'repost',forwardedBy:'Mika Ellis'})
  const bytes=await publicCover(store,shared.id,key=>{
    assert.equal(key,photoID)
    return Buffer.from('prefix-IMAGE-secret').subarray(7,12)
  })
  assert.ok(bytes instanceof ArrayBuffer)
  assert.equal(Buffer.from(bytes).toString(),'IMAGE')
  publish(now+1000,[],media.map((row,i)=>({...row,...bulletin(i+10)})))
  assert.deepEqual(publicStory(store,id),{...expected,imageCredit:null})
  let called=false
  assert.equal(await publicCover(store,id,()=>{called=true}),null)
  assert.equal(called,false)
  edit(db,id,'source','Another publisher')
  assert.equal(publicStory(store,id),null)
  assert.equal(publicStory(store,shared.id),null)
})

test('unsafe or uncredited previews, image lookup failure and mid-read withdrawal fail closed',async t=>{
  const {db,store,publish}=fixture(t)
  const {id,url}=media[0]
  publish()
  for(const [key,value] of [['imageCredit','File photo · Old collection'],['imageCredit','All rights reserved'],
    ['imageSourceURL',url+'/different'],['imageURL','/media/private-avatar']]){
    edit(db,id,key,value)
    assert.equal(publicStory(store,id).imageCredit,null)
    edit(db,id,key,media[0][key])
  }
  assert.equal(await publicCover(store,id,()=>{throw Error('Photo gone')}),null)
  assert.equal(await publicCover(store,id,async()=>{store.remove(id);return Buffer.from('private')}),null)
  assert.equal(publicStory(store,id),null)
})

test('approved author body, link submissions and reshares have public names only',async t=>{
  const {db,store,member}=fixture(t)
  const owner=member('Avery Ellis'),sender=member('Kai Liu')
  const post=store.publish(owner,original)
  const share=store.repost(sender,post.id)
  store.profile(owner,{name:'Pending Name',contact:'private@example.invalid',jpeg:Buffer.from('unapproved')})
  const page=publicStory(store,share.id)
  assert.equal(page.author,'Avery Ellis')
  assert.equal(page.forwardedBy,'Kai Liu')
  assert.deepEqual(page.paragraphs,body.split('\r\n\r\n'))
  assert.equal(page.url,null)
  assert.equal(page.imageCredit,null)
  assert.doesNotMatch(JSON.stringify(page),/secret-|Pending Name|internal-review-flag|avatar|vote|profile|contact|@example|\bowner\b|photos|pictures|token/i)
  assert.ok(!JSON.stringify(page).includes(owner)&&!JSON.stringify(page).includes(sender))
  let called=false
  assert.equal(await publicCover(store,post.id,()=>{called=true}),null)
  assert.equal(called,false)
  const link=store.shareLink(sender,{title:'Opening day',summary:'Doors open tomorrow',topic:'文化',
    url:'https://x.com/museum/status/123',publishedAt:iso(),platform:'X',handle:'@museum',review:{...review,sourceStatus:'unverified'}})
  const direct=publicStory(store,link.id)
  assert.equal(direct.source,'X')
  assert.equal(direct.submittedBy,'Kai Liu')
  assert.equal(direct.forwardedBy,null)
  assert.equal(direct.author,null)
  assert.deepEqual(direct.paragraphs,[])
  edit(db,link.id,'url','https://example.invalid/')
  assert.equal(publicStory(store,link.id),null)
  db.prepare('UPDATE users SET publicName=NULL WHERE id=?').run(owner)
  assert.equal(publicStory(store,post.id),null)
  assert.equal(publicStory(store,share.id),null)
  store.deleteAccount(owner)
  assert.equal(publicStory(store,post.id),null)
  assert.equal(publicStory(store,share.id),null)
})

test('moderation and editorial verdicts cover the whole repost chain without falling back to wire',t=>{
  const {db,store,publish,member}=fixture(t)
  publish(now,[bulletin(2)])
  const id=media[2].id,share=store.repost(member('Avery Ellis'),id)
  edit(db,id,'review.safety','blocked')
  assert.equal(publicStory(store,id),null)
  assert.equal(publicStory(store,share.id),null)
  assert.equal(wireStory(store,id),null)
  edit(db,id,'review.safety','passed')
  const evidence='https://www.bbc.co.uk/news/articles/verification'
  correctStory(db,share.id,'yes',evidence,'Confirmed by the museum.')
  assert.equal(publicStory(store,id).correction.sourceURL,evidence)
  assert.deepEqual(publicStory(store,id).correction,publicStory(store,share.id).correction)
  correctStory(db,id,'no',evidence,'This date changed.')
  assert.equal(publicStory(store,id),null)
  assert.equal(publicStory(store,share.id),null)
  assert.equal(wireStory(store,id),null)
  store.remove(id)
  assert.equal(publicStory(store,id),null)
  assert.equal(wireStory(store,id),null)
})

test('wire archive retains only normal expiry through day seven, never early withdrawals or stale revisions',t=>{
  const {db,store,publish}=fixture(t)
  const normal=bulletin(21,now-day+100),early=bulletin(22,now-day/2),later=bulletin(23,now)
  publish(now,[later,early,normal])
  assert.deepEqual(wireStory(store,normal.id,now),normal)
  assert.equal(publicStory(store,normal.id,now).kind,'wire')
  publish(now+200,[later])
  assert.equal(store.wire.length,1)
  assert.equal(publicStory(store,early.id,now+200),null)
  assert.deepEqual(wireStory(store,normal.id,now+200),normal)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM share_wire').get().n,1)
  assert.equal(publicStory(store,normal.id,now+6*day+99).title,normal.title)
  assert.equal(publicStory(store,normal.id,now+6*day+100),null)
  const revised={...normal,title:'Updated museum opening',publishedAt:iso(now+300)}
  publish(now+300,[revised,later])
  assert.equal(publicStory(store,normal.id,now+300).title,revised.title)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM share_wire').get().n,0)
  publish(now+400,[later])
  assert.equal(wireStory(store,normal.id,now+400),null)
  publish(now+day,[bulletin(25,now+day)])
  assert.deepEqual(wireStory(store,later.id,now+day),later)
  publish(now+8*day,[bulletin(26,now+8*day)])
  assert.equal(db.prepare('SELECT COUNT(*) n FROM share_wire').get().n,0)
})

test('untrusted wire fields or source mismatch cannot become a public preview',t=>{
  const {store,publish}=fixture(t)
  const row=bulletin(91)
  for(const values of [{contact:'never share'}, {url:'javascript:alert(1)'},{source:'Unknown'},{publishedAt:iso(now+1)}]){
    publish(now,[{...row,...values}])
    assert.equal(wireStory(store,row.id,now),null)
    assert.equal(publicStory(store,row.id,now),null)
  }
})
