import {randomUUID} from 'node:crypto'
import {check, field} from '../fields.mjs'
import {englishLeads} from '../feeds/rank.mjs'

// The store deployment has its own namespace, secrets and schema. A missing
// ticket on a private deployment must never turn that deployment public.
export const storeEdition = env => env?.PUBLIC_STORE === '1' && env.INSTANCE === 'store-v1'
export const termsVersion = '2026-12-23'
export function publicAccess(method,path,headers) {
  if(path==='/session'&&method==='POST'||path==='/health'&&method==='GET')return
  if(path.startsWith('/media/')&&method==='GET'){
    check(/^\/media\/(?:safe-[0-9a-f]{64}|[0-9a-f-]{36})$/.test(path),'Image unavailable.',404)
    return
  }
  check(/^Bearer [a-zA-Z0-9_-]{43}$/.test(headers.get('Authorization')||''),'Sign in again.',401)
  if((method==='PUT'&&path==='/profile')||(method==='POST'&&
      (['/stories','/links','/videos','/profile'].includes(path)||/^\/stories\/[\w-]+\/(comments|repost)$/.test(path)))){
    check(headers.get('X-OnAir-Consent')===termsVersion,'Review the current terms and allow submission screening before sharing.',428)
  }
}

// A content hash alone must not turn an arbitrary storage object into a
// public cover. Recheck visibility after the asynchronous upstream fetch.
export function canReadCover(db,id){
  return /^safe-[a-f0-9]{64}$/.test(id)&&!!db.prepare(
    "SELECT s.id FROM stories s LEFT JOIN nm_adjustments c ON c.storyID=s.id WHERE s.kind='media' AND s.removed=0 AND json_extract(s.payload,'$.imageURL')=? AND c.verdict IS NOT 'no' AND json_extract(s.payload,'$.review.safety')='passed' LIMIT 1"
  ).get('/media/'+id)
}

export function publishedImage(store,id){
  const row=store.db.prepare("SELECT p.jpeg FROM photos p JOIN stories s ON s.id=p.storyID LEFT JOIN nm_adjustments c ON c.storyID=s.id WHERE p.id=? AND s.kind='original' AND s.removed=0 AND c.verdict IS NOT 'no' AND json_extract(s.payload,'$.review.safety')='passed' UNION ALL SELECT u.avatar FROM users u JOIN profiles f ON f.userID=u.id WHERE u.avatarID=? AND f.status='verified' AND u.approvedContact IS NOT NULL").get(id,id)
  check(row?.jpeg,'Image unavailable.',404)
  return row.jpeg
}

export function initInbox(db) {
  db.exec("CREATE INDEX IF NOT EXISTS release_image_lookup ON stories(json_extract(payload,'$.imageURL')) WHERE kind='media' AND removed=0")
  db.exec("CREATE TABLE IF NOT EXISTS release_inbox (id TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL, message TEXT NOT NULL, created INTEGER NOT NULL) STRICT; CREATE INDEX IF NOT EXISTS release_pending ON release_inbox(created)")
}
const lifetime=30*86400000
export function expireRequests(db,now=Date.now()){
  db.prepare('DELETE FROM release_inbox WHERE created<=?').run(now-lifetime)
  const first=db.prepare('SELECT min(created) AS oldest FROM release_inbox').get()?.oldest
  return first==null?Infinity:first+lifetime
}
export function submitRequest(store,form,bucket,now=Date.now()){
  const {kind,email,message}=form??{}
  check(['support','copyright','deletion'].includes(kind)&&/^[a-f0-9]{64}$/.test(bucket),'Invalid request.')
  const address=field(email,'email',254)
  check(address.length<=254&&/^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(address),'Check your email.')
  const text=field(message,'message',1600,{multiline:true,optional:kind==='deletion'})
  check(text.length<=3200&&!/\b\d{10}\b|(?:^|\s)[A-Za-z0-9_-]{32,}(?:\s|$)/u.test(text),'Do not include credentials.')
  store.limit('contact',bucket,5,600000,now)
  store.limit('contact-mail',address.toLowerCase(),8,86400000,now)
  store.limit('contact-cap','site',100,3600000,now)
  const db=store.db
  expireRequests(db,now)
  check(db.prepare('SELECT count(*) AS n FROM release_inbox').get().n<2000,'Support is busy.',503)
  db.prepare('INSERT INTO release_inbox VALUES(?,?,?,?,?)').run(randomUUID(),kind,address,text,now)
  return {ok:true}
}
export function inbox(db){
  expireRequests(db)
  return db.prepare('SELECT id,kind,email,message,created FROM release_inbox ORDER BY created LIMIT 100').all()
    .map(({created,...r})=>({...r,submittedAt:new Date(created).toISOString()}))
}
export function resolveRequest(db,id){
  check(typeof id==='string'&&db.prepare('DELETE FROM release_inbox WHERE id=?').run(id).changes,'Request unavailable.',404)
  return {ok:true}
}

// The collector's illustrated list can contain other languages when there
// are too few eligible covers. Keep the two rankings independent.
// Keep the global chart intact. Retain the English selections across wire
// refreshes within the same editorial home window while still available.
export function publicNews(items,stamp,previous={},now=Date.now()){
  const current=items.map(item=>({...item}))
  const eligible=current.filter(s=>s.ranking?.language==='en'&&s.review?.safety==='passed'&&
    (s.correction??s.oversight?.correction)?.verdict!=='no'&&
    s.review.sourceStatus==='matched'&&/[A-Za-z]{3}/.test(s.title)&&
    !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]/u.test(s.title)&&
    Date.parse(s.publishedAt)<=now&&now-Date.parse(s.publishedAt)<86400000)
  const prior=s=>stamp&&previous.homeSince===stamp?previous.listings?.[s.id]?.englishRank:null
  const order=s=>prior(s)||10+(s.englishRank||11)
  const pictured=eligible.filter(r=>r.imageURL&&r.imageCredit&&r.imageSourceURL)
  const pool=pictured.length>=10?pictured:eligible
  const preferred=pool.filter(r=>prior(r)||r.englishRank).toSorted((a,b)=>order(a)-order(b))
  const retained=preferred.filter(prior).map(r=>r.id)
  let picks=retained.length===10 ? retained : englishLeads(pool,now,preferred.map(r=>r.id))
  if(retained.length>0 && retained.length<10 && picks.length===10) {
    const slots=new Map(preferred.filter(r=>prior(r)&&picks.includes(r.id)).map(r=>[prior(r),r.id]))
    const additions=picks.filter(id=>!retained.includes(id))
    picks=Array.from({length:10},(_,i)=>slots.get(i+1)??additions.shift())
  }
  // Allow the existing fallback for unusually sparse or entirely non-English editions.
  if(picks.length===10&&(pictured.length>=10||!current.some(r=>r.imageURL)))for(const r of current){
    const index=picks.indexOf(r.id)
    if(index<0)delete r.englishRank
    else r.englishRank=index+1
  }
  return current
}
