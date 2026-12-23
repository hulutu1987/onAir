// Deployment target for the public mobile edition only. No SQL files, accounts,
// device pairing, creator or community modules are required on the server.
import {collectEdition} from './edition.mjs'
import {changes,target} from './live.mjs'

const scope='https://www.googleapis.com/auth/'
const requireValue=value=>{if(!value)throw Error('No credential');return value}
async function http(url,{token,body,method='GET',timeout=20000}={}) {
  const result=await fetch(url,{method,signal:AbortSignal.timeout(timeout),redirect:'error',
    headers:{Accept:'application/json',...(token&&{Authorization:'Bearer '+token}),
      ...(body&&{'Content-Type':'application/json'})},
    body:body && JSON.stringify(body)})
  if(!result.ok) {
    await result.body?.cancel()
    throw Error('HTTP '+result.status)
  }
  return result.status===204?null:result.json()
}

// A deployment runner uses an ephemeral identity bound to its exact repository
// and workflow. No Firebase operator login or service account key in source.
async function credential(project) {
  if(!process.env.GITHUB_ACTIONS) {
    const {serverIdentity}=await import('./deploy/identity.mjs')
    return requireValue(await serverIdentity())
  }
  const provider=requireValue(process.env.NEWSMAN_PROVIDER)
  if(!/^projects\/[0-9]+\/locations\/global\/workloadIdentityPools\/newsman\/providers\/publisher$/.test(provider))
    throw Error('Unexpected identity provider')
  const audience='//iam.googleapis.com/'+provider
  const issuer=new URL(requireValue(process.env.ACTIONS_ID_TOKEN_REQUEST_URL))
  if(issuer.protocol!=='https:' || !issuer.hostname.endsWith('.actions.githubusercontent.com'))throw Error('Unknown issuer')
  issuer.searchParams.set('audience','https://iam.googleapis.com/'+provider)
  const oidc=await http(issuer,{token:requireValue(process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN)})
  const sts=await http('https://sts.googleapis.com/v1/token',{method:'POST',body:{
    audience,grantType:'urn:ietf:params:oauth:grant-type:token-exchange',subjectToken:requireValue(oidc.value),
    subjectTokenType:'urn:ietf:params:oauth:token-type:jwt',requestedTokenType:'urn:ietf:params:oauth:token-type:access_token',
    scope:scope+'cloud-platform'}})
  const service='newsman-publisher@'+project+'.iam.gserviceaccount.com'
  const identity=await http('https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'+service+':generateAccessToken',
    {method:'POST',token:requireValue(sts.access_token),body:{scope:[scope+'firebase.database',scope+'userinfo.email'],lifetime:'600s'}})
  return requireValue(identity.accessToken)
}

export function nextState(previous,seen,feed) {
  const {manifest,change,versions}=changes(feed,previous.photos,previous.versions)
  const history=[...seen].filter(([id,stamp])=>/^feed-[a-f0-9]{24}$/.test(id) &&
    Date.parse(stamp)>=Date.parse(feed.updatedAt)-7*86400000 && Date.parse(stamp)<=Date.parse(feed.updatedAt))
  history.sort((a,b)=>Date.parse(b[1])-Date.parse(a[1]))
  change.control={version:feed.updatedAt,photos:manifest,versions,seen:Object.fromEntries(history.slice(0,20000))}
  return change
}

export function validate(feed,prior) {
  const {updatedAt,editionStatus:s,stories,top}=feed
  const now=Date.now()
  const newest=Math.max(...top.map(x=>Date.parse(x.publishedAt)))
  if(!(Date.parse(updatedAt)<=now && (!prior || Date.parse(updatedAt)>Date.parse(prior))) ||
      !(newest>=now-2*3600000) || s.feedCount<10 || s.sourceCount<8 || stories.length<40 ||
      top.length!==10 || !stories.every(x=>x.review?.safety==='passed' && x.review?.sourceStatus==='matched') ||
      ![top,stories.filter(x=>x.englishRank)].every(rows=>rows.length===10 && new Set(rows.map(x=>x.url)).size===10))
    throw Error('Edition rejected')
}

async function publish() {
  let when='configuration'
  try {
    const endpoint=process.env.NEWSMAN_ENDPOINT
    const {project}=target(endpoint)
    when='identity'
    const checking=process.env.NEWSMAN_CHECK_ONLY==='1'
    const token=checking ? undefined : await credential(project)
    when='read status'
    const version=()=>http(endpoint+'/edition/updatedAt.json')
    const [prior,control]=await Promise.all([version(),checking?null:http(endpoint+'/control.json',{token})])
    const previous=prior && prior===control?.version ? control : {}
    const seen=new Map(Object.entries(control?.seen??{}))
    let wire=[]
    if(prior) {
      const old=JSON.parse((await http(endpoint+'/edition.json')).payload)
      wire=old.wire??[]
      if(!seen.size)for(const x of [...old.stories,...wire])seen.set(x.id,x.publishedAt)
    }
    when='collect'
    const feed=await collectEdition(seen,null,wire)
    const s=feed.editionStatus
    s.publisher=process.env.GITHUB_ACTIONS==='true'?'deployment':
      process.platform==='linux'?'linux':'macos'
    s.screening=process.platform==='darwin' && process.env.NEWSMAN_PORTABLE_MEDIA!=='1'?
      'apple-nlp-and-vision':'publisher-rules-and-preapproved-photos'
    when='validation'
    validate(feed,prior)
    const patch=nextState(previous,seen,feed)
    const result={updatedAt:feed.updatedAt,feeds:s.feedCount,sources:s.sourceCount,stories:s.storyCount,
      covers:s.coverCount,home:feed.top.length,wire:s.wireCount,changedChannels:Object.keys(patch).filter(k=>k.startsWith('channels/')).length}
    if(checking){console.log(JSON.stringify({...result,published:false}));return}
    when='publish'
    if(await version()!==prior)throw Error('Edition changed')
    await http(endpoint+'.json?print=silent',{method:'PATCH',body:patch,token,timeout:60000})
    when='read back'
    const remote=await http(endpoint+'/edition.json',{timeout:35000})
    if(remote.updatedAt!==feed.updatedAt || remote.payload!==patch.edition.payload)throw Error('Readback mismatch')
    console.log(JSON.stringify({...result,published:true,checkedAt:new Date().toISOString()}))
  } catch(err) {
    console.error(JSON.stringify({failed:when,status:/^HTTP [0-9]{3}$/.test(err.message)?err.message:'unavailable'}))
    process.exitCode=1
  }
}
if(import.meta.main) await publish()
