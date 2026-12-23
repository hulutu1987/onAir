import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { makeServer, bootstrap } from '../server.mjs';
import { loadFixture } from './fixtures/load.mjs';
import { Store } from '../store.mjs';

const jpeg = (await sharp({ create: { width: 32, height: 32, channels: 3, background: 'gray' } })
  .jpeg().withExif({ IFD0: { Artist: 'private_test_marker' } }).toBuffer()).toString('base64');
const applicant = { name: '王小明', contact: 'test@example.org', avatar: jpeg, declaration: true };
const article = { title: '测试标题', topic: '社会', body: '这是测试正文。', format: 'short',
  pictures: [{ data: jpeg, caption: '图注' }] };
const fixture = (prefix = '') => Array.from({ length: 14 }, (_, i) => ({
  review: {safety:'passed'}, id: 'feed-' + prefix + i, title: '报道' + i, summary: '新闻简介', body: '', topic: '国际', region: '欧洲',
  source: '测试媒体', publishedAt: '2026-01-01T09:00:00.000Z', url: 'https://example.org/' + i, score: 14 - i,
  related: [{ source: '另一家媒体', url: 'https://example.com/' + i, title: '关联报道' }]
}));

function assertNoJudgments(story) {
  for (const key of ['yes','no','vote','oversight']) {
    assert.equal(Object.hasOwn(story,key),false,`${story.id} must not expose ${key}`);
  }
}

async function assertCannotEvaluate(reader,story) {
  const path='/stories/'+story.id;
  assertNoJudgments(story);
  assertNoJudgments(await reader('GET',path));
  for (const action of ['vote','verdict']) {
    const {error}=await reader('POST',path+'/'+action,{vote:'yes'},403);
    assert.match(error,/only original stories/i);
  }
}

