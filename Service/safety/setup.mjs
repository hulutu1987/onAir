// Only operator-run setup downloads dependencies. Reviews themselves are local.
import { createHash } from 'node:crypto'
import { readFile, mkdir, chmod, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
export const root = fileURLToPath(new URL('../data/safety/',import.meta.url))
export const binary = join(root,'review-mac')
const code = fileURLToPath(new URL('review.swift',import.meta.url))
const weights = 'https://raw.githubusercontent.com/infinitered/nsfwjs/2286f17b7efee1558356dc8736391e63c6959a6e/models/mobilenet_v2/'
const files = [
  ['tf.cjs', 'https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js', '300dfae273d20b4046f46a06d735688f03675a807561e9bcb5f664eb2f3d2831'],
  ['model.json', weights+'model.json', '11846416217e68bf1eb7b0e651bcfd305973566453c63275bbd16766ab089979'],
  ['group1-shard1of1', weights+'group1-shard1of1','8e7dddbb16acacc1bf1601b1b8a761e730ff934b7f2d7771312b2f000e5f5f13']
]
async function valid(path, expected) {
  try { return createHash('sha256').update(await readFile(path)).digest('hex')===expected }
  catch { return false }
}
export async function verifyWeights() {
  for(const [name,,expected] of files) if(!await valid(join(root,name),expected)) throw Error('Image model unavailable or changed')
}
async function prepare([name,url,expected]) {
  const path=join(root,name)
  if(await valid(path,expected)) return
  const temp=path+'.'+process.pid+'.part'
  console.log('Downloading local image classifier file',name)
  try {
    await run('/usr/bin/curl',['--disable','--proto','=https','--proto-redir','=https','-fsSL','--max-filesize','3500000','--max-time','180','--retry','1',url,'-o',temp])
    if(!await valid(temp,expected)) throw Error('Unexpected file checksum for '+name)
    await rename(temp,path)
  } finally { await rm(temp,{force:true}) }
}
export async function setup() {
  if(process.platform!=='darwin') throw Error('Local screening requires macOS and Xcode.')
  await mkdir(root,{recursive:true,mode:0o700})
  await chmod(root,0o700)
  const compiled=await stat(binary).catch(()=>null)
  if(!compiled || compiled.mtimeMs<(await stat(code)).mtimeMs) {
    const temp=binary+'.'+process.pid
    const env={...process.env}
    if(!env.DEVELOPER_DIR && await stat('/Applications/Xcode.app/Contents/Developer').catch(()=>null))
      env.DEVELOPER_DIR='/Applications/Xcode.app/Contents/Developer'
    try {
      await run('/usr/bin/xcrun',['--sdk','macosx','swiftc','-O',code,'-o',temp],{env,timeout:120000})
      await chmod(temp,0o700)
      await rename(temp,binary)
    } finally {await rm(temp,{force:true})}
  }
  await Promise.all(files.map(prepare))
  // macOS may compile the language and vision resources on first use. Warm
  // them before an upload can start, using only the dedicated test fixture.
  const probe = await readFile(new URL('../test/fixtures/safe-image.jpg',import.meta.url))
  const env = {PATH:'/usr/bin:/bin',HOME:process.env.HOME}
  execFileSync(binary,['photo'],{input:probe,env,timeout:90000})
  const sample=[{title:'News',passages:['新闻'],evidence:[]}]
  execFileSync(binary,['text'],{input:JSON.stringify(sample),env,timeout:30000})
}
if(import.meta.main) {
  process.umask(0o077)
  await setup()
  console.log('Local review engine is ready.')
}
