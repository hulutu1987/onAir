import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {Accounts} from '../community/accounts.mjs'
import {storeEdition,publicAccess,canReadCover,publicNews,initInbox,submitRequest,expireRequests,inbox,resolveRequest,publishedImage,termsVersion} from '../community/release.mjs'
import {administer} from '../community/admin.mjs'

function fixture(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const store=new Accounts(db)
  initInbox(db)
  return store
}
test('store activation is explicit and cannot switch the paired or verification namespace',()=>{
  for(const env of [undefined,{}, {PUBLIC_STORE:'1'}, {INSTANCE:'store-v1'}, {INSTANCE:'live-v1',PUBLIC_STORE:'1'}])assert.equal(storeEdition(env),false)
  assert(storeEdition({INSTANCE:'store-v1',PUBLIC_STORE:'1'}))
})
test('public requests need individual credentials and current publication consent',()=>{
  const headers=new Headers()
  const check=(path,method='GET')=>publicAccess(method,path,headers)
  check('/session','POST')
  check('/health')
  check('/media/safe-'+'0'.repeat(64))
  assert.throws(()=>check('/media/safe-'+'0'.repeat(63)),{status:404})
  for(const path of ['/events','/me','/feed','/library'])assert.throws(()=>check(path),{status:401})
  headers.set('Authorization','Bearer '+'x'.repeat(43))
  check('/feed')
  check('/library','POST')
  check('/account','DELETE')
  for(const path of ['/stories','/links','/profile','/videos','/stories/feed-a/comments','/stories/post-a/repost']){
    const method=path==='/profile'?'PUT':'POST'
    headers.set('X-OnAir-Consent','old')
    assert.throws(()=>check(path,method),{status:428})
    headers.set('X-OnAir-Consent',termsVersion)
    check(path,method)
  }
})
test('both home rankings preserve published summaries, attribution, reading links, and player URLs',t=>{
  const store=fixture(t),date=new Date().toISOString()
  const media=Array.from({length:14},(_,i)=>({
    id:'feed-'+i.toString(16).padStart(24,'0'),source:'Africanews',title:'Archive '+i,topic:'科技',region:'World',
    url:'https://www.africanews.com/'+i,summary:'Brief '+i,body:'Article '+i,score:14-i,
    imageURL:'/media/safe-'+i.toString(16).padStart(64,'0'),imageCredit:'Reporter '+i,
    imageSourceURL:'https://www.africanews.com/'+i,readingSources:[{source:'Source B'}],
    review:{safety:'passed',sourceStatus:'matched'},ranking:{language:'en',home:i<10,version:3},publishedAt:date,
    related:[{title:'Follow-up '+i,source:'Other'}],
    video:{kind:'mp4',source:'Africanews',url:'https://video.euronews.com/mp4/news/clip.mp4'}
  }))
  const rows=publicNews(media,date)
  assert.equal(rows.filter(r=>r.englishRank).length,10)
  for(const [i,row] of rows.entries())for(const key of Object.keys(media[i]))assert.deepEqual(row[key],media[i][key])
  store.importNews(rows,date)
  const id=rows[0].imageURL.slice(7)
  assert(canReadCover(store.db,id))
  assert(!canReadCover(store.db,'safe-'+'c'.repeat(64)))
  store.remove(rows[0].id)
  assert(!canReadCover(store.db,id))
})
test('support inbox accepts only bound requests, throttles, expires, and never deletes the reader with the message',t=>{
  const s=fixture(t),bucket='c'.repeat(64),created=Date.now()
  const profile=s.session(),user=s.identify('Bearer '+profile.token)
  const request={kind:'deletion',email:'review@example.invalid',message:''}
  assert.throws(()=>submitRequest(s,request,'bad'),{status:400})
  assert.throws(()=>submitRequest(s,{...request,message:'0123456789'},bucket),{status:400})
  for(let i=0;i<5;i++)assert(submitRequest(s,request,bucket,created).ok)
  assert.throws(()=>submitRequest(s,request,bucket,created),{status:429})
  const before=inbox(s.db)
  assert.equal(before.length,5)
  assert(resolveRequest(s.db,before[0].id).ok)
  assert.throws(()=>resolveRequest(s.db,before[0].id),{status:404})
  assert.equal(expireRequests(s.db,created+30*86400000),Infinity)
  assert.equal(inbox(s.db).length,0)
  assert.equal(s.me(user).id,user)
})
test('private creator photos are not published through the media endpoint before approval',t=>{
  const s=fixture(t),user=s.identify('Bearer '+s.session().token)
  s.profile(user,{name:'Example Reporter',contact:'reader@example.invalid',jpeg:Buffer.from([0xff,0xd8,0xff,0xd9])})
  const item=administer(s,{action:'list'}).profiles[0]
  assert.throws(()=>publishedImage(s,item.submissionID),{status:404})
  s.review(item.submissionID,true)
  const id=s.me(user).avatarURL.split('/').at(-1)
  assert.equal(publishedImage(s,id).length,4)
  s.deleteAccount(user)
  assert.throws(()=>publishedImage(s,id),{status:404})
})
test('English ranking uses screened English items and the global home flags stay untouched',()=>{
 const now=Date.now(),homeSince=new Date(now-3000000).toISOString()
 const items=Array.from({length:15},(_,i)=>({id:'item-'+i,source:'Outlet '+i,title:i===5?'中文报道':'Report number '+i,
   publishedAt:new Date(now-300000).toISOString(),englishRank:i<10?i+1:undefined,
   ranking:{language:i===2?'zh':'en',home:i<10},review:{safety:'passed',sourceStatus:'matched'}}))
 const result=publicNews(items,homeSince,{},now)
 const ordered=list=>list.filter(v=>v.englishRank).sort((x,y)=>x.englishRank-y.englishRank).map(v=>v.id)
 assert.equal(ordered(result).length,10)
 assert(!result[2].englishRank&&!result[5].englishRank)
 assert.deepEqual(result.map(s=>s.ranking.home),items.map(s=>s.ranking.home))
 const prev={homeSince,listings:Object.fromEntries(result.map(row=>[row.id,{englishRank:row.englishRank}]))}
 assert.deepEqual(ordered(publicNews(items.toReversed(),homeSince,prev,now)),ordered(result))
})
