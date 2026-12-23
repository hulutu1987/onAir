// Only these three form actions can reach the private support queue.
// Never pass the browser's URL, headers, cookies or other form fields to it.
const forms=new Map([['/support','support'],['/copyright','copyright'],['/delete-account','deletion']])
export const acceptsSupport=path=>forms.has(path)
const maxBytes=24*1024
const controls=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u
const secret=/(?:^|[^A-Za-z0-9_-])(?:[A-Za-z0-9_-]{32}|[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])|(?:^|\D)\d(?:[ \t-]?\d){9}(?!\d)|\b(?:bearer\s+|(?:password|pairing code|recovery key|recovery code)\s*[:=])|[?&](?:token|auth|signature|key|code)=/i
const safe=value=>!controls.test(value)&&!secret.test(value.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,''))

export function emailAddress(value){
  if(typeof value!=='string'||value.length>254||!safe(value))return null
  const [local,domain,extra]=value.split('@')
  if(extra!==undefined||!local||local.length>64||!domain||!domain.includes('.')||
    !/^[a-z0-9_+.'-]+$/i.test(local)||local.includes('..')||local.startsWith('.')||local.endsWith('.')||
    !domain.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)))return null
  return value
}

async function body(request){
  if(!request.body)return ''
  const bytes=new Uint8Array(maxBytes)
  let n=0
  for await(const chunk of request.body){
    if(n+chunk.length>maxBytes)return null
    bytes.set(chunk,n)
    n+=chunk.length
  }
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,n))
}

function reference(value,origin){
  if(!value)return true
  if(value.length<=60&&/^[\p{L}\p{M} .·'’\-]+$/u.test(value)&&/\p{L}/u.test(value))return true
  return value.startsWith(origin)&&/^\/(?:s|read)\/post-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.slice(origin.length))
}

async function abuseBucket(request){
  // Short-lived, day-scoped rate limit only. No IP is sent to the support desk.
  const ip=request.headers.get('cf-connecting-ip')||'unknown'
  const input='onair-form:'+new Date().toISOString().slice(0,10)+':'+ip
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input))
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
}

export async function submit(request,env,origin){
  const u=new URL(request.url),kind=forms.get(u.pathname)
  if(!kind||request.method!=='POST'||env.STORE!=='1'||u.origin!==origin||u.search||
    request.headers.get('origin')!==origin||
    ![null,'same-origin'].includes(request.headers.get('sec-fetch-site')))return 403
  if(!/^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')??''))return 415
  if(Number(request.headers.get('content-length'))>maxBytes)return 413
  let raw
  try {raw=await body(request)}catch{return 400}
  if(raw===null)return 413
  if(!raw||/%(?![\da-f]{2})/i.test(raw))return 400
  const fields=new URLSearchParams(raw)
  for(const key of fields.keys()){
    if(!['email','message','website','confirm'].includes(key)||fields.getAll(key).length!==1)return 400
  }
  if(fields.get('website')||fields.get('confirm')!=='yes')return 400
  const email=emailAddress(fields.get('email')?.trim())
  const message=(fields.get('message')??'').trim().replace(/\r\n?/g,'\n')
  if(!email||!safe(message)||message.length>1600||message.includes('\ufffd')||
    (kind==='deletion'?!reference(message,origin):!message))return 400
  try{
    const result=await env.STORIES.support({kind,email,message},await abuseBucket(request))
    if(result?.ok===true)return 200
    if(result?.status===400||result?.status===429)return result.status
  }catch{}
  return 503
}
