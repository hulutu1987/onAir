import {resolve} from 'node:path'
import {createRequire} from 'node:module'
import {mkdirSync,writeFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import {edgePlugin} from '../edge/bundle.mjs'
const output=resolve(process.argv[2]??'dist')
const {build}=createRequire(resolve(import.meta.dirname,'../edge/package.json'))('esbuild')
const result=await build({entryPoints:[resolve(import.meta.dirname,'worker.mjs')],format:'esm',
  external:['cloudflare:workers'],bundle:true,write:false,minify:true,platform:'node',target:'esnext',
  legalComments:'none',plugins:[edgePlugin()]})
const code=result.outputFiles[0].contents
if(gzipSync(code).length>2900000||/BEGIN .*PRIVATE KEY|\/v1\/[a-f0-9]{48}|child_process|node:fs/.test(result.outputFiles[0].text))throw Error('Unsafe bundle')
const config={
  name:'onair-global',main:'global.mjs',no_bundle:true,compatibility_date:'2026-05-01',
  compatibility_flags:['nodejs_compat'],workers_dev:true,preview_urls:false,
  durable_objects:{bindings:[{name:'REGIONS',class_name:'Region'},
    {name:'COMMUNITY',class_name:'Community',script_name:'onair-community'}]},
  migrations:[{tag:'v1',new_sqlite_classes:['Region']}],observability:{enabled:false}
}
mkdirSync(output,{recursive:true})
writeFileSync(resolve(output,'global.mjs'),code)
writeFileSync(resolve(output,'wrangler.json'),JSON.stringify(config,null,2)+'\n')
console.log('Global',gzipSync(code).length,'gzip bytes')
