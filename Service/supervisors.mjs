// A supervisor adds weight to one vote on an original only when they choose
// to perform a local review. A majority, weighted or otherwise, is never a fact check.
import { randomUUID } from 'node:crypto';
import {visible} from './queries.mjs';
import { check, field } from './inputs.mjs';

const required = 10;
const weight = 3;
const windowMs = 30 * 86_400_000;
const isoDate = n => new Date(n).toISOString();

// ISO 3166-1 alpha-2. Deliberately exclude macroregions, placeholders and aliases.
const regions = new Set((`AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
 BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
 CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ
 EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
 HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ
 LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
 NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
 SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
 UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`).split(/\s+/));

function countryCode(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return regions.has(key) ? key : null;
}

// Use literal country names. Require a positive title match. A second country
// in the headline or abstract vetoes automatic attribution. A publisher's
// domicile, story language, dateline abbreviation or broad region never suffice.
const names = new Map();
for (const lang of ['en','zh-Hans','zh-Hant']) {
  const display = new Intl.DisplayNames([lang], {type:'region', fallback:'none'});
  for (const code of regions) {
    const name = display.of(code);
    if (name) names.set(name.toLowerCase(), code);
  }
}
for (const [key, aliases] of Object.entries({
  GB:['Britain','Great Britain','England','Scotland','Wales','Northern Ireland'],
  US:['United States of America'], TR:['Türkiye'], HK:['Hong Kong','香港'],
  MO:['Macao','Macau','澳门','澳門'], TW:['Taiwan','台灣','臺灣','台湾'],
  KP:['North Korea','朝鲜','北韓','北韩'],
  CZ:['Czech Republic'], CD:['Democratic Republic of the Congo','Democratic Republic of Congo','DR Congo'],
  CG:['Republic of the Congo','Republic of Congo'], PS:['Palestine','Gaza','West Bank','加沙','加薩','约旦河西岸','約旦河西岸'], AE:['阿联酋','阿聯酋'],
  CI:['Ivory Coast'], TL:['East Timor'],
  CN:['Beijing','Shanghai','Guangdong','Shenzhen','Wuhan','Xinjiang','Tibet','北京','上海','广东','廣東','深圳','新疆','西藏','内蒙古','內蒙古'],
  JP:['Tokyo','东京','東京'], KR:['South Korea','韩国','南韩','南韓','Seoul','首尔','首爾'],
  UA:['Kyiv','基辅','基輔'], RU:['Moscow','莫斯科'], IR:['Tehran','德黑兰','德黑蘭'],
  VN:['Viet Nam'], VA:['Vatican'], SZ:['Swaziland'], MK:['North Macedonia']
})) for (const alias of aliases) names.set(alias.toLowerCase(), key);
// These may be people, states, regions or common words. Manual location wins.
for (const alias of ['georgia','jordan','chad','turkey','congo','刚果','剛果','new mexico','washington',
  'new south wales','south georgia','蒙古马','蒙古馬','new england','british columbia']) names.set(alias,'?');

const escape = x => x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function regex(han) {
  const values = [...names.keys()].filter(x => /\p{Script=Han}/u.test(x) === han)
    .sort((a,b) => b.length-a.length).map(escape).join('|');
  return han ? new RegExp(values,'gu') :
    new RegExp('(?<![\\p{L}\\p{N}])(?:'+values+')(?![\\p{L}\\p{N}])','gu');
}
const hanNames = regex(true), latinNames = regex(false);
const shortNames = {US:'US',USA:'US',UK:'GB',UAE:'AE',PRC:'CN',DPRK:'KP'};
const demonyms = {american:'US',british:'GB',french:'FR',german:'DE',russian:'RU',israeli:'IL',
  palestinian:'PS',chinese:'CN',japanese:'JP',indian:'IN',ukrainian:'UA',taiwanese:'TW',
  australian:'AU',canadian:'CA',lebanese:'LB',italian:'IT',pakistani:'PK',iranian:'IR',
  turkish:'TR',spanish:'ES',mexican:'MX',brazilian:'BR',afghan:'AF',egyptian:'EG',iraqi:'IQ'};
