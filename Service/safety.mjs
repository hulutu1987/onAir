import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import { RequestError } from './inputs.mjs'
import { binary, root } from './safety/setup.mjs'
import { loadApprovals, sourceOf, sample, screenPublisherText, orderScreened } from './safety/portable.mjs'
export {unsafeText} from './safety/portable.mjs'

const mobile=fileURLToPath(new URL('./safety/mobile.mjs',import.meta.url))
const portable=process.platform!=='darwin' || process.env.NEWSMAN_PORTABLE_MEDIA==='1'
const approvalRoot=portable && process.env.NEWSMAN_APPROVED_DIR || root
const approvals=portable ? loadApprovals(approvalRoot) : null
const folder=join(approvalRoot,'covers')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const denied=()=>new RequestError(422,'This submission did not pass the safety review. Check the text, photos and captions.')
const unavailable=()=>new RequestError(503,'Safety review could not be completed. Nothing was posted. Please try again later.')

// Run the same language and image checks for anonymous comments, account photos,
// personal stories, link previews and the fields displayed in publisher cards.
function invoke(program,args,input) {
  return new Promise((resolve,reject)=>{
    const child=execFile(program,args,{timeout:20000,maxBuffer:1_000_000,env:{PATH:'/usr/bin:/bin',HOME:process.env.HOME}},(err,out)=>{
      if(err) return reject(unavailable())
      try { resolve(JSON.parse(out)) } catch { reject(unavailable()) }
    })
    child.stdin?.on('error',()=>reject(unavailable()))
    child.stdin?.end(input)
  })
}
async function language(samples) {
  const result=await invoke(binary,['text'],JSON.stringify(samples))
  if(!Array.isArray(result)||result.length!==samples.length||
      result.some(x=>typeof x?.blocked!=='boolean'||!Number.isInteger(x.aligned)||!Number.isInteger(x.compared))) throw unavailable()
  return result
}
function audit(item, result) {
  const sourceStatus=item.kind==='creator'?'account':item.kind==='link'||item.kind==='comment'?'unverified':sourceOf(item)
  const mismatch=result.compared>0 && result.aligned===0
  let reason=sourceStatus==='account'?'A reviewed creator account submitted this story.':
    sourceStatus==='matched'?'The source matches our publisher list.':'We could not independently confirm this source.'
  if(mismatch) reason+=' The related headlines may describe different events.'
  else if(result.aligned>0) reason+=' AI found a similar headline at another publisher.'
  reason+=' The facts remain unverified.'
  return {status:mismatch?'flagged':'uncertain',sourceStatus,reason,safety:'passed',reviewedAt:new Date().toISOString(),
      compared:result.compared,aligned:result.aligned}
}

async function screenPhoto(jpeg) {
  if(!Buffer.isBuffer(jpeg)||!jpeg.length||jpeg.length>12*1024*1024) throw denied()
  const pixels=await sharp(jpeg,{limitInputPixels:24_000_000}).resize(224,224,{fit:'fill'}).removeAlpha().toColourspace('srgb').raw().toBuffer()
  const [vision, content]=await Promise.all([
    invoke(binary,['photo'],jpeg),invoke(process.execPath,[mobile],pixels)
  ])
  if(!Array.isArray(vision.labels)||typeof vision.hasHuman!=='boolean'||!Array.isArray(vision.words)||content.scores?.length!==5) throw unavailable()
  const [,explicitDrawing,,explicitPhoto,suggestive]=content.scores
  if(explicitDrawing+explicitPhoto>=0.18 || explicitDrawing+explicitPhoto+suggestive>=0.55) throw denied()
  const labels = new Set(vision.labels)
  const person=vision.hasHuman||['people','child','adult','baby'].some(x=>labels.has(x))
  if(['skull','gas_mask','bullfighting'].some(x=>labels.has(x))) throw denied()
  if(person && (labels.has('knife')||labels.has('fire')||labels.has('wrestling')||
      (labels.has('mask')&&labels.has('military_uniform')))) throw denied()
  let reds=0
  for(let i=0;i<pixels.length;i+=3) {
    const r=pixels[i],g=pixels[i+1],b=pixels[i+2]
    if(r>58&&r<211&&r>1.95*g&&r>1.95*b) reds++
  }
  if(reds/(224*224)>(person?0.042:0.23)) throw denied()
  const words=vision.words.join(' ').trim()
  if(words) {
    const input=sample({title:'Text on a photo',body:words})
    if(!input || (await language([input]))[0].blocked) throw denied()
  }
}
export async function checkSubmission(data) {
  try {
    const entry={...data,kind:data.kind??'creator'}
    const input=sample(entry)
    if(!input) throw denied()
    if(process.platform!=='darwin') throw unavailable()
    const [result]=await language([input])
    if(result.blocked) throw denied()
    for(const photo of entry.images??[]) await screenPhoto(photo.jpeg)
    return audit(entry,result)
  } catch(error) { throw error instanceof RequestError ? error : unavailable() }
}

