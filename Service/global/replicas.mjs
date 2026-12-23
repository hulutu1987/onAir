import {createHash} from 'node:crypto'
import {Buffer} from 'node:buffer'

// Only the private publisher binding can send a committed media envelope.
// No community feed, authorization header, reader uploads or sessions are inputs.
export const regions=['enam','wnam','weur','apac-ne','apac-se','oc']
export const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
export const photoPattern=/^safe-[0-9a-f]{64}$/
export const maxAge=15*60_000
export const usable=(stamp,now)=>Number.isFinite(Date.parse(stamp)) &&
  Date.parse(stamp)<=now+30000 && now-Date.parse(stamp)<maxAge

// The same story appears twice in an edition. Validate both representations,
// including nested source and attribution fields, irrespective of key order.
function sameRecord(a,b) {
  if(a===b)return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
  const keys=Object.keys(a)
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&sameRecord(a[k],b[k]))
}

export function inspect(edition,now=Date.now()) {
  const {updatedAt,digest,payload}=edition??{}
  if(typeof payload!=='string'||Buffer.byteLength(payload)>2500000||
     !usable(updatedAt,now)||hash(payload)!==digest)throw Error('Invalid publication')
  const feed=JSON.parse(payload)
  if(feed.updatedAt!==updatedAt||new Date(updatedAt).toISOString()!==updatedAt ||
     feed.editionOrigin!=='live'||feed.editionStatus?.lastSuccessAt!==updatedAt||
     feed.me?.status!=='guest'||feed.me.id!==''||Object.keys(feed.me).some(k=>!['status','id','points'].includes(k))||
     Object.keys(feed).some(k=>!['updatedAt','editionOrigin','editionStatus','platforms','stories','top','wire','me'].includes(k))||
     !Array.isArray(feed.stories)||feed.stories.length<10||feed.stories.length>160||
     !Array.isArray(feed.top)||feed.top.length!==10||!Array.isArray(feed.wire)||!feed.wire.length)
    throw Error('Not a media edition')
  const home=feed.stories.filter(row=>row?.ranking?.home)
  if(home.length!==10||home.some((row,i)=>!sameRecord(row,feed.top[i])))throw Error('Inconsistent headlines')
  const privateKeys=new Set(['contact','phone','email','comments','pictures','draft','profile','token','library',
    'linkShared','userID','owner','author','submittedBy','forwardedBy','originalID','session','avatar','bookmarks','vote'])
  const checkFields=record=>record&&typeof record==='object'&&!Object.keys(record).some(k=>privateKeys.has(k))
  const media=item=>checkFields(item)&&/^feed-[a-f0-9]{24}$/.test(item?.id) && !item.author && !item.kind &&
    !item.originalID && !item.submittedBy && !item.forwardedBy && !item.owner
  const images=new Set()
  for(const row of [...feed.top,...feed.stories]){
    if(!media(row)||!checkFields(row.review)||(row.ranking&&!checkFields(row.ranking))||
       (row.readingSources && (!Array.isArray(row.readingSources)||!row.readingSources.every(checkFields)))||
       (row.related && !row.related.every(checkFields)) ||row.review?.safety!=='passed'||row.review.sourceStatus!=='matched')throw Error('Not approved')
    if(!row.imageURL)continue
    const id=row.imageURL.slice(7)
    if(!row.imageURL.startsWith('/media/')||!photoPattern.test(id)||!row.imageCredit||!row.imageSourceURL)
      throw Error('Unverified image')
    images.add(id)
  }
  if(!feed.wire.every(media))throw Error('Invalid wire')
  return [...images]
}
export function checkedPhoto(id,bytes){
  if(!photoPattern.test(id)||!bytes||bytes.byteLength>1800000||bytes.byteLength<4)return false
  const data=Buffer.from(bytes)
  return data[0]===255 && data[1]===216 && 'safe-'+hash(data)===id
}

// The current publication, its manifest, and its new photos move together in
// one SQLite transaction. An image that leaves the edition is no longer served.
export class ReplicaStore {
  constructor(storage) {
    this.storage=storage
    this.sql=storage.sql
    this.sql.exec(`CREATE TABLE IF NOT EXISTS head(k INTEGER PRIMARY KEY, stamp TEXT NOT NULL, digest TEXT NOT NULL, ids TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS body(k INTEGER PRIMARY KEY, chunk BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS pictures(id TEXT PRIMARY KEY, jpeg BLOB NOT NULL)`)
  }
  head(){return this.sql.exec('SELECT stamp,digest,ids FROM head WHERE k=1').toArray()[0]}
  status() {
    const head=this.head()
    if(!head)return {updatedAt:null,digest:null,photos:0,missing:[]}
    const have=new Set(this.sql.exec('SELECT id FROM pictures').toArray().map(row=>row.id))
    return {updatedAt:head.stamp,digest:head.digest,photos:have.size,missing:JSON.parse(head.ids).filter(id=>!have.has(id))}
  }
  commit(edition,photos={},now=Date.now()){
    const head=this.head()
    if(head && edition.updatedAt<head.stamp)throw Error('Older publication')
    const fresh=head?.stamp!==edition.updatedAt
    if(!fresh&&head.digest!==edition.digest)throw Error('Conflicting publication')
    const ids=fresh?inspect(edition,now):JSON.parse(head.ids)
    const allowed=new Set(ids)
    const additions=Object.entries(photos).filter(([id])=>allowed.has(id))
    for(const [key,bytes] of additions)if(!checkedPhoto(key,bytes))throw Error('Invalid photo')
    this.storage.transactionSync(()=>{
      if(fresh) {
        this.sql.exec('INSERT OR REPLACE INTO head VALUES (1,?,?,?)',edition.updatedAt,edition.digest,JSON.stringify(ids))
        const bytes=Buffer.from(edition.payload)
        let n=0
        for(let i=0;i<bytes.length;i+=1000000)
          this.sql.exec('INSERT OR REPLACE INTO body VALUES (?,?)',n++,bytes.subarray(i,i+1000000))
        this.sql.exec('DELETE FROM body WHERE k>=?',n)
        this.sql.exec('DELETE FROM pictures WHERE id NOT IN (SELECT value FROM json_each(?))',JSON.stringify(ids))
      }
      for(const [id,bytes] of additions)this.sql.exec('INSERT OR REPLACE INTO pictures VALUES (?,?)',id,bytes)
    })
    return this.status()
  }
  read(key,now=Date.now()){
    const head=this.head()
    if(!head || !usable(head.stamp,now))return null
    const {stamp:updatedAt,digest}=head
    if(key==='version')return {updatedAt,digest}
    if(key==='edition'){
      const payload=Buffer.concat(this.sql.exec('SELECT chunk FROM body ORDER BY k').toArray().map(r=>Buffer.from(r.chunk))).toString()
      if(hash(payload)!==digest){
        // Leave the region empty so the next standby check can seed it again.
        this.sql.exec('DELETE FROM head WHERE k=1')
        throw Error('Damaged publication')
      }
      return {updatedAt,digest,payload}
    }
    if(!photoPattern.test(key)||!JSON.parse(head.ids).includes(key))return null
    const bytes=this.sql.exec('SELECT jpeg FROM pictures WHERE id=?',key).toArray()[0]?.jpeg
    if(!checkedPhoto(key,bytes)){
      if(bytes)this.sql.exec('DELETE FROM pictures WHERE id=?',key)
      return null
    }
    return {updatedAt,digest,bytes}
  }
}
