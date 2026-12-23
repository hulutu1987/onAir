// Local files only. Deploy these rules only to a new, dedicated newsman database.
import {randomBytes} from 'node:crypto'
import {readFile,mkdir,writeFile} from 'node:fs/promises'
import {projectID} from '../Service/firebase-target.mjs'
import {target} from '../Service/live.mjs'
import {topicSlugs} from '../Service/topics.mjs'
process.umask(0o077)
const dir=new URL('../.build-live/cloud/',import.meta.url)
const project=process.argv[2] ?? projectID
if(project!==projectID || projectID === 'onair-project-id') throw Error('Run node Tools/configure.mjs first and use the configured Firebase project ID')
await mkdir(dir,{recursive:true,mode:0o700})
const config=new URL('newsman-cloud.json',dir)
const output=async (name,data,flag='w')=>writeFile(new URL(name,dir),JSON.stringify(data,null,2)+'\n',{mode:0o600,flag})
let endpoint
try {
  endpoint=JSON.parse(await readFile(config,'utf8')).endpoint
} catch(e) {
  if(e.code!=='ENOENT') throw e
  endpoint='https://'+project+'-default-rtdb.firebaseio.com/v1/'+randomBytes(24).toString('hex')
  await output('newsman-cloud.json',{endpoint},'wx')
}
const destination=target(endpoint)
if(destination.project!==project) throw Error('This checkout is configured for another project')
const key=destination.path.split('/').at(-1)
const slugs=Object.values(topicSlugs)
if(!slugs.every(slug=>/^[a-z]+$/.test(slug)) || new Set(slugs).size!==slugs.length) throw Error('Invalid topic slugs')
const rules={'.read':false,'.write':false,v1:{[key]:{
  edition:{'.read':true},
  channels:{'$channel':{'.read':`$channel.matches(/^(global|english|topic-(${slugs.join('|')}))$/)`}},
  photos:{'$id':{'.read':'$id.matches(/^safe-[a-f0-9]{64}$/)'}}
}}}
await output('database.rules.json',{rules})
await output('firebase.json',{database:{rules:'database.rules.json'}})
console.log('Local reader configuration and read-only rules ready. No deployment performed.')