test('test-only archive still decodes as the app feed when explicitly loaded', () => {
  const store = new Store(':memory:');
  try {
    loadFixture(store);
    const reader = store.identify('Bearer ' + store.session().token);
    const { top, stories } = store.feed(reader);
    assert.equal(top.length, 10);
    assert.equal(new Set(stories.map(row => row.id)).size, stories.length);
    for (const row of stories) {
      assert.equal(row.kind, 'media');
      assertNoJudgments(row);
      for (const field of ['id','title','summary','body','topic','region','publishedAt','source','url']) {
        assert.equal(typeof row[field], 'string');
      }
      for (const ref of row.related) {
        assert.equal(typeof ref.title, 'string');
        assert.equal(typeof ref.source, 'string');
        assert.match(ref.url, /^https?:\/\//);
      }
      if (row.imageURL) assert.ok(row.imageCredit);
    }
  } finally { store.close(); }
});

async function context(t) {
  const temp = mkdtempSync(join(tmpdir(), 'fieldnews-test-'));
  const database = join(temp, 'temp.sqlite');
  const path = join(temp, 'sample.json');
  writeFileSync(path, JSON.stringify(fixture()));
  const store = new Store(database);
  loadFixture(store, path);
  const server = makeServer(store, {moderate:async () => ({safety:'passed',status:'uncertain',sourceStatus:'unverified',reason:'Test fixture'})});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    store.close();
    rmSync(temp, { recursive: true, force: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const request = token => async (method, path, body, expected = 200) => {
    const res = await fetch(url + path, {
      method, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify(body)
    });
    const result = res.headers.get('content-type') === 'image/jpeg' ?
      Buffer.from(await res.arrayBuffer()) : await res.json();
    assert.equal(res.status, expected, JSON.stringify(result).slice(0, 200));
    if (expected >= 400) assert.ok(result.error);
    return result;
  };
  const guest = async () => request((await request()('POST', '/session')).token);
  const verified = async (contact = applicant.contact) => {
    const call = await guest();
    const me = await call('PUT', '/profile', { ...applicant, contact });
    const id = store.db.prepare('SELECT submissionID FROM profiles WHERE userID=?').get(me.id).submissionID;
    store.review(id, true);
    return call;
  };
  const review = (...args) => execFileSync(process.execPath,
    [fileURLToPath(new URL('../review.mjs', import.meta.url)), ...args],
    { env: { ...process.env, FIELDNEWS_DB: database }, encoding: 'utf8' });
  return { store, database, temp, path, request, guest, verified, review };
}

test('upgrade retires old static rankings but preserves saved references, comments and original posts', async t => {
  const {store, verified} = await context(t);
  const call = await verified();
  const {me,top} = await call('GET','/feed');
  const story = top[0];
  const original = await call('POST','/stories',article);
  await call('POST','/stories/'+story.id+'/comments',{text:'Please keep this comment.'});
  assert.equal(store.edition.editionOrigin,'archive');
  bootstrap(store);
  bootstrap(store);
  const feed = await call('GET','/feed');
  assert.equal(feed.me.id,me.id);
  assert.deepEqual(feed.top,[]);
  assert.deepEqual(feed.stories.map(item=>item.id),[original.id]);
  assert.deepEqual(store.savedStories(me.id,[story.id]).get(story.id),story);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM comments WHERE storyID=?').get(story.id).n,1);
  assert.equal(store.updatedAt,undefined);
});

test('top 10, offline boot, guest authentication, atomic refresh, archives and restart', async t => {
  const { store, database, path, request, guest } = await context(t);
  await request()('GET', '/feed', undefined, 401);
  const call = await guest();
  const { top, stories, me, updatedAt } = await call('GET', '/feed');
  assert.deepEqual(top, stories.slice(0, 10));
  assert.equal(top.length, 10);
  assert.equal(stories.length, 14);
  assert.equal(me.status, 'guest');
  assert.equal(updatedAt, '2026-01-01T09:00:00.000Z');
  assert.throws(() => store.importNews(fixture().slice(0, 9)));
  assert.throws(() => store.importNews([...fixture('bad'), fixture('bad')[0]]));
  assert.deepEqual(store.feed(me.id).stories, stories);
  await assertCannotEvaluate(call,stories[0]);
  // Simulate a vote from a previous installation without creating new media votes via the API.
  store.db.prepare("INSERT INTO votes VALUES ('feed-0',?,'yes')").run(me.id);
  store.importNews(fixture('new'));
  const second = new Store(database);
  try {
    loadFixture(second, path);
    assert.equal(second.feed(me.id).top[0].id, 'feed-new0');
    assertNoJudgments(await call('GET', '/stories/feed-0'));
    assert.equal(second.db.prepare("SELECT vote FROM votes WHERE storyID='feed-0' AND userID=?").get(me.id).vote,'yes');
    assert.equal(second.me(me.id).supervisor.streak,0);
  } finally { second.close(); }
});

test('wire and edition refresh together, honoring reports, corrections, safety and old takedowns', async t=>{
  const {store,guest,review,database}=await context(t);
  const call=await guest();
  const reader=(await call('GET','/feed')).me.id;
  const other=store.identify('Bearer '+store.session().token);
  assert.equal(store.wire,null);
  assert.equal(store.hiddenWireIDs(reader).size,0);
  await call('POST','/stories/feed-0/report',{reason:'Incorrect details'});
  review('correct','feed-1','no','https://example.org/retraction','The publisher withdrew this report.');
  const corrected=await call('GET','/stories/feed-1');
  assert.equal(corrected.correction.verdict,'no');
  assertNoJudgments(corrected);
  store.remove('feed-2');
  store.db.exec("UPDATE stories SET payload=json_set(payload,'$.review.safety','blocked') WHERE id='feed-3'");
  const wire=[...fixture().slice(0,5),...fixture('new').slice(0,1),...fixture('outside').slice(0,1)];
  const updatedAt=new Date().toISOString();
  store.importNews(fixture('new'),updatedAt,{lastSuccessAt:updatedAt},wire);
  assert.deepEqual(store.hiddenWireIDs(reader),new Set(['feed-0','feed-1','feed-2','feed-3']));
  assert.deepEqual(store.hiddenWireIDs(other),new Set(['feed-1','feed-2','feed-3']));
  assert.throws(()=>store.importNews(fixture('failed'),'invalid',null,[{bad:1n}]));
  const second=new Store(database);
  try {
    assert.deepEqual(second.wire,wire);
    assert.equal(second.updatedAt,updatedAt);
    assert.equal(second.feed(reader).top[0].id,'feed-new0');
    second.importNews(fixture('newer'));
    assert.equal(second.wire,null);
  } finally { second.close(); }
});

test('rejects invalid profile, denies pending/rejected accounts and stale approvals, protects contact & EXIF', async t => {
  const { guest, review, temp, store } = await context(t);
  const call = await guest();
  const visitor = await guest();
  await call('POST', '/stories', article, 403);
  await call('POST', '/stories/feed-1/repost', {}, 403);
  for (const edit of [{ declaration: false }, { name: '123' }, { contact: 'abc' }, { avatar: 'A' }, { avatar: jpeg.repeat(9999) }]) {
    await call('PUT', '/profile', { ...applicant, ...edit }, edit.avatar?.length > 6 * 1024 * 1024 ? 413 : 400);
  }
  const pending = await call('PUT', '/profile', { ...applicant, status: 'verified' });
  assert.equal(pending.status, 'pending');
  assert.equal(pending.avatarURL, null);
  await call('POST', '/stories', article, 403);
  const current = () => store.db.prepare('SELECT submissionID FROM profiles').get().submissionID;
  const staleID = current();
  await call('PUT', '/profile', applicant);
  assert.throws(() => store.review(staleID, true));
  review('reject', current());
  assert.equal((await call('GET', '/feed')).me.status, 'rejected');
  await call('POST', '/stories', article, 403);
  await call('PUT', '/profile', applicant);
  assert.ok(review('list').includes(current()));
  const tempImage = join(temp, 'review.jpg');
  assert.ok(review('inspect', current(), tempImage).includes(applicant.contact));
  assert.equal((await sharp(tempImage).metadata()).exif, undefined);
  review('approve', current());
  const { me } = await call('GET', '/feed');
  assert.equal(me.status, 'verified');
  assert.equal(me.contact, applicant.contact);
  const posted = await call('POST', '/stories', article);
  assert.equal(posted.author.name, applicant.name);
  assert.equal(posted.author.avatarURL, me.avatarURL);
  assert.equal(posted.imageURL, posted.pictures[0].url);
  const image = await visitor('GET', posted.imageURL);
  assert.equal((await sharp(image).metadata()).exif, undefined);
  assert.ok(!JSON.stringify(await visitor('GET', '/feed')).includes(applicant.contact));
  await call('PUT', '/profile', { ...applicant, name: '未经审核' });
  assert.equal((await visitor('GET', '/stories/' + posted.id)).author.name, applicant.name);
  await call('POST', '/stories', article, 403);
});

test('article constraints use visible characters, include embedded spaces and newlines, reject duplicates', async t => {
  const { verified } = await context(t);
  const call = await verified();
  for (const edit of [{ title: '' }, { title: '新'.repeat(121) }, { body: ' ' },
    { topic: '科技数码' }, { format: 'arbitrary' }, { pictures: Array(7).fill(article.pictures[0]) },
    { pictures: [{ data: jpeg, caption: '字'.repeat(151) }] }, { pictures: [{ data: 'invalid' }] }]) {
    await call('POST', '/stories', { ...article, ...edit }, 400);
  }
  for (const [format, size] of [['short', 300], ['medium', 1000], ['long', 2000]]) {
    const body = '🧑‍💻\n ' + '文'.repeat(size - 3);
    const input = { ...article, format, body, pictures: [] };
    await call('POST', '/stories', { ...input, body: body + '。' }, 400);
    const story = await call('POST', '/stories', input);
    assert.equal(story.format, format);
    assert.equal(story.body, body);
    await call('POST', '/stories', { ...input, title: '不同标题', body: body.replace(/\s+/gu, '') }, 409);
  }
  assert.equal((await call('GET', '/feed')).me.points, 150);
});

test('one vote per reader on direct originals only, provenance, idempotent points, removal and deletion', async t => {
  const { verified, guest, store } = await context(t);
  const writer = await verified();
  const other = await verified('test2@example.org');
  const reader = await guest();
  const original = await writer('POST', '/stories', article);
  const path = '/stories/' + original.id;
  await writer('POST', path + '/repost', {}, 400);
  const reposts = await Promise.all(Array.from({ length: 4 }, () => other('POST', path + '/repost', {})));
  assert.equal(new Set(reposts.map(r => r.id)).size, 1);
  const repost = reposts[0];
  assert.equal(repost.author.id, original.author.id);
  assert.equal(repost.forwardedBy.id, (await other('GET', '/feed')).me.id);
  assert.equal(repost.originalID, original.id);
  assert.equal((await writer('GET', '/feed')).me.points, 50);
  assert.equal((await other('GET', '/feed')).me.points, 5);
  const shared = '/stories/' + repost.id;
  await reader('POST', shared + '/vote', { vote: 'other' }, 400);
  await assertCannotEvaluate(reader,repost);
  await writer('POST', path + '/vote', { vote: 'no' },403);
  await reader('POST', path + '/vote', { vote: 'yes' });
  await reader('POST', path + '/vote', { vote: 'yes' });
  await other('POST', path + '/vote', { vote: 'no' });
  const tally = await reader('GET', path);
  assert.deepEqual([tally.yes, tally.no, tally.vote], [1, 1, 'yes']);
  assertNoJudgments(await reader('GET',shared));
  const feed=await reader('GET','/feed');
  for (const row of [...feed.top,...feed.stories]) if (row.kind!=='original') assertNoJudgments(row);
  const changed = await reader('POST', path + '/vote', { vote: 'no' });
  assert.deepEqual([changed.yes, changed.no, changed.vote], [0, 2, 'no']);
  await reader('DELETE', path, {}, 403);
  await writer('DELETE', path, {});
  await reader('GET', original.imageURL, undefined, 404);
  await other('GET', shared, undefined, 404);
  assert.equal((await other('GET', '/feed')).me.points, 0);
  const media = await other('POST', '/stories/feed-0/repost', {});
  await assertCannotEvaluate(reader,media);
  assert.equal(media.source, fixture()[0].source);
  assert.equal(media.url, fixture()[0].url);
  store.importNews(fixture('changed'));
  assert.equal((await reader('GET', '/stories/' + media.id)).url, media.url);
  await other('DELETE', '/account');
  await other('GET', '/feed', undefined, 401);
  await reader('GET', '/stories/' + media.id, undefined, 404);
  await reader('GET', media.forwardedBy.avatarURL, undefined, 404);
});

test('block and unblock author, private report, reviewer takedown, tombstone persists after refresh', async t => {
  const { guest, verified, review, store } = await context(t);
  const writer = await verified();
  const reader = await guest();
  const original = await writer('POST', '/stories', article);
  const block = '/users/' + original.author.id + '/block';
  await reader('POST', block, {});
  assert.deepEqual((await reader('GET', '/blocks')).users, [original.author]);
  await reader('GET', '/stories/' + original.id, undefined, 404);
  await reader('DELETE', block);
  assert.equal((await reader('GET', '/stories/' + original.id)).id, original.id);
  await reader('POST', '/stories/feed-0/report', { reason: '版权问题' });
  assert.equal((await reader('GET', '/feed')).top[0].id, 'feed-1');
  assert.equal((await writer('GET', '/feed')).top[0].id, 'feed-0');
  assert.ok(review('reports').includes('版权问题'));
  review('remove', 'feed-0');
  store.importNews(fixture());
  const { top } = await writer('GET', '/feed');
  assert.equal(top.length, 10);
  assert.equal(top[0].id, 'feed-1');
  await writer('GET', '/stories/feed-0', undefined, 404);
});

test('public post links require verified users, retain dates and credit, never displace the ranked edition', async t => {
  const { verified, guest } = await context(t);
  const reader = await guest();
  const writer = await verified();
  const input = { url: 'https://x.com/Desk/status/123?s=32', handle: '@Desk',
    title: 'A test post', summary: 'An example for the integration test.', topic: '社会',
    publishedAt: '2026-01-02T16:00:00+08:00' };
  await reader('POST','/links',input,403);
  for (const changes of [{url:'https://x.com.example.org/Desk/status/123'}, {handle:''}, {publishedAt:null},{publishedAt:'2026-01-01'},{publishedAt:'2026-01-01T11:00:00'},
    {publishedAt:'2099-02-01T00:00:00Z'}, {url:'file:///photos'}, {url:'https://www.tiktok.com/@desk'}]) {
    await writer('POST','/links',{...input,...changes},400);
  }
  const post = await writer('POST','/links',input);
  await assertCannotEvaluate(reader,post);
  assert.equal(post.url,'https://x.com/desk/status/123');
  assert.equal(post.publishedAt,'2026-01-02T08:00:00.000Z');
  assert.ok(Date.parse(post.repostedAt) > Date.parse(post.publishedAt));
  assert.equal(post.platform,'X');
  assert.equal(post.handle,'@Desk');
  assert.equal(post.author,null);
  assert.equal(post.linkShared,true);
  assert.equal(post.forwardedBy.name,applicant.name);
  const secondWriter = await verified('another@example.org');
  const reshare = await secondWriter('POST','/stories/'+post.id+'/repost',{});
  await assertCannotEvaluate(reader,reshare);
  assert.equal(reshare.submittedBy.id, post.forwardedBy.id);
  assert.notEqual(reshare.forwardedBy.id,reshare.submittedBy.id);
  assert.equal(reshare.publishedAt,post.publishedAt);
  await writer('POST','/stories/'+reshare.id+'/repost',{},400);
  assert.equal((await writer('POST','/links',{...input,url:post.url})).id,post.id);
  const feed=await writer('GET','/feed');
  assert.equal(feed.me.points,5);
  assert.ok(feed.stories.some(x=>x.id===post.id));
  assert.ok(!feed.top.some(x=>x.id===post.id));
  assert.equal(feed.top.length,10);
  assert.ok(['X','Weibo','Sina','TikTok','Douyin','RedNote'].every(p => feed.platforms.some(n=>n.platform===p)));
  const repost = await writer('POST','/stories/feed-1/repost',{});
  assert.equal(repost.publishedAt,fixture()[1].publishedAt);
  assert.notEqual(repost.repostedAt,repost.publishedAt);
});

test('aggregated network posts retain platform, handle and publication date through storage and reposts', async t => {
  const { store, verified } = await context(t);
  const writer=await verified();
  const items=fixture();
  Object.assign(items[0],{source:'Example',platform:'TikTok',handle:'@desk',url:'https://www.tiktok.com/@desk/video/123'});
  store.importNews(items);
  const feed=await writer('GET','/feed');
  assert.equal(feed.top[0].platform,'TikTok');
  assert.equal(feed.top[0].handle,'@desk');
  const shared = await writer('POST','/links',{url:items[0].url,handle:'different',title:'Attempt to override',
    topic:'国际',summary:'Sample',publishedAt:'2026-01-01T00:00:00Z'});
  await assertCannotEvaluate(writer,feed.top[0]);
  await assertCannotEvaluate(writer,shared);
  assert.equal(shared.originalID,items[0].id);
  assert.equal(shared.publishedAt,items[0].publishedAt);
  assert.equal(shared.handle,'@desk');
  assert.equal(shared.title,items[0].title);
  assert.equal(shared.platform,'TikTok');
});

function recording(samples=8000) {
  const wav=Buffer.alloc(44+2*samples);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length-8,4);
  wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write('data',36);wav.writeUInt32LE(wav.length-44,40);
  for(let i=0;i<samples;i++) wav.writeInt16LE(Math.round(Math.sin(i/11)*8000),44+i*2);
  return wav.toString('base64');
}
test('guest comments, recording playback, canonical discussion, blocking, reports, ownership and deletion', async t=>{
  const {store,guest,verified}=await context(t);
  const commenter=await guest(),reader=await guest(),writer=await verified();
  const repost=await writer('POST','/stories/feed-0/repost',{});
  const path='/stories/feed-0/comments';
  const alias='/stories/'+repost.id+'/comments';
  const data=await commenter('POST',path,{text:'A question about the library schedule'});
  const first=data.comments[0];
  assert.match(first.author.name,/^Reader /);
  assert.equal(first.author.contact,undefined);
  assert.equal((await reader('GET',alias)).total,1);
  await reader('DELETE',path+'/'+first.id,undefined,403);
  await reader('POST','/users/'+first.author.id+'/block',{});
  assert.equal((await reader('GET',path)).total,0);
  await reader('DELETE','/users/'+first.author.id+'/block');
  const voice=recording();
  const clip=await commenter('POST',alias,{voice,transcript:'A local recording'});
  const entry=clip.comments.find(x=>x.seconds);
  assert.equal(entry.seconds,.5);
  assert.equal(entry.transcript,'A local recording');
  assert.ok(!entry.voice);
  const audio=path+'/'+entry.id+'/voice';
  assert.equal((await reader('GET',audio)).voice,voice);
  await reader('GET',audio.replace('feed-0','feed-1'),undefined,404);
  await reader('POST',path+'/'+entry.id+'/report',{});
  await reader('GET',audio,undefined,404);
  assert.equal((await commenter('GET',alias)).total,2);
  await commenter('DELETE',alias+'/'+entry.id);
  await commenter('GET',audio,undefined,404);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM commentReports').get().n,0);
  await commenter('DELETE','/account');
  assert.equal((await reader('GET',path)).total,0);
});

test('comments reject malformed or oversized data, paginate and cascade on takedown', async t=>{
  const {store,guest}=await context(t);
  const reader=await guest(),path='/stories/feed-1/comments';
  for(const body of [{},{text:'  '},{text:'s'.repeat(1001)},{voice:'xyz',transcript:'Hi'},
    {voice:recording()},{voice:recording(480001),transcript:'Hi'}]) await reader('POST',path,body,400);
  for(let i=0;i<23;i++) await reader('POST',path,{text:'Note '+i});
  const page=await reader('GET',path);
  assert.equal(page.total,23);
  assert.equal(page.comments.length,20);
  const more=await reader('GET',path+'/older/'+page.comments.at(-1).id);
  assert.equal(more.comments.length,3);
  assert.equal(more.more,false);
  assert.equal(new Set([...page.comments,...more.comments].map(x=>x.id)).size,23);
  store.remove('feed-1');
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM comments').get().n,0);
  await reader('GET',path,undefined,404);
});

test('share page escapes user input, displays editorial evidence and respects takedown',async t=>{
  const {store,verified,review}=await context(t);
  const writer=await verified();
  const story=await writer('POST','/stories',{...article,body:'Market at 12. <script>alert(1)</script>',country:'GB'});
  const {readPage}=await import('../reading.mjs');
  const before=readPage(store.db,story.id);
  assert.ok(before.includes('<strong>onAir</strong>'));
  assert.ok(before.includes('&lt;script&gt;') && !before.includes('<script>'));
  assert.ok(!before.includes(applicant.contact));
  assert.equal(story.oversight.country,'GB');
  review('correct',story.id,'no','https://example.org/notice','The event date has changed.');
  assert.ok(readPage(store.db,story.id).includes('Correction · False'));
  await writer('DELETE','/stories/'+story.id);
  assert.throws(()=>readPage(store.db,story.id));
});

test('HTTP supervisor applications and official judgments require eligibility, approval and country match',async t=>{
  const {verified,guest,review}=await context(t);
  const writer=await verified();
  const posts=[];
  for(let i=0;i<11;i++) {
    posts.push(await writer('POST','/stories',{...article,body:'Opening event '+i,pictures:[],country:i===10?'GB':'CA'}));
  }
  const path=i=>'/stories/'+posts[i].id;
  const reader=await guest();
  await reader('POST','/supervisor',{country:'CA',confirmed:true},403);
  for(let i=0;i<10;i++) await reader('POST',path(i)+'/vote',{vote:'yes'});
  for(let i=0;i<9;i++) await (await guest())('POST',path(9)+'/vote',{vote:'no'});
  const profile=await reader('GET','/supervisor');
  assert.equal(profile.canApply,true);
  assert.equal(profile.capacity,1);
  await reader('POST','/supervisor',{country:'CA'},400);
  assert.equal((await reader('POST','/supervisor',{country:'CA',confirmed:true})).status,'pending');
  await reader('POST',path(0)+'/verdict',{vote:'yes'},403);
  const user=(await reader('GET','/feed')).me.id;
  review('supervisor-approve',user,'CA');
  await reader('POST',path(10)+'/verdict',{vote:'no'},403);
  await assertCannotEvaluate(reader,await reader('GET','/stories/feed-0'));
  const copy=await (await verified('copy@example.org'))('POST',path(0)+'/repost',{});
  await assertCannotEvaluate(reader,copy);
  const row=await reader('POST',path(0)+'/verdict',{vote:'yes'});
  assert.equal(row.oversight.weightedYes,3);
  assert.equal(row.yes,1);
  review('correct',posts[0].id,'yes','https://example.org/correction','Publication date confirmed.');
  for (const action of ['vote','verdict']) {
    await reader('POST',path(0)+'/'+action,{vote:'no'},403);
  }
  assert.equal((await reader('GET',path(0))).oversight.eligible,false);
  const correctedCopy=await reader('GET','/stories/'+copy.id);
  assert.equal(correctedCopy.correction.verdict,'yes');
  assertNoJudgments(correctedCopy);
});

test('a normal reader cannot bypass service moderation, even with a forged review result',async t=>{
  const {store,verified}=await context(t);
  // Launch the actual production routing and moderation policy with an isolated database.
  const server=makeServer(store);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const session=store.session();
  const user=store.identify('Bearer '+session.token);
  const post=async(path,input)=>{
    const result=await fetch('http://127.0.0.1:'+server.address().port+path,{method:'POST',headers:{
      authorization:'Bearer '+session.token,'content-type':'application/json'},body:JSON.stringify(input)});
    return [result.status,await result.json()];
  };
  const forged={safety:'passed',sourceStatus:'matched',status:'true'};
  const bad='Explicit adult videos';
  assert.equal((await post('/stories/feed-1/comments',{text:bad,review:forged}))[0],422);
  assert.equal((await post('/stories/feed-1/comments',{voice:recording(),transcript:bad,review:forged}))[0],422);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM comments').get().n,0);
  store.profile(user,{name:'Test author',contact:'test@reader.invalid',jpeg:Buffer.from(jpeg,'base64')});
  const {submissionID}=store.db.prepare('SELECT submissionID FROM profiles WHERE userID=?').get(user);
  store.review(submissionID,true);
  const draft={title:'Test news',body:'A public announcement.',format:'short',topic:'社会',review:forged};
  for(const input of [{...draft,title:bad},{...draft,body:bad},{...draft,pictures:[{data:jpeg,caption:bad}]}]){
    assert.equal((await post('/stories',input))[0],422);
  }
  assert.equal((await post('/links',{url:'https://x.com/desk/status/123',title:'Town news',summary:bad,
    handle:'@desk',topic:'社会',publishedAt:'2026-01-01T00:00:00Z',review:forged}))[0],422);
  assert.equal(store.me(user).points,0);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM stories WHERE owner=?').get(user).n,0);
});

test('a missing safety decision prevents publication and points',async t=>{
  const {store}=await context(t);
  const user=store.identify('Bearer '+store.session().token);
  assert.throws(()=>store.publish(user,{...article,images:[]}),{status:422});
  assert.throws(()=>store.shareLink(user,{url:'https://x.com/desk/status/11'}),{status:422});
  assert.equal(store.me(user).points,0);
});
