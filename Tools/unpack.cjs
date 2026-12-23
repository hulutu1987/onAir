require('node:fs').mkdirSync('iOS/Resources/Covers',{recursive:true})
const sharp = require('../Service/node_modules/sharp')
async function save(sheet,labels) {
  let src = sharp('Artwork/'+sheet+'.png')
  const {width,height}=await src.metadata()
  for(let i=0;i<6;i++) {
    const w=Math.floor(width/2),h=Math.floor(height/3)
    await src.clone().extract({width:w-10,height:h-10,left:w*(i%2)+5,top:h*Math.floor(i/2)+5}).jpeg({quality:93}).toFile('iOS/Resources/Covers/'+labels[i]+'.jpg')
  }
}
save("World",["world","trade","finance","tech","city","politics"])
save("Life",["nature","science","sport","culture","health","travel"])
