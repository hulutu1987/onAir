import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {mkdirSync,writeFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import {edgePlugin} from '../edge/bundle.mjs'

const out=resolve(process.argv[2]??resolve(import.meta.dirname,'dist'))
const tools=createRequire(resolve(process.env.NEWSMAN_BUILD_TOOLS??resolve(import.meta.dirname,'../edge'),'package.json'))
const {build}=tools('esbuild')
const result=await build({entryPoints:[resolve(import.meta.dirname,'worker.mjs')],format:'esm',
  external:['cloudflare:workers'],bundle:true,write:false,platform:'node',target:'esnext',
  plugins:[edgePlugin()],minify:true,legalComments:'none'})
const code=result.outputFiles[0].contents
const size=gzipSync(code).length
if(size>2900000||/BEGIN .*PRIVATE KEY|\/v1\/[a-f0-9]{48}|child_process|node:fs/.test(result.outputFiles[0].text))
  throw Error('Unsafe or oversized bundle')
const config={name:'onair-trends',main:'trends.mjs',no_bundle:true,
  compatibility_date:'2026-05-01',compatibility_flags:['nodejs_compat'],workers_dev:false,preview_urls:false,
  durable_objects:{bindings:[{name:'OBSERVATORY',class_name:'Observatory'}]},
  migrations:[{tag:'v1',new_sqlite_classes:['Observatory']}],
  triggers:{crons:['*/10 * * * *']},
  observability:{enabled:true,head_sampling_rate:1,logs:{enabled:true,invocation_logs:false}}}
mkdirSync(out,{recursive:true})
writeFileSync(resolve(out,'trends.mjs'),code)
writeFileSync(resolve(out,'wrangler.json'),JSON.stringify(config,null,2)+'\n')
console.log('Trends',size,'gzip bytes. Triggers',config.triggers.crons)
