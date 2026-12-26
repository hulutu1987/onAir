import {createHash} from 'node:crypto'
import {check} from '../fields.mjs'
import {dismissedIDs,personalize} from './recommendations.mjs'
import {inWindow} from '../feeds/wire.mjs'

// The collector normally delivers a publication every two minutes. Keep the
// current committed edition readable while checking for a missed notification.
// A waking object with an old edition gives the origin a short head start.
// The same refresh still completes in the background and signals a new revision.
export async function refreshForReader(node) {
  const age=Date.now()-Date.parse(node.store.updatedAt)
  if(!Number.isFinite(age)||age>=86_400_000)return node.refresh()
  if(!node.refreshing&&Date.now()<node.nextRead)return
  const pending=node.refresh()
  node.ctx.waitUntil(pending)
  if(age<150_000)return
  let timer
  try {
    await Promise.race([pending,new Promise(resolve=>{timer=setTimeout(resolve,250)})])
  } finally { clearTimeout(timer) }
}

// Provide only identifiers already present in the publisher edition, so a
// reader can retain its exclusions when switching to a read-only replica.
// Never send the reasons, community IDs or another account's reports.
function excluded(store,feed) {
  const visible=new Set(feed.stories.filter(row=>row.kind==='media'&&row.correction?.verdict!=='no').map(row=>row.id))
  const ids=new Set(Object.keys(store.listings).filter(id=>!visible.has(id)))
  const wire=new Set(feed.wire?.map(row=>row.id)),now=Date.now()
  for(const row of store.wire??[]) {
    if(!wire.has(row.id)&&inWindow(row.publishedAt,now))ids.add(row.id)
  }
  return [...ids].filter(id=>/^feed-[a-f0-9]{24}$/.test(id)).sort()
}

export function readerFeedResponse({store,library},req,user,feed,common) {
  // A session may have been invalidated across the preceding asynchronous read.
  check(store.identify(req.headers.authorization)===user&&feed.me.id===user,'Session changed.',401)
  check(feed.updatedAt===store.updatedAt,'The edition changed. Please retry.',503)
  feed.revision=store.revision
  feed.libraryRevision=library.revision(user)
  feed.hiddenMediaIDs=excluded(store,feed)
  // Home and Live keep their shared editions. New clients filter only ordinary lists.
  feed.supportsDismissals=true
  feed.dismissedIDs=dismissedIDs(store.db,user)
  personalize(store.db,user,feed)
  // Hash the actual personalized body. Time alone can expire bulletins,
  // change a supervisor's eligibility or move the daily points window.
  const body=JSON.stringify(feed)
  const tag='"feed-'+createHash('sha256').update(user).update('\0').update(body).digest('hex')+'"'
  const headers={...common,'Cache-Control':'private, no-store',Vary:'Authorization, X-Newsman-Preview',ETag:'W/'+tag}
  const prior=req.headers['if-none-match']
  // Require a concrete validator. The wildcard says nothing about which
  // representation the authenticated app still has in memory.
  if(prior?.split(',').some(value=>value.trim().replace(/^W\//,'')===tag))
    return new Response(null,{status:304,headers})
  return new Response(body,{headers:{...headers,'Content-Type':'application/json'}})
}
