import {projectID as project} from '../firebase-target.mjs'
import {Buffer} from 'node:buffer'

const oauth='https://oauth2.googleapis.com/token'
const bundle='com.example.onair'
const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url')

// Only server-side bindings are read here. Never log the downstream response,
// registration, signed assertion, or private Worker settings.
async function jwt(key,header,claims){
  const input=b64(header)+'.'+b64(claims)
  const algorithm=header.alg==='ES256'?{name:'ECDSA',namedCurve:'P-256',hash:'SHA-256'}:
    {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}
  const pkcs8=Buffer.from(key.split('-----')[2],'base64')
  const signing=await crypto.subtle.importKey('pkcs8',pkcs8,algorithm,false,['sign'])
  const bytes=await crypto.subtle.sign(algorithm,signing,Buffer.from(input))
  return input+'.'+Buffer.from(bytes).toString('base64url')
}
function post(url,headers,body){
  return fetch(url,{method:'POST',headers,body,redirect:'manual',signal:AbortSignal.timeout(10000)})
}
async function oauthToken(secret,iat,mark){
  mark('config')
  const {client_email,private_key,project_id}=JSON.parse(secret)
  if(project_id!==project||!client_email.endsWith('@'+project+'.iam.gserviceaccount.com'))throw Error('Invalid sender')
  mark('sign')
  const assertion=await jwt(private_key,{alg:'RS256',typ:'JWT'},{iss:client_email,aud:oauth,iat:iat-10,exp:iat+3500,
    scope:'https://www.googleapis.com/auth/firebase.messaging'})
  mark('oauth')
  const res=await post(oauth,{'Content-Type':'application/x-www-form-urlencoded'},
    new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion}).toString())
  if(!res.ok){mark('oauth-'+res.status);await res.body?.cancel();throw Error('FCM authorization unavailable')}
  const {access_token,expires_in}=await res.json()
  if(!access_token||!Number.isFinite(expires_in))throw Error('FCM authorization unavailable')
  return {value:access_token,until:iat+Math.min(3300,expires_in-90)}
}

export function fcmRequest(device,message,now){
  const ttl=Math.floor((Date.parse(message.expiresAt)-now)/1000)
  if(!(ttl>=1))return null
  const priority=message.priority==='important'?'NORMAL':'HIGH'
  return {message:{token:device.token,data:{...message},android:{priority,ttl:Math.min(300,ttl)+'s',restricted_package_name:bundle}}}
}
export function apnsRequest(device,message,now){
  const expiry=Math.floor(Date.parse(message.expiresAt)/1000)
  if(!(expiry*1000>now))return null
  const {notificationTitle,body,...publicFields}=message
  const host=device.environment==='sandbox'?'api.sandbox.push.apple.com':'api.push.apple.com'
  return {url:'https://'+host+'/3/device/'+device.token,headers:{'apns-topic':bundle,'apns-push-type':'alert',
    'apns-priority':'10','apns-expiration':String(expiry),'apns-collapse-id':message.id},
    payload:{...publicFields,aps:{alert:{title:notificationTitle,body},sound:'default','thread-id':'newsman-wire'}}}
}
export function classify(platform,status,body){
  if(status===200)return 'sent'
  if(platform==='ios'){
    if(status===410||body?.reason==='BadDeviceToken')return 'invalid'
  }else{
    const details=body?.error?.details
    if(Array.isArray(details)&&details.some(d=>d.errorCode==='UNREGISTERED'))return 'invalid'
  }
  return status===408||status===429||status>=500||status===401||status===403?'retry':'drop'
}
export class Providers{
  constructor(env){this.env=env}
  available(platform){return platform==='ios'?!!this.env.APNS_SENDER:platform==='android'&&!!this.env.FCM_SENDER}
  async bearer(ios){
    const now=Math.floor(Date.now()/1000)
    if(ios){
      if(!this.apple||this.apple.until<=now){
        const {key,team,kid}=JSON.parse(this.env.APNS_SENDER)
        this.apple={value:await jwt(key,{alg:'ES256',kid},{iss:team,iat:now}),until:now+2700}
      }
      return this.apple.value
    }
    if(!this.android||this.android.until<=now){
      this.creating??=oauthToken(this.env.FCM_SENDER,now,step=>{this.step=step}).finally(()=>{this.creating=null})
      this.android=await this.creating
    }
    return this.android.value
  }
  // Exercise Google OAuth and FCM IAM without posting to a device.
  async verifyAndroid(){
    this.step='start'
    try{
      const token=await this.bearer(false)
      this.step='validation'
      const res=await post('https://fcm.googleapis.com/v1/projects/'+project+'/messages:send',
        {'Content-Type':'application/json',Authorization:'Bearer '+token},
        JSON.stringify({validate_only:true,message:{topic:'newsman-config-validation',data:{kind:'wire'},
          android:{restricted_package_name:bundle,priority:'HIGH',ttl:'30s'}}}))
      await res.body?.cancel()
      return {verified:res.status===200,status:res.status}
    }catch{return {verified:false,step:this.step}}
  }
  async send(device,message){
    if(!this.available(device.platform))return 'drop'
    const ios=device.platform==='ios'
    const bearer=await this.bearer(ios)
    const data=ios?apnsRequest(device,message,Date.now()):fcmRequest(device,message,Date.now())
    if(!data)return 'drop'
    const url=ios?data.url:'https://fcm.googleapis.com/v1/projects/'+project+'/messages:send'
    const result=await post(url,{'Content-Type':'application/json',...data.headers,
      Authorization:(ios?'bearer ':'Bearer ')+bearer},JSON.stringify(ios?data.payload:data))
    const payload=await result.json().catch(()=>null)
    this.last={at:new Date().toISOString(),platform:device.platform,status:result.status,test:message.priority==='test'}
    if(!ios&&result.status===401)this.android=null
    return classify(device.platform,result.status,payload)
  }
}
