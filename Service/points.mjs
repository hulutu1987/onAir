// A claim reserves a daily slot, not a permanently earned balance. All amounts
// are derived from current safety, corrections, votes and review eligibility.
import { createHash } from 'node:crypto';
import { normalizePostURL } from './feeds/social.mjs';
import { superviseFeed } from './supervisors.mjs';

const limits = { original: 3, repost: 10 };

function contentKey({body, url}) {
  if (url) {
    // X and TikTok identify a post by its numeric ID, even after a handle change.
    const link = URL.parse(normalizePostURL(url) ?? url);
    if (!link || !['http:', 'https:'].includes(link.protocol)) return null;
    link.hash = '';
    if (link.hostname === 'x.com' || link.hostname === 'www.tiktok.com') {
      return link.hostname + '/' + link.pathname.split('/').at(-1);
    }
    return 'url/' + link.href;
  }
  // A changed title, punctuation, invisible characters or added spaces alone
  // do not create a second award for the same text.
  if (typeof body !== 'string') return null;
  const normalized = body.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{Cf}]/gu, '');
  return normalized ? 'text/' + normalized : null;
}

const candidate = `
  SELECT s.id, s.kind, s.owner,
    CASE WHEN s.target IS NULL AND s.kind='repost' THEN json_extract(s.payload,'$.submittedAt')
         ELSE s.publishedAt END AS submitted,
    json_extract(item.payload,'$.url') AS url, json_extract(item.payload,'$.body') AS body
  FROM stories s
  JOIN stories item ON item.id=coalesce(s.target,s.id)
  JOIN users u ON u.id=s.owner AND u.approvedContact IS NOT NULL
  WHERE s.removed=0 AND item.removed=0 AND s.kind IN ('original','repost')
    AND (s.target IS NULL OR item.owner IS NOT s.owner)
    AND json_extract(item.payload,'$.review.safety')='passed'`;

const reserve = `
  INSERT OR IGNORE INTO nm_point_claims(storyID,owner,kind,day,contentKey)
  SELECT $id,$owner,$kind,$day,$key
  WHERE (SELECT count(*) FROM nm_point_claims WHERE owner=$owner AND day=$day AND kind=$kind)<$limit`;

function claim(statement, row) {
  if (!row || !Number.isFinite(Date.parse(row.submitted))) return;
  const key = contentKey(row);
  if (!key) return;
  statement.run({id:row.id, owner:row.owner, kind:row.kind,
    day:new Date(row.submitted).toISOString().slice(0,10), limit:limits[row.kind],
    key:createHash('sha256').update(key).digest()});
}

// Run inside the Store transaction. Preserve reservations even if a different
// user's account deletion cascades to this user's reposts. Store no raw content.
export function setupPoints(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nm_point_claims (
      storyID TEXT PRIMARY KEY,
      owner TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('original','repost')),
      day TEXT NOT NULL, contentKey BLOB NOT NULL,
      UNIQUE(owner,contentKey)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS nm_daily_claims ON nm_point_claims(owner,day,kind);`);
  if (!db.prepare("INSERT OR IGNORE INTO metadata VALUES ('points-v1',?)").run(new Date().toISOString()).changes) return;
  const insert = db.prepare(reserve);
  for (const row of db.prepare(candidate + ' ORDER BY s.rowid').iterate()) claim(insert, row);
}

// Called once per successful insert inside the same transaction as the post.
export function recordClaim(db, id) {
  claim(db.prepare(reserve), db.prepare(candidate + ' AND s.id=?').get(id));
}

function participation(db, owner, ids) {
  // Combine votes on originals with comments from their shared discussions.
  // Formal reviews have a separate award. A Yes or No earns the same engagement.
  const {bonus} = db.prepare(`
    WITH eligible AS (SELECT value AS id FROM json_each($ids)),
    interactions AS (
      SELECT storyID,userID FROM votes WHERE storyID IN (SELECT id FROM eligible)
      UNION
      SELECT storyID,userID FROM comments WHERE storyID IN (SELECT id FROM eligible)
    ),
    readers AS (
      SELECT i.storyID, count(*) AS n
      FROM interactions i
      JOIN profiles p ON p.userID=i.userID AND p.status='verified'
      JOIN users u ON u.id=i.userID AND u.approvedContact IS NOT NULL
      LEFT JOIN nm_supervisors s ON s.userID=i.userID
      LEFT JOIN nm_judgments j ON j.storyID=i.storyID AND j.userID=i.userID
      WHERE i.userID<>$owner AND s.status IS NOT 'revoked' AND j.verdict IS NULL
      GROUP BY i.storyID
    )
    SELECT coalesce(sum(2 * min(5,n)),0) AS bonus FROM readers`).get({owner,ids:JSON.stringify(ids)});
  return bonus;
}

export function creatorPoints(db, owner) {
  const today = new Date().toISOString().slice(0,10);
  const daily = db.prepare(`
    SELECT count(*) FILTER (WHERE kind='original') AS todayOriginals,
      count(*) FILTER (WHERE kind='repost') AS todayShares
    FROM nm_point_claims WHERE owner=? AND day=?`).get(owner,today);
  const breakdown = {originals:0, shares:0, participation:0, quality:0, review:0, ...daily};
  const rows = db.prepare(`
    SELECT s.id, s.kind,
      CASE WHEN s.kind='original' THEN item.payload END AS payload
    FROM nm_point_claims c
    JOIN stories s ON s.id=c.storyID AND s.owner=c.owner
    JOIN stories item ON item.id=coalesce(s.target,s.id)
    LEFT JOIN nm_adjustments a ON a.storyID=item.id
    WHERE c.owner=? AND s.removed=0 AND item.removed=0
      AND (s.kind='repost' OR EXISTS (SELECT 1 FROM nm_originals WHERE id=s.id))
      AND json_extract(item.payload,'$.review.safety')='passed'
      AND a.verdict IS NOT 'no'`).all(owner);

  const originals = [];
  for (const row of rows) {
    if (row.kind === 'repost') {
      breakdown.shares += 5;
    } else {
      breakdown.originals += 50;
      const {title,summary,country} = JSON.parse(row.payload);
      originals.push({id:row.id, kind:row.kind, title, summary, country, author:{id:owner}});
    }
  }
  if (originals.length) {
    breakdown.participation = participation(db, owner, originals.map(story => story.id));
    breakdown.quality = db.prepare(`
      SELECT coalesce(sum(bonus),0) AS total FROM (
        SELECT max(0,min(20,CAST(round((avg(r.score)-5)*4) AS INTEGER))) AS bonus
        FROM nm_ratings r JOIN profiles p ON p.userID=r.userID AND p.status='verified'
        JOIN users u ON u.id=r.userID AND u.approvedContact IS NOT NULL
        LEFT JOIN nm_supervisors s ON s.userID=r.userID
        WHERE r.storyID IN (SELECT value FROM json_each(?)) AND r.userID<>? AND s.status IS NOT 'revoked'
        GROUP BY r.storyID HAVING count(*)>=3)`).get(JSON.stringify(originals.map(x=>x.id)),owner).total;
    // Use exactly the on-screen country, cohort, epoch, expiry and abuse checks.
    superviseFeed(db, owner, originals);
    for (const {oversight} of originals) {
      if (oversight.yes >= 2 && oversight.no === 0) breakdown.review += 10;
    }
  }
  const points = breakdown.originals + breakdown.shares + breakdown.participation + breakdown.quality + breakdown.review;
  return {points, pointBreakdown:breakdown};
}
