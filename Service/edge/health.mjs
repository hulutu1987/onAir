// Only emitted fields (no raw paths, auth or story bodies) are suitable for reports.
export function operatorHealth({mode,primary,standby,last},edition,now=Date.now()) {
  const acceptable=new Set(['published','fresh','waiting','busy','changed'])
  function brief(record,role) {
    if(!record)return null
    const age=now-Date.parse(record.at)
    const missingHeartbeat=!(age>=-30_000 && age<=720_000)
    return {status:record.status,at:record.at,stage:record.stage,trigger:record.trigger,missingHeartbeat,
      ok:!missingHeartbeat && record.role===role && acceptable.has(record.status)}
  }
  const a=brief(primary,'primary'), b=brief(standby,'standby')
  const consistent=last?.mode==='active' && ['primary','standby'].includes(last.role) &&
    last.updatedAt===edition.updatedAt && edition.publisher==='edge-'+last.role
  return {mode,primary:a,standby:b,lastRole:last?.role,consistent,
    healthy:Boolean(mode==='active' && a?.ok && b?.ok && consistent)}
}

export function trendHealth(last,feed,now=Date.now()) {
  const t=last?.trends
  const age=now-t?.at
  const boards=Object.values(t?.markets??{}).filter(m=>now-m.at>=-30_000 && now-m.at<1800000)
  const current=last?.updatedAt===feed.updatedAt && age>=-30000 && age<900000
  const homes=[feed.top,feed.stories.filter(s=>s.englishRank)]
  const ranked=homes.every(rows=>rows.length===10 && rows.every(s=>s.ranking.version===3))
  const providers=Object.entries(t?.providers??{}).filter(([,count])=>count>0).map(([name])=>name)
  return {
    current,ranked,searchReady:current && boards.length>0,marketCount:boards.length,
    marketRegions:t?.marketRegions??0,providers,unavailable:Object.keys(t?.errors??{}),
    boardTime:t?.boardCheck?new Date(t.boardCheck).toISOString():null,
    candidates:t?.candidates??0,events:t?.events??0,searchHits:t?.searchHits??0,networkHits:t?.networkHits??0,
    ...(t?.voices&&{voices:Object.fromEntries(['at','x','truth','screened','archive','citations','selected','linked','bulletins',
      'xAvailable','truthAvailable','truthArchive','truthRSS','rechecked','unavailable'].filter(k=>Number.isSafeInteger(t.voices[k])||
      typeof t.voices[k]==='boolean').map(k=>[k,t.voices[k]]))}),
    ...(Number.isInteger(t?.ratedStories)&&{ratedStories:t.ratedStories}),
    confirmedObservations:t?.observations??0,weights:t?.weights,
    globalPhotos:homes[0].filter(s=>s.imageURL).length,englishPhotos:homes[1].filter(s=>s.imageURL).length,
    categoryCount:new Set(feed.stories.map(s=>s.topic)).size,
    healthy:Boolean(current && ranked && t?.mode==='live' && boards.length && providers.length)
  }
}
