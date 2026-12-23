import decode, {init} from '@jsquash/webp/decode.js'

let compiled, ready
export function installWebP(module) {
  compiled = module
  ready = undefined
}

// Validate the actual bitstream dimensions before allocating an RGBA buffer.
// The optional extended header must agree with the static frame.
function dimensions(bytes) {
  let canvas
  const valid=(w,h)=>w>=200 && h>=110 && w*h<=3_300_000 && w/h>=.45 && w/h<=3
  if (bytes.toString('ascii',0,4)!=='RIFF' || bytes.toString('ascii',8,12)!=='WEBP' ||
      bytes.readUInt32LE(4)+8!==bytes.length) return
  for(let at=12;at+8<=bytes.length;){
    const kind=bytes.toString('ascii',at,at+4), length=bytes.readUInt32LE(at+4)
    at+=8
    if (length>bytes.length-at || kind==='ANIM' || kind==='ANMF') return
    let w,h
    if(kind==='VP8X'){
      if(canvas || length!==10 || bytes[at]&2)return
      w=bytes.readUIntLE(at+4,3)+1
      h=bytes.readUIntLE(at+7,3)+1
      if(!valid(w,h))return
      canvas=[w,h]
    }else if(kind==='VP8 '||kind==='VP8L'){
      if(kind==='VP8 '){
        if(length<10||bytes.readUIntBE(at+3,3)!==0x9d012a)return
        w=bytes.readUInt16LE(at+6)&0x3fff
        h=bytes.readUInt16LE(at+8)&0x3fff
      }else{
        if(length<5||bytes[at]!==0x2f)return
        const bits=bytes.readUInt32LE(at+1)
        w=(bits&0x3fff)+1
        h=((bits>>>14)&0x3fff)+1
      }
      if(valid(w,h)&&(!canvas||canvas[0]===w&&canvas[1]===h))return [w,h]
      return
    }
    at+=length+(length&1)
  }
}

export async function decodeWebP(bytes) {
  const size=dimensions(bytes)
  if(!compiled || !size)return
  try {
    await (ready??=init(compiled))
    const raw=await decode(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength))
    if(raw.width!==size[0] || raw.height!==size[1])return
    // JPEG has no alpha. Preserve the source appearance on white.
    const rgba=raw.data
    for(let i=3;i<rgba.length;i+=4){
      const a=rgba[i]
      if(a===255)continue
      for(let c=i-3;c<i;c++)rgba[c]=255-a+Math.round(rgba[c]*a/255)
      rgba[i]=255
    }
    return raw
  }catch{ready=undefined}
}
