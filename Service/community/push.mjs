import {createHash, randomUUID} from 'node:crypto'
import {check, topics} from '../fields.mjs'
import {dismissedIDs,preferences,importantAlerts,alertWindow} from './recommendations.mjs'
import {publicationTime} from '../feeds/publication.mjs'

const minute = 60_000
const fresh = alertWindow
const breakingWindow = 90 * minute
const lifetime = 5 * minute
const backoff = [15_000, 45_000, 90_000]
const validMinute = n => Number.isInteger(n) && n >= 0 && n < 1440

export function pushPreferences(value) {
  if (value === null) return {breaking:true, important:true, topics:[...topics], quiet:false, start:1320, end:420}
  const {breaking, important, topics:allowed, quiet, start, end} = value ?? {}
  check([breaking, important, quiet].every(v => typeof v === 'boolean') &&
    validMinute(start) && validMinute(end) && (!quiet || start !== end) &&
    Array.isArray(allowed) && allowed.length <= topics.size && allowed.every(t => topics.has(t)) &&
    new Set(allowed).size === allowed.length && Object.keys(value).length === 6, 'Invalid news notification settings.')
  return {breaking, important, topics:[...topics].filter(t => allowed.includes(t)), quiet, start, end}
}

// Use local civil time on the receiving phone. Two linked phones may be in
// different zones. Some mobile devices report fixed offsets as GMT+03:00.
function localClock(zone) {
  check(typeof zone === 'string' && zone.length <= 100, 'Invalid notification time zone.')
  const offset = /^(?:UTC|GMT)([-+])([01]\d|2[0-3]):?([0-5]\d)$/.exec(zone)
  if (offset) {
    const delta = (offset[1] === '-' ? -1 : 1) * (+offset[2] * 60 + +offset[3])
    return now => (Math.floor(now / minute) + delta + 1440) % 1440
  }
  try {
    const clock = new Intl.DateTimeFormat('en-GB', {timeZone:zone, hour:'2-digit', minute:'2-digit', hourCycle:'h23'})
    return now => {
      const [hour, mins] = clock.format(now).split(':')
      return +hour * 60 + +mins
    }
  } catch { check(false, 'Invalid notification time zone.') }
}

function deadline(row, story, now, expiry) {
  const prefs = pushPreferences(JSON.parse(row.push))
  const interests = JSON.parse(row.topics)
  if (story.priority === 'breaking') {
    if (!prefs.breaking) return 0
  } else if (!prefs.important || !prefs.topics.includes(story.topic) ||
      (interests !== null && !interests.includes(story.topic))) return 0
  if (!prefs.quiet) return expiry
  const clock = localClock(row.timeZone)
  // Bound provider storage at the next quiet minute. Stepping by actual
  // minute boundaries also handles skipped and repeated hours during DST.
  for (let t = now; t < expiry; t = (Math.floor(t / minute) + 1) * minute) {
    const m = clock(t)
    if (prefs.start < prefs.end ? m >= prefs.start && m < prefs.end : m >= prefs.start || m < prefs.end) {
      return t === now ? 0 : t
    }
  }
  return expiry
}

function installationID(value) {
  check(typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value),
    'Invalid notification installation.')
  return createHash('sha256').update(value.toLowerCase()).digest('hex')
}

// Only this small set of public wire fields ever enters a notification.
function bulletin(item) {
  const {id, priority, publishedAt, topic, title, source} = item
  return {id, priority, publishedAt, topic, title, source}
}

function delivery(row, item, expiry) {
  const {id, platform, environment, token} = row
  const notificationTitle = item.priority === 'test' ? 'onAir · Test notification' :
    (item.priority === 'breaking' ? '⚡ Breaking news · ' : 'Important news · ') + item.source
  return {device:{id, platform, environment, token},
    message:{kind:'wire', ...bulletin(item), account:row.owner, libraryRevision:String(row.revision ?? 0),
      expiresAt:new Date(expiry).toISOString(), notificationTitle, body:item.title}}
}

