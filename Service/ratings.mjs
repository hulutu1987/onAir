import {check} from './fields.mjs'

// Reader ratings are independent of fact checks. Triggers also cover deletes
// cascaded from a forgotten account. Acknowledgements never consume a newer edit.
export function setupRatings(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS nm_ratings(
      storyID TEXT NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
      userID TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 10),
      updatedAt INTEGER NOT NULL, PRIMARY KEY(storyID,userID)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS nm_rater ON nm_ratings(userID);
    CREATE INDEX IF NOT EXISTS nm_recent_ratings ON nm_ratings(storyID,updatedAt);
    CREATE TABLE IF NOT EXISTS nm_rating_outbox(
      seq INTEGER PRIMARY KEY AUTOINCREMENT, storyID TEXT NOT NULL UNIQUE
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS nm_rate_insert AFTER INSERT ON nm_ratings BEGIN
      INSERT INTO nm_rating_outbox(storyID) VALUES(NEW.storyID) ON CONFLICT(storyID) DO UPDATE SET seq=excluded.seq;
    END;
    CREATE TRIGGER IF NOT EXISTS nm_rate_update AFTER UPDATE OF score ON nm_ratings BEGIN
      INSERT INTO nm_rating_outbox(storyID) VALUES(NEW.storyID) ON CONFLICT(storyID) DO UPDATE SET seq=excluded.seq;
    END;
    CREATE TRIGGER IF NOT EXISTS nm_rate_delete AFTER DELETE ON nm_ratings BEGIN
      INSERT INTO nm_rating_outbox(storyID) VALUES(OLD.storyID) ON CONFLICT(storyID) DO UPDATE SET seq=excluded.seq;
    END;
    CREATE TRIGGER IF NOT EXISTS nm_rate_withdraw AFTER UPDATE OF removed ON stories WHEN NEW.removed=1 BEGIN
      DELETE FROM nm_ratings WHERE storyID=NEW.id;
    END;
    CREATE TRIGGER IF NOT EXISTS nm_rating_correct AFTER INSERT ON nm_adjustments WHEN NEW.verdict='no' BEGIN
      DELETE FROM nm_ratings WHERE storyID=NEW.storyID;
    END;
    CREATE TRIGGER IF NOT EXISTS nm_rating_correct_update AFTER UPDATE OF verdict ON nm_adjustments WHEN NEW.verdict='no' BEGIN
      DELETE FROM nm_ratings WHERE storyID=NEW.storyID;
    END;`)
}
export function attachRatings(db,reader,rows){
  if(!rows.length)return
  const ids=new Set(rows.map(r=>r.originalID??r.id))
  const ratings=db.prepare(`SELECT storyID, count(*) AS count, round(avg(score),2) AS average,
    max(CASE WHEN userID=? THEN score END) AS mine FROM nm_ratings
    WHERE storyID IN (SELECT value FROM json_each(?)) GROUP BY storyID`).all(reader,JSON.stringify([...ids]))
  const lookup=new Map(ratings.map(({storyID,...rating})=>[storyID,rating]))
  for(const row of rows)row.rating=lookup.get(row.originalID??row.id)??{average:0,count:0,mine:null}
}
export function rateStory(store,reader,id,score){
  check(Number.isInteger(score)&&score>=1&&score<=10,'Select a score from 1 to 10.')
  store.limit?.('ratings',reader,60,60000)
  return store.atomic(()=>{
    const story=store.story(reader,id), target=story.originalID??id
    const meta=store.db.prepare(`SELECT owner,verdict FROM stories LEFT JOIN nm_adjustments ON storyID=id
      WHERE id=? AND removed=0`).get(target)
    check(meta&&meta.verdict!=='no','Rating unavailable.',409)
    check(meta.owner!==reader,'You cannot rate your own work.',403)
    store.db.prepare(`INSERT INTO nm_ratings VALUES (?,?,?,?)
      ON CONFLICT(storyID,userID) DO UPDATE SET score=excluded.score,updatedAt=excluded.updatedAt
      WHERE score<>excluded.score`).run(target,reader,score,Date.now())
    attachRatings(store.db,reader,[story])
    return story.rating
  })
}
export function pendingRatings(db){
  return !!db.prepare('SELECT 1 FROM nm_rating_outbox LIMIT 1').get()
}
export async function sendRatings(store,binding){
  if(!binding)return false
  const {db}=store
  // Keep the all-time public average in Community. The ranking service
  // receives anonymous hourly counts/sums only, never a reader or exact time.
  const grouped=db.prepare(`WITH batch AS (SELECT * FROM nm_rating_outbox ORDER BY seq LIMIT 64)
    SELECT b.storyID AS id,b.seq,json_extract(s.payload,'$.topic') AS topic,
      count(r.score) AS count,coalesce(sum(r.score),0) AS total,
      coalesce(r.updatedAt/3600000*3600000,0) AS at
    FROM batch b LEFT JOIN stories s ON s.id=b.storyID
    LEFT JOIN nm_ratings r ON r.storyID=b.storyID AND r.updatedAt>?
    GROUP BY b.storyID,coalesce(r.updatedAt/3600000,0)`).all(Date.now()-7*86400000)
  const snapshots=new Map()
  for(const {id,seq,topic,count,total,at} of grouped){
    const entry=snapshots.get(id)??{id,seq,topic,count:0,total:0,at:0,windows:[]}
    entry.count+=count;entry.total+=total;entry.at=Math.max(entry.at,at)
    if(count)entry.windows.push([at,count,total])
    snapshots.set(id,entry)
  }
  const batch=[...snapshots.values()]
  if(!batch.length)return true
  if(await binding.ratings(batch)!==true)return false
  store.atomic(()=>{
    const ack=db.prepare('DELETE FROM nm_rating_outbox WHERE storyID=? AND seq=?')
    for(const row of batch)ack.run(row.id,row.seq)
  })
  return true
}
