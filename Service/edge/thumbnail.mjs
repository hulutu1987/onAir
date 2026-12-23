import {Buffer} from 'node:buffer'
import jpeg from 'jpeg-js'
import {decodeWebP} from './webp.mjs'
import {publisherJPEG} from '../community/inputs.mjs'

// Sample broad areas, not individual edge pixels. Resizing and re-encoding
// the same photo should still match. Keep colour alongside the luminance grid.
function signature({width,height,data},square=false) {
  if (width<200 || height<110 || width/height<0.45 || width/height>3) throw Error('Tiny preview')
  const w=square?Math.min(width,height):width,h=square?w:height
  const grid = Buffer.alloc(67)
  let r=0,g=0,b=0
  for(let i=0;i<64;i++){
    let total=0
    for(let j=0;j<64;j++){
      const x=Math.floor((width-w)/2+((i%8)*8+j%8+0.5)*w/64)
      const y=Math.floor((height-h)/2+((i>>3)*8+(j>>3)+0.5)*h/64)
      const off=(y*width+x)*4
      r+=data[off]
      g+=data[off+1]
      b+=data[off+2]
      total+=data[off]*0.299+data[off+1]*0.587+data[off+2]*0.114
    }
    grid[i]=Math.round(total/64)
  }
  grid[64]=Math.round(r/4096)
  grid[65]=Math.round(g/4096)
  grid[66]=Math.round(b/4096)
  return grid
}

// A publisher may supply both a wide social card and a centre-cropped RSS
// version. A low-contrast centre is not evidence that two images coincide.
function fingerprints(raw) {
  const grid=signature(raw)
  const square=signature(raw,true)
  const values=square.subarray(0,64)
  return Math.max(...values)-Math.min(...values)>=50 ? {grid,square} : {grid}
}

// A news agency and a broadcaster may use different crops of one frame.
// Align the 8x8 grid within a quarter frame at quarter-cell increments.
// Require agreement in contrast, colour and most of the overlapping area,
// allowing a small corner watermark. Compare both interpolation directions.
function aligned(a,b) {
  for(const step of [8,1])for(let delta=-8;delta<=8;delta++) {
    const lower=Math.floor(delta/4), fraction=delta/4-lower
    const from=Math.max(0,-lower), to=Math.min(8,8-Math.ceil(delta/4))
    const count=(to-from)*8
    let ax=0,by=0,xx=0,yy=0,xy=0,error=0,outliers=0
    for(let h=from;h<to;h++)for(let j=0;j<8;j++){
      const index=step===8?h*8+j:j*8+h, shifted=index+step*lower
      const x=a[index], y=b[shifted]*(1-fraction)+(fraction?b[shifted+step]*fraction:0)
      const distance=Math.abs(x-y)
      ax+=x;by+=y;xx+=x*x;yy+=y*y;xy+=x*y;error+=distance
      if(distance>26)outliers++
    }
    if(error>count*11 || outliers>count*.12)continue
    const vx=xx-ax*ax/count,vy=yy-by*by/count
    if(Math.min(vx,vy)<count*144)continue
    const correlation=(xy-ax*by/count)/Math.sqrt(vx*vy)
    if(correlation>=.94 && error/count+50*(1-correlation)<13)return true
  }
  return false
}

export function duplicate(a,b) {
  if(a?.length!==67 || b?.length!==67)return false
  const color=Math.abs(a[64]-b[64])+Math.abs(a[65]-b[65])+Math.abs(a[66]-b[66])
  if(color>38)return false
  if(color<=22) {
    let delta=0
    for(let i=0;i<64;i++)delta+=Math.abs(a[i]-b[i])
    if(delta<=64*6)return true
  }
  return aligned(a,b) || aligned(b,a)
}

// Some social cards use an opaque CDN address for a publisher mark centred
// on a blank canvas. Check the stored signature too, without downloading it
// again. Require a uniform border on all four sides as well as a flat centre
// or a large majority of cells in the background colour.
export function blankCard(grid) {
  if (grid?.length!==67) return false
  const backdrop=grid[0]
  let same=0
  for(let i=0;i<64;i++) {
    const delta=Math.abs(grid[i]-backdrop)
    if((i<8 || i>=56 || i%8===0 || i%8===7) && delta>4)return false
    if(delta<=3) same++
  }
  return same>=56 || (same>=40 && (backdrop>=240 || backdrop<=15))
}

function decode(bytes) {
  return jpeg.decode(bytes,{useTArray:true,tolerantDecoding:false,maxResolutionInMP:3.3,maxMemoryUsageInMB:52})
}

// Downsample locally for ordinary publisher JPEGs. Bounded bilinear sampling
// leaves the full composition intact and reserves the image service for formats
// which the JPEG decoder cannot read.
function scaled(raw,limit) {
  const scale=Math.max(raw.width,raw.height)/limit
  if(scale<=1)return raw
  const width=Math.round(raw.width/scale),height=Math.round(raw.height/scale)
  const data=new Uint8Array(width*height*4),stride=raw.width*4
  for(let y=0;y<height;y++) {
    const sy=(y+.5)*raw.height/height-.5,iy=Math.floor(sy),dy=sy-iy
    const y0=iy*stride,y1=Math.min(iy+1,raw.height-1)*stride
    for(let x=0;x<width;x++) {
      const sx=(x+.5)*raw.width/width-.5,ix=Math.floor(sx),dx=sx-ix
      const a=ix*4,b=Math.min(ix+1,raw.width-1)*4,out=(y*width+x)*4
      for(let c=0;c<3;c++){
        const upper=raw.data[y0+a+c]*(1-dx)+raw.data[y0+b+c]*dx
        const lower=raw.data[y1+a+c]*(1-dx)+raw.data[y1+b+c]*dx
        data[out+c]=Math.round(upper*(1-dy)+lower*dy)
      }
      data[out+3]=255
    }
  }
  return {width,height,data}
}

export async function thumbnail(bytes,env,state) {
  // Small JPEGs from RSS are already a usable size. Re-encode without EXIF
  // or trailing data. Bound memory before decoding large publisher assets.
  const jpegSource=bytes[0]===255 && bytes[1]===216
  if (jpegSource || bytes.toString('ascii',8,12)==='WEBP') {
    try {
      const data=jpegSource ? decode(bytes) : await decodeWebP(bytes)
      if(!data)throw Error('No local decoder')
      const fingerprintsOfSource=fingerprints(data)
      let image=jpeg.encode(scaled(data,1080),84).data
      if(image.length>240000)image=jpeg.encode(scaled(data,900),74).data
      if(image.length>240000)image=jpeg.encode(scaled(data,760),70).data
      return {jpeg:Buffer.from(image),...fingerprintsOfSource}
    } catch { /* The platform decoder handles larger and progressive originals. */ }
  }
  if(state.transforms>=120)throw Error('Daily transformation allowance used')
  state.transforms++
  const image=await publisherJPEG(env,bytes)
  return {jpeg:image,...fingerprints(decode(image))}
}
