import {storeEdition,publicAccess,canReadCover,publishedImage,initInbox,submitRequest,expireRequests,inbox,resolveRequest} from './release.mjs'
import {DurableObject,WorkerEntrypoint} from 'cloudflare:workers'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {Buffer} from 'node:buffer'
import {readVideo,clipPath,cleanVideos} from '../videos.mjs'
import {sendRatings,pendingRatings} from '../ratings.mjs'
import {route,json} from '../routes.mjs'
import {check,RequestError,withImages} from './inputs.mjs'
import {moderate} from './moderation.mjs'
import {Accounts} from './accounts.mjs'
import {recommendationVersion} from './recommendations.mjs'
import {editWithGemma,gemmaEnabled} from './gemma-editor.mjs'
import {Library} from './library.mjs'
import {PushQueue} from './push.mjs'
import {Providers} from './providers.mjs'
import {DurableDatabase} from './sqlite.mjs'
import {refreshEdition,approvedCover} from './edition.mjs'
import {readerFeedResponse,refreshForReader} from './reader-feed.mjs'
import {publicStory,publicCover,shareID,wireStory} from './public-story.mjs'
import {administer} from './admin.mjs'
import consolePage from './manage.html'
import {photoPath,regionalResponse} from '../global/routing.mjs'

const common={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'X-Frame-Options':'DENY','X-Robots-Tag':'noindex, nofollow'}
const result=(obj,status=200)=>Response.json(obj,{status,headers:common})
const failure=(reason,status)=>result({error:reason},status)
function same(value,expected){
  if(typeof expected!=='string'||expected.length<32||typeof value!=='string')return false
  const a=Buffer.from(value),b=Buffer.from(expected)
  return a.length===b.length&&timingSafeEqual(a,b)
}
function adapt(request){
  return {method:request.method,headers:Object.fromEntries(request.headers),
    async *iterator(){if(request.body)for await(const chunk of request.body)yield chunk}}
}
function owner(request,env){
  const auth=request.headers.get('Authorization')
  return auth?.startsWith('Bearer ')&&same(auth.slice(7),env.OWNER)
}
function reviewPage(){
  const nonce=randomBytes(18).toString('base64')
  return new Response(consolePage.replaceAll('__NONCE__',nonce),{headers:{...common,'Content-Type':'text/html; charset=utf-8',
    'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; img-src data:; media-src blob:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"}})
}
export default {
  async fetch(req,env,ctx){
    try {
      const url=new URL(req.url),path=url.pathname
      if(url.protocol!=='https:'||url.search)return failure('Invalid request.',400)
      if(path==='/manage'&&req.method==='GET')return reviewPage()
      const admin=path==='/manage/api'
      if(admin){
        if(req.method!=='POST'||!owner(req,env))return failure('Reviewer sign-in required.',403)
      }else if(storeEdition(env)){
        if(req.headers.has('Origin')&&req.headers.get('Origin')!==url.origin)return failure('Invalid origin.',403)
        publicAccess(req.method,path,req.headers)
      }else if(!same(req.headers.get('X-Newsman-Preview'),env.CLIENT_TICKET))return failure('Private edition required.',403)
      if(req.headers.has('Origin')&&req.headers.get('Origin')!==url.origin && admin)return failure('Invalid origin.',403)
      if(path!=='/events'&&req.headers.has('Upgrade'))return failure('Invalid request.',400)
      // Only an authorized, immutable publisher cover may skip the account object.
      const photo=req.method==='GET'&&photoPath(path)
      if(photo&&env.REGIONS){
        const response=await regionalResponse(req,env,ctx,photo).catch(()=>null)
        if(response)return response
      }
      const node=env.COMMUNITY.get(env.COMMUNITY.idFromName(env.INSTANCE))
      return await node.fetch(req)
    }catch(error){
      if(error instanceof RequestError)return failure(error.message,error.status)
      return failure('Community service is temporarily unavailable.',503)
    }
  }
}

// Only the collector's service binding can reach this named entrypoint.
// The community independently verifies the committed edition before delivery.
export class WirePublication extends WorkerEntrypoint {
  async published(updatedAt,publication){
    const ns=this.env.COMMUNITY
    return ns.get(ns.idFromName(this.env.INSTANCE)).published(updatedAt,publication)
  }
}

// Only the public reader's private service binding can invoke these two
// methods. This is deliberately separate from the authenticated HTTP API.
export class PublicStory extends WorkerEntrypoint {
  async support(form,bucket){
    if(!storeEdition(this.env))return {ok:false,status:503}
    const ns=this.env.COMMUNITY
    return ns.get(ns.idFromName(this.env.INSTANCE)).support(form,bucket)
  }
  async getStory(id){
    if(!shareID(id))return null
    const ns=this.env.COMMUNITY
    return ns.get(ns.idFromName(this.env.INSTANCE)).getStory(id)
  }
  async getCover(id){
    if(!shareID(id))return null
    const ns=this.env.COMMUNITY
    return ns.get(ns.idFromName(this.env.INSTANCE)).getCover(id)
  }
}

export class Community extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env)
    this.store=new Accounts(new DurableDatabase(ctx.storage))
    this.release=storeEdition(env)
    if(this.release)initInbox(this.store.db)
    this.library=new Library(this.store,gemmaEnabled(env))
    this.push=new PushQueue(this.store)
    this.providers=new Providers(env)
    this.nextRead=0
    this.uploads=0
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping','pong'))
  }
  changed(kind,storyID,account){
    const revision=this.store.advance()
    const msg=JSON.stringify({type:'change',revision,kind,storyID})
    for(const sock of this.ctx.getWebSockets(account)){
      try{sock.send(msg)}catch{}
    }
  }
  notifyLibrary(user,libraryRevision){
    // Only the account's own subscriptions learn about a private edit. Keep
    // the public counter and unrelated users' WebSockets completely untouched.
    const event=JSON.stringify({type:'change',kind:'library',revision:this.store.revision,libraryRevision})
    for(const socket of this.ctx.getWebSockets(user)){
      try{socket.send(event)}catch{}
    }
  }
  async refresh(force=false,publication){
    if(this.refreshing)return this.refreshing
    if(!force&&Date.now()<this.nextRead)return
    this.refreshing=refreshEdition(this.env,this.store,publication).then(changed=>{
      this.nextRead=Date.now()+35000
      if(changed)this.changed('feed')
      if(this.observed!==this.store.updatedAt)this.observeEdition()
    }).catch(()=>{
      this.nextRead=Date.now()+10000
      if(!this.store.updatedAt)throw new RequestError(503,'The live edition is still loading. Please retry shortly.')
    }).finally(()=>{this.refreshing=null})
    return this.refreshing
  }
  observeEdition(){
    const version=this.store.updatedAt
    if(!version||this.observed===version)return
    // enqueue is idempotent even after eviction, withdrawal or a missed RPC.
    this.push.enqueue(this.store.wire??[])
    this.observed=version
    if(this.push.nextTime()!=null)this.ctx.waitUntil(this.flush())
  }
  async flushRatings(){
    if(this.sendingRatings)return this.sendingRatings
    if(!this.env.TRENDS||!pendingRatings(this.store.db))return
    this.sendingRatings=sendRatings(this.store,this.env.TRENDS)
      .catch(()=>false).finally(async()=>{this.sendingRatings=null;await this.reschedule()})
    return this.sendingRatings
  }
  async support(form,bucket){
    if(!this.release)return {ok:false,status:503}
    try{
      const response=submitRequest(this.store,form,bucket)
      await this.reschedule()
      return response
    }catch(e){return {ok:false,status:e instanceof RequestError?e.status:503}}
  }
  async reschedule(){
    const stats=this.push.stats(), now=Date.now()
    const delay=this.ctx.getWebSockets().length?65000:stats.android+stats.ios?300000:Infinity
    const retry=this.env.TRENDS&&pendingRatings(this.store.db)?now+60000:Infinity
    const next=Math.min(now+delay,this.push.nextTime()??Infinity,retry,
      this.release?expireRequests(this.store.db):Infinity)
    if(!Number.isFinite(next))return
    const prior=await this.ctx.storage.getAlarm()
    if(!prior||next<prior)await this.ctx.storage.setAlarm(Math.max(now+500,next))
  }
  async flush(){
    if(this.flushing)return this.flushing
    this.flushing=this.push.drain((device,message)=>this.providers.send(device,message))
      .finally(async()=>{this.flushing=null;await this.reschedule()})
    return this.flushing
  }
  async published(updatedAt,publication){
    check(typeof updatedAt==='string'&&Number.isFinite(Date.parse(updatedAt)),'Invalid edition.')
    if(this.refreshing)await this.refreshing
    if(!this.store.updatedAt||this.store.updatedAt<updatedAt)await this.refresh(true,publication)
    if(!this.store.updatedAt||this.store.updatedAt<updatedAt)return false
    this.observeEdition()
    cleanVideos(this.store.db)
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO metadata VALUES ('pushPublication',?)",updatedAt)
    await this.reschedule()
    return true
  }
  async getStory(id){
    if(!shareID(id))return null
    if(id.startsWith('feed-')&&!(Date.parse(this.store.updatedAt)>Date.now()-120000))await this.refresh()
    return publicStory(this.store,id)
  }
  async getCover(id){
    return publicCover(this.store,id,key=>approvedCover(this.env,key))
  }
  async alarm(){
    try {
      if(this.release){
        expireRequests(this.store.db)
        cleanVideos(this.store.db)
      }
      await this.flushRatings()
      const {android,ios}=this.push.stats()
      if(this.ctx.getWebSockets().length||android+ios)await this.refresh()
      if(this.push.nextTime()!=null)await this.flush()
    }finally{await this.reschedule()}
  }
  async connect(user){
    const wake=await this.ctx.storage.getAlarm()
    if(!wake||wake>Date.now()+65000)await this.ctx.storage.setAlarm(Date.now()+65000)
    check(this.ctx.getWebSockets(user).length<24,'Too many active connections.',429)
    if(this.release)check(this.ctx.getWebSockets().length<1000,'Connection limit reached.',429)
    const [client,socket]=Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(socket,[user])
    socket.send(JSON.stringify({type:'hello',revision:this.store.revision,libraryRevision:this.library.revision(user)}))
    return new Response(null,{status:101,webSocket:client})
  }
  webSocketMessage(sock,data){
    if(data==='ping')sock.send('pong')
    else sock.close(1008,'Notifications only')
  }
  webSocketClose(socket,code){try{socket.close(code===1000?1000:1001)}catch{}}
  webSocketError(socket){try{socket.close(1011)}catch{}}
  async fetch(request) {
    const req=adapt(request), {method}=req, {pathname:path}=new URL(request.url)
    const store=this.store, ip=req.headers['cf-connecting-ip']??'unknown'
    let busy=false
    try {
      if(path==='/manage/api'){
        check(owner(request,this.env)&&method==='POST','Access denied.',403)
        const input=await json(req,65536)
        if(this.release){
          check(!['bootstrap','verify-migration'].includes(input.action),'Unavailable for public readers.',403)
          if(input.action==='resolve-request')return result(resolveRequest(store.db,input.id))
        }
        if(input.action==='verify-push')return result(await this.providers.verifyAndroid())
        if(input.action==='status')await this.refresh()
        const output=administer(store,input)
        if(input.action==='list')output.inbox=this.release?inbox(store.db):[]
        if(input.action==='status'){
          output.ratings={bound:!!this.env.TRENDS,queued:store.db.prepare('SELECT count(*) AS n FROM nm_rating_outbox').get().n}
          output.videos=store.db.prepare("SELECT count(*) AS clips,coalesce(sum(size+extra),0) AS bytes,count(*) FILTER(WHERE state='pending') AS pending FROM nm_videos").get()
          output.liveConnections=this.ctx.getWebSockets().length
          output.push={...this.push.stats(),lastRequest:this.providers.last??null,androidReady:this.providers.available('android'),
            iosReady:this.providers.available('ios'),lastPublication:store.db.prepare("SELECT value FROM metadata WHERE key='pushPublication'").get()?.value??null}
        }
        if(output.ok){this.changed('feed');this.ctx.waitUntil(this.flushRatings())}
        return result(output)
      }
      if(this.release){
        publicAccess(method,path,request.headers)
        if(path==='/session'&&method==='POST')store.limit('session-cap','all',600,60000)
        if(method!=='GET'&&method!=='HEAD'&&path!=='/session'){
          store.limit('writes',ip,160,60000)
          if(['/profile','/links','/stories','/videos'].includes(path)||path.endsWith('/comments')){
            store.limit('publication',ip,18,60000)
            store.limit('review-budget','all',60,60000)
          }
        }
      }else check(same(req.headers['x-newsman-preview'],this.env.CLIENT_TICKET),'Private edition required.',403)
      if(path==='/session'&&method==='POST'){
        store.limit('session',ip,24,600000)
        await json(req)
        return result(store.session())
      }
      if(method==='GET'&&path==='/health')return result({ok:true,recommendations:recommendationVersion,updatedAt:store.updatedAt,revision:store.revision})
      const media=/^\/media\/([\w-]{1,80})$/.exec(path)
      if(media&&method==='GET'){
        const id=media[1],approved=id.startsWith('safe-')
        if(approved&&this.release)check(canReadCover(store.db,id),'Image unavailable.',404)
        const bytes=approved?await approvedCover(this.env,id):this.release?publishedImage(store,id):store.media(id)
        if(approved&&this.release)check(canReadCover(store.db,id),'Image unavailable.',404)
        return new Response(bytes,{headers:{...common,'Content-Type':'image/jpeg',
          'Cache-Control':approved?'private, max-age=86400, immutable':'private, no-store'}})
      }
      const user=store.identify(req.headers.authorization)
      const clip=clipPath.exec(path)
      if(clip && (method==='GET'||method==='HEAD')){
        const data=readVideo(store,user,clip[1],req.headers.range,method==='HEAD')
        return new Response(data.body,{status:data.status,headers:{...common,...data.headers}})
      }
      const wire=/^\/wire\/(feed-[a-f0-9]{24})$/.exec(path)
      if(method==='GET'&&wire){
        const item=wireStory(store,wire[1])
        return item?result(item):failure('Bulletin unavailable.',404)
      }
      if(path==='/events'&&method==='GET'){
        check(req.headers.upgrade?.toLowerCase()==='websocket','WebSocket required.',426)
        return await this.connect(user)
      }
      if(path==='/pair'&&method==='POST'){await json(req);return result(store.issue(store.identify(req.headers.authorization)))}
      if(path==='/pair/redeem'&&method==='POST'){
        const data=await json(req)
        return result(store.redeem(store.identify(req.headers.authorization),data.code,ip))
      }
      if(path==='/recovery'&&method==='POST'){
        await json(req)
        return result(store.recovery(store.identify(req.headers.authorization)))
      }
      if(path==='/recovery/redeem'&&method==='POST'){
        const data=await json(req)
        return result(store.recover(store.identify(req.headers.authorization),data.key,ip))
      }
      if(path==='/push/device'||path==='/push/test'){
        check(method==='POST','Use POST.',405)
        const input=await json(req)
        check(store.identify(req.headers.authorization)===user,'Session changed.',401)
        if(path==='/push/device'){
          if(input.enabled===true)check(this.providers.available(input.platform),
            'Remote notifications are not configured for this platform yet.',503)
          const receipt=this.push.register(user,input)
          if(input.enabled)await this.reschedule()
          return result(receipt)
        }
        store.limit('notification-test',user,5,60000)
        const {device,message}=this.push.test(user,input.installation)
        check(this.providers.available(device.platform),'Notification service unavailable.',503)
        const outcome=await this.providers.send(device,message).catch(()=> 'retry')
        if(outcome==='invalid')this.push.invalidate(device)
        check(outcome==='sent',outcome==='invalid'?'Enable notifications again to renew this device.':
          'The push service could not accept the test. Try again shortly.',503)
        return result({ok:true})
      }
      if(path==='/editor/gemma'){
        check(method==='POST','Use POST for editing.',405)
        const input=await json(req,32*1024)
        check(store.identify(req.headers.authorization)===user,'Session changed.',401)
        const edits=await editWithGemma(this.env,store,user,ip,input)
        check(store.identify(req.headers.authorization)===user,'Session changed.',401)
        return result(edits)
      }
      if(path==='/library'){
        if(method==='GET')return result(this.library.snapshot(user))
        check(method==='POST','Unsupported library action.',405)
        const input=await json(req,1536*1024)
        check(store.identify(req.headers.authorization)===user,'Session changed.',401)
        const changed=this.library.patch(user,input)
        const snapshot=this.library.snapshot(user)
        if(changed)this.notifyLibrary(user,snapshot.revision)
        return result(snapshot)
      }
      const draftPhoto=/^\/library\/photos\/([a-f0-9]{64})$/.exec(path)
      if(draftPhoto){
        if(method==='GET')return result(this.library.photo(user,draftPhoto[1]))
        check(method==='PUT','Unsupported attachment action.',405)
        check(this.uploads<3,'Please retry after other uploads finish.',429)
        busy=true;this.uploads++
        const input=await json(req,6*1024*1024)
        check(store.identify(req.headers.authorization)===user,'Session changed.',401)
        return result(this.library.upload(user,draftPhoto[1],input.data))
      }
      if(path==='/me'&&method==='GET')return result(store.me(user))
      if(method==='GET'&&(path==='/feed'||path==='/revision')){
        await refreshForReader(this)
        if(path==='/revision'){
          check(store.identify(req.headers.authorization)===user,'Session changed.',401)
          return result({revision:store.revision,updatedAt:store.updatedAt,libraryRevision:this.library.revision(user)})
        }
      }
      if ((method!=='GET' && ['/stories','/profile','/links','/videos'].includes(path)) || (method==='POST' && path.endsWith('/comments'))) {
        check(!this.largeUpload&&(path==='/videos'?this.uploads===0:this.uploads<3),'Uploads busy. Please retry shortly.',429)
        store.limit('uploads',user,24,60000)
        if(path==='/videos')this.largeUpload=true
        busy=true;this.uploads++
      }
      const screen=async item=>{
        const report=await moderate(this.env,item)
        check(report?.safety==='passed','Moderation unavailable.',503)
        check(store.identify(req.headers.authorization)===user,'Session changed.',401)
        return report
      }
      const output=await withImages(this.env,()=>route(store,req,path,screen))
      if(path==='/videos'||output?.pendingVideo)return result(output)
      if(method==='GET'){
        if(path==='/feed')return readerFeedResponse(this,req,user,output,common)
      }else{
        if(path.endsWith('/rating')||method==='DELETE'){
          await this.reschedule()
          this.ctx.waitUntil(this.flushRatings())
        }
        if(path==='/account')for(const socket of this.ctx.getWebSockets(user)){
          try{socket.close(4001,'Account deleted')}catch{}
        }
        const discussion=/^\/stories\/([\w-]+)\/comments(?:\/|$)/.exec(path)
        if(discussion) {
          const row=store.db.prepare('SELECT target FROM stories WHERE id=?').get(discussion[1])
          this.changed('comments',row?.target??discussion[1])
        }else if(path==='/profile')this.changed('account',undefined,user)
        else this.changed('feed')
      }
      return result(output)
    } catch(e) {
      if(e instanceof RequestError)return failure(e.message,e.status)
      console.warn('community request failed',e?.name==='TypeError'?'type':'storage')
      return failure('The request failed. Please retry.',500)
    } finally{if(busy){this.uploads--;if(path==='/videos')this.largeUpload=false}}
  }
}
