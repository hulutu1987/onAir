import {Buffer} from 'node:buffer'
import {createHash} from 'node:crypto'
import {check,topics,formats,maxImageBytes} from '../fields.mjs'
import {dismissedIDs} from './recommendations.mjs'
import {pushPreferences} from './push.mjs'
import {ownedClip} from '../videos.mjs'
import {articleID} from '../feeds/parse.mjs'

const preferenceKeys=new Set(['preferEnglish','autoRefresh','autoTranslate','showComments','enableVoice','showShareTools','personalizedNews'])
const patchKeys=new Set(['operationID','deviceID','topics','settings','push','add','remove','dismiss','restore','draft','baseDraftVersion','migrate'])
const uuid=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
const hashPattern=/^[a-f0-9]{64}$/
const validID=id=>typeof id==='string'&&/^(?:feed|post|share|link)-[\w-]{1,90}$/.test(id)
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)
const day=86400000
const encode=JSON.stringify
const parse=JSON.parse

export function setupLibrary(db){
  db.exec(`
    CREATE TABLE IF NOT EXISTS library_state(
      owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 0, topics TEXT, settings TEXT NOT NULL DEFAULT '{}',
      draftVersion INTEGER NOT NULL DEFAULT 0, draft TEXT, writer TEXT, updatedAt TEXT, push TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS library_saved(
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, storyID TEXT NOT NULL,
      position INTEGER NOT NULL, archive TEXT, PRIMARY KEY(owner, storyID)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS library_dismissed(
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      storyID TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      dismissedAt INTEGER NOT NULL, learn INTEGER NOT NULL CHECK(learn IN (0,1)),
      PRIMARY KEY(owner,storyID)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS recent_dismissals ON library_dismissed(owner,dismissedAt DESC);
    CREATE INDEX IF NOT EXISTS dismissed_story ON library_dismissed(storyID);
    CREATE TABLE IF NOT EXISTS library_history(
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, version INTEGER NOT NULL,
      updatedAt TEXT NOT NULL, draft TEXT NOT NULL, PRIMARY KEY(owner,version)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS library_photos(
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, hash TEXT NOT NULL,
      staged INTEGER, PRIMARY KEY(owner,hash)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS orphan_uploads ON library_photos(staged) WHERE staged IS NOT NULL;
    CREATE TABLE IF NOT EXISTS library_chunks(
      owner TEXT NOT NULL, hash TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL,
      PRIMARY KEY(owner,hash,part),
      FOREIGN KEY(owner,hash) REFERENCES library_photos(owner,hash) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE IF NOT EXISTS library_operations(
      owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(owner,id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS recent_saved ON library_saved(owner,position DESC);
    CREATE INDEX IF NOT EXISTS recent_rated ON nm_ratings(userID,updatedAt DESC);
    CREATE INDEX IF NOT EXISTS recent_discussed ON comments(userID,createdAt DESC);
    CREATE INDEX IF NOT EXISTS recent_reported ON reports(userID,reportedAt DESC);
    CREATE INDEX IF NOT EXISTS recent_reposted ON stories(owner,publishedAt DESC) WHERE kind='repost' AND removed=0;
    CREATE INDEX IF NOT EXISTS library_op_order ON library_operations(owner,revision);
  `)
  if(!db.prepare('PRAGMA table_info(library_state)').all().some(col=>col.name==='push'))
    db.exec('ALTER TABLE library_state ADD COLUMN push TEXT')
}

function text(value,max){
  check(typeof value==='string'&&value.isWellFormed()&&value.length<=max,'Invalid or oversized draft field.')
  return value
}
function manuscript(input){
  // Unfinished drafts may contain whitespace, be over the publication limit,
  // or consist exclusively of photographs. Do not format them on write.
  if(input===null)return null
  check(object(input)&&topics.has(input.topic)&&formats.has(input.format)&&
    typeof input.country==='string'&&/^(?:[A-Z]{2})?$/.test(input.country)&&typeof input.autoFormat==='boolean'&&
    Array.isArray(input.pictures)&&input.pictures.length<=4,'Invalid manuscript.')
  return {title:text(input.title,4096),body:text(input.body,64000),topic:input.topic,format:input.format,
    ...(input.videoID!=null&&{videoID:input.videoID}),
    country:input.country,autoFormat:input.autoFormat,pictures:input.pictures.map(p=>{
      check(object(p)&&typeof p.hash==='string'&&hashPattern.test(p.hash),'Invalid photo reference.')
      return {hash:p.hash,caption:text(p.caption,4096)}
    })}
}
function link(url){
  if(typeof url!=='string'||url.length>4096)return false
  const parsed=URL.parse(url)
  return parsed && parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&!parsed.port
}

