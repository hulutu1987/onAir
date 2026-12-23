// Read-only checks for the public distribution. No reader identity or ticket.
import assert from 'node:assert/strict'
const site='https://onair.example.invalid'
const api='https://onair-api.example.invalid'
async function get(path){
  return fetch(path,{redirect:'error',signal:AbortSignal.timeout(15000)})
}
const result={checkedAt:new Date(),site,api}
const pages=['/privacy','/terms','/support','/copyright','/delete-account','/download']
const [health,feed,web]=await Promise.all([
 get(api+'/health'),get(api+'/feed'),Promise.all(pages.map(async path=>{
   const response=await get(site+path)
   assert.equal(response.status,200,path)
   const html=await response.text()
   assert(response.headers.get('content-security-policy')&&html.includes('mailto:support@example.invalid'),path)
   if(['/support','/copyright','/delete-account'].includes(path))assert(html.includes('<form '),path)
   return path
 }))
])
assert.equal(health.status,200)
assert.equal(feed.status,401)
const {ok,revision,updatedAt}=await health.json()
assert(ok&&Number.isInteger(revision))
console.log(JSON.stringify({...result,healthy:ok,requiresSession:feed.status===401,revision,
  lastLoadedEdition:updatedAt??null,checkedWebPages:web},null,2))
