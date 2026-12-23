// Compile side-by-side comparisons of unmodified test captures, scaled together.
const sharp = require('../Service/node_modules/sharp')
async function sheet(pages, file) {
  const imgs = await Promise.all(pages.map(async (name,i) => ({
    input: await sharp('QA/'+name+'.png').resize(410).png().toBuffer(), left:18+i*428, top:18
  })))
  const {height}=await sharp(imgs[0].input).metadata()
  await sharp({create:{width:18+428*pages.length,height:height+36,channels:3,background:'#e8e8e8'}})
    .composite(imgs).png().toFile(file)
}
sheet(['home-live','categories','composer'],'QA/preview.png')
sheet(['article','interests','points'],'QA/reading.png')
sheet(['sources','social','share'],'QA/platforms.png')
sheet(['sharing','discussion','settings'],'QA/community.png')
sheet(['supervisor','active','judgment'],'QA/oversight.png')
