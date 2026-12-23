// Import static image files into the iOS asset catalog, so SwiftUI can load them by name.
const fs = require('node:fs')
const root='iOS/Resources/'
for (const file of ['mark.png']) {
  if (!fs.existsSync(root+file)) continue
  const filename=file.split('/').pop()
  const folder=root+'Assets.xcassets/'+filename.split('.')[0]+'.imageset/'
  fs.mkdirSync(folder,{recursive:true})
  fs.renameSync(root+file,folder+filename)
  fs.writeFileSync(folder+'Contents.json',JSON.stringify({images:[{filename,idiom:'universal',scale:'1x'}],info:{author:'xcode',version:1}})+'\n')
}
