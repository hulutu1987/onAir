// Build locally only. No authentication or deployment is performed.
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'

const base=import.meta.dirname
const out=resolve(base,'dist')
const packages=[
  ['trends','trends','onair-trends',{}],
  ['community','api','onair-api',{TRENDS:'onair-trends'}],
  ['share','site','onair',{STORIES:'onair-api'}],
  ['edge','collector','onair-collector',{ALERTS:'onair-api',TRENDS:'onair-trends'}]
]
for(const [folder,output,name,bindings] of packages){
  const directory=resolve(out,output)
  execFileSync(process.execPath,[resolve(base,folder,'build.mjs'),directory,'--store'],{stdio:'inherit'})
  const config=JSON.parse(readFileSync(resolve(directory,'wrangler.json'),'utf8'))
  assert.equal(config.name,name)
  assert.deepEqual(Object.fromEntries((config.services??[]).map(s=>[s.binding,s.service])),bindings)
  assert(!config.durable_objects?.bindings.some(b=>b.script_name))
  if(output==='api') assert.equal(config.vars.PUBLIC_STORE,'1')
  if(output==='site') assert.equal(config.vars.STORE,'1')
}
console.log('Local builds ready in Service/dist. See Service/SELF_HOSTING.md before deploying.')
