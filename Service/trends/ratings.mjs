import {topicSlugs} from '../topics.mjs'
const day=86400000
function setup(db){
  db.exec(`CREATE TABLE IF NOT EXISTS audience(
    id TEXT PRIMARY KEY,seq INTEGER NOT NULL,topic TEXT,n INTEGER NOT NULL,total INTEGER NOT NULL,
    at INTEGER NOT NULL,received INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS audience_time ON audience(at);
    CREATE INDEX IF NOT EXISTS audience_cleanup ON audience(received);
    CREATE TABLE IF NOT EXISTS audience_windows(id TEXT PRIMARY KEY REFERENCES audience(id) ON DELETE CASCADE,samples TEXT NOT NULL) STRICT;`)
}
// Only the private community binding can send snapshots. A retry or an older
// in-flight response cannot double count a score or revive a deleted vote.
export function acceptRatings(db,batch,now=Date.now()){
  if(!Array.isArray(batch)||!batch.length||batch.length>64)return false
  for(const {id,seq,topic,count,total,at,windows} of batch){
    if(!/^(?:feed-[a-f0-9]{24}|(?:post|link)-[a-f0-9-]{36})$/.test(id)||
      ![seq,count,total,at].every(Number.isSafeInteger)||seq<1||count<0||total<count||total>10*count||
      at<0||at>now+60000||count>0&&(!at||!Object.hasOwn(topicSlugs,topic)))return false
    if(windows!==undefined){
      if(!Array.isArray(windows)||windows.length>169)return false
      let n=0,sum=0,latest=0
      for(const bucket of windows){
        if(!Array.isArray(bucket)||bucket.length!==3||!bucket.every(Number.isSafeInteger))return false
        const [time,size,points]=bucket
        if(time<=0||time%3600000||size<1||points<size||points>size*10)return false
        n+=size;sum+=points;latest=Math.max(latest,time)
      }
      if(n!==count||sum!==total||at!==latest)return false
    }
  }
  setup(db)
  const write=db.prepare(`INSERT INTO audience VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET seq=excluded.seq,topic=excluded.topic,n=excluded.n,
      total=excluded.total,at=excluded.at,received=excluded.received WHERE excluded.seq>audience.seq`)
  const save=db.prepare('INSERT OR REPLACE INTO audience_windows VALUES(?,?)')
  for(const {id,seq,topic,count,total,at,windows} of batch){
    if(write.run(id,seq,count?topic:null,count,total,at,now).changes)
      save.run(id,JSON.stringify(windows??(count?[[at,count,total]]:[])))
  }
  return true
}
export function recentRatings(db,now){
  setup(db)
  db.prepare('DELETE FROM audience WHERE received<?').run(now-30*day)
  return db.prepare(`SELECT id,topic,n,total,at,samples FROM audience LEFT JOIN audience_windows USING(id)
    WHERE at>? AND n>0 ORDER BY at DESC LIMIT 5000`).all(now-7*day)
    .map(({samples,...row})=>({...row,...(samples&&{windows:JSON.parse(samples)})}))
}
export function readerScores(rows,now){
  const topics=new Map(),direct=new Map()
  for(const row of rows){
    const {id,topic}=row
    let n=0,weighted=0,signal=0
    for(const [at,count,total] of row.windows??[[row.at,row.n,row.total]]){
      if(at<=now-7*day)continue
      const decay=2**(-Math.max(0,now-at)/(2*day))
      n+=count;weighted+=count*decay;signal+=(total-5.5*count)*decay/4.5
    }
    if(!n)continue
    // Prior mean 5.5. A single vote is worth at most 2/3 of a ranking
    // point on its own story. Personal posts also contribute to the desk.
    direct.set(id,6*signal/(n+8))
    const bucket=topics.get(topic)??{value:0,weight:0}
    const weight=Math.min(12,n)*weighted/n
    bucket.value+=weight*signal/weighted
    bucket.weight+=weight
    topics.set(topic,bucket)
  }
  return ({id,topic})=>{
    const bucket=topics.get(topic)
    return Math.round(100*((direct.get(id)??0)+(bucket?bucket.value/(24+bucket.weight):0)))/100
  }
}
