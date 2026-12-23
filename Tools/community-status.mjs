// Health check for the private cloud community. Never log access tokens, user IDs or content.
import {readFileSync} from 'node:fs'
const config=name=>readFileSync(new URL('../.build-live/community/'+name,import.meta.url),'utf8').trim()
async function check(){
  const address=process.env.NEWSMAN_COMMUNITY_URL??JSON.parse(config('device.json')).endpoint
  const key=process.env.NEWSMAN_REVIEW_KEY??config('owner.txt')
  if(!/^https:\/\/onair-community\.[a-z0-9-]+\.workers\.dev$/.test(address)||!key)throw Error()
  const get=(path,options)=>fetch(address+path,{...options,redirect:'error',signal:AbortSignal.timeout(20000)})
  const [response,guest]=await Promise.all([
    get('/manage/api',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({action:'status'})}),
    get('/feed')
  ])
  await guest.body?.cancel()
  if(!response.ok||guest.status!==403)throw Error()
  const {updatedAt,revision,accounts,paired,comments,profiles,submissions,media,liveConnections,push,ratings,videos}=await response.json()
  const ageSeconds=Math.round((Date.now()-Date.parse(updatedAt))/1000)
  const healthy=ageSeconds>=-30&&ageSeconds<900&&media>=40&&Number.isInteger(revision)&&Number.isInteger(liveConnections)
  console.log(JSON.stringify({checkedAt:new Date().toISOString(),healthy,updatedAt,ageSeconds,revision,
    accounts,paired,comments,profiles,submissions,media,liveConnections,anonymousDenied:true,ratings,videos,
    push:push&&{android:push.android,ios:push.ios,androidReady:push.androidReady,iosReady:push.iosReady,
      queued:push.queued,sent:push.sent,lastPublication:push.lastPublication,publicationCurrent:push.lastPublication===updatedAt}},null,2))
  if(!healthy)process.exitCode=2
}
check().catch(()=>{console.error('Cloud community could not be verified. Check the deployment and private configuration.');process.exitCode=1})
