import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../store.mjs';
import { addComment, changeComment } from '../discussion.mjs';
import { applySupervisor, correctStory, rate, reviewSupervisor } from '../supervisors.mjs';

const start = Date.parse('2026-12-21T23:59:30Z');
const review = {safety:'passed',status:'uncertain'};
const original = (body='The library opened today.') => ({
  title:'A new library in Canada', body, review, country:'CA', topic:'社会', format:'short', images:[]
});
const post = (i,handle='desk') => ({
  title:'Local report '+i, summary:'Opening day', review, topic:'社会', platform:'X', handle,
  url:'https://x.com/'+handle+'/status/'+i, publishedAt:'2025-01-01T12:00:00.000Z'
});
const fixture = (t,file=':memory:') => {
  t.mock.timers.enable({apis:['Date'], now:start});
  const s = new Store(file);
  t.after(()=>{ if (s.db.isOpen) s.close(); });
  const reader = (verified=false) => {
    const id = s.identify('Bearer '+s.session().token);
    if (verified) {
      s.profile(id,{name:'Test Editor',contact:id+'@example.invalid',jpeg:Buffer.from('test image')});
      s.review(s.db.prepare('SELECT submissionID FROM profiles WHERE userID=?').get(id).submissionID,true);
    }
    return id;
  };
  const writer=reader(true);
  s.importNews(Array.from({length:15},(_,i)=>({
    id:'feed-'+i, title:'Local report from Canada '+i, summary:'New public transport route.',
    source:'Test press', country:'CA', region:'北美洲', topic:'国际', score:15-i, review,
    url:'https://example.org/news/'+i, publishedAt:'2025-02-02T12:30:00.000Z'
  })));
  return {s,writer,reader};
};

test('original, repost and imported link count once, with no duplicate credit for superficial edits',t=>{
  const {s,writer,reader}=fixture(t);
  const article = s.publish(writer,original());
  assert.equal(s.me(writer).points,50);
  s.publish(writer,original('The  LIBRARY\u200b opened today!'));
  assert.equal(s.me(writer).points,50);
  const repost = s.repost(writer,'feed-2');
  assert.equal(s.repost(writer,'feed-2').id,repost.id);
  assert.equal(s.me(writer).points,55);
  const shared = s.shareLink(writer,post(42));
  assert.equal(s.shareLink(writer,post(42)).id,shared.id);
  s.shareLink(writer,post(42,'renamed'));
  const alias=s.shareLink(reader(true),post(42));
  s.repost(writer,alias.id);
  const {me} = s.feed(writer);
  assert.equal(me.points,60);
  assert.deepEqual(me.pointBreakdown,{originals:50,shares:10,participation:0,quality:0,review:0,todayOriginals:1,todayShares:2});
  assert.throws(()=>s.repost(writer,article.id),/own/);
  s.remove(shared.id,writer);
  assert.equal(s.me(writer).points,55);
  assert.equal(s.me(writer).pointBreakdown.todayShares,2);
});

test('daily caps use action times, not source dates; removed items never free slots or backfill',t=>{
  const {s,writer,reader}=fixture(t);
  const articles=Array.from({length:4},(_,i)=>s.publish(writer,original('A different story '+i)));
  const shares=Array.from({length:7},(_,i)=>s.shareLink(writer,post(i)));
  for(let i=0;i<5;i++) s.repost(writer,'feed-'+i);
  s.vote(reader(true),articles[3].id,'yes');
  const {points,pointBreakdown}=s.me(writer);
  assert.equal(points,200);
  assert.deepEqual(pointBreakdown,{originals:150,shares:50,participation:0,quality:0,review:0,todayOriginals:3,todayShares:10});
  s.remove(shares[0].id);
  s.remove(articles[0].id);
  s.shareLink(writer,post(81));
  s.publish(writer,original('A late report'));
  assert.equal(s.me(writer).points,145);
  t.mock.timers.tick(30_000);
  s.shareLink(writer,post(99));
  s.publish(writer,original('First report after midnight'));
  const next=s.me(writer);
  assert.equal(next.points,200);
  assert.deepEqual(next.pointBreakdown,{originals:150,shares:50,participation:0,quality:0,review:0,todayOriginals:1,todayShares:1});
});

test('verified, independent participants count once across votes, comments and copies, up to five',async t=>{
  const {s,writer,reader}=fixture(t);
  const article=s.publish(writer,original());
  const participant=reader(true);
  const copy=s.repost(participant,article.id);
  const comment=(id,story)=>addComment(s,id,story,{text:'Where is the source?'},async()=>review);
  assert.throws(()=>s.vote(writer,article.id,'yes'),{status:403});
  assert.throws(()=>s.vote(reader(),copy.id,'yes'),{status:403});
  s.vote(reader(),article.id,'yes');
  await comment(writer,article.id);
  await comment(reader(),copy.id);
  assert.equal(s.me(writer).points,50);
  assert.throws(()=>s.vote(participant,copy.id,'yes'),{status:403});
  assert.equal(s.me(writer).points,50);
  s.vote(participant,article.id,'yes');
  s.vote(participant,article.id,'no');
  await comment(participant,article.id);
  await comment(participant,copy.id);
  assert.equal(s.me(writer).points,52);
  assert.equal(s.me(participant).points,5);
  const commenter=reader(true);
  const added=await comment(commenter,article.id);
  assert.equal(s.me(writer).points,54);
  const entry=added.comments.find(c=>c.author.id===commenter);
  changeComment(s.db,commenter,article.id,entry.id,'delete');
  assert.equal(s.me(writer).points,52);
  s.deleteAccount(participant);
  assert.equal(s.me(writer).points,50);
  for (let i=0;i<9;i++) s.vote(reader(true),article.id,'yes');
  assert.equal(s.me(writer).points,60);
  assert.equal(s.me(writer).pointBreakdown.participation,10);
});

