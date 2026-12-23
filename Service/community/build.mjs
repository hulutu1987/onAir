import {resolve} from 'node:path'
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {gzipSync} from 'node:zlib'
import {edgePlugin} from '../edge/bundle.mjs'

const dir=import.meta.dirname, base=resolve(dir,'..')
const path=resolve(process.argv[2]??resolve(dir,'dist'))
const opts=createRequire(resolve(process.env.NEWSMAN_BUILD_TOOLS??resolve(base,'edge'),'package.json'))
const {build}=opts('esbuild')
const sql=file=>readFileSync(resolve(base,file+'.sql'),'utf8').replace(/^PRAGMA .*$/gm,'')
const result=await build({entryPoints:[resolve(dir,'worker.mjs')],external:['cloudflare:workers'],
  platform:'node',format:'esm',target:'esnext',minify:true,bundle:true,write:false,legalComments:'none',
  plugins:[{name:'community',setup(b){
    b.onResolve({filter:/\/inputs\.mjs$/},()=>({path:resolve(dir,'inputs.mjs')}))
    b.onLoad({filter:/\/queries\.mjs$/},()=>({contents:'export const schema='+JSON.stringify(sql('schema'))+', visible='+JSON.stringify(sql('visible'))}))
    b.onResolve({filter:/manage\.html$/},()=>({path:resolve(dir,'manage.html'),namespace:'admin'}))
    b.onLoad({filter:/.*/,namespace:'admin'},({path})=>({contents:readFileSync(path,'utf8'),loader:'text'}))
  }},edgePlugin()]})
const body=result.outputFiles[0].contents
const release=process.argv.includes('--store')
if(release && (process.argv.includes('--bootstrap')||process.argv.includes('--verification')))throw Error('Choose a single deployment mode')
const config={name:'onair-community',main:'community.mjs',no_bundle:true,compatibility_date:'2026-05-01',
  compatibility_flags:['nodejs_compat'],workers_dev:true,preview_urls:false,
  services:process.argv.includes('--verification')||process.argv.includes('--bootstrap')?[]:
    [{binding:'TRENDS',service:'onair-trends',entrypoint:'Ranking'}],
  ai:{binding:'AI'},images:{binding:'IMAGES'},
  durable_objects:{bindings:[{name:'COMMUNITY',class_name:'Community'},
    ...process.argv.includes('--verification')||process.argv.includes('--bootstrap')?[]:[{name:'REGIONS',class_name:'Region',script_name:'onair-global'}]]},
  migrations:[{tag:'v1',new_sqlite_classes:['Community']}],
  vars:{INSTANCE:process.argv.includes('--verification')?'verification-v1':'live-v1'},
  observability:{enabled:false}}
if(release){
  config.name='onair-api'
  config.vars={INSTANCE:'store-v1',PUBLIC_STORE:'1'}
  config.durable_objects.bindings=config.durable_objects.bindings.filter(b=>b.name==='COMMUNITY')
}
if(gzipSync(body).length>2900000||/node:fs|child_process|BEGIN [A-Z ]*PRIVATE KEY|\/v1\/[0-9a-f]{48}/.test(result.outputFiles[0].text))
  throw Error('Unsafe or oversized worker')
mkdirSync(path,{recursive:true})
writeFileSync(resolve(path,'community.mjs'),body)
writeFileSync(resolve(path,'wrangler.json'),JSON.stringify(config,null,2)+'\n')
console.log('Community',config.vars.INSTANCE,'gzip bytes',gzipSync(body).length)
