// Run --capture *before* changing the ranking code. Then run without arguments
// to replay the same public candidates and clock offline against the new code.
// Individual headlines and captures stay in the ignored, local comparison folder.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { fetchFeed } from '../Service/feeds/index.mjs'
import * as ranking from '../Service/feeds/rank.mjs'
import { sources } from '../Service/feeds/sources.mjs'
import { collectSocial } from '../Service/feeds/social.mjs'
import { reviewEdition } from '../Service/safety.mjs'

const folder = new URL('../.build-phone/compare/', import.meta.url)
const save = (file, data, flag = 'w') => writeFile(new URL(file, folder), JSON.stringify(data, null, 2) + '\n', {flag, mode: 0o600})
const counts = values => Object.fromEntries(Object.entries(Object.groupBy(values, x => x))
  .sort(([a], [b]) => a.localeCompare(b)).map(([key, rows]) => [key, rows.length]))
const distinct = values => new Set(values).size
const round = value => Math.round(value * 10) / 10

// Only public feeds and public Bluesky accounts. No local database or API credentials.
export async function capture() {
  const startedAt = Date.now()
  const errors = []
  const batches = sources.map(() => [])
  let next = 0
  const onError = ({feed}, error) => errors.push({feed, error: error.message})
  async function read() {
    while (next < sources.length) {
      const i = next++
      try {
        batches[i] = await fetchFeed(sources[i], fetch)
        if (!batches[i].length) onError(sources[i], Error('No recent items'))
      } catch (error) { onError(sources[i], error) }
    }
  }
  const [social] = await Promise.all([collectSocial({env:{}, onError}), ...Array.from({length:8}, read)])
  const candidates = batches.flat().concat(social)
  const feeds = sources.map(({source, feed}, i) => ({name:source, url:feed, n:batches[i].length}))
  assert(candidates.length >= 10, 'Not enough news to test the two editions.')
  return {startedAt, now:Date.now(), candidates, feeds, errors}
}

async function evaluate({candidates, now}) {
  const ranked = ranking.rankNews(structuredClone(candidates), now, 180)
  // Text, headline consistency and attribution go through the actual local
  // reviewer. Artwork does not affect rank and would require a live request.
  const passed = await reviewEdition(ranked, {photos:false})
  const final = ranking.rankScreened(passed, now, 160)
  assert.equal(final.filter(row => row.ranking?.home).length, 10)
  assert.equal(final.filter(row => row.englishRank).length, 10)
  return final
}

function editions(rows) {
  assert(rows.length >= 10 && rows.every(row => row.review?.safety === 'passed'))
  const english = rows.filter(row => row.englishRank).sort((a,b) => a.englishRank-b.englishRank)
  const global = rows.slice(0, 10)
  const chosen = new Set(english.map(row => row.id))
  const preferEnglish = english.concat(global.filter(row => !chosen.has(row.id))).slice(0, 10)
    .sort((a,b) => Date.parse(b.publishedAt)-Date.parse(a.publishedAt))
  return {preferEnglish, global}
}

// Independent diagnostic, not the algorithm under test. Count repeated links,
// identical normalized headlines or overlap in the cited coverage of two cards.
// Different wording/languages without a shared link may still be the same event.
function duplicates(rows) {
  const links = rows.map(row => new Set([row.url, ...row.related.map(item => item.url)].filter(Boolean)))
  const titles = rows.map(row => row.title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,''))
  let pairs = 0
  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < i; j++) {
      if ((titles[i] && titles[i] === titles[j]) || [...links[i]].some(link => links[j].has(link))) pairs++
    }
  }
  return pairs
}

