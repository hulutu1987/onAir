import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import {edgePlugin} from './bundle.mjs'

const store=process.argv.includes('--store')
const alsoStore=process.argv.includes('--also-store')
if(store&&alsoStore)throw Error('Choose either --store or --also-store')
const destination=resolve(process.argv[2]??'dist')
const buildTools=createRequire(resolve(process.env.NEWSMAN_BUILD_TOOLS??import.meta.dirname,'package.json'))
const {build}=buildTools('esbuild')
const result=await build({entryPoints:[resolve(import.meta.dirname,'worker.mjs')],format:'esm',
  external:['cloudflare:workers','./webp_dec.wasm'],bundle:true,write:false,platform:'node',target:'esnext',
  plugins:[edgePlugin()],minify:true,metafile:true,legalComments:'none'})
const code=result.outputFiles[0].contents
const decoder=readFileSync(createRequire(import.meta.url).resolve('@jsquash/webp/codec/dec/webp_dec.wasm'))
const size=gzipSync(code).length+gzipSync(decoder).length
if(size>2900000||/BEGIN .*PRIVATE KEY|\/v1\/[a-f0-9]{48}|child_process|node:fs/.test(result.outputFiles[0].text))
  throw Error('Unsafe or oversized bundle')
const config={
  find_additional_modules:true,
  name:'onair-collector',main:'collector.mjs',no_bundle:true,
  compatibility_date:'2026-05-01',compatibility_flags:['nodejs_compat'],workers_dev:false,preview_urls:false,
  services:[...(store?[]:[{binding:'DISTRIBUTION',service:'onair-global',entrypoint:'Distribution'}]),
    {binding:'ALERTS',service:store?'onair-api':'onair-community',entrypoint:'WirePublication'},
    ...(alsoStore?[{binding:'STORE_ALERTS',service:'onair-api',entrypoint:'WirePublication'}]:[]),
    {binding:'TRENDS',service:'onair-trends',entrypoint:'Ranking'}],
  durable_objects:{bindings:[{name:'PUBLISHERS',class_name:'Publisher'},{name:'FETCHERS',class_name:'Fetcher'}]},
  migrations:[{tag:'v1',new_sqlite_classes:['Publisher','Fetcher']}],
  triggers:{crons:['*/2 * * * *','1-59/2 * * * *']},
  ai:{binding:'AI'},images:{binding:'IMAGES'},
  observability:{enabled:true,head_sampling_rate:1,logs:{enabled:true,invocation_logs:false}}
}
mkdirSync(destination,{recursive:true})
writeFileSync(resolve(destination,'collector.mjs'),code)
writeFileSync(resolve(destination,'webp_dec.wasm'),decoder)
writeFileSync(resolve(destination,'wrangler.json'),JSON.stringify(config,null,2)+'\n')
console.log('Collector',size,'gzip bytes. Triggers',config.triggers.crons)
