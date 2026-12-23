import {projectID,firebaseTarget} from '../firebase-target.mjs'
import {Buffer} from 'node:buffer'

const authURL='https://oauth2.googleapis.com/token'
const prefix='https://www.googleapis.com/auth/'
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url')

// Sign only Google's service-account grant for the dedicated collector identity.
// The only stored signing material is a Worker Secret. Never put it in a URL.
export async function accessToken(raw) {
  const identity=JSON.parse(raw)
  if(identity.type!=='service_account' || identity.project_id!==projectID ||
    identity.client_email!=='newsman-collector@'+identity.project_id+'.iam.gserviceaccount.com') throw Error('Collector identity required')
  const now=Math.floor(Date.now()/1000)
  const signed=encode({alg:'RS256',typ:'JWT',kid:identity.private_key_id})+'.'+encode({
    iss:identity.client_email,aud:authURL,scope:prefix+'firebase.database '+prefix+'userinfo.email',
    iat:now-10,exp:now+1200
  })
  const algorithm={name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}
  const der=Buffer.from(identity.private_key.replace(/-----[^-]+-----|\s+/g,''),'base64')
  const key=await crypto.subtle.importKey('pkcs8',der,algorithm,false,['sign'])
  const sig=Buffer.from(await crypto.subtle.sign(algorithm,key,new TextEncoder().encode(signed))).toString('base64url')
  const res=await fetch(authURL,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(10000),
    body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:signed+'.'+sig})})
  if(!res.ok){await res.body?.cancel();throw Error('Authorization '+res.status)}
  const {access_token}=await res.json()
  if(!access_token) throw Error('No database authorization')
  return access_token
}

export function database(env,issue=accessToken) {
  const base=env.NEWSMAN_ENDPOINT
  if(!firebaseTarget(base) || JSON.parse(env.PUBLISHER).project_id!==projectID) throw Error('Unexpected database')
  let grant
  async function send(path,method='GET',data,headers={}) {
    if(path && !/^(?:edge\/[a-zA-Z0-9_-]+|edition(?:\/updatedAt)?)$/.test(path)) throw Error('Invalid path')
    if(path && method!=='GET' && !path.startsWith('edge/')) throw Error('Atomic updates required')
    // Firebase rejects conditional writes combined with print=silent.
    const silent=method!=='GET' && !headers['if-match']
    const href=base+(path?'/'+path:'')+'.json'+(silent?'?print=silent':'')
    grant??=issue(env.PUBLISHER)
    const res=await fetch(href,{
      method,redirect:'manual',signal:AbortSignal.timeout(method==='PATCH'?16000:10000),
      body:data===undefined?undefined:JSON.stringify(data),
      headers:{...headers,Authorization:'Bearer '+await grant,Accept:'application/json','Content-Type':'application/json'}
    })
    if(res.status===412 && headers['if-match']){await res.body?.cancel();return false}
    if(!res.ok) {await res.body?.cancel();throw Error('Database '+res.status)}
    if(method==='GET')return res
    await res.body?.cancel()
    return true
  }
  return {
    get: async path=>(await send(path)).json(),
    put: (path,data)=>send(path,'PUT',data),
    async readTag(path) {
      const r=await send(path,'GET',undefined,{'X-Firebase-ETag':'true'})
      const etag=r.headers.get('etag')
      if(!etag) throw Error('Missing database version')
      return {value:await r.json(),etag}
    },
    cas(path,etag,value) {
      if(!etag||etag==='*') throw Error('Version required')
      return send(path,'PUT',value,{'if-match':etag})
    },
    patch(changes) {
      if(!changes?.edition || Object.keys(changes).some(p=>!/^(?:edition|photos\/safe-[a-f0-9]{64}|channels\/(?:english|global|topic-[a-z]+)|edge\/(?:last|primary|standby|state))$/.test(p)))throw Error('Invalid edition patch')
      return send('','PATCH',changes)
    }
  }
}
