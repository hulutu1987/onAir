// On the screening Mac, export only verified public file photographs from
// earlier publisher editions. Never copy the private working directory.
import {homedir} from 'node:os'
import {resolve,join} from 'node:path'
import {createHash} from 'node:crypto'
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises'
import {checkSubmission} from '../safety.mjs'
import {root} from './setup.mjs'
import {validApproval} from './portable.mjs'

const worker=join(homedir(),'Library/Application Support/newsman/aggregator')
const hash=buffer=>'safe-'+createHash('sha256').update(buffer).digest('hex')
const load=async file=>JSON.parse(await readFile(file,'utf8'))
const temp=path=>path+'.'+process.pid+'.partial'
async function write(path,bytes) {
  await writeFile(temp(path),bytes,{mode:0o600})
  await rename(temp(path),path)
}

async function exportPhotos(out,editions) {
  if(process.platform!=='darwin') throw Error('This export requires the macOS language and photo screening tools.')
  const files=new Map()
  for(const path of editions) {
    const feed=await load(path)
    if(feed.editionOrigin!=='live' || !Array.isArray(feed.stories)) throw Error('Expected a screened edition.')
    for(const story of feed.stories) {
      if(story.kind || story.author || story.submittedBy || !/^feed-[a-f0-9]{24}$/.test(story.id) ||
          story.review?.safety!=='passed' || story.review.sourceStatus!=='matched' ||
          !/^\/media\/safe-[0-9a-f]{64}$/.test(story.imageURL)) continue
      const {imageSourceURL,imageCredit}=story
      const photo={id:story.imageURL.slice(7),imageSourceURL,imageCredit}
      if(validApproval(photo)) files.set(imageSourceURL,photo)
    }
  }
  if(!files.size || files.size>100) throw Error('No usable file photo list.')
  const dir=join(out,'covers')
  await mkdir(dir,{recursive:true,mode:0o700})
  const photos=[]
  for(const photo of files.values()) {
    const {id,imageCredit}=photo
    const jpeg=await readFile(join(worker,'Service/data/safety/covers',id)).catch(()=>readFile(join(root,'covers',id)))
    if(hash(jpeg)!==id || jpeg[0]!==255 || jpeg[1]!==216) throw Error('Corrupt photo in local archive.')
    // Require a fresh native review of the exact bytes accepted by the cloud.
    await checkSubmission({title:'Archive photograph',images:[{jpeg,caption:imageCredit}]})
    await write(join(dir,id),jpeg)
    photos.push(photo)
  }
  const index={version:1,reviewedAt:new Date().toISOString(),photos}
  await write(join(out,'approved.json'),JSON.stringify(index,null,2)+'\n')
  console.log('Screened and exported',photos.length,'public file photos.')
}

if(import.meta.main) {
  process.umask(0o077)
  const [target,...editions]=process.argv.slice(2)
  if(!target) throw Error('Specify a private output directory, optionally followed by earlier live edition JSON files.')
  await exportPhotos(resolve(target),editions.concat(join(worker,'current.json')))
}