// Old private bookmarks may predate this database. Save only a minimal media
// snapshot, never a user-supplied creator story, votes or a contact record.
// It cannot appear in a feed or override an item held by the service.
function legacy(row){
  if(!row.id.startsWith('feed-')||!link(row.url)||articleID(row.url)!==row.id||
    row.review?.safety!=='passed'||row.author||row.originalID||row.forwardedBy||
    row.submittedBy||!topics.has(row.topic)||!Number.isFinite(Date.parse(row.publishedAt)))return null
  const result={id:row.id,kind:'media',url:row.url,topic:row.topic,publishedAt:row.publishedAt,
    title:text(row.title,1024),source:text(row.source,512),region:text(row.region,512),
    summary:text(row.summary,4096),body:text(row.body,32000),pictures:[],
    related:(Array.isArray(row.related)?row.related:[]).filter(r=>link(r?.url)&&
      typeof r.title==='string'&&typeof r.source==='string').slice(0,24)
      .map(({url,title,source})=>({url,title:title.slice(0,1024),source:source.slice(0,512)})),
    review:{safety:'passed',sourceStatus:'unverified',status:'uncertain',reason:'From your saved media archive.'}}
  if(/^\/media\/safe-[a-f0-9]{64}$/.test(row.imageURL)&&link(row.imageSourceURL)&&typeof row.imageCredit==='string')
    Object.assign(result,{imageURL:row.imageURL,imageSourceURL:row.imageSourceURL,imageCredit:row.imageCredit.slice(0,500)})
  for(const key of ['handle','platform','language'])if(typeof row[key]==='string')result[key]=row[key].slice(0,180)
  return encode(result)
}

