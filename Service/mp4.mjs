import {Buffer} from 'node:buffer'
import {check} from './fields.mjs'
export const maxVideoBytes=12*1024*1024
const requireValid=ok=>check(ok,'Use a self-contained H.264 MP4 up to 30 seconds with optional AAC audio.',422)

// Walk only known ISO BMFF containers, never interpret payload bytes as boxes.
// Strip optional metadata (including QuickTime location tags) in place so
// absolute sample offsets remain unchanged. Human review still precedes release.
export function inspectMP4(buf){
  check(buf.length<=maxVideoBytes,'Video exceeds 12 MB.',413)
  const type=p=>buf.toString('latin1',p,p+4)
  const num=p=>buf.readUInt32BE(p)
  const wide=p=>Number(buf.readBigUInt64BE(p))
  let budget=2048
  function boxes({start,end},skip=0){
    const result=[]
    for(let at=start+skip;at<end;){
      requireValid(--budget>0 && end-at>=8)
      let size=num(at), header=8
      const tag=type(at+4)
      if(size===1){
        requireValid(end-at>=16)
        size=wide(at+8);header=16
      }else if(size===0)size=end-at
      requireValid(size>=header && size<=end-at)
      if(['udta','meta','uuid','free','skip'].includes(tag)){
        buf.write('free',at+4,4,'ascii')
        buf.fill(0,at+header,at+size)
      }else result.push({tag,start:at+header,end:at+size})
      at+=size
    }
    return result
  }
  function one(list,tag,min=0){
    const hits=list.filter(x=>x.tag===tag)
    requireValid(hits.length===1 && hits[0].end-hits[0].start>=min)
    return hits[0]
  }
  function clock(box){
    const v=buf[box.start],p=box.start+(v?20:12)
    requireValid(v<=1&&p+(v?12:8)<=box.end)
    const hz=num(p),ticks=v?wide(p+4):num(p+4)
    requireValid(hz>0&&ticks>0&&ticks<=hz*30)
    return {duration:ticks/hz,hz}
  }
  const root=boxes({start:0,end:buf.length})
  requireValid(root[0]?.tag==='ftyp'&&root.every(x=>['ftyp','moov','mdat','wide'].includes(x.tag)))
  const ftyp=one(root,'ftyp',8)
  requireValid(/^(?:isom|iso[2-6]|mp4[12]|avc1|M4V )$/.test(type(ftyp.start)))
  const movie=boxes(one(root,'moov')), payloads=root.filter(x=>x.tag==='mdat'&&x.end>x.start)
  requireValid(payloads.length>0&&payloads.length<=32&&!movie.some(x=>x.tag==='mvex'))
  const {duration}=clock(one(movie,'mvhd',20))
  const seen=new Set()
  for(const track of movie.filter(x=>x.tag==='trak')){
    const media=boxes(one(boxes(track),'mdia'))
    const {hz}=clock(one(media,'mdhd',20))
    const kind=type(one(media,'hdlr',12).start+8),video=kind==='vide'
    requireValid((video||kind==='soun')&&!seen.has(kind))
    seen.add(kind)
    const minf=boxes(one(media,'minf'))
    const dref=one(boxes(one(minf,'dinf')),'dref',8),refs=boxes(dref,8)
    requireValid(num(dref.start+4)===1&&refs.length===1&&num(one(refs,'url ',4).start)===1)
    const table=boxes(one(minf,'stbl'))
    const stsd=one(table,'stsd',8),codecs=boxes(stsd,8)
    requireValid(num(stsd.start+4)===1&&codecs.length===1)
    const codec=codecs[0]
    requireValid(codec.end>=codec.start+8&&buf.readUInt16BE(codec.start+6)===1)
    if(video){
      requireValid(['avc1','avc3'].includes(codec.tag)&&codec.end>=codec.start+78)
      for(const p of [codec.start+24,codec.start+26])requireValid(buf.readUInt16BE(p)>0&&buf.readUInt16BE(p)<=4096)
      one(boxes(codec,78),'avcC',7)
    }else requireValid(codec.tag==='mp4a')
    const timing=one(table,'stts',8),entries=num(timing.start+4)
    requireValid(entries>0&&entries<=12000&&timing.start+8+entries*8===timing.end)
    let ticks=0,samples=0
    for(let p=timing.start+8;p<timing.end;p+=8){
      samples+=num(p);ticks+=num(p)*num(p+4)
    }
    requireValid(samples>0&&samples<=12000&&ticks>0&&ticks<=hz*30)
    const sizes=one(table,'stsz',12)
    requireValid(num(sizes.start+8)===samples)
    let total=samples*num(sizes.start+4)
    if(!total){
      requireValid(sizes.start+12+4*samples===sizes.end)
      for(let p=sizes.start+12;p<sizes.end;p+=4)total+=num(p)
    }
    requireValid(total>0&&total<=payloads.reduce((n,x)=>n+x.end-x.start,0))
    const offsets=table.filter(x=>['stco','co64'].includes(x.tag))
    requireValid(offsets.length===1)
    const offset=offsets[0],step=offset.tag==='co64'?8:4
    requireValid(offset.end>=offset.start+8)
    const count=num(offset.start+4)
    requireValid(count>0&&count<=samples&&offset.start+8+step*count===offset.end)
    // stsc maps sample runs to chunks. Every referenced sample, including
    // the tail of the last chunk, must fit inside one media-data box.
    const mapping=one(table,'stsc',20),runs=num(mapping.start+4)
    requireValid(runs>=1&&runs<=count&&mapping.start+8+12*runs===mapping.end)
    let sample=0
    for(let k=0;k<runs;k++){
      const pos=mapping.start+8+k*12,first=num(pos),perChunk=num(pos+4)
      const next=k+1===runs?count+1:num(pos+12)
      requireValid((k||first===1)&&first<next&&next<=count+1&&perChunk>=1&&num(pos+8)===1)
      for(let i=first;i<next;i++){
        const addr=offset.start+8+(i-1)*step,position=step===4?num(addr):wide(addr)
        requireValid(sample+perChunk<=samples)
        let length=num(sizes.start+4)*perChunk
        if(!length)for(let j=0;j<perChunk;j++)length+=num(sizes.start+12+(sample+j)*4)
        requireValid(length>0&&payloads.some(x=>position>=x.start&&position+length<=x.end))
        sample+=perChunk
      }
    }
    requireValid(sample===samples)
  }
  requireValid(seen.has('vide'))
  return duration
}
export function decodeClip(data){
  check(typeof data==='string'&&data.length>24&&data.length<=maxVideoBytes/3*4,'Choose an MP4 up to 12 MB.',413)
  check(data.length%4===0 && !/[^A-Za-z0-9+/=]/.test(data)&&
    (data.indexOf('=')<0||data.endsWith('=')&&data.indexOf('=')>=data.length-2),'Invalid video encoding.')
  const bytes=Buffer.from(data,'base64')
  const duration=inspectMP4(bytes)
  return {bytes,duration}
}