export function readCover(id) {
  if(!/^safe-[a-f0-9]{64}$/.test(id) || (portable && !approvals.has(id))) return null
  try {
    const bytes=readFileSync(join(folder,id))
    return id==='safe-'+hash(bytes)?bytes:null
  } catch { return null }
}
const covers=new Map()
const hosts=new Set(['www.nasa.gov','thumb.wikimedia.org','upload.wikimedia.org','ichef.bbci.co.uk','s.rfi.fr','s.france24.com',
  'global.unitednations.entermediadb.net','images.euronews.com','static01.nyt.com','imagens.ebc.com.br'])
async function coverOf(item,request) {
  if(!item.imageCredit||!item.imageSourceURL||!item.imageURL) return null
  if(portable) {
    const id=approvals.find(item)
    return id && readCover(id) ? '/media/'+id : null
  }
  if(/^\/media\/safe-/.test(item.imageURL)) return readCover(item.imageURL.slice(7))?item.imageURL:null
  const url=URL.parse(item.imageURL)
  if(!url||url.protocol!=='https:'||url.username||url.password||url.port||!hosts.has(url.hostname)) return null
  if(url.hostname.endsWith('.wikimedia.org')&&!url.pathname.startsWith('/wikipedia/commons/')) return null
  const cached=covers.get(url.href)
  if(cached&&readCover(cached)) return '/media/'+cached
  const response=await request(url.href,{redirect:'error',signal:AbortSignal.timeout(5500),headers:{'User-Agent':'newsman/1.0 (news reader)'}})
  if(!response.ok) {await response.body?.cancel();return null}
  const buffers=[]
  let size=0
  for await(const block of response.body) {
    if((size+=block.length)>4*1024*1024) return null
    buffers.push(block)
  }
  const picture=sharp(Buffer.concat(buffers),{limitInputPixels:24_000_000})
  const info=await picture.metadata()
  if(!['jpeg','png','webp','heif'].includes(info.format)||(info.pages??1)!==1) return null
  const jpeg=await picture.autoOrient().resize(1400,1400,{fit:'inside',withoutEnlargement:true})
    .flatten({background:'#fff'}).jpeg({quality:88}).toBuffer()
  await screenPhoto(jpeg)
  const id='safe-'+hash(jpeg)
  await mkdir(folder,{recursive:true,mode:0o700})
  await writeFile(join(folder,id),jpeg,{mode:0o600})
  if(covers.size>=128) covers.delete(covers.keys().next().value)
  covers.set(url.href,id)
  return '/media/'+id
}
export async function reviewEdition(items,{request=fetch,photos=true}={}) {
  const output=portable ? screenPublisherText(items) : []
  const selected=[]
  const samples=[]
  if(!portable) for(const item of items) {
    const input=sample(item)
    if(input) {selected.push(item);samples.push(input)}
  }
  for(let start=0;!portable && start<samples.length;start+=40) {
    const results=await language(samples.slice(start,start+40))
    for(const [i,result] of results.entries()) {
      if(result.blocked) continue
      const item=selected[start+i]
      output.push({...item,review:audit({...item,kind:'aggregate'},result)})
    }
  }
  // A failed photo never takes down an otherwise safe report or exposes an unchecked URL.
  let at=0
  async function next() {
    while(at<output.length) {
      const item=output[at++]
      item.imageURL=photos?await coverOf(item,request).catch(()=>null):null
      if(!item.imageURL) item.imageCredit=item.imageSourceURL=null
    }
  }
  await Promise.all([next(),next()])
  orderScreened(output)
  // The app falls back to the remaining global headliners for any English vacancies.
  if(photos && !portable) await pruneCovers().catch(()=>{})

  return output
}

async function pruneCovers() {
  // Unused artwork expires after one week. Never remove anything else.
  const active=new Set(covers.values())
  const cutoff=Date.now()-7*86400_000
  for(const file of await readdir(folder)) {
    if(!/^safe-[a-f0-9]{64}$/.test(file)||active.has(file)) continue
    const path=join(folder,file)
    if((await stat(path)).mtimeMs<cutoff) await unlink(path)
  }
}