export class Library {
  constructor(store,gemmaEditorEnabled=false){
    this.gemmaEditorEnabled=gemmaEditorEnabled
    this.store=store
    this.db=store.db
    setupLibrary(this.db)
  }
  revision(user){
    return this.db.prepare('SELECT revision FROM library_state WHERE owner=?').get(user)?.revision??0
  }
  history(user){
    return this.db.prepare('SELECT version,updatedAt,draft FROM library_history WHERE owner=? ORDER BY version DESC')
      .all(user).map(x=>({...x,draft:parse(x.draft)}))
  }
  snapshot(user){
    const row=this.db.prepare('SELECT * FROM library_state WHERE owner=?').get(user)
    const features={supportsPersonalizedNews:true,supportsDismissals:true,gemmaEditorEnabled:this.gemmaEditorEnabled}
    if(!row)return {...features,dismissedIDs:[],revision:0,topics:null,settings:{},bookmarks:[],draftVersion:0,draft:null,history:[]}
    const saved=this.db.prepare(`SELECT l.storyID, CASE WHEN s.id IS NULL THEN l.archive END AS archive
      FROM library_saved l LEFT JOIN stories s ON s.id=l.storyID WHERE l.owner=? ORDER BY l.position DESC`).all(user)
    const visible=this.store.savedStories(user,saved.map(x=>x.storyID))
    const bookmarks=saved.map(s=>visible.get(s.storyID)??(s.archive&&parse(s.archive))).filter(Boolean)
    return {...features,dismissedIDs:dismissedIDs(this.db,user),revision:row.revision,...(row.push ? {push:parse(row.push)} : {}),topics:parse(row.topics),settings:parse(row.settings),
      bookmarks,draftVersion:row.draftVersion,draft:parse(row.draft),history:this.history(user)}
  }
  upload(user,hash,data){
    check(hashPattern.test(hash)&&typeof data==='string'&&data.length<=Math.ceil(maxImageBytes/3)*4,
      'Use a JPEG up to 4 MB.',413)
    const bytes=Buffer.from(data,'base64')
    check(bytes.length>=16&&bytes.length<=maxImageBytes&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&
      bytes.at(-2)===255&&bytes.at(-1)===217&&createHash('sha256').update(bytes).digest('hex')===hash,
      'The photo did not match its fingerprint.')
    const db=this.db
    return this.store.atomic(()=>{
      const now=Date.now()
      db.prepare('DELETE FROM library_photos WHERE staged IS NOT NULL AND staged<?').run(now-day)
      const existing=db.prepare('SELECT staged FROM library_photos WHERE owner=? AND hash=?').get(user,hash)
      if(existing){
        if(existing.staged!=null) db.prepare('UPDATE library_photos SET staged=? WHERE owner=? AND hash=?').run(now,user,hash)
        return {ok:true}
      }
      check(db.prepare('SELECT COUNT(*) AS n FROM library_photos WHERE owner=? AND staged IS NOT NULL').get(user).n<16,
        'Too many unfinished uploads. Finish syncing before adding photos.',429)
      db.prepare('INSERT INTO library_photos VALUES(?,?,?)').run(user,hash,now)
      const insert=db.prepare('INSERT INTO library_chunks VALUES(?,?,?,?)')
      const chunk=768*1024
      for(let i=0;i<bytes.length;i+=chunk)insert.run(user,hash,i/chunk,bytes.subarray(i,i+chunk))
      return {ok:true}
    })
  }
  photo(user,hash){
    const rows=this.db.prepare('SELECT data FROM library_chunks WHERE owner=? AND hash=? ORDER BY part').all(user,hash)
    check(rows.length,'Photo unavailable.',404)
    return {data:Buffer.concat(rows.map(p=>Buffer.from(p.data))).toString('base64')}
  }
  saveBookmarks(user,changes,revision){
    const db=this.db
    const {add=[],remove=[]}=changes
    check(!changes.migrate||remove.length===0,'Migration cannot remove bookmarks.')
    check(Array.isArray(add)&&add.length<=1000&&Array.isArray(remove)&&remove.length<=5000&&remove.every(validID),
      'Invalid bookmark changes.')
    const ids=new Set(remove)
    for(const item of add){
      check(object(item)&&validID(item.id)&&!ids.has(item.id),'Invalid bookmark.')
      ids.add(item.id)
    }
    if(remove.length)db.prepare('DELETE FROM library_saved WHERE owner=? AND storyID IN (SELECT value FROM json_each(?))')
      .run(user,encode(remove))
    if(!add.length)return
    const find=db.prepare('SELECT 1 FROM stories WHERE id=?')
    const insert=db.prepare(changes.migrate?'INSERT OR IGNORE INTO library_saved VALUES(?,?,?,?)':
      `INSERT INTO library_saved VALUES(?,?,?,?) ON CONFLICT(owner,storyID)
        DO UPDATE SET position=excluded.position, archive=excluded.archive`)
    for(const [index,item] of add.entries()){
      const known=find.get(item.id)
      const archive=known?null:legacy(item)
      if(known||archive)insert.run(user,item.id,revision*1000-index,archive)
    }
  }
  changeDismissal(user,row,input){
    const remove='restore' in input
    const id=remove?input.restore:input.dismiss
    check(!input.migrate&&remove!==('dismiss' in input)&&typeof id==='string'&&/^feed-[a-f0-9]{24}$/.test(id),
      'Choose one media article to hide or restore.')
    if(remove){
      this.db.prepare('DELETE FROM library_dismissed WHERE owner=? AND storyID=?').run(user,id)
      return
    }
    // Accept stale offline operations without manufacturing a signal for an
    // unknown, unsafe, corrected or reported story. Retries never renew it.
    const result=this.db.prepare(`INSERT OR IGNORE INTO library_dismissed(owner,storyID,dismissedAt,learn)
      SELECT ?,s.id,?,? FROM stories s LEFT JOIN nm_adjustments a ON a.storyID=s.id
      WHERE s.id=? AND s.kind='media' AND s.removed=0 AND a.verdict IS NOT 'no'
        AND json_extract(s.payload,'$.review.safety')='passed'
        AND NOT EXISTS(SELECT 1 FROM reports WHERE storyID=s.id AND userID=?)
        AND NOT EXISTS(SELECT 1 FROM blocks WHERE blocked=s.owner AND userID=?)`)
      .run(user,Date.now(),Number(parse(row.settings).personalizedNews!==false),id,user,user)
    if(result.changes)this.db.prepare(`DELETE FROM library_dismissed WHERE rowid IN (
      SELECT rowid FROM library_dismissed WHERE owner=? ORDER BY dismissedAt DESC,rowid DESC LIMIT -1 OFFSET 1000)`).run(user)
  }
  saveDraft(user,row,patch){
    const base=patch.baseDraftVersion, writer=patch.deviceID.toLowerCase(), db=this.db
    check(Number.isSafeInteger(base)&&base>=0&&base<=row.draftVersion,'Invalid draft version.')
    const next=manuscript(patch.draft)
    if(next?.videoID!=null)ownedClip(db,user,next.videoID)
    const draft=next===null?null:encode(next)
    // Never erase a newer draft when an offline device clears an older one.
    if((next===null&&(patch.migrate||base!==row.draftVersion))||draft===row.draft)return
    const backupOnly=patch.migrate&&row.draftVersion>0
    for(const pic of next?.pictures??[]){
      check(db.prepare('SELECT 1 FROM library_photos WHERE owner=? AND hash=?').get(user,pic.hash),
        'Upload the original photo and retry.',409)
    }
    if(backupOnly||(row.draft&&next&&(base!==row.draftVersion||writer!==row.writer))){
      db.prepare('INSERT INTO library_history VALUES(?,?,?,?)').run(user,row.draftVersion,
        backupOnly?new Date().toISOString():row.updatedAt,backupOnly?draft:row.draft)
      db.prepare(`DELETE FROM library_history WHERE owner=? AND version NOT IN (
        SELECT version FROM library_history WHERE owner=? ORDER BY version DESC LIMIT 5)`).run(user,user)
    }
    row.draftVersion++
    if(!backupOnly){
      row.draft=draft;row.writer=writer;row.updatedAt=new Date().toISOString()
    }
    const drafts=[parse(row.draft),...this.history(user).map(x=>x.draft)]
    const videos=encode(drafts.map(d=>d?.videoID).filter(Boolean))
    db.prepare(`UPDATE nm_videos SET staged=NULL WHERE owner=? AND staged IS NOT NULL
      AND id IN (SELECT value FROM json_each(?))`).run(user,videos)
    db.prepare(`UPDATE nm_videos SET staged=? WHERE owner=? AND staged IS NULL AND state!='published'
      AND id NOT IN (SELECT value FROM json_each(?))`).run(Date.now(),user,videos)
    const keep=new Set(drafts.flatMap(x=>x?.pictures.map(p=>p.hash)??[]))
    const hashes=encode([...keep])
    db.prepare(`UPDATE library_photos SET staged=NULL WHERE owner=? AND staged IS NOT NULL
      AND hash IN (SELECT value FROM json_each(?))`).run(user,hashes)
    db.prepare(`DELETE FROM library_photos WHERE owner=? AND staged IS NULL
      AND hash NOT IN (SELECT value FROM json_each(?))`).run(user,hashes)
  }
  patch(user,input){
    check(object(input)&&typeof input.operationID==='string'&&uuid.test(input.operationID)&&
      typeof input.deviceID==='string'&&uuid.test(input.deviceID)&&
      (!('migrate' in input)||typeof input.migrate==='boolean')&&Object.keys(input).every(k=>patchKeys.has(k)), 'Invalid library update.')
    const db=this.db, op=input.operationID.toLowerCase()
    return this.store.atomic(()=>{
      if(db.prepare('SELECT 1 FROM library_operations WHERE owner=? AND id=?').get(user,op))return false
      db.prepare('INSERT OR IGNORE INTO library_state(owner) VALUES(?)').run(user)
      const row=db.prepare('SELECT * FROM library_state WHERE owner=?').get(user)
      if('topics' in input){
        check(Array.isArray(input.topics)&&input.topics.length<=topics.size&&input.topics.every(t=>topics.has(t)),'Invalid topics.')
        if(!input.migrate||row.topics==null)row.topics=encode([...new Set(input.topics)])
      }
      if('settings' in input){
        check(object(input.settings)&&Object.entries(input.settings).every(([k,v])=>preferenceKeys.has(k)&&typeof v==='boolean'),
          'Invalid reading preferences.')
        const current=parse(row.settings)
        row.settings=encode(input.migrate?{...input.settings,...current}:{...current,...input.settings})
      }
      if('push' in input){
        check(object(input.push),'Invalid news notification settings.')
        const prefs=pushPreferences(input.push)
        if(!input.migrate||row.push==null)row.push=encode(prefs)
      }
      if('dismiss' in input||'restore' in input)this.changeDismissal(user,row,input)
      this.saveBookmarks(user,input,row.revision+1)
      if('draft' in input)this.saveDraft(user,row,input)
      db.prepare(`UPDATE library_state SET revision=revision+1,topics=?,settings=?,push=?,draftVersion=?,draft=?,writer=?,updatedAt=?
        WHERE owner=?`).run(row.topics,row.settings,row.push,row.draftVersion,row.draft,row.writer,row.updatedAt,user)
      db.prepare('INSERT INTO library_operations VALUES(?,?,?)').run(user,op,row.revision+1)
      if(row.revision%128===0&&row.revision>=2048)
        db.prepare('DELETE FROM library_operations WHERE owner=? AND revision<=?').run(user,row.revision-2048)
      return true
    })
  }
}
