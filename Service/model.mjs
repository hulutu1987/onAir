import {setupVideos,publishVideo,preserveDraftClip} from './videos.mjs'
import {setupRatings,attachRatings} from './ratings.mjs'
import {validVideo} from './feeds/video.mjs'
import {schema,visible} from './queries.mjs';
import { rankScreened } from './feeds/rank.mjs';
import { validReadingSources } from './feeds/reading.mjs';
import { articleID } from './feeds/parse.mjs';
import { validText } from './feeds/text.mjs';
import { setup, supervisorStatus, recordVote, superviseFeed } from './supervisors.mjs';
import { setupPoints, recordClaim, creatorPoints } from './points.mjs';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import { check, excerpt, field, topics } from './inputs.mjs';

const now = () => new Date().toISOString();
const digest = value => createHash('sha256').update(value).digest();
const image = id => id ? '/media/' + id : null;
const person = (id, name, avatar) => id ? { id, name, avatarURL: image(avatar) } : null;

// Fields recomputed at every collection are stored once per edition. Archive
// a departing article with its last values so saved items stay self-contained.
function applyListing(payload, listing) {
  if (!listing) return;
  payload.ranking = listing.ranking;
  payload.englishRank = listing.englishRank;
  payload.score = listing.score;
  if (payload.review && Object.hasOwn(listing, 'reviewedAt')) payload.review.reviewedAt = listing.reviewedAt;
}

function present(row, listings) {
  check(row, 'This story is unavailable.', 404);
  // A stored payload (including an old snapshot) cannot supply reader judgments.
  const {yes, no, vote, rating, oversight, correction, ...payload} = JSON.parse(row.payload);
  applyListing(payload, listings[row.target ?? row.id]);
  const linked = payload.linkShared === true;
  const reporter = person(row.authorID, row.authorName, row.authorAvatar);
  return {
    ...payload,
    id: row.id, kind: row.kind, originalID: row.target, publishedAt: row.publishedAt,
    author: linked ? null : reporter,
    submittedBy: linked ? reporter : null,
    repostedAt: row.target ? row.sharedAt : (linked ? payload.submittedAt : null),
    forwardedBy: row.kind === 'repost' ? person(row.ownerID, row.ownerName, row.ownerAvatar) : null,
    ...(row.canVote ? {yes:row.yes, no:row.no, vote:row.vote} : {}),
    hasReposted: !!row.hasReposted || (linked && row.authorID === row.viewer)
  };
}

export class CommunityStore {
  constructor(database) {
    this.db = database;
    this.db.exec(schema);
    setup(this.db);
    setupRatings(this.db);
    setupVideos(this.db);
    this.atomic(() => setupPoints(this.db));
    // Bound the scan to current media and community posts. The two rowid
    // lookups use existing indexes even as the media archive grows.
    this.allStories = this.db.prepare(visible + `
      AND s.rowid IN (SELECT rowid FROM stories WHERE rank>=0
                      UNION ALL SELECT rowid FROM stories WHERE owner IS NOT NULL)
      ORDER BY s.rank ASC, s.publishedAt DESC, s.rowid DESC`);
    this.oneStory = this.db.prepare(visible + ' AND s.id = $id');
  }

  close() { this.db.close(); }

