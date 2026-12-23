// Read-only local check. Neither personal posts nor accounts are read or exported.
import { DatabaseSync } from 'node:sqlite'
import { strict as assert } from 'node:assert'
import { fileURLToPath } from 'node:url'
const db = new DatabaseSync(process.env.FIELDNEWS_DB || fileURLToPath(new URL('../Service/data/news.sqlite', import.meta.url)), {readOnly:true})
const checkedAt = new Date()
const rows = db.prepare(`SELECT id,rank,publishedAt, json_extract(payload,'$.source') AS source, json_extract(payload,'$.platform') AS platform,
    json_extract(payload,'$.englishRank') AS englishRank, json_extract(payload,'$.topic') AS topic,
    json_extract(payload,'$.region') AS region, json_extract(payload,'$.url') AS url
  FROM stories WHERE kind='media' AND rank IS NOT NULL AND removed=0 ORDER BY rank`).all()
const updatedAt = db.prepare("SELECT value FROM metadata WHERE key='updatedAt'").get().value
db.close()
function check(items) {
  assert.equal(items.length,10)
  assert.equal(new Set(items.map(x=>x.url)).size,10)
  assert.ok(items.every(x=>!!x.source && /^https?:\/\//.test(x.url)))
  const dates=items.map(x=>Date.parse(x.publishedAt))
  assert.ok(dates.every((date,i)=>date<=Date.parse(updatedAt) && (!i || date <= dates[i-1])))
  return {count:items.length,newest:items[0].publishedAt,oldest:items.at(-1).publishedAt,
      minutesOldAtRefresh:dates.map(x=>Math.round((Date.parse(updatedAt)-x)/60000*10)/10)}
}
const english=rows.filter(x=>x.englishRank).sort((a,b)=>a.englishRank-b.englishRank)
const distinct=key=>new Set(rows.map(x=>x[key])).size
console.log(JSON.stringify({checkedAt,updatedAt,stories:rows.length,sources:distinct('source'),topics:distinct('topic'),regions:distinct('region'),
    platforms:Object.fromEntries([...new Set(rows.map(x=>x.platform).filter(Boolean))].sort().map(platform=>[platform,rows.filter(x=>x.platform===platform).length])),
    preferEnglish:check(english),global:check(rows.slice(0,10))}, null, 2))
