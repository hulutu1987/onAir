// Read the same signed-off edition as the phones. Re-fetch only the public
// publisher pages, once per URL. Do not persist page content or credentials.
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {strict as assert} from 'node:assert'
import {target} from '../Service/live.mjs'
import {validPublishedEdition} from '../Service/published.mjs'
import {primaryPage} from '../Service/feeds/reading.mjs'
import {probe} from '../Service/edge/probe.mjs'

const endpoint=process.env.NEWSMAN_ENDPOINT??JSON.parse(await readFile(new URL('../.build-live/cloud/newsman-cloud.json',import.meta.url),'utf8')).endpoint
target(endpoint)
const r=await fetch(endpoint+'/edition.json',{redirect:'error',signal:AbortSignal.timeout(20000)})
assert.ok(r.ok,'Cannot read the published edition')
const edition=await r.json()
assert.equal(createHash('sha256').update(edition.payload).digest('hex'),edition.digest)
const feed=JSON.parse(edition.payload)
assert.ok(validPublishedEdition(feed))
assert.ok(feed.editionStatus.reading,'Edition predates the reading checks')
const readings=new Map()
function measure(page){
  if(!readings.has(page.url))readings.set(page.url,(async()=>{
    let status
    const size=await probe(page,async(url,options)=>{
      const response=await fetch(url,options)
      status=response.status
      return response
    })
    return {source:page.source,status:status??'unreachable',...size}
  })())
  return readings.get(page.url)
}
const entries=feed.stories.filter(s=>s.englishRank||s.ranking.home||s.readingSources?.length)
const rows=new Array(entries.length)
let next=0
async function run() {
  while(next<entries.length){
    const index=next++
    const story=entries[index]
    const {id,source,englishRank,fullText}=story
    const global=feed.top.findIndex(x=>x.id===id)+1
    const main=primaryPage(story)
    const pages=[]
    if(fullText)pages.push({source,status:'licensed',paragraphs:fullText.paragraphs.length,characters:fullText.paragraphs.join('').length})
    else if(main)pages.push(await measure(main))
    for(const alternate of story.readingSources??[])pages.push(await measure(alternate))
    const result=pages.find(p=>p.paragraphs>0)
    rows[index]={id,global:global||undefined,english:englishRank,source,pages,actual:result?.source??null,readable:!!result}
  }
}
await Promise.all(Array.from({length:4},run))
const board=key=>rows.filter(row=>row[key]&&row.readable).length
const report={checkedAt:new Date().toISOString(),updatedAt:feed.updatedAt,homeSince:feed.editionStatus.homeSince,
  homeRefreshAfter:feed.editionStatus.homeRefreshAfter,cloud:feed.editionStatus.reading,global:board('global'),
  english:board('english'),usedAlternative:rows.filter(row=>row.actual&&row.source!==row.actual).length,
  method:'Fresh editor network requests with the detached reader. Page script and external loads disabled. Not a phone test.',rows}
if(process.argv[2])await writeFile(process.argv[2],JSON.stringify(report,null,2)+'\n')
console.table(rows.map(({global,english,source,actual,pages})=>({global,english,source,actual,
  attempts:pages.map(p=>p.status+'/'+(p.paragraphs??0)).join(', ')})))
console.log(report.updatedAt,report.global,report.english,report.usedAlternative)
if(report.global!==10||report.english!==10)process.exitCode=2