  atomic(work) {
    if (this.db.atomic) return this.db.atomic(work);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get updatedAt() {
    return this.db.prepare("SELECT value FROM metadata WHERE key='updatedAt'").get()?.value;
  }

  get edition() {
    const entry=this.db.prepare("SELECT value FROM metadata WHERE key='editionStatus'").get();
    const editionStatus=entry && JSON.parse(entry.value);
    return {editionStatus:editionStatus ?? null, editionOrigin:editionStatus?.lastSuccessAt ? 'live' : 'archive'};
  }

  get listings() {
    const entry = this.db.prepare("SELECT value FROM metadata WHERE key='mediaListings'").get();
    return entry ? JSON.parse(entry.value) : {};
  }

  get wire() {
    const entry=this.db.prepare("SELECT value FROM metadata WHERE key='wire'").get();
    const items=entry && JSON.parse(entry.value);
    return Array.isArray(items) ? items : null;
  }

  // A wire item need not be in today's edition. Honor restrictions on archived
  // stories too, without scanning every story ever imported.
  hiddenWireIDs(reader) {
    const hidden=this.db.prepare(`
      SELECT s.id FROM json_each((SELECT value FROM metadata WHERE key='wire')) w
      JOIN stories s ON s.id=json_extract(w.value,'$.id')
      LEFT JOIN nm_adjustments a ON a.storyID=s.id
      WHERE s.kind<>'media' OR s.removed=1 OR a.verdict='no'
        OR json_extract(s.payload,'$.review.safety') IS NOT 'passed'
        OR EXISTS(SELECT 1 FROM reports WHERE userID=? AND storyID=s.id)
        OR EXISTS(SELECT 1 FROM blocks WHERE userID=? AND blocked=s.owner)
    `).all(reader,reader);
    return new Set(hidden.map(row=>row.id));
  }

  recordFetchFailure() {
    const time=now();
    const status={...this.edition.editionStatus,lastAttemptAt:time,lastFailureAt:time};
    this.db.prepare("INSERT OR REPLACE INTO metadata VALUES ('editionStatus',?)").run(JSON.stringify(status));
  }

  // Call inside the same transaction that replaces or retires the edition.
  archiveMedia(rows) {
    const previous = this.listings;
    const archive = this.db.prepare("UPDATE stories SET rank=NULL, payload=? WHERE id=? AND kind='media' AND removed=0");
    for (const row of rows) {
      const payload = JSON.parse(row.payload);
      applyListing(payload, previous[row.id]);
      delete payload.fullText;
      delete payload.readingSources;
      archive.run(JSON.stringify(payload), row.id);
    }
  }

  // Keep archived rows for votes and old reposts. A failed refresh rolls back the entire ranking.
  importNews(items, updatedAt = now(), editionStatus = null, wire = null) {
    if (!Array.isArray(items) || items.length < 10) throw new Error('订阅不足十条，沿用上次榜单。');
    this.atomic(() => {
      // rank is a membership marker for new rows. Legacy active rows have
      // nonnegative positions and work unchanged until their first refresh.
      const active = new Map(this.db.prepare(`
        SELECT id, publishedAt, payload FROM stories WHERE rank>=0 AND kind='media' AND removed=0`)
        .all().map(row=>[row.id,row]));
      const upsert = this.db.prepare(`
        INSERT INTO stories(id,kind,publishedAt,payload,rank) VALUES(?,'media',?,?,0)
        ON CONFLICT(id) DO UPDATE SET rank=0, payload=excluded.payload,
          publishedAt=excluded.publishedAt WHERE kind='media' AND removed=0`);
      const listings = {};
      for (const [rank, row] of items.entries()) {
        const { id, title, summary, body = '', topic, region, publishedAt, source, url,
          imageURL = null, imageCredit = null, imageSourceURL = null, platform = null, handle = null, score, related = [] } = row;
        if (!/^feed-[a-zA-Z0-9_-]+$/.test(id) || Object.hasOwn(listings,id) || !topics.has(topic)
            || ![title, summary, body, source, region].every(s => typeof s === 'string')
            || !title || !source || !Number.isFinite(score) || !Number.isFinite(Date.parse(publishedAt))
            || !/^https?:\/\//i.test(url) || !Array.isArray(related)) {
          throw new Error('新闻源字段异常或重复，沿用上次榜单。');
        }
        listings[id] = {rank, score, ranking:row.ranking ?? null, englishRank:row.englishRank ?? null,
          reviewedAt:row.review?.reviewedAt};
        const review = row.review ? {...row.review} : null;
        if (review) delete review.reviewedAt;
        const payload = JSON.stringify({title, summary, body, topic, region, source, url, imageURL, imageCredit,
          ...(review?.sourceStatus==='matched' && validVideo(row.video,source) && {video:row.video}),
          ...(row.readingSources && validReadingSources(row,Date.parse(updatedAt)) && {readingSources:row.readingSources}),
          ...(row.fullText && validText(row.fullText,row) && {fullText:row.fullText}),
          imageSourceURL, ...(row.imagePublisher && {imagePublisher:row.imagePublisher}), platform, handle, review, country:row.country ?? null, related, format:null, pictures:[]});
        const previous = active.get(id);
        active.delete(id);
        if (!previous || previous.publishedAt !== publishedAt || previous.payload !== payload) upsert.run(id, publishedAt, payload);
      }
      if (active.size) this.archiveMedia(active.values());
      const save = this.db.prepare(`
        INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key)
        DO UPDATE SET value=excluded.value WHERE value IS NOT excluded.value`);
      save.run('mediaListings', JSON.stringify(listings));
      save.run('updatedAt', updatedAt);
      save.run('editionStatus', JSON.stringify(editionStatus));
      save.run('wire', JSON.stringify(wire));
    });
  }

  session() {
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO users(id,tokenHash) VALUES (?,?)').run(randomUUID(), digest(token));
    return { token };
  }

  identify(header) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header ?? '')?.[1];
    const user = token && this.db.prepare('SELECT id FROM users WHERE tokenHash=?').get(digest(token));
    check(user, 'Your session has expired. Please reconnect.', 401);
    return user.id;
  }

  me(id) {
    const user = this.db.prepare(`
      SELECT u.id, p.name, p.contact, COALESCE(p.status,'guest') AS status,
        CASE WHEN p.status='verified' THEN u.avatarID END AS avatarID
      FROM users u LEFT JOIN profiles p ON p.userID=u.id WHERE u.id=?`).get(id);
    check(user, 'Account not found.', 401);
    const { avatarID, ...me } = user;
    return { ...me, avatarURL: image(avatarID), supervisor: supervisorStatus(this.db,id), ...creatorPoints(this.db,id) };
  }

  requireCreator(id) {
    const profile = this.db.prepare('SELECT status FROM profiles WHERE userID=?').get(id);
    check(profile?.status === 'verified', 'Creator verification is required before publishing or reposting.', 403);
  }

  profile(id, { name, contact, jpeg }) {
    // New submission ID for each revision. A stale reviewer action cannot approve an edited file.
    this.db.prepare(`
      INSERT OR REPLACE INTO profiles VALUES (?,?,'pending',?,?,?,?)`)
      .run(id, randomUUID(), name, contact, jpeg, now());
    return this.me(id);
  }

  application(submissionID) {
    const row = this.db.prepare("SELECT * FROM profiles WHERE submissionID=? AND status='pending'").get(submissionID);
    check(row, '申请不存在、已处理或已被更新。', 404);
    return row;
  }

  review(submissionID, approved) {
    return this.atomic(() => {
      const row = this.application(submissionID);
      if (approved) {
        check(!this.db.prepare('SELECT 1 FROM users WHERE approvedContact=? AND id<>?')
          .get(row.contact, row.userID), '该联系方式已认证其他账号。');
        this.db.prepare('UPDATE users SET publicName=?, approvedContact=?, avatarID=?, avatar=? WHERE id=?')
          .run(row.name, row.contact, randomUUID(), row.jpeg, row.userID);
      }
      this.db.prepare('UPDATE profiles SET status=?, jpeg=NULL WHERE submissionID=?')
        .run(approved ? 'verified' : 'rejected', submissionID);
    });
  }

  media(id) {
    const image = this.db.prepare(`SELECT jpeg FROM photos WHERE id=?
      UNION ALL SELECT avatar AS jpeg FROM users WHERE avatarID=?`).get(id, id);
    check(image, 'Image unavailable.', 404);
    return image.jpeg;
  }

  // Media interest comes only from distinct verified commenters. Historical
  // votes neither promote a story nor suppress that reader's comments.
  recentReaders(ids, timestamp) {
    const rows = this.db.prepare(`
      SELECT a.storyID,count(DISTINCT a.userID) AS total FROM comments a
      JOIN profiles p ON p.userID=a.userID AND p.status='verified'
      JOIN users u ON u.id=a.userID AND u.approvedContact IS NOT NULL
      LEFT JOIN nm_supervisors s ON s.userID=a.userID
      WHERE a.storyID IN (SELECT value FROM json_each($ids))
        AND a.createdAt BETWEEN $since AND $until AND s.status IS NOT 'revoked'
      GROUP BY a.storyID HAVING total>=3
    `).all({ids:JSON.stringify(ids),
      since:new Date(timestamp-1800000).toISOString(),until:new Date(timestamp).toISOString()});
    return new Map(rows.map(r=>[r.storyID,r.total]));
  }

  // Raw candidates may not be separate entries in this edition. For those
  // previously published, apply the same reader visibility as the detail view.
  filterReadingSources(reader,rows) {
    attachRatings(this.db,reader,rows);
    const ids=new Set();
    for(const row of rows) {
      if(row.kind!=='media'||row.correction?.verdict==='no')delete row.readingSources;
      for(const r of row.readingSources??[])ids.add(articleID(r.url));
    }
    if(!ids.size)return;
    const hidden=new Set(this.db.prepare(`
      SELECT s.id FROM stories s LEFT JOIN nm_adjustments a ON a.storyID=s.id
      WHERE s.id IN (SELECT value FROM json_each(?)) AND
        (s.kind<>'media' OR s.removed=1 OR a.verdict='no'
          OR json_extract(s.payload,'$.review.safety') IS NOT 'passed'
          OR EXISTS(SELECT 1 FROM reports WHERE userID=? AND storyID=s.id)
          OR EXISTS(SELECT 1 FROM blocks WHERE userID=? AND blocked=s.owner))
    `).all(JSON.stringify([...ids]),reader,reader).map(r=>r.id));
    for(const row of rows)if(row.readingSources) {
      row.readingSources=row.readingSources.filter(r=>!hidden.has(articleID(r.url)));
      if(!row.readingSources.length)delete row.readingSources;
    }
  }

  feed(reader) {
    const listings = this.listings;
    const rows = this.allStories.all({ reader });
    // SQL supplies the original order for legacy editions and sorts members
    // newest first. Stable sorting keeps that order ahead of the media list.
    const position = row => listings[row.id]?.rank ?? row.rank ?? -1;
    rows.sort((a,b)=>position(a)-position(b));
    const stories = rows.map(row=>present(row,listings));
    superviseFeed(this.db,reader,stories);
    this.filterReadingSources(reader,stories);
    const media = stories.filter(s=>s.kind==='media');
    const updatedAt=this.updatedAt ?? new Date(0).toISOString();
    const result={stories,me:this.me(reader),updatedAt,...this.edition};
    // Legacy editions may predate the current ranking algorithm.
    if(!media.some(s=>[2,3].includes(s.ranking?.version))) {
      const valid=media.filter(s=>s.correction?.verdict!=='no');
      for(const story of media) if(story.correction?.verdict==='no') delete story.englishRank;
      return {...result,top:valid.slice(0,10)};
    }
    // Both endpoints must serve the same edition while the wire advances.
    const fixed=!!result.editionStatus?.homeSince;
    const activity=fixed ? new Map() : this.recentReaders(media.map(s=>s.id), Date.now());
    const global=media.filter(s=>s.ranking?.home);
    const needsUpdate=activity.size || global.length!==10 || media.filter(x=>x.englishRank).length!==10 ||
      media.some(s=>s.correction?.verdict==='no');
    if(!needsUpdate) return {...result,top:global};
    // Use the edition time so a refresh boundary doesn't reshuffle unaffected readers.
    const sorted=rankScreened(media, Date.parse(updatedAt),media.length,activity);
    const members=stories.filter(s=>s.kind!=='media');
    return {...result,top:sorted.filter(s=>s.ranking.home),stories:[...members,...sorted]};
  }

  story(reader, id) {
    const item = present(this.oneStory.get({ reader, id }),this.listings);
    superviseFeed(this.db,reader,[item]);
    this.filterReadingSources(reader,[item]);
    return item;
  }

  // Bookmarks should resolve even outside the current edition. Use the same
  // visibility, corrections and viewer-specific fields as the detail view.
  savedStories(reader, ids) {
    if (!ids.length) return new Map();
    const listings = this.listings;
    const rows = this.db.prepare(visible + ' AND s.id IN (SELECT value FROM json_each($ids))')
      .all({reader, ids:JSON.stringify(ids)}).map(row=>present(row,listings));
    superviseFeed(this.db,reader,rows);
    this.filterReadingSources(reader,rows);
    return new Map(rows.map(s=>[s.id,s]));
  }

  publish(reader, { title, body, topic, format, images, review, country=null, approvedClip=null }) {
    check(review?.safety === "passed", "Publication requires safety review.", 422);
    return this.atomic(() => {
      this.requireCreator(reader);
      const fingerprint = digest(body.normalize('NFKC').replace(/\s+/gu, '').toLowerCase());
      check(!this.db.prepare('SELECT 1 FROM stories WHERE owner=? AND fingerprint=?')
        .get(reader, fingerprint), 'You already published this story.', 409);
      const id = 'post-' + randomUUID();
      const photos = images.map(pic => ({ ...pic, id: randomUUID() }));
      const pictures = photos.map(pic => ({ caption: pic.caption, url: image(pic.id) }));
      const payload = { title, body, topic, format, review, country, summary: excerpt(body), region: 'Local',
        ...(approvedClip && {video:{kind:'upload',url:'/videos/'+approvedClip,source:'Creator video'}}),
        source: 'Original', url: null, imageURL: pictures[0]?.url ?? null,
        imageCredit: pictures.length ? 'Author photo' : null, score: 0, related: [], pictures };
      this.db.prepare(`INSERT INTO stories(id,kind,owner,publishedAt,payload,fingerprint)
        VALUES (?,'original',?,?,?,?)`).run(id, reader, now(), JSON.stringify(payload), fingerprint);
      if(approvedClip)publishVideo(this.db,reader,approvedClip,id);
      const insert = this.db.prepare('INSERT INTO photos VALUES (?,?,?)');
      for (const photo of photos) insert.run(photo.id, id, photo.jpeg);
      recordClaim(this.db, id);
      return this.story(reader, id);
    });
  }

  // Member summaries are excluded from the automatically ranked edition. Never fetch an arbitrary submitted URL.
  shareLink(reader, { title, summary, topic, url, publishedAt, platform, handle, review }) {
    check(review?.safety === "passed", "Publication requires safety review.", 422);
    this.requireCreator(reader);
    const fingerprint = digest('link\0' + url);
    const prior = this.db.prepare('SELECT id,removed FROM stories WHERE owner=? AND fingerprint=?').get(reader,fingerprint);
    if (prior) {
      check(!prior.removed, 'This share has already been removed.', 409);
      return this.story(reader, prior.id);
    }
    const indexed = this.db.prepare("SELECT id FROM stories WHERE kind='media' AND removed=0 AND json_extract(payload,'$.url')=?").get(url);
    if (indexed) return this.repost(reader,indexed.id);
    const payload = {title,summary,review,body:'',topic,region:'全球',platform,handle,source:platform,url,
      submittedAt:now(), linkShared:true, score:0, related:[], pictures:[]};
    const id = 'link-' + randomUUID();
    return this.atomic(() => {
      this.db.prepare("INSERT INTO stories(id,kind,owner,publishedAt,payload,fingerprint) VALUES(?,'repost',?,?,?,?)")
        .run(id,reader,publishedAt,JSON.stringify(payload),fingerprint);
      recordClaim(this.db, id);
      return this.story(reader,id);
    });
  }

  repost(reader, id) {
    return this.atomic(() => {
      this.requireCreator(reader);
      const story = this.story(reader, id);
      check(story.author?.id !== reader && story.submittedBy?.id !== reader, 'You cannot repost your own story.');
      const target = story.originalID ?? id;
      const existing = this.db.prepare('SELECT id, removed FROM stories WHERE owner=? AND target=?').get(reader, target);
      if (existing) {
        check(!existing.removed, 'You already removed this repost.', 409);
        return this.story(reader, existing.id);
      }
      const newID = 'share-' + randomUUID();
      this.db.prepare("INSERT INTO stories(id,kind,owner,target,publishedAt) VALUES (?,'repost',?,?,?)")
        .run(newID, reader, target, now());
      recordClaim(this.db, newID);
      return this.story(reader, newID);
    });
  }

  vote(reader, id, vote) {
    this.atomic(() => recordVote(this.db,reader,id,vote));
    return this.story(reader, id);
  }

  report(reader, id, reason) {
    this.story(reader, id);
    this.db.prepare('INSERT INTO reports VALUES (?,?,?,?)')
      .run(id, reader, field(reason, 'reason', 500, { multiline: true }), now());
  }

  block(reader, blocked, enabled) {
    check(reader !== blocked, 'You cannot block yourself.');
    check(this.db.prepare('SELECT 1 FROM users WHERE id=? AND (publicName IS NOT NULL OR EXISTS (SELECT 1 FROM comments WHERE userID=users.id))').get(blocked), 'User not found.', 404);
    const sql = enabled ? 'INSERT OR IGNORE INTO blocks VALUES (?,?)' : 'DELETE FROM blocks WHERE userID=? AND blocked=?';
    this.db.prepare(sql).run(reader, blocked);
  }

  blocks(reader) {
    const rows = this.db.prepare(`SELECT u.id, u.publicName, u.avatarID
        FROM blocks b JOIN users u ON b.blocked=u.id
        WHERE b.userID=? ORDER BY u.publicName`).all(reader);
    return { users: rows.map(row => person(row.id, row.publicName ?? 'Reader ' + row.id.slice(0,6), row.avatarID)) };
  }

  // Only the local reviewer omits owner. Clear media and descendants, keep deduplication tombstones.
  remove(id, owner) {
    this.atomic(() => {
      const row = this.db.prepare('SELECT owner FROM stories WHERE id=? AND removed=0').get(id);
      check(row, 'Story not found.', 404);
      check(owner === undefined || row.owner === owner, 'You can only delete your own posts.', 403);
      preserveDraftClip(this.db,id);
      this.db.prepare('DELETE FROM photos WHERE storyID=?').run(id);
      this.db.prepare('DELETE FROM votes WHERE storyID=?').run(id);
      this.db.prepare("UPDATE stories SET payload=NULL, removed=1, rank=NULL WHERE id=? OR target=?").run(id, id);
      this.db.prepare('DELETE FROM reports WHERE storyID IN (SELECT id FROM stories WHERE removed=1)').run();
    });
  }

  deleteAccount(reader) {
    this.db.prepare('DELETE FROM users WHERE id=?').run(reader);
  }
}
