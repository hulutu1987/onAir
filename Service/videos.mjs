import {randomUUID,createHash} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {check} from './fields.mjs'
import {decodeClip} from './mp4.mjs'

const chunk=256*1024,MB=1024*1024,day=86400000
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
export const clipPath=/^\/videos\/([0-9a-f-]{36})$/
export function setupVideos(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS nm_videos(
      id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      digest TEXT NOT NULL,size INTEGER NOT NULL,duration REAL NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('draft','pending','published','rejected')),
      staged INTEGER,storyID TEXT UNIQUE REFERENCES stories(id) ON DELETE CASCADE,
      submittedAt TEXT,submission TEXT,extra INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX IF NOT EXISTS nm_video_owner ON nm_videos(owner,state,digest);
    CREATE INDEX IF NOT EXISTS nm_video_staged ON nm_videos(staged) WHERE staged IS NOT NULL;
    CREATE TABLE IF NOT EXISTS nm_video_parts(
      id TEXT NOT NULL REFERENCES nm_videos(id) ON DELETE CASCADE,asset INTEGER NOT NULL,part INTEGER NOT NULL,
      bytes BLOB NOT NULL,PRIMARY KEY(id,asset,part)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS nm_video_remove AFTER UPDATE OF removed ON stories WHEN NEW.removed=1 BEGIN
      DELETE FROM nm_videos WHERE storyID=NEW.id;
    END;`)
}
function put(db,id,asset,buf){
  const write=db.prepare('INSERT INTO nm_video_parts VALUES(?,?,?,?)')
  for(let start=0;start<buf.length;start+=chunk)
    write.run(id,asset,start/chunk,buf.subarray(start,start+chunk))
}
function get(db,id,asset,start=0,end=Infinity){
  const first=Math.floor(start/chunk)
  const parts=db.prepare(`SELECT bytes FROM nm_video_parts WHERE id=? AND asset=?
    AND part BETWEEN ? AND ? ORDER BY part`).all(id,asset,first,Number.isFinite(end)?Math.floor(end/chunk):128)
  const bytes=Buffer.concat(parts.map(p=>Buffer.from(p.bytes)))
  return bytes.subarray(start-first*chunk,Number.isFinite(end)?end-first*chunk+1:undefined)
}
export function cleanVideos(db){
  db.prepare("DELETE FROM nm_videos WHERE staged<? AND state IN ('draft','rejected')").run(Date.now()-day)
}
function capacity(db,owner,more){
  const row=db.prepare(`SELECT coalesce(sum(size+extra),0) AS total,
    coalesce(sum(size+extra) FILTER(WHERE owner=? AND state<>'published'),0) AS mine FROM nm_videos`).get(owner)
  check(row.mine+more<=72*MB,'Private video space is full. Remove unused clips or wait for review.',409)
  check(row.total+more<=512*MB,'Video storage is full. Please try later.',507)
}
export function uploadVideo(store,reader,data){
  store.requireCreator(reader)
  const {bytes,duration}=decodeClip(data)
  const hash=createHash('sha256').update(bytes).digest('hex'),db=store.db
  return store.atomic(()=>{
    cleanVideos(db)
    const previous=db.prepare("SELECT id FROM nm_videos WHERE owner=? AND digest=? AND state='draft'").get(reader,hash)
    const id=previous?.id??randomUUID()
    if(previous)db.prepare('UPDATE nm_videos SET staged=? WHERE id=? AND staged IS NOT NULL').run(Date.now(),id)
    else{
      capacity(db,reader,bytes.length)
      db.prepare(`INSERT INTO nm_videos(id,owner,digest,size,duration,state,staged)
        VALUES(?,?,?,?,?,'draft',?)`).run(id,reader,hash,bytes.length,duration,Date.now())
      put(db,id,0,bytes)
    }
    return {id,url:'/videos/'+id}
  })
}
export function ownedClip(db,reader,id){
  const clip=typeof id==='string'&&uuid.test(id)&&db.prepare('SELECT * FROM nm_videos WHERE id=? AND owner=?').get(id,reader)
  check(clip,'Upload the original video and retry.',404)
  return clip
}
export function submitVideo(store,reader,id,draft){
  const db=store.db
  return store.atomic(()=>{
    store.requireCreator(reader)
    const clip=ownedClip(db,reader,id)
    check(clip.state!=='rejected','Video declined. Replace the clip before submitting again.',409)
    check(!db.prepare("SELECT 1 FROM nm_videos WHERE owner=? AND digest=? AND state='pending'").get(reader,clip.digest),
      'This clip has already been submitted for review.',409)
    // A restored draft can share its original media with an approved post.
    // Give its new submission a private copy and a separate review decision.
    if(clip.state==='published'){
      capacity(db,reader,clip.size)
      const copy=randomUUID()
      db.prepare(`INSERT INTO nm_videos(id,owner,digest,size,duration,state,staged)
        VALUES(?,?,?,?,?,'draft',?)`).run(copy,reader,clip.digest,clip.size,clip.duration,Date.now())
      db.prepare('INSERT INTO nm_video_parts SELECT ?,0,part,bytes FROM nm_video_parts WHERE id=? AND asset=0').run(copy,id)
      id=copy
    }
    check(draft.review?.safety==='passed','Publication requires safety review.',422)
    const {images,...fields}=draft, extra=images.reduce((n,x)=>n+x.jpeg.length,0)
    capacity(db,reader,extra)
    const details=JSON.stringify({...fields,captions:images.map(x=>x.caption)})
    db.prepare(`UPDATE nm_videos SET state='pending',submission=?,extra=?,submittedAt=? WHERE id=?`)
      .run(details,extra,new Date().toISOString(),id)
    images.forEach((x,i)=>put(db,id,i+1,x.jpeg))
    return {pendingVideo:true,id}
  })
}
function pending(db,id){
  const row=db.prepare("SELECT * FROM nm_videos WHERE id=? AND state='pending'").get(id)
  check(row,'This submission is no longer pending.',404)
  return row
}
export function inspectSubmission(db,id){
  const row=pending(db,id),{body,title,topic,captions}=JSON.parse(row.submission)
  return {body,title,topic,captions,duration:row.duration,data:get(db,id,0).toString('base64')}
}
export function reviewVideo(store,id,approve){
  const db=store.db,row=pending(db,id)
  if(!approve)return store.atomic(()=>{
    db.prepare("UPDATE nm_videos SET state='rejected',submission=NULL,extra=0 WHERE id=?").run(id)
    db.prepare('DELETE FROM nm_video_parts WHERE id=? AND asset>0').run(id)
    return {ok:true}
  })
  const {captions,...draft}=JSON.parse(row.submission)
  const images=captions.map((caption,i)=>({caption,jpeg:get(db,id,i+1)}))
  const story=store.publish(row.owner,{...draft,images,approvedClip:id})
  return {ok:true,storyID:story.id}
}
export function publishVideo(db,reader,id,story){
  check(db.prepare(`UPDATE nm_videos SET state='published',storyID=?,submission=NULL,extra=0,staged=NULL
    WHERE id=? AND owner=? AND state='pending' RETURNING id`).get(story,id,reader)?.id===id,'Video approval required.',409)
  db.prepare('DELETE FROM nm_video_parts WHERE id=? AND asset>0').run(id)
}
// Withdrawal must not erase the only copy still used by an earlier synced
// draft. Make that copy private again before the normal cleanup trigger runs.
export function preserveDraftClip(db,storyID){
  const row=db.prepare('SELECT id,owner FROM nm_videos WHERE storyID=?').get(storyID)
  if(!row||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='library_state'").get())return
  const keep=db.prepare(`SELECT 1 FROM library_state WHERE owner=? AND json_extract(draft,'$.videoID')=?
    UNION ALL SELECT 1 FROM library_history WHERE owner=? AND json_extract(draft,'$.videoID')=? LIMIT 1`)
    .get(row.owner,row.id,row.owner,row.id)
  if(keep)db.prepare("UPDATE nm_videos SET state='draft',storyID=NULL,submittedAt=NULL WHERE id=?").run(row.id)
}
export function readVideo(store,reader,id,range,head=false){
  const clip=store.db.prepare('SELECT owner,state,storyID,size FROM nm_videos WHERE id=?').get(id)
  check(clip&&(clip.state==='published'||clip.owner===reader),'Video unavailable.',404)
  if(clip.state==='published'){
    const story=store.story(reader,clip.storyID)
    check(story.video?.url==='/videos/'+id&&story.correction?.verdict!=='no','Video unavailable.',404)
  }
  const headers={'Content-Type':'video/mp4','Accept-Ranges':'bytes','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}
  const size=clip.size
  let start=0,end=size-1
  if(range!=null){
    const hit=/^bytes=(\d{0,15})-(\d{0,15})$/.exec(range)
    if(hit?.[1]){
      start=Number(hit[1])
      if(hit[2])end=Math.min(end,Number(hit[2]))
    }else if(hit?.[2])start=Math.max(0,size-Number(hit[2]))
    else start=size
    if(start>end)return {status:416,headers:{...headers,'Content-Range':'bytes */'+size},body:null}
    headers['Content-Range']='bytes '+start+'-'+end+'/'+size
  }
  headers['Content-Length']=String(end-start+1)
  return {status:range!=null?206:200,headers,body:head?null:get(store.db,id,0,start,end)}
}
