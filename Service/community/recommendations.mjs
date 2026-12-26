import {diversify, valueScore} from './x-value.mjs'

export const recommendationVersion = 'onair-x-v2'
const day = 86_400_000
const publisher = name => String(name ?? '').trim().toLowerCase().replace(/^bbc (?:news|sport)$/, 'bbc')
const actions = {save:1.6, high:1.45, repost:1.2, comment:0.35, dismiss:-1.1, low:-1.9, report:-2.7}
const interestWeights = {...actions, rank:0.60, fresh:0.35, seen:-1.1}
const alertWeights = {...actions, fresh:0.45}
export const alertWindow = 15 * 60_000

export function dismissedIDs(db, reader) {
  return db.prepare(`SELECT storyID FROM library_dismissed WHERE owner=?
    ORDER BY dismissedAt DESC,rowid DESC LIMIT 1000`).all(reader).map(row => row.storyID)
}

// Keep each compound SELECT at five terms or fewer for Durable Objects.
// Bounded account-local reads. No drafts, bookmark archives, comment text,
// transcripts, report reasons, raw device data or client-provided source names.
const history = `
  WITH recent AS (
    SELECT * FROM (SELECT storyID, 'save' AS action, NULL AS atTime, 1 AS strength
      FROM library_saved WHERE owner=$reader ORDER BY position DESC LIMIT 48)
    UNION ALL
    SELECT * FROM (SELECT storyID, CASE WHEN score >= 7 THEN 'high' ELSE 'low' END,
      updatedAt, CASE WHEN score >= 7 THEN (score-6)/4.0 ELSE (5-score)/4.0 END
      FROM nm_ratings WHERE userID=$reader AND score NOT IN (5,6) ORDER BY updatedAt DESC LIMIT 48)
    UNION ALL
    SELECT * FROM (SELECT target, 'repost', publishedAt, 1 FROM stories
      WHERE owner=$reader AND kind='repost' AND target IS NOT NULL AND removed=0
      ORDER BY publishedAt DESC LIMIT 48)
    UNION ALL
    SELECT * FROM (SELECT storyID, 'comment', createdAt, 1 FROM comments
      WHERE userID=$reader ORDER BY createdAt DESC LIMIT 48)
    UNION ALL
    SELECT * FROM (SELECT storyID, 'report', reportedAt, 1 FROM reports
      WHERE userID=$reader ORDER BY reportedAt DESC LIMIT 48)
  ), combined AS (
    SELECT * FROM recent
    UNION ALL
    SELECT * FROM (SELECT storyID, 'dismiss', dismissedAt, 1 FROM library_dismissed
      WHERE owner=$reader AND learn=1 ORDER BY dismissedAt DESC,rowid DESC LIMIT 48)
  )
  SELECT s.id, r.action, coalesce(r.atTime,s.publishedAt) AS occurred, r.strength,
    json_extract(s.payload,'$.source') AS source, json_extract(s.payload,'$.topic') AS topic
  FROM combined r JOIN stories s ON s.id=r.storyID
  LEFT JOIN nm_adjustments a ON s.id=a.storyID
  WHERE s.kind='media' AND s.removed=0 AND a.verdict IS NOT 'no'
    AND json_extract(s.payload,'$.review.safety')='passed'
    AND json_extract(s.payload,'$.review.sourceStatus')='matched'
    AND (r.action IN ('dismiss','report') OR NOT EXISTS
      (SELECT 1 FROM library_dismissed WHERE storyID=s.id AND owner=$reader))
    AND (r.action='report' OR NOT EXISTS
      (SELECT 1 FROM reports WHERE storyID=s.id AND userID=$reader))`

function record(map, key, action, amount) {
  const signals = map.get(key) ?? {}
  signals[action] = (signals[action] ?? 0) + amount
  map.set(key, signals)
}

export function preferences(db, reader, now) {
  const state = db.prepare('SELECT settings,topics,push FROM library_state WHERE owner=?').get(reader)
  if (state && JSON.parse(state.settings).personalizedNews === false) return null
  let dismissalsOnly = true
  const seen = new Set(), distinct = new Set(), topics = new Map(), sources = new Map()
  for (const event of db.prepare(history).all({reader})) {
    const time = typeof event.occurred === 'number' ? event.occurred : Date.parse(event.occurred)
    if (!Number.isFinite(time) || now - time > 30 * day) continue
    // Each article can contribute once per action, including repeat comments.
    const key = event.action + ':' + event.id
    if (distinct.has(key)) continue
    distinct.add(key)
    const signal = event.strength * 2 ** (-Math.max(0, now - time) / (7 * day))
    if (event.action !== 'dismiss') dismissalsOnly = false
    seen.add(event.id)
    record(topics, event.topic, event.action, signal)
    record(sources, publisher(event.source), event.action, signal)
  }
  if (!seen.size) return null
  const selected = state && JSON.parse(state.topics)
  const push = state && JSON.parse(state.push)
  return {topics, sources, seen, selected, push, dismissalsOnly}
}

