// Export the existing launcher artwork in Play Console's required file format.
// The opaque RGB pixels of the phone icon and the Play listing are identical.
import {createRequire} from 'node:module'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
const sharp=createRequire(new URL('../Service/package.json',import.meta.url))('sharp')
process.chdir(fileURLToPath(new URL('../',import.meta.url)))
const folder='Delivery/Store/Android/Listing/'
await mkdir(folder,{recursive:true})
const base=sharp(await readFile('Android/app/src/main/res/drawable-nodpi/icon.png'))
const encoded=await base.clone().ensureAlpha(1).png({compressionLevel:9}).toBuffer()
const m=await sharp(encoded).metadata()
assert(m.width===512&&m.height===512&&m.channels===4&&encoded.length<1024*1024)
assert((await base.clone().removeAlpha().raw().toBuffer()).equals(await sharp(encoded).removeAlpha().raw().toBuffer()))
await writeFile(folder+'onAir-512.png',encoded)
const {chromium}=createRequire(import.meta.url)('playwright')
const browser=await chromium.launch({headless:true,...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{})})
try{
 const page=await browser.newPage({viewport:{width:1024,height:500},deviceScaleFactor:1})
 await page.goto(new URL('../Artwork/onAir-feature.html',import.meta.url).href)
 await page.evaluate(()=>document.fonts.ready)
 const graphic=await page.screenshot()
 const meta=await sharp(graphic).metadata()
 assert(meta.width===1024&&meta.height===500&&meta.channels===3)
 await writeFile(folder+'Feature-1024x500.png',graphic)
}finally{await browser.close()}