function countries(text, found) {
  const clean = String(text ?? '').normalize('NFKC').replace(/https?:\/\/\S+|[@#]\S+/gi,' ')
    .replace(/\bUS(?=\$|D\b)/g,' ');
  const lower = clean.toLowerCase();
  for (const re of [latinNames, hanNames]) {
    for (const [word] of lower.matchAll(re)) found.add(names.get(word));
  }
  for (const [word] of clean.matchAll(/\b(?:U\.?S\.?A?|U\.?K|UAE|PRC|DPRK)\b/g)) {
    found.add(shortNames[word.replaceAll('.','')]);
  }
}
export function storyCountry(story) {
  const declared = countryCode(story.country);
  if (story.country != null && !declared) return null;
  const found = new Set();
  countries(story.title,found);
  if (!declared && (found.size !== 1 || found.has('?'))) return null;
  countries(story.summary,found);
  if (declared) {
    // A manually selected country can disambiguate a name, but should not
    // override a different, explicit place in the headline or summary.
    found.delete('?');
    found.add(declared);
  }
  // An adjective alone is insufficient, but competing nationalities are a
  // useful warning that this may be cross-border coverage.
  for (const [word] of (story.title+' '+story.summary).toLowerCase().matchAll(/[a-z]+/g)) {
    if (Object.hasOwn(demonyms,word)) found.add(demonyms[word]);
  }
  return found.size === 1 ? [...found][0] : null;
}

function atomic(db, operation) {
  if (db.atomic) return db.atomic(operation);
  // Works inside Store.atomic as well as with an independent reviewer process.
  db.exec('SAVEPOINT nm_review');
  try {
    const result = operation();
    db.exec('RELEASE nm_review');
    return result;
  } catch (error) {
    db.exec('ROLLBACK TO nm_review; RELEASE nm_review');
    throw error;
  }
}

export function setup(db) {
  atomic(db, () => {
    db.exec(`
      CREATE VIEW IF NOT EXISTS nm_originals AS
        SELECT id,owner FROM stories
        WHERE kind='original' AND target IS NULL AND owner IS NOT NULL AND removed=0
          AND json_extract(payload,'$.linkShared') IS NOT 1 AND json_extract(payload,'$.url') IS NULL
          AND json_extract(payload,'$.review.safety')='passed';
      CREATE TABLE IF NOT EXISTS nm_supervisors (
        userID TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE,
        country TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','active','rejected','revoked')),
        epoch TEXT NOT NULL UNIQUE, submitted INTEGER NOT NULL,
        approved INTEGER, due INTEGER, reason TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS nm_judgments (
        storyID TEXT NOT NULL, userID TEXT NOT NULL,
        firstAt INTEGER NOT NULL, lastAt INTEGER NOT NULL, lastVote TEXT NOT NULL,
        epoch TEXT, country TEXT, reviewedAt INTEGER, verdict TEXT CHECK(verdict IN ('yes','no')),
        PRIMARY KEY(storyID,userID),
        FOREIGN KEY(storyID,userID) REFERENCES votes(storyID,userID) ON DELETE CASCADE
      ) STRICT;
      CREATE INDEX IF NOT EXISTS nm_recent_voters ON nm_judgments(lastAt,userID);
      CREATE INDEX IF NOT EXISTS nm_history ON nm_judgments(userID,firstAt);
      CREATE INDEX IF NOT EXISTS nm_review_events ON nm_judgments(epoch,reviewedAt);
      CREATE TABLE IF NOT EXISTS nm_adjustments (
        storyID TEXT PRIMARY KEY REFERENCES stories ON DELETE CASCADE,
        recalculated INTEGER, verdict TEXT CHECK(verdict IN ('yes','no')),
        note TEXT, sourceURL TEXT, correctedAt INTEGER
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS nm_clear_corrections AFTER UPDATE OF removed ON stories
      WHEN NEW.removed = 1 BEGIN
        DELETE FROM nm_adjustments WHERE storyID=NEW.id;
      END;
    `);
    // Migrate untimed original votes once. Existing media votes and judgments
    // stay in the archive and never contribute to applications or active seats.
    const migrated = db.prepare("INSERT OR IGNORE INTO metadata VALUES ('oversight-v1',?)").run(isoDate(Date.now()));
    if (migrated.changes) {
      const now = Date.now();
      db.prepare(`INSERT OR IGNORE INTO nm_judgments(storyID,userID,firstAt,lastAt,lastVote)
        SELECT storyID,userID,?,?,vote FROM votes JOIN nm_originals ON id=storyID`).run(now,now);
    }
  });
}

// Only readers who actually evaluated someone else's original in the
// last 30 days count towards available seats. Creating sessions does nothing.
function cohort(db, now) {
  const {n} = db.prepare(`SELECT COUNT(DISTINCT j.userID) AS n
    FROM nm_judgments j JOIN nm_originals s ON j.storyID=s.id
    WHERE j.lastAt>? AND s.owner<>j.userID`).get(now-windowMs);
  const capacity = Math.floor(n/10);
  const seats = db.prepare(`SELECT userID,country,epoch FROM nm_supervisors
    WHERE status='active' AND due>? ORDER BY approved,rowid LIMIT ?`).all(now,capacity);
  return {capacity,seats:new Map(seats.map(s => [s.userID,s]))};
}

function streak(db,reader,now,since=0) {
  return db.prepare(`SELECT count(*) AS n FROM nm_judgments j JOIN nm_originals s ON j.storyID=s.id
    WHERE j.userID=? AND j.firstAt>? AND s.owner<>j.userID`)
    .get(reader,Math.max(since,now-windowMs)).n;
}

export function supervisorStatus(db,reader) {
  const now = Date.now();
  const {capacity,seats} = cohort(db,now);
  const row = db.prepare('SELECT * FROM nm_supervisors WHERE userID=?').get(reader);
  let status = row?.status ?? 'reader';
  let reason = row?.reason ?? null;
  if (status === 'active' && row.due <= now) {
    status = 'expired';
    reason = 'No new local review in 30 days. Evaluate 10 new original stories to apply again.';
  } else if (status === 'active' && !seats.has(reader)) {
    status = 'paused';
    reason = 'The active voter pool has shrunk. Your role will resume if a seat opens before it expires.';
  }
  const count = streak(db,reader,now,status==='expired' ? row.due-1 : 0);
  const canApply = ['reader','rejected','expired'].includes(status) && count>=required;
  return {status, country:row?.country ?? null, streak:count, required, canApply, capacity, occupied:seats.size,
    weight, dueAt:row?.due == null ? null : isoDate(row.due), reason};
}

export function applySupervisor(db,reader,country) {
  const code = countryCode(country);
  check(code,'Choose a valid country of residence.');
  return atomic(db,() => {
    const status = supervisorStatus(db,reader);
    check(status.canApply,'Evaluate 10 distinct original stories by other people in the last 30 days before applying.',403);
    db.prepare(`INSERT OR REPLACE INTO nm_supervisors(userID,country,status,epoch,submitted)
      VALUES (?,?,'pending',?,?)`).run(reader,code,randomUUID(),Date.now());
    return supervisorStatus(db,reader);
  });
}

export function pendingSupervisors(db) {
  const now = Date.now();
  return db.prepare("SELECT * FROM nm_supervisors WHERE status='pending' ORDER BY submitted,rowid")
    .all().map(s => ({reader:s.userID,country:s.country,submittedAt:isoDate(s.submitted),streak:streak(db,s.userID,now)}));
}

// Local human reviewer only. Confirm residence independently before approval.
export function reviewSupervisor(db,reader,approve,country) {
  check(typeof approve === 'boolean','Specify whether to approve this application.');
  return atomic(db,() => {
    const info = supervisorStatus(db,reader);
    check(info.status==='pending','There is no pending supervisor application for this account.',404);
    if (approve || country != null)
      check(countryCode(country)===info.country,'Confirm the applicant’s country of residence before approval.');
    if (approve) {
      check(info.streak>=required,'Ten recent evaluations are required at approval.',409);
      check(info.occupied<info.capacity,'All supervisor seats are currently filled.',409);
    }
    const now = Date.now();
    db.prepare('UPDATE nm_supervisors SET status=?,approved=?,due=?,reason=? WHERE userID=?')
      .run(approve?'active':'rejected',approve?now:null,approve?now+windowMs:null,
        approve?null:'Application declined by the reviewer.',reader);
    return supervisorStatus(db,reader);
  });
}

// Both endpoints must check the requested presentation before writing. A
// repost is never an alias for a vote on the original.
function voteTarget(db,reader,id,vote) {
  check(vote==='yes' || vote==='no','Choose True or False.');
  const row = db.prepare(visible+' AND s.id=$id').get({reader,id});
  check(row,'This story is unavailable.',404);
  check(row.canVote,'Only original stories by individual creators can be evaluated.',403);
  check(row.authorID!==reader,'You cannot evaluate your own story.',403);
  check(!db.prepare('SELECT 1 FROM nm_adjustments WHERE storyID=? AND verdict IS NOT NULL').get(id),
    'This story has an editorial correction and is closed to evaluations.',403);
  return row;
}

export function recordVote(db,reader,id,vote) {
  voteTarget(db,reader,id,vote);
  writeVote(db,reader,id,vote);
}

// Called inside the same transaction as the visibility and eligibility check.
function writeVote(db,reader,id,vote) {
  const now = Date.now();
  db.prepare(`INSERT INTO votes(storyID,userID,vote) VALUES (?,?,?)
    ON CONFLICT(storyID,userID) DO UPDATE SET vote=excluded.vote`).run(id,reader,vote);
  db.prepare(`INSERT INTO nm_judgments(storyID,userID,firstAt,lastAt,lastVote)
    SELECT storyID,userID,?,?,vote FROM votes WHERE storyID=? AND userID=? AND vote=?
    ON CONFLICT(storyID,userID) DO UPDATE SET lastVote=excluded.lastVote,lastAt=excluded.lastAt,verdict=NULL
    WHERE nm_judgments.lastVote<>excluded.lastVote`).run(now,now,id,reader,vote);
}

export function superviseFeed(db,reader,stories) {
  if (!stories.length) return stories;
  const originals = new Set(stories.filter(s => s.kind==='original' && s.author?.id && !s.linkShared && !s.originalID && !s.url)
    .map(s=>s.id));
  const seats = originals.size ? cohort(db,Date.now()).seats : new Map();
  const ids = JSON.stringify([...new Set(stories.map(s => s.originalID ?? s.id))]);
  const byStory = new Map();
  if (seats.size) {
    const rows = db.prepare(`SELECT storyID,userID,epoch,country,verdict FROM nm_judgments
      WHERE storyID IN (SELECT value FROM json_each(?)) AND verdict IS NOT NULL`).all(JSON.stringify([...originals]));
    for (const row of rows) {
      const seat = seats.get(row.userID);
      if (seat?.epoch!==row.epoch || seat.country!==row.country) continue;
      if (!byStory.has(row.storyID)) byStory.set(row.storyID,[]);
      byStory.get(row.storyID).push(row);
    }
  }
  const notes = new Map(db.prepare('SELECT * FROM nm_adjustments WHERE storyID IN (SELECT value FROM json_each(?))')
    .all(ids).map(a => [a.storyID,a]));
  for (const story of stories) {
    const id = story.originalID ?? story.id;
    const note = notes.get(id);
    const correction = note?.verdict ? {verdict:note.verdict,sourceURL:note.sourceURL,
      note:note.note,date:isoDate(note.correctedAt)} : null;
    if (!originals.has(story.id)) {
      if (correction) story.correction = correction;
      continue;
    }
    const country = storyCountry(story);
    const eligible = !correction && !!country && seats.get(reader)?.country===country && story.author.id!==reader;
    const ratings = (byStory.get(id) ?? []).filter(r => r.country===country);
    const yes = ratings.filter(r=>r.verdict==='yes').length;
    const no = ratings.length-yes;
    story.oversight = {country,eligible,yes,no,weightedYes:(story.yes ?? 0)+(weight-1)*yes,
      weightedNo:(story.no ?? 0)+(weight-1)*no,myVerdict:ratings.find(r=>r.userID===reader)?.verdict ?? null,
      corrected:note?.recalculated != null,correction};
  }
  return stories;
}

function automationSignal(db,epoch,now) {
  // Only initial verdicts on distinct stories count. A single user's changes
  // or transport retries on one verdict cannot trigger a revocation.
  const recent = db.prepare(`SELECT reviewedAt FROM nm_judgments JOIN nm_originals ON id=storyID
    WHERE epoch=? AND reviewedAt>?
    ORDER BY reviewedAt DESC LIMIT 20`).all(epoch,now-100_000);
  if (recent.length>=10 && recent[9].reviewedAt>now-2000)
    return '10 distinct local verdicts in under two seconds';
  if (recent.length===20) {
    const gaps = recent.slice(1).map((row,i)=>recent[i].reviewedAt-row.reviewedAt);
    // Require BOTH high sustained speed and very regular intervals. Relying
    // on speed alone would penalize legitimate quick readers.
    if (Math.max(...gaps)<=5000 && Math.max(...gaps)-Math.min(...gaps)<=250)
      return '20 rapid, machine-timed local verdicts';
  }
  return null;
}

function removeAbuse(db,reader,epoch,now,signal) {
  // Only remove this term's still-enhanced votes. Keep all unrelated ordinary
  // votes, historical media rows and the source text.
  db.prepare(`INSERT INTO nm_adjustments(storyID,recalculated)
    SELECT storyID,? FROM nm_judgments JOIN nm_originals ON id=storyID WHERE epoch=? AND verdict IS NOT NULL
    ON CONFLICT(storyID) DO UPDATE SET recalculated=excluded.recalculated`).run(now,epoch);
  db.prepare(`DELETE FROM votes WHERE userID=? AND storyID IN
    (SELECT storyID FROM nm_judgments JOIN nm_originals ON id=storyID WHERE epoch=? AND verdict IS NOT NULL)`).run(reader,epoch);
  db.prepare(`UPDATE nm_supervisors SET status='revoked',due=NULL,reason=? WHERE userID=?`)
    .run('Review access revoked for '+signal+'. Affected results were recalculated.',reader);
}

export function rate(db,reader,id,vote) {
  return atomic(db,() => {
    const row = voteTarget(db,reader,id,vote);
    const now = Date.now();
    const seat = cohort(db,now).seats.get(reader);
    check(seat,'Active supervisor access is required.',403);
    const country = storyCountry(JSON.parse(row.payload));
    check(country && country===seat.country,'Only stories in your approved country may be reviewed.',403);
    const prior = db.prepare('SELECT epoch,verdict FROM nm_judgments WHERE userID=? AND storyID=?').get(reader,id);
    const first = prior?.epoch!==seat.epoch;
    if (!first && prior.verdict===vote) return supervisorStatus(db,reader);
    writeVote(db,reader,id,vote);
    db.prepare(`UPDATE nm_judgments SET lastAt=?, country=?, verdict=?,
      reviewedAt=CASE WHEN epoch IS ? THEN reviewedAt ELSE ? END, epoch=?
      WHERE userID=? AND storyID=?`).run(now,country,vote,seat.epoch,now,seat.epoch,reader,id);
    if (first) {
      db.prepare('UPDATE nm_supervisors SET due=? WHERE userID=?').run(now+windowMs,reader);
      // Use timing evidence, never agreement with a majority, AI or a publisher.
      const signal = automationSignal(db,seat.epoch,now);
      if (signal) removeAbuse(db,reader,seat.epoch,now,signal);
    }
    return supervisorStatus(db,reader);
  });
}

// Local reviewer only. Keep a sourced editorial correction separate from both
// voting and automatic removal of malicious ratings. Never rewrite the publisher.
export function correctStory(db,id,vote,sourceURL,note) {
  check(vote==='yes' || vote==='no','Choose True or False.');
  const text = field(note,'correction explanation',500);
  const link = field(sourceURL,'evidence URL',2048);
  let url;
  try { url = new URL(link); } catch {}
  check(url?.protocol==='https:' && !url.username && !url.password && url.hostname.includes('.') &&
    !url.hostname.endsWith('.local') && !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname),
    'Provide a public HTTPS source supporting the correction.');
  return atomic(db,() => {
    const item = db.prepare(`SELECT item.id FROM stories s JOIN stories item ON item.id=COALESCE(s.target,s.id)
      WHERE s.id=? AND s.removed=0 AND item.removed=0`).get(id);
    check(item,'This story is unavailable.',404);
    const now = Date.now();
    db.prepare(`INSERT INTO nm_adjustments(storyID,verdict,note,sourceURL,correctedAt) VALUES (?,?,?,?,?)
      ON CONFLICT(storyID) DO UPDATE SET verdict=excluded.verdict,note=excluded.note,
      sourceURL=excluded.sourceURL,correctedAt=excluded.correctedAt`).run(item.id,vote,text,url.href,now);
    return {verdict:vote,note:text,sourceURL:url.href,date:isoDate(now)};
  });
}