// Bounded affinity estimates, not raw action counts or trained probabilities.
function affinity(item, profile) {
  const topic = profile.topics.get(item.topic), source = profile.sources.get(publisher(item.source))
  const signals = {}
  for (const key of Object.keys(actions)) {
    const topicShare = key === 'report' ? 0.15 : key === 'dismiss' ? 0.55 : 0.75
    const mass = topicShare * (topic?.[key] ?? 0) + (1 - topicShare) * (source?.[key] ?? 0)
    signals[key] = mass / (1 + mass)
  }
  return signals
}
const freshness = (item, now, halfLife) => 2 ** (-Math.max(0, now - Date.parse(item.publishedAt)) / halfLife)

// Reserve room for other selected topics on the first screen. Never elevate
// an already acted-on story or one with net negative affinity to fill a quota.
function mixTopics(ranked, alternatives) {
  const front = [], counts = new Map()
  for (const item of ranked) {
    if (front.length === 10) break
    const n = counts.get(item.topic) ?? 0
    if (n >= 6 || !alternatives.has(item)) continue
    front.push(item)
    counts.set(item.topic, n + 1)
  }
  // Keep all deferred stories in score order, even with a single subscription.
  const promoted = new Set(front)
  return [...front, ...ranked.filter(item => !promoted.has(item))]
}

function interests(stories, profile, now, dismissed) {
  // Keep creator positions, the global and English leaderboards and the
  // unselected categories intact. Only permute already visible media slots.
  const eligible = item => !dismissed.has(item.id) && item.kind === 'media' && item.correction?.verdict !== 'no' &&
    item.review?.safety === 'passed' && item.review.sourceStatus === 'matched' &&
    (!profile.selected || profile.selected.includes(item.topic))
  const media = stories.filter(eligible)
  // With only negative feedback, preserve the existing order of unrelated
  // stories. Do not activate a whole new feed layout on the first swipe.
  if (profile.dismissalsOnly) {
    const demoted = media.map((item,index) => ({
      item, position:index - 12 * actions.dismiss * affinity(item, profile).dismiss
    })).sort((a,b) => a.position-b.position)
    let next = 0
    return stories.map(item => eligible(item) ? demoted[next++].item : item)
  }
  const alternatives = new Set()
  const ranked = diversify(media.map((item, index) => {
    const signals = affinity(item, profile)
    if (!profile.seen.has(item.id) && valueScore(signals, actions) >= 0.001) alternatives.add(item)
    const features = {...signals, rank:1 - index / media.length,
      fresh:freshness(item, now, 6 * 3_600_000), seen:Number(profile.seen.has(item.id))}
    return {item, publisher:publisher(item.source), score:valueScore(features, interestWeights)}
  }), 0.65, 0.55)
  const mixed = mixTopics(ranked, alternatives)
  let next = 0
  return stories.map(item => eligible(item) ? mixed[next++] : item)
}

// Use the entire visible fresh window on both delivery paths. A previously
// published item can compete but the delivery ledger prevents a second push.
export function importantAlerts(wire, profile, now, hidden = new Set()) {
  const candidates = []
  for (const item of wire) {
    if (item.voice || item.priority !== 'important' || hidden.has(item.id) || profile.seen.has(item.id) ||
        profile.push?.important === false || (profile.push && !profile.push.topics.includes(item.topic)) ||
        (profile.selected && !profile.selected.includes(item.topic))) continue
    const age = now - Date.parse(item.publishedAt)
    if (!(age >= 0 && age < alertWindow)) continue
    const signals = affinity(item, profile)
    // Even a single fresh candidate must clear strong negative feedback.
    const score = valueScore({...signals, fresh:freshness(item, now, alertWindow)}, alertWeights)
    if (score > 0.001) candidates.push({item, publisher:publisher(item.source), score})
  }
  return new Set(diversify(candidates, 0.4, 0.35).slice(0, 2).map(item => item.id))
}

export function personalize(db, reader, feed, now = Date.now()) {
  const profile = preferences(db, reader, now)
  const dismissed = new Set(feed.dismissedIDs ?? dismissedIDs(db, reader))
  if (profile) feed.stories = interests(feed.stories, profile, now, dismissed)
  if (!feed.wire || (!profile && !dismissed.size)) return
  const selected = profile && importantAlerts(feed.wire, profile, now, dismissed)
  feed.wire = feed.wire.map(item => item.priority === 'important' &&
    (selected ? !selected.has(item.id) : dismissed.has(item.id)) ? {...item, recommendAlert:false} : item)
}