const publisher = source => /^BBC (News|Sport)$/.test(source) ? 'BBC' : source
const language = row => row.language ?? (row.zh || /\p{Script=Han}/u.test(row.title) ? 'zh' : 'en')
function metrics(rows, now, raw) {
  assert.equal(rows.length, 10)
  const age = rows.map(row => (now - Date.parse(row.publishedAt)) / 60000)
  assert(age.every(x => Number.isFinite(x) && x >= 0), 'Invalid publication time')
  const sorted = age.toSorted((a,b) => a-b)
  const media = Object.values(counts(rows.map(row => publisher(row.source))))
  return {
    count:rows.length, english:rows.filter(row => language(raw.get(row.url) ?? row) === 'en').length,
    within15m:age.filter(n => n <= 15).length, within30m:age.filter(n => n <= 30).length,
    meanMinutes:round(age.reduce((a,b) => a+b,0)/10), medianMinutes:round((sorted[4]+sorted[5])/2),
    latestMinutes:round(sorted[0]), oldestMinutes:round(sorted.at(-1)),
    duplicateUrls:10-distinct(rows.map(row => row.url)), duplicatePairs:duplicates(rows),
    multiSource:rows.filter(row => row.related.some(item => publisher(item.source) !== publisher(row.source))).length,
    aligned:rows.filter(row => row.review.aligned > 0).length,
    flagged:rows.filter(row => row.review.status === 'flagged').length,
    matchedSources:rows.filter(row => row.review.sourceStatus === 'matched').length,
    momentumLabels:rows.filter(row => row.ranking?.networkMomentum).length,
    topics:distinct(rows.map(row => row.topic)), regions:distinct(rows.map(row => row.region)),
    sourceNames:distinct(rows.map(row => row.source)), publishers:media.length,
    topPublisherPct:10*Math.max(...media), concentrationHHI:media.reduce((sum,n) => sum+(n*10)**2,0),
    platforms:counts(rows.map(row => row.platform ?? 'RSS'))
  }
}

const clip = (s,n) => Array.from(s ?? '').slice(0,n).join('')
function headlines(rows, now) {
  return rows.map((row,i) => ({
    rank:i+1, source:row.source, platform:row.platform ?? 'RSS', ageMinutes:round((now-Date.parse(row.publishedAt))/60000),
    title:clip(row.title,90), summary:clip(row.summary,90), url:row.url, topic:row.topic, region:row.region,
    status:row.review.status, aligned:row.review.aligned,
    networkActions:row.ranking?.socialActions, momentum:row.ranking?.networkMomentum,
    related:row.related.map(item => ({source:item.source, title:clip(item.title,90), url:item.url}))
  }))
}

async function replay() {
  const files = (await readdir(folder)).filter(name => /^sample-\d+\.json$/.test(name)).sort()
  assert(files.length, 'Run with --capture before editing the algorithm.')
  const summary = []
  const local = []
  for (const file of files) {
    const sample = JSON.parse(await readFile(new URL(file, folder), 'utf8'))
    const {now, candidates, feeds, errors, before} = sample
    const raw = new Map(candidates.map(row => [row.url,row]))
    const snapshot = {
      asOf:new Date(now).toISOString(), captureSeconds:round((now-sample.startedAt)/1000),
      candidates:candidates.length, uniqueLinks:raw.size, feeds:feeds.length, activeFeeds:feeds.filter(f=>f.n).length,
      sourceNames:distinct(candidates.map(row=>row.source)), byPlatform:counts(candidates.map(row=>row.platform ?? 'RSS')),
      bySource:counts(candidates.map(row=>row.source)), unavailable:errors.map(e=>e.feed),
      publicActionCountsAvailable:counts(candidates.filter(row=>Number.isSafeInteger(row.socialActions)).map(row=>row.platform))
    }
    const verification = {asOf:snapshot.asOf}
    const after = await evaluate(sample)
    for (const [label, entries] of Object.entries({before, after})) {
      snapshot[label] = {stories:entries.length}
      verification[label] = {}
      for (const [name, list] of Object.entries(editions(entries))) {
        snapshot[label][name] = metrics(list, now, raw)
        verification[label][name] = headlines(list, now)
      }
    }
    console.log(snapshot.asOf, snapshot.candidates, 'candidates')
    console.table([snapshot.before,snapshot.after].flatMap((version,i) =>
      ['preferEnglish','global'].map(edition => {
        const m=version[edition]
        return {version:i?'after':'before',edition,within15m:m.within15m,meanMin:m.meanMinutes,oldestMin:m.oldestMinutes,
          duplicatePairs:m.duplicatePairs,multi:m.multiSource,flagged:m.flagged,topics:m.topics,regions:m.regions,
          publishers:m.publishers,topPct:m.topPublisherPct,HHI:m.concentrationHHI}
      })))
    summary.push(snapshot)
    local.push(verification)
  }
  await save('summary.json', summary)
  await save('top10.json', local)
}
if (import.meta.main) {
  await mkdir(folder, {recursive:true, mode:0o700})
  if (process.argv[2] === '--capture') {
    const sample = await capture()
    const before = await evaluate(sample)
    editions(before)
    const name = 'sample-' + sample.now + '.json'
    await save(name, {...sample, before}, 'wx')
    console.log(name, sample.candidates.length, 'public candidates')
  } else {
    assert(!process.argv[2], 'Usage: node Tools/compare-rank.mjs [--capture]')
    await replay()
  }
}
