import {attributedCover} from '../feeds/covers.mjs'
import {articleID} from '../feeds/parse.mjs'
import {publicationTime} from '../feeds/publication.mjs'
import {deniesImages} from '../feeds/publisher-images.mjs'
import {detectPlatform,normalizePostURL} from '../feeds/social.mjs'
import {validWire} from '../feeds/wire.mjs'
import {sourceOf} from '../safety/portable.mjs'
import {topics} from '../fields.mjs'

const day=86_400_000
const mediaID=/^feed-[a-f0-9]{24}$/
const communityID=/^(?:post|link|share)-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const usable=value=>typeof value==='string'&&!!value.trim()
export const shareID=id=>typeof id==='string'&&(mediaID.test(id)||communityID.test(id))

// The wire is a single JSON array replaced in the same transaction as the
// edition. Keep only naturally expired bulletins, never an early withdrawal.
// A resurfacing ID invalidates its old text before any subsequent lookup.
// The collector uses UTC ISO dates. The read path enforces expiry even if
// collection is paused. Neither opening a link nor a bot preview writes a row.
export const archiveSchema=`
  CREATE TABLE IF NOT EXISTS share_wire (
    id TEXT PRIMARY KEY, publishedAt TEXT NOT NULL, item TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS share_wire_time ON share_wire(publishedAt);
  CREATE TRIGGER IF NOT EXISTS share_wire_expiry AFTER UPDATE OF value ON metadata
  WHEN NEW.key='wire' AND json_type(NEW.value)='array' AND json_type(OLD.value)='array'
  BEGIN
    DELETE FROM share_wire WHERE publishedAt<=strftime('%Y-%m-%dT%H:%M:%fZ',
      (SELECT value FROM metadata WHERE key='updatedAt'),'-7 days');
    DELETE FROM share_wire WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(NEW.value));
    INSERT OR REPLACE INTO share_wire(id,publishedAt,item)
      SELECT json_extract(w.value,'$.id'),json_extract(w.value,'$.publishedAt'),w.value
      FROM json_each(OLD.value) w
      WHERE json_extract(w.value,'$.publishedAt')<=strftime('%Y-%m-%dT%H:%M:%fZ',
        (SELECT value FROM metadata WHERE key='updatedAt'),'-1 day')
        AND json_extract(w.value,'$.publishedAt')>strftime('%Y-%m-%dT%H:%M:%fZ',
          (SELECT value FROM metadata WHERE key='updatedAt'),'-7 days')
        AND json_extract(w.value,'$.id') NOT IN (SELECT json_extract(value,'$.id') FROM json_each(NEW.value))
        AND NOT EXISTS (SELECT 1 FROM stories WHERE id=json_extract(w.value,'$.id'));
  END;
`

// Never fall back to a wire copy when a detail row exists, even a tombstone.
// This also prevents the secondary route from bypassing reader-level reports.
export function wireStory(store,id,now=Date.now()){
  if(typeof id!=='string'||!mediaID.test(id)||store.db.prepare('SELECT 1 FROM stories WHERE id=?').get(id))return null
  const row=store.db.prepare(`
    SELECT item FROM share_wire WHERE id=?
    UNION ALL
    SELECT value AS item FROM json_each((SELECT value FROM metadata WHERE key='wire'))
      WHERE json_extract(value,'$.id')=? LIMIT 1`).get(id,id)
  if(!row?.item)return null
  const item=JSON.parse(row.item)
  const stamp=publicationTime(item.publishedAt)
  // A personal post is shareable only while the current edition still
  // includes both the original link and the screened newsroom report.
  if(item.voice){
    const rows=store.wire??[]
    const media=rows.find(row=>row.id===item.voice.id&&!row.voice)
    if(!media||item.id!==id||!rows.some(row=>row.id===id)||
        !validWire([item,media].sort((a,b)=>Date.parse(b.publishedAt)-Date.parse(a.publishedAt)),now))return null
    return item
  }
  // Re-check the complete public wire schema at the original publication
  // instant. The rolling reader's 24-hour cutoff remains unchanged.
  if(item.id!==id||stamp>now||stamp<=now-7*day||!validWire([item],stamp))return null
  return item
}

