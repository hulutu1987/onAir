// Short-lived worker keeps CPU-heavy JavaScript image inference off the HTTP loop.
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { root, verifyWeights } from './setup.mjs'

try {
  const chunks=[]
  for await (const data of process.stdin) chunks.push(data)
  const bytes=Buffer.concat(chunks)
  if (bytes.length!==224*224*3) throw Error('Bad input')
  await verifyWeights()
  const tf=createRequire(import.meta.url)(join(root,'tf.cjs'))
  tf.enableProdMode()
  const {modelTopology,weightsManifest}=JSON.parse(await readFile(join(root,'model.json'),'utf8'))
  const weights=await readFile(join(root,'group1-shard1of1'))
  const model=await tf.loadLayersModel(tf.io.fromMemory({
    modelTopology,weightSpecs:weightsManifest[0].weights,
    weightData:weights.buffer.slice(weights.byteOffset,weights.byteOffset+weights.byteLength)
  }))
  const scores=tf.tidy(()=>model.predict(tf.tensor4d(Float32Array.from(bytes,x=>x/255),[1,224,224,3])).dataSync())
  if(scores.length!==5 || !scores.every(x=>Number.isFinite(x)&&x>=0&&x<=1) ||
     Math.abs(scores.reduce((a,b)=>a+b,0)-1)>.01) throw Error('Incomplete output')
  // NSFWJS class order: drawing, explicit illustration, neutral, explicit, suggestive.
  process.stdout.write(JSON.stringify({scores:Array.from(scores)}))
} catch {
  process.exitCode=1
}