function reviewers(s,reader) {
  const author=reader(true);
  const originals=Array.from({length:10},(_,i)=>s.publish(author,original('Local announcement '+i)).id);
  const voters=Array.from({length:30},(_,i)=>reader(i<3));
  for(const id of voters) s.vote(id,originals[0],'yes');
  for(const id of voters.slice(0,3)){
    for(const story of originals) s.vote(id,story,'yes');
    applySupervisor(s.db,id,'CA');
    reviewSupervisor(s.db,id,true,'CA');
  }
  return {voters,originals};
}

test('two eligible local reviews are required, active opposition or expiry removes only the review bonus',t=>{
  const {s,writer,reader}=fixture(t);
  const {id}=s.publish(writer,original());
  const {voters:[a,b,c]}=reviewers(s,reader);
  for(let i=0;i<5;i++) s.vote(reader(true),id,'yes');
  rate(s.db,a,id,'yes');
  assert.equal(s.me(writer).points,60);
  rate(s.db,b,id,'yes');
  assert.equal(s.me(writer).points,70);
  rate(s.db,c,id,'no');
  assert.equal(s.me(writer).points,60);
  rate(s.db,c,id,'yes');
  assert.equal(s.me(writer).pointBreakdown.review,10);
  t.mock.timers.tick(30*86_400_000+1);
  assert.equal(s.me(writer).pointBreakdown.review,0);
  assert.equal(s.me(writer).points,60);
});

test('revoked supervisors have no influence on points, even if they previously posted comments',async t=>{
  const {s,writer,reader}=fixture(t);
  const {id}=s.publish(writer,original());
  const {voters:[a,b],originals}=reviewers(s,reader);
  await addComment(s,b,id,{text:'Checking this story.'},async()=>review);
  assert.equal(s.me(writer).points,52);
  rate(s.db,a,id,'yes');
  assert.equal(s.me(writer).points,52);
  rate(s.db,b,id,'yes');
  assert.equal(s.me(writer).points,60);
  for(let i=0;i<9;i++) rate(s.db,b,originals[i],'yes');
  assert.equal(s.me(b).supervisor.status,'revoked');
  assert.equal(s.me(writer).points,50);
});

test('a sourced false correction voids original, bonuses and copies; restoration and removal recalculate',t=>{
  const {s,writer,reader}=fixture(t);
  const {id}=s.publish(writer,original());
  const sharer=reader(true);
  const copy=s.repost(sharer,id);
  const decide=verdict=>correctStory(s.db,copy.id,verdict,'https://example.org/evidence','A documented finding');
  s.vote(reader(true),id,'yes');
  for(let i=0;i<10;i++) s.vote(reader(),id,'no');
  assert.equal(s.me(writer).points,52);
  decide('no');
  assert.equal(s.me(writer).points,0);
  assert.equal(s.me(sharer).points,0);
  decide('yes');
  assert.equal(s.me(writer).points,52);
  assert.equal(s.me(sharer).points,5);
  s.db.prepare("UPDATE stories SET payload=json_set(payload,'$.review.safety','pending') WHERE id=?").run(id);
  assert.equal(s.me(writer).points,0);
  assert.equal(s.me(sharer).points,0);
  s.remove(id);
  assert.equal(s.me(writer).points,0);
  assert.equal(s.me(sharer).points,0);
});

test('existing databases are backfilled once in action order; restarts and transaction failures are safe',t=>{
  const dir=mkdtempSync(join(tmpdir(),'newsman-points-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'old.sqlite');
  const {s,writer}=fixture(t,path);
  for(let i=0;i<4;i++) s.publish(writer,original('A different report '+i));
  const first=s.shareLink(writer,post(100));
  s.repost(writer,'feed-2');
  s.db.exec("DROP TABLE nm_point_claims; DELETE FROM metadata WHERE key='points-v1'");
  s.close();
  const reopened=new Store(path);
  try {
    const expected={originals:150,shares:10,participation:0,quality:0,review:0,todayOriginals:3,todayShares:2};
    assert.deepEqual(reopened.me(writer).pointBreakdown,expected);
    reopened.remove(first.id);
    assert.equal(reopened.me(writer).points,155);
    reopened.db.exec("CREATE TEMP TRIGGER fail_claim BEFORE INSERT ON nm_point_claims BEGIN SELECT RAISE(ABORT,'simulated failure'); END");
    assert.throws(()=>reopened.shareLink(writer,post(101)),/simulated failure/);
    assert.equal(reopened.db.prepare("SELECT count(*) AS n FROM stories WHERE json_extract(payload,'$.url')=?").get(post(101).url).n,0);
  } finally { reopened.close(); }
  const again=new Store(path);
  try {
    assert.equal(again.me(writer).points,155);
    assert.equal(again.me(writer).pointBreakdown.todayShares,2);
    again.deleteAccount(writer);
    assert.equal(again.db.prepare('SELECT count(*) AS n FROM nm_point_claims').get().n,0);
  } finally {again.close()}
});
