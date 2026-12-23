import {fileURLToPath} from 'node:url'
import {dirname,resolve} from 'node:path'
import {createRequire} from 'node:module'

const here=dirname(fileURLToPath(import.meta.url))
const service=dirname(here)
const modules=createRequire(import.meta.url)

// Use with esbuild bundle:true, format:'esm', platform:'node', target:'esnext'.
// No native moderation, private social clients, CLI or file access in the Worker.
export function edgePlugin() {
  return {name:'newsman-public-collector',setup(build) {
    const options=build.initialOptions
    options.inject=[...options.inject??[],resolve(here,'runtime.mjs')]
    options.define={...options.define,'import.meta.main':'false'}
    build.onResolve({filter:/\/(?:safety|social)\.mjs$/},args=>{
      const path=resolve(args.resolveDir,args.path)
      if(path===resolve(service,'safety.mjs')) return {path:resolve(here,'safety.mjs')}
      if(path===resolve(service,'feeds/social.mjs') && args.importer!==resolve(here,'social.mjs'))
        return {path:resolve(here,'social.mjs')}
    })
    build.onResolve({filter:/^node:(fs(\/promises)?|child_process|util|path)$/},args=>{
      if(!args.importer.startsWith(service+'/')) return
      return {path:args.path,external:true,sideEffects:false}
    })
    // Use only the traditional-to-simplified dictionary needed by the parser.
    build.onResolve({filter:/^opencc-js$/},()=>({path:modules.resolve('opencc-js/t2cn')}))
  }}
}
