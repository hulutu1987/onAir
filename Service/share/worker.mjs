import {render, info, pageHeaders} from './view.mjs'
import {isDocument,documentPage} from './site.mjs'
import {acceptsSupport,submit} from './support.mjs'
export const origin = 'https://onair.example.invalid'
export const packageID = 'com.example.onair'
function apple(env){
  const prefix=env.STORE==='1'?env.APPLE_APP_ID_PREFIX:undefined
  const bundle=env.STORE==='1'?(env.APPLE_BUNDLE_ID||packageID):packageID
  const signed=typeof prefix==='string'&&/^[A-Z0-9]{10}$/.test(prefix)&&
    typeof bundle==='string'&&bundle.length<=255&&/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(bundle)
  return {applinks:{details:signed?[{appIDs:[prefix+'.'+bundle],components:[{'/':'/s/*'}]}]:[]}}
}
function android(env){
  const raw=env.STORE==='1'?env.ANDROID_APP_SIGNING_SHA256:undefined
  if(typeof raw!=='string'||!/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/i.test(raw))return []
  const fingerprint=raw.toUpperCase()
  return [{relation:['delegate_permission/common.handle_all_urls'],target:{
  namespace:'android_app',package_name:packageID,
  sha256_cert_fingerprints:[fingerprint]
  }}]
}
const allowed=/^(?:feed-[a-f0-9]{24}|(?:post|link|share)-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/
const headers={'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store'}
function jpg(body,cache='no-store') {
  return new Response(body,{headers:{...headers,'Content-Type':'image/jpeg','Cache-Control':cache}})
}
const art=()=>Uint8Array.from(atob(__ONAIR_ART__),c=>c.charCodeAt(0))

// This worker is stateless. Store help requests go only to the private binding.
// There is no login or support account here.
export async function serve(request,env,logo=art) {
  const u=new URL(request.url)
  if(u.origin!==origin)return new Response(null,{status:404,headers})
  const head=request.method==='HEAD'
  const path=u.pathname
  const store=env.STORE==='1',form=store&&acceptsSupport(path),post=form&&request.method==='POST'
  if(!post&&!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,
    headers:{...headers,Allow:form?'GET, HEAD, POST':'GET, HEAD'}})
  if(store&&isDocument(path)){
    const nonce=crypto.randomUUID().replaceAll('-','')
    const status=post?await submit(request,env,origin):200
    const ctx={origin,packageID,env,nonce,zh:false}
    return new Response(head?null:documentPage(ctx,path,post?status:null),{status,headers:{
      ...headers,...pageHeaders(nonce,{document:true,form}),
      ...(form&&{'Referrer-Policy':'same-origin'})
    }})
  }
  const relation=path==='/.well-known/assetlinks.json'?android(env):
    (path==='/.well-known/apple-app-site-association'||path==='/apple-app-site-association')?apple(env):null
  if(relation)return new Response(head?null:JSON.stringify(relation),{headers:{
    ...headers,'Content-Type':'application/json','Cache-Control':'public, max-age=300'}})
  if(path==='/eagle.jpg'||path==='/favicon.ico')return jpg(head?null:logo(),'public, max-age=86400')
  const ctx={origin,packageID,env,nonce:crypto.randomUUID().replaceAll('-',''),
    zh:/^zh\b/i.test(request.headers.get('accept-language')||''),
    showInstall:u.searchParams.get('install')==='1'}
  const html=(status,body)=>new Response(head?null:body,{status,headers:{...headers,...pageHeaders(ctx.nonce)}})
  if(path==='/'||path==='/download')return html(200,info(ctx,200))
  const match=/^\/(s|read|cover)\/([a-z0-9-]{1,64})(\.jpg)?$/.exec(path)
  if(!match||!allowed.test(match[2])||(match[1]==='cover')!==!!match[3])return html(404,info(ctx,404))
  const [,mode,id]=match
  try {
    if(mode==='cover'){
      const jpeg=await env.STORIES.getCover(id)
      if(!jpeg||jpeg.byteLength<4||jpeg.byteLength>260000)return new Response(null,{status:404,headers})
      const bytes=new Uint8Array(jpeg)
      if(bytes[0]!==255||bytes[1]!==216)return new Response(null,{status:404,headers})
      return jpg(head?null:bytes)
    }
    const story=await env.STORIES.getStory(id)
    if(!story||story.id!==id||!story.title)return html(404,info(ctx,404))
    return html(200,render(ctx,story))
  } catch {
    return html(503,info(ctx,503))
  }
}
export default {fetch(request,env){return serve(request,env)}}