// No session, user identifiers, unpublished profile fields, avatar URLs,
// uploaded photos, votes or discussion rows enter the public projection.
function resolve(store,id,now){
  if(!shareID(id))return null
  const row=store.db.prepare(`
    SELECT s.kind,s.target,s.removed,item.id,item.kind AS canonical,item.removed AS withdrawn,
      item.publishedAt,item.payload,item.rank,a.publicName AS creator,u.publicName AS sender,
      c.verdict,c.note,c.sourceURL,c.correctedAt
    FROM stories s LEFT JOIN stories item ON item.id=COALESCE(s.target,s.id)
    LEFT JOIN users a ON a.id=item.owner AND a.avatarID IS NOT NULL AND a.approvedContact IS NOT NULL
    LEFT JOIN users u ON u.id=s.owner AND u.avatarID IS NOT NULL AND u.approvedContact IS NOT NULL
    LEFT JOIN nm_adjustments c ON c.storyID=item.id
    WHERE s.id=?`).get(id)
  if(!row){
    const wire=wireStory(store,id,now)
    if(!wire)return null
    const {title,summary,source,publishedAt,url,topic}=wire
    return {story:{id,kind:'wire',title,summary,source,publishedAt,url,topic,language:'en',paragraphs:[],
      author:null,submittedBy:null,forwardedBy:null,correction:null,imageCredit:null}}
  }
  if(row.removed||row.withdrawn||!row.payload||row.verdict==='no'||!shareID(row.id)||
      !(publicationTime(row.publishedAt)<=now))return null
  if(row.target&&(row.kind!=='repost'||!id.startsWith('share-')||!usable(row.sender)))return null
  const data=JSON.parse(row.payload)
  const {title,summary,source,url,topic,review}=data
  if(review?.safety!=='passed'||![title,summary,source].every(usable)||!topics.has(topic))return null
  const media=row.canonical==='media', original=row.canonical==='original'
  if(media){
    if(review.sourceStatus!=='matched'||!usable(url)||row.id!==articleID(url)||sourceOf(data)!=='matched')return null
  }else{
    if(!usable(row.creator))return null
    if(original){
      if(!row.id.startsWith('post-')||review.sourceStatus!=='account'||url!==null||!usable(data.body))return null
    }else if(!row.id.startsWith('link-')||!data.linkShared||!usable(url)||
        normalizePostURL(url)!==url||detectPlatform(url)!==source)return null
  }
  let correction=null
  if(row.verdict==='yes'){
    const link=URL.parse(row.sourceURL)
    if(link?.protocol!=='https:'||link.username||link.password||!usable(row.note)||!Number.isFinite(row.correctedAt))return null
    correction={verdict:'yes',note:row.note,sourceURL:link.href,correctedAt:new Date(row.correctedAt).toISOString()}
  }
  const credit=data.imageCredit
  const cover=media&&row.rank!=null&&(data.imageSourceURL===url ||
    (attributedCover({...data,publishedAt:row.publishedAt}) &&
      data.related.some(ref=>ref.url===data.imageSourceURL && sourceOf(ref)==='matched')))&&usable(credit)&&credit.length<=180&&
    !/[\x00-\x1f<>]|https?:\/\/|^File photo\b/i.test(credit)&&!deniesImages(credit)&&
    /^\/media\/(safe-[a-f0-9]{64})$/.exec(data.imageURL)?.[1]
  const language=media?(source==='Agência Brasil'?'pt':/\p{Script=Han}/u.test(title+summary)?'zh':'en'):null
  return {cover,story:{id,kind:row.kind,title,summary,source,publishedAt:row.publishedAt,url,topic,language,
    author:original?row.creator:null,submittedBy:data.linkShared?row.creator:null,forwardedBy:row.target?row.sender:null,
    paragraphs:original?data.body.split(/(?:\r\n?|\n|\u2029)+/).map(p=>p.trim()).filter(Boolean):[],
    correction,imageCredit:cover?credit:null}}
}

export const publicStory=(store,id,now=Date.now())=>resolve(store,id,now)?.story??null

export async function publicCover(store,id,read){
  const key=resolve(store,id,Date.now())?.cover
  if(!key)return null
  let bytes
  try{bytes=await read(key)}catch{return null}
  // An asynchronous image read can race a withdrawal or a new edition.
  if(resolve(store,id,Date.now())?.cover!==key)return null
  return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)
}