const preferenceJoin = 'LEFT JOIN library_state l ON l.owner = d.owner'
const preferenceColumns = 'd.id, d.owner, d.timeZone, l.push, l.topics, l.revision'

export class PushQueue {
  constructor(store) {
    this.store = store
    this.db = store.db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS push_devices(
        id TEXT PRIMARY KEY, installation TEXT NOT NULL UNIQUE,
        owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        platform TEXT NOT NULL, environment TEXT NOT NULL, token TEXT NOT NULL UNIQUE,
        timeZone TEXT NOT NULL, joined INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS push_by_owner ON push_devices(owner);
      CREATE TABLE IF NOT EXISTS push_items(
        story TEXT PRIMARY KEY, published INTEGER NOT NULL, level INTEGER NOT NULL, document TEXT
      ) STRICT;
      CREATE INDEX IF NOT EXISTS push_by_time ON push_items(published);
      CREATE TABLE IF NOT EXISTS push_jobs(
        device TEXT NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
        story TEXT NOT NULL REFERENCES push_items(story) ON DELETE CASCADE,
        level INTEGER NOT NULL, expiry INTEGER NOT NULL, due INTEGER,
        attempts INTEGER NOT NULL DEFAULT 0, lease TEXT, sent INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(device, story)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS push_by_story ON push_jobs(story);
      CREATE INDEX IF NOT EXISTS push_due ON push_jobs(due) WHERE due IS NOT NULL;
      CREATE INDEX IF NOT EXISTS push_order ON push_jobs(level DESC, due) WHERE due IS NOT NULL;
    `)
  }
  register(user, input, now = Date.now()) {
    const key = installationID(input?.installation)
    const db = this.db
    if (input.enabled === false) {
      db.prepare('DELETE FROM push_devices WHERE installation=? AND owner=?').run(key, user)
      return {ok:true}
    }
    const {platform, environment, token, timeZone} = input
    check(input.enabled === true && typeof token === 'string' &&
      (platform === 'android' && environment === 'production' && /^[a-zA-Z0-9_.:=-]{32,4096}$/.test(token) ||
       platform === 'ios' && ['sandbox','production'].includes(environment) && /^(?:[0-9a-f]{2}){16,512}$/.test(token)),
    'Invalid notification registration.')
    localClock(timeZone)
    return this.store.atomic(() => {
      const prior = db.prepare('SELECT * FROM push_devices WHERE installation=?').get(key)
      if (prior?.owner === user && prior.platform === platform && prior.environment === environment &&
          prior.token === token && prior.timeZone === timeZone) return {ok:true}
      // Account switches and reinstallation invalidate the previous queue.
      // Keep pending work across a token rotation on the same account.
      db.prepare('DELETE FROM push_devices WHERE token=? AND installation<>?').run(token, key)
      if (prior?.owner === user && prior.platform === platform && prior.environment === environment) {
        db.prepare('UPDATE push_devices SET token=?, timeZone=? WHERE id=?').run(token, timeZone, prior.id)
      } else {
        if (prior) db.prepare('DELETE FROM push_devices WHERE installation=?').run(key)
        check(db.prepare('SELECT count(*) AS n FROM push_devices WHERE owner=?').get(user).n < 24,
          'Too many notification devices.', 429)
        db.prepare('INSERT INTO push_devices VALUES(?,?,?,?,?,?,?,?)')
          .run(randomUUID(), key, user, platform, environment, token, timeZone, now)
      }
      return {ok:true}
    })
  }
  invalidate(device) {
    return this.db.prepare('DELETE FROM push_devices WHERE id=? AND token=?').run(device.id, device.token).changes
  }
  test(user, installation, now = Date.now()) {
    const row = this.db.prepare(`SELECT d.*, l.revision FROM push_devices d ${preferenceJoin}
      WHERE d.owner=? AND d.installation=?`).get(user, installationID(installation))
    check(row, 'Enable news notifications on this device first.', 404)
    return delivery(row, {id:'feed-' + randomUUID().replaceAll('-', '').slice(0,24), priority:'test',
      title:'Notifications are working. Tap to open 24h Live.', topic:'国际', source:'onAir',
      publishedAt:new Date(now).toISOString()}, now + minute)
  }
  enqueue(wire, now = Date.now()) {
    const db = this.db
    return this.store.atomic(() => {
      db.prepare('DELETE FROM push_items WHERE published<=?').run(now - breakingWindow)
      // This ledger contains only the most recent 90 minutes. A quiet-hour
      // suppression or an opt-out consumes the event even with no pending jobs.
      const previous = new Map(db.prepare('SELECT * FROM push_items').all().map(x => [x.story, x]))
      const save = db.prepare(`INSERT INTO push_items VALUES(?,?,?,?) ON CONFLICT(story)
        DO UPDATE SET level=excluded.level, document=excluded.document`)
      const insert = db.prepare(`INSERT INTO push_jobs(device, story, level, expiry, due) VALUES(?,?,?,?,?)
        ON CONFLICT(device,story) DO UPDATE SET level=excluded.level, expiry=excluded.expiry, due=excluded.due, attempts=0
        WHERE push_jobs.due IS NOT NULL AND push_jobs.lease IS NULL AND push_jobs.level<excluded.level`)
      const choices = new Map()
      let devices, queued = 0
      // The caller supplies a complete, validated, screened edition.
      for (const item of wire) {
        if(item.voice)continue
        const {id, priority} = item
        const published = publicationTime(item.publishedAt)
        if (!(published <= now && published > now - breakingWindow) || !/^feed-[a-f0-9]{24}$/.test(id) ||
            !topics.has(item.topic) || item.author || item.kind || item.forwardedBy || item.submittedBy) continue
        const prior = previous.get(id)
        previous.delete(id)
        const level = priority === 'breaking' ? 2 : priority === 'important' ? 1 : 0
        const highest = Math.max(prior?.level ?? 0, level)
        const document = level && level === highest ? JSON.stringify(bulletin(item)) : null
        if (prior?.level !== highest || prior?.document !== document) save.run(id, published, highest, document)
        if (level <= (prior?.level ?? 0)) continue
        const upgraded = !!prior && level === 2
        const end = Math.min(now + lifetime, (prior?.published ?? published) + (upgraded ? breakingWindow : fresh))
        if (end <= now) continue
        devices ??= db.prepare(`SELECT ${preferenceColumns}, d.joined FROM push_devices d ${preferenceJoin}`).all()
        for (const device of devices) {
          if (!upgraded && device.joined > published) continue
          const expiry = deadline(device, item, now, end)
          if (expiry <= now) continue
          if (level === 1) {
            // One decision per account, shared across linked devices. The
            // per-device deadline above always takes precedence.
            if (!choices.has(device.owner)) {
              const profile = preferences(db, device.owner, now)
              const hidden = new Set(dismissedIDs(db, device.owner))
              if (profile) {
                for (const id of this.store.hiddenWireIDs(device.owner)) hidden.add(id)
                choices.set(device.owner, importantAlerts(wire, profile, now, hidden))
              } else {
                choices.set(device.owner, hidden.size ? new Set(wire.map(x=>x.id).filter(id=>!hidden.has(id))) : null)
              }
            }
            const selected = choices.get(device.owner)
            if (selected && !selected.has(id)) continue
          }
          if (insert.run(device.id, id, level, expiry, now).changes) queued++
        }
      }
      // Withdrawal cancels retry attempts, but retain a tombstone to prevent
      // another push if a source disappears and comes back in the next feed.
      const withdraw = db.prepare('UPDATE push_items SET document=NULL WHERE story=?')
      for (const item of previous.values()) if (item.document !== null) withdraw.run(item.story)
      return queued
    })
  }
  // Synchronous transactions protect a short lease only. No transaction is
  // held during provider I/O and a recycled worker can resume expired leases.
  claim(now) {
    const db = this.db
    return this.store.atomic(() => {
      const row = db.prepare(`SELECT ${preferenceColumns}, d.platform, d.environment, d.token,
        j.story, j.expiry, j.level, j.attempts, i.level AS currentLevel, i.document
        FROM push_jobs j JOIN push_devices d ON d.id=j.device JOIN push_items i ON i.story=j.story
        ${preferenceJoin}
        WHERE j.level IN (1,2) AND j.due IS NOT NULL AND j.due<=? ORDER BY j.level DESC, j.due LIMIT 1`).get(now)
      if (!row) return null
      const item = JSON.parse(row.document)
      const expiry = item && row.level === row.currentLevel ? deadline(row, item, now, row.expiry) : 0
      // Resolve the same visibility restrictions as hiddenWireIDs, but only
      // read this one story instead of walking a 24-hour feed per recipient.
      const hidden = db.prepare(`SELECT 1 FROM stories s
        LEFT JOIN nm_adjustments a ON a.storyID=s.id
        WHERE s.id=? AND (s.kind<>'media' OR s.removed=1 OR a.verdict='no'
          OR json_extract(s.payload,'$.review.safety') IS NOT 'passed'
          OR (?=1 AND EXISTS(SELECT 1 FROM library_dismissed WHERE storyID=s.id AND owner=?))
          OR EXISTS(SELECT 1 FROM reports WHERE storyID=s.id AND userID=?)
          OR EXISTS(SELECT 1 FROM blocks WHERE blocked=s.owner AND userID=?))`).get(row.story, row.level, row.owner, row.owner, row.owner)
      if (hidden || expiry <= now || row.attempts > backoff.length) {
        db.prepare('UPDATE push_jobs SET due=NULL, lease=NULL WHERE device=? AND story=?').run(row.id, row.story)
        return {skip:true}
      }
      const lease = randomUUID()
      db.prepare('UPDATE push_jobs SET lease=?, attempts=attempts+1, due=?, expiry=? WHERE device=? AND story=?')
        .run(lease, now + minute, expiry, row.id, row.story)
      return {...delivery(row, item, expiry), lease, expiry, attempts:row.attempts}
    })
  }
  finish(job, outcome, now) {
    const {device, message, attempts, expiry, lease} = job
    if (outcome === 'invalid') {
      if (this.invalidate(device)) return 'invalid'
      // The provider rejected a superseded token while this phone rotated it.
      outcome = 'retry'
    }
    const sent = outcome === 'sent'
    const due = !sent && outcome !== 'drop' && attempts < backoff.length && now + backoff[attempts] < expiry
      ? now + backoff[attempts] : null
    this.db.prepare('UPDATE push_jobs SET due=?, sent=?, lease=NULL WHERE device=? AND story=? AND lease=?')
      .run(due, Number(sent), device.id, message.id, lease)
    return sent ? 'sent' : due === null ? 'dropped' : 'retry'
  }
  async drain(send, nowMillis) {
    const clock = () => nowMillis ?? Date.now()
    const counts = {sent:0, retry:0, invalid:0, dropped:0}
    // Leave room for provider authentication and edition reads. A subsequent
    // alarm handles the next batch, prioritizing breaking news again.
    let allowance = 20
    const run = async () => {
      while (allowance-- > 0) {
        const job = this.claim(clock())
        if (!job) break
        if (job.skip) { counts.dropped++; continue }
        let outcome
        try { outcome = await send(job.device, job.message) } catch { outcome = 'retry' }
        counts[this.finish(job, outcome, clock())]++
      }
    }
    await Promise.all([run(), run(), run(), run()])
    return counts
  }
  nextTime() {
    return this.db.prepare('SELECT MIN(due) AS next FROM push_jobs WHERE due IS NOT NULL').get().next
  }
  stats() {
    return this.db.prepare(`SELECT
      (SELECT count(*) FROM push_devices WHERE platform='android') AS android,
      (SELECT count(*) FROM push_devices WHERE platform='ios') AS ios,
      (SELECT count(*) FROM push_jobs WHERE due IS NOT NULL) AS queued,
      (SELECT count(*) FROM push_jobs WHERE sent=1) AS sent`).get()
  }
}
