import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../store.mjs';
import { setup, supervisorStatus, applySupervisor, reviewSupervisor, pendingSupervisors,
  rate, correctStory, storyCountry } from '../supervisors.mjs';

const day = 86_400_000;
const epoch = Date.parse('2026-12-21T10:00:00Z');
const payload = {country:'CA', title:'A new park opens in Canada', summary:'A ribbon was cut.',review:{safety:'passed'}};
function initialize(db) {
  const user = db.prepare('INSERT INTO users(id,tokenHash) VALUES (?,randomblob(32))');
  for (let i=0; i<30; i++) user.run('u'+i);
  const story = db.prepare('INSERT INTO stories(id,kind,owner,publishedAt,payload,rank) VALUES (?,?,?,?,?,?)');
  const add = (id, data, rank=null, owner='u29') =>
    story.run(id, owner?'original':'media', owner, new Date(epoch).toISOString(), JSON.stringify(data), rank);
  for (let i=0; i<55; i++) add('s'+i,payload);
  add('media',payload,0,null);
  story.run('link','repost','u2',new Date(epoch).toISOString(),JSON.stringify({...payload,linkShared:true}),null);
  add('own',payload,null,'u0');
  add('foreign',{...payload,country:'FR',title:'New rail services in France'});
  add('unclear',{...payload,country:null,title:'Today in the city'});
  add('hidden',{...payload,review:{safety:'pending'}});
  add('inferred',{...payload,country:null});
  db.prepare(`INSERT INTO stories(id,kind,owner,publishedAt,target) VALUES ('share','repost','u2',?,'s0')`)
    .run(new Date(epoch).toISOString());
}
function fixture(t, active=10) {
  t.mock.timers.enable({apis:['Date'],now:epoch});
  const store = new Store(':memory:');
  t.after(()=>store.close());
  const db = store.db;
  initialize(db);
  for (let i=0;i<active;i++) store.vote('u'+i,'s54','yes');
  const evalTen = (id='u0',offset=30) => {
    for (let i=0;i<10;i++) store.vote(id,'s'+(offset+i),'yes');
  };
  function approve(id='u0') {
    evalTen(id);
    applySupervisor(db,id,'CA');
    return reviewSupervisor(db,id,true,'CA');
  }
  return {store,db,evalTen,approve};
}

test('ISO and multilingual single-country attribution reject cross-border, ambiguous and vague locations',()=>{
  const detect = (title,summary='')=>storyCountry({title,summary});
  assert.equal(detect('Canadian and US teams meet in Canada'),null);
  assert.equal(detect('Two new airports in the UK'),'GB');
  assert.equal(detect('Developments in the U.S.'),'US');
  assert.equal(detect('They asked us for a US$20 fee'),null);
  assert.equal(detect('国内简讯'),null);
  assert.equal(detect('广东湛江遂溪火龙果首次出口俄罗斯'),null);
  assert.equal(detect('日本发布天气预报'),'JP');
  assert.equal(detect('France receives new imports','More shipments are expected from Spain.'),null);
  assert.equal(detect('Macron to visit French forces in Lebanon'),null);
  assert.equal(detect('Concert shines in New Mexico'),null);
  assert.equal(detect('The cost of living in Georgia'),null);
  assert.equal(detect('A route across South Korea'),'KR');
  assert.equal(storyCountry({country:'ZZ',title:'China'}),null);
  assert.equal(storyCountry({country:'US',title:'A new park opens in Canada'}),null);
  assert.equal(storyCountry({country:'US',title:'Local event',summary:'Part of an annual event in Mexico'}),null);
  assert.equal(storyCountry({country:'ca',title:'Local updates'}),'CA');
  assert.equal(storyCountry({source:'CNN',region:'北美洲',title:'New jobs'}),null);
});

test('legacy installation gets one grace period, no resets on restarting or after rollback',t=>{
  t.mock.timers.enable({apis:['Date'],now:epoch});
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(readFileSync(new URL('../schema.sql',import.meta.url),'utf8'));
  initialize(db);
  for (let i=0;i<10;i++) db.prepare('INSERT INTO votes VALUES (?,?,?)').run('s'+i,'u0','yes');
  db.exec("INSERT INTO votes VALUES ('media','u0','yes'), ('link','u0','no')");
  db.exec('BEGIN IMMEDIATE');
  setup(db);
  assert.equal(supervisorStatus(db,'u0').streak,10);
  assert.equal(db.prepare('SELECT count(*) AS n FROM nm_judgments').get().n,10);
  assert.equal(db.prepare('SELECT count(*) AS n FROM votes').get().n,12);
  db.exec('ROLLBACK');
  setup(db);
  assert.equal(supervisorStatus(db,'u0').canApply,true);
  t.mock.timers.tick(30*day);
  setup(db);
  assert.equal(supervisorStatus(db,'u0').streak,0);
});

test('legacy media and link judgments stay stored but cannot open a seat or advance an application',t=>{
  const {store,db}=fixture(t,0);
  for(const id of ['media','link','share']) {
    db.prepare("INSERT INTO votes SELECT ?,id,'yes' FROM users").run(id);
    db.prepare(`INSERT INTO nm_judgments(storyID,userID,firstAt,lastAt,lastVote)
      SELECT storyID,userID,?,?,vote FROM votes WHERE storyID=?`).run(epoch,epoch,id);
  }
  setup(db);
  for(let i=0;i<9;i++) store.vote('u0','s'+i,'yes');
  const status=supervisorStatus(db,'u0');
  assert.deepEqual([status.streak,status.canApply,status.capacity],[9,false,0]);
  for (const id of ['media','link','share']) {
    const story=store.story('u0',id);
    for (const key of ['yes','no','vote','oversight']) assert.equal(Object.hasOwn(story,key),false);
    assert.throws(()=>store.vote('u0',id,'no'),{status:403});
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM nm_judgments WHERE lastVote='yes'").get().n,99);
  assert.equal(db.prepare("SELECT count(*) AS n FROM votes WHERE vote='yes'").get().n,99);
});

test('ten distinct recent original judgments, no credit for self or duplicate reposts, approval never self-service',t=>{
  const {store,db}=fixture(t,0);
  for(let i=0;i<9;i++) store.vote('u0','s'+i,'yes');
  assert.throws(()=>store.vote('u0','share','no'),{status:403});
  assert.throws(()=>store.vote('u0','own','yes'),{status:403});
  store.vote('u0','s0','no');
  assert.equal(store.me('u0').supervisor.streak,9);
  assert.throws(()=>applySupervisor(db,'u0','CA'),/10 distinct/);
  store.vote('u0','s9','yes');
  assert.equal(store.me('u0').supervisor.canApply,true);
  for (const country of [null,'EU','ZZ','Canada',{}]) assert.throws(()=>applySupervisor(db,'u0',country));
  assert.equal(applySupervisor(db,'u0','ca').status,'pending');
  assert.deepEqual(pendingSupervisors(db),[{reader:'u0',country:'CA',submittedAt:new Date(epoch).toISOString(),streak:10}]);
  assert.throws(()=>applySupervisor(db,'u0','CA'));
  assert.throws(()=>reviewSupervisor(db,'u0',true,'FR'),/country/);
  assert.throws(()=>rate(db,'u0','s9','yes'),/active supervisor/i);
  assert.equal(reviewSupervisor(db,'u0',false).status,'rejected');
  assert.throws(()=>reviewSupervisor(db,'u0',true,'CA'),/pending/);
  assert.deepEqual(pendingSupervisors(db),[]);
});

test('only active voters open seats, waitlist and approval respect the tenth and nested rollbacks',t=>{
  const {store,db,evalTen}=fixture(t,9);
  evalTen('u0');
  assert.equal(applySupervisor(db,'u0','CA').capacity,0);
  assert.throws(()=>reviewSupervisor(db,'u0',true,'CA'),/seats/);
  store.vote('u9','s54','yes');
  assert.throws(()=>store.atomic(()=>{
    assert.equal(reviewSupervisor(db,'u0',true,'CA').occupied,1);
    throw Error('forced rollback');
  }),/forced rollback/);
  assert.equal(supervisorStatus(db,'u0').status,'pending');
  assert.equal(reviewSupervisor(db,'u0',true,'CA').occupied,1);
  evalTen('u1'); applySupervisor(db,'u1','CA');
  assert.throws(()=>reviewSupervisor(db,'u1',true,'CA'),/seats/);
  for (let i=10;i<20;i++) store.vote('u'+i,'s54','yes');
  assert.equal(reviewSupervisor(db,'u1',true,'CA').occupied,2);
  store.deleteAccount('u19');
  assert.equal(supervisorStatus(db,'u1').status,'paused');
  assert.throws(()=>rate(db,'u1','s40','yes'));
  store.vote('u20','s54','yes');
  assert.equal(supervisorStatus(db,'u1').status,'active');
  store.deleteAccount('u0');
  assert.equal(supervisorStatus(db,'u1').occupied,1);
});

test('only visible local originals support independent reviews; ordinary edits remove the bonus',t=>{
  const {store,db,approve}=fixture(t);
  approve();
  for (const id of ['own','unclear','foreign','media','share','link']) assert.throws(()=>rate(db,'u0',id,'yes'),{status:403});
  for (const id of ['hidden','missing']) assert.throws(()=>rate(db,'u0',id,'yes'),{status:404});
  for (const vote of ['true',null,{}]) assert.throws(()=>rate(db,'u0','s0',vote));
  assert.equal(store.story('u0','own').oversight.eligible,false);
  assert.equal(store.story('u0','foreign').oversight.eligible,false);
  assert.equal(store.story('u0','unclear').oversight.eligible,false);
  assert.equal(store.story('u0','inferred').oversight.eligible,true);
  assert.equal(store.story('u1','inferred').oversight.eligible,false);
  store.vote('u1','s0','no');
  store.vote('u0','s0','yes');
  assert.equal(store.story('u0','s0').oversight.weightedYes,1);
  for (let n=0;n<25;n++) rate(db,'u0','s0','yes');
  const first=store.story('u0','s0');
  assert.equal(first.yes,1);
  assert.equal(first.no,1);
  assert.equal(first.oversight.weightedYes,3);
  assert.equal(first.oversight.weightedNo,1);
  assert.equal(first.oversight.myVerdict,'yes');
  assert.equal(store.story('u1','share').oversight,undefined);
  assert.throws(()=>rate(db,'u0','share','no'),{status:403});
  assert.deepEqual(store.story('u0','s0'),first);
  rate(db,'u0','s0','no');
  assert.equal(store.story('u0','s0').oversight.weightedNo,4);
  const feed=store.feed('u0').stories;
  assert.equal(feed.find(x=>x.id==='s0').oversight.no,1);
  assert.equal(feed.find(x=>x.id==='share').oversight,undefined);
  store.vote('u0','s0','yes');
  assert.equal(store.story('u0','s0').oversight.weightedYes,1);
  assert.equal(store.story('u0','s0').oversight.myVerdict,null);
  rate(db,'u0','s0','yes');
  db.exec("UPDATE stories SET payload=json_set(payload,'$.country','FR') WHERE id='s0'");
  assert.equal(store.story('u0','s0').oversight.weightedYes,1);
  store.report('u0','s1','Please review this item');
  assert.throws(()=>rate(db,'u0','s1','yes'),/unavailable/);
});

test('maintain the role with new local reviews, not edits; lapse removes bonus and reapplication starts a new term',t=>{
  const {store,db,approve,evalTen}=fixture(t);
  const first = approve();
  t.mock.timers.tick(15*day);
  rate(db,'u0','s0','yes');
  const due=supervisorStatus(db,'u0').dueAt;
  assert.notEqual(due,first.dueAt);
  t.mock.timers.tick(10*day);
  rate(db,'u0','s0','no');
  for (let i=1;i<10;i++) store.vote('u'+i,'s52','yes');
  assert.equal(supervisorStatus(db,'u0').dueAt,due);
  t.mock.timers.tick(20*day);
  assert.equal(supervisorStatus(db,'u0').status,'expired');
  assert.equal(supervisorStatus(db,'u0').streak,0);
  assert.throws(()=>rate(db,'u0','s40','yes'));
  assert.equal(store.story('u0','s0').oversight.weightedNo,1);
  evalTen('u0',1);
  applySupervisor(db,'u0','CA');
  assert.equal(reviewSupervisor(db,'u0',true,'CA').status,'active');
  assert.equal(store.story('u0','s0').oversight.weightedNo,1);
});

test('automatic burst detection only counts and recalculates originals, preserving archived media votes',t=>{
  const {store,db,approve}=fixture(t);
  approve();
  store.vote('u1','s0','no');
  db.exec("INSERT INTO votes VALUES ('media','u0','yes')");
  db.prepare(`INSERT INTO nm_judgments(storyID,userID,firstAt,lastAt,lastVote,epoch,country,reviewedAt,verdict)
    SELECT 'media',userID,?,?,'yes',epoch,country,?,'yes' FROM nm_supervisors WHERE userID='u0'`)
    .run(epoch,epoch,epoch);
  for (let i=0;i<9;i++) rate(db,'u0','s'+i,'yes');
  assert.equal(store.story('u1','s0').oversight.weightedYes,3);
  const result=rate(db,'u0','s9','yes');
  assert.equal(result.status,'revoked');
  assert.match(result.reason,/two seconds/);
  const story=store.story('u1','s0');
  assert.equal(story.title,payload.title);
  assert.equal(story.yes,0);
  assert.equal(story.no,1);
  assert.equal(story.oversight.corrected,true);
  assert.equal(story.oversight.weightedYes,0);
  assert.equal(store.story('u1','share').title,payload.title);
  assert.equal(store.story('u1','share').oversight,undefined);
  assert.equal(db.prepare("SELECT verdict FROM nm_judgments WHERE storyID='media'").get().verdict,'yes');
  assert.equal(db.prepare("SELECT vote FROM votes WHERE storyID='media'").get().vote,'yes');
  assert.equal(db.prepare("SELECT * FROM nm_adjustments WHERE storyID='media'").get(),undefined);
  assert.equal(store.story('u0','s30').vote,'yes');
  assert.throws(()=>rate(db,'u0','s11','yes'));
  assert.throws(()=>applySupervisor(db,'u0','CA'));
});

test('machine-paced mass ratings cause revocation; disagreement and naturally varied timing do not',t=>{
  const {db,approve}=fixture(t,20);
  approve('u0');
  approve('u1');
  for(let i=0;i<20;i++){
    rate(db,'u0','s'+i,'no');
    t.mock.timers.tick(3000+i%4*200);
  }
  assert.equal(supervisorStatus(db,'u0').status,'active');
  for(let i=0;i<20;i++){
    rate(db,'u1','s'+i,'yes');
    t.mock.timers.tick(3000);
  }
  assert.equal(supervisorStatus(db,'u1').status,'revoked');
  assert.match(supervisorStatus(db,'u1').reason,/machine-timed/);
});

test('editorial corrections require an HTTPS source and a rationale, survive recalculation and disappear with removal',t=>{
  const {store,db,approve}=fixture(t);
  approve();
  for (const bad of ['file:///tmp/example','https://user:secret@news.example.org/','https://localhost','http://a.b','https://127.0.0.1/']) {
    assert.throws(()=>correctStory(db,'s0','yes',bad,'Reason'));
  }
  const source='https://example.org/evidence';
  assert.throws(()=>correctStory(db,'s0','yes',source,'  '));
  rate(db,'u0','s0','yes');
  const correction=correctStory(db,'share','no',source,'The original article was retracted.');
  assert.equal(correction.verdict,'no');
  assert.deepEqual(store.story('u0','s0').oversight.correction,correction);
  assert.equal(store.story('u0','s0').oversight.eligible,false);
  assert.throws(()=>rate(db,'u0','s0','no'),{status:403});
  assert.throws(()=>store.vote('u1','s0','yes'),{status:403});
  for(let i=1;i<10;i++) rate(db,'u0','s'+i,'yes');
  assert.deepEqual(store.story('u1','share').correction,correction);
  assert.equal(store.story('u1','share').oversight,undefined);
  assert.equal(store.story('u1','s0').oversight.corrected,true);
  store.remove('s0');
  assert.throws(()=>correctStory(db,'s0','yes',source,'Reason'));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM nm_adjustments WHERE storyID='s0'").get().n,0);
});

test('local reviewer CLI processes only matching applications and persists canonical corrections',t=>{
  const folder=mkdtempSync(join(tmpdir(),'newsman-supervisors-'));
  const file=join(folder,'news.sqlite');
  const store=new Store(file);
  t.after(()=>{store.close();rmSync(folder,{recursive:true,force:true});});
  initialize(store.db);
  for (let i=0;i<10;i++) store.vote('u'+i,'s54','yes');
  for (const id of ['u0','u1']) {
    for (let i=0;i<10;i++) store.vote(id,'s'+i,'yes');
    applySupervisor(store.db,id,'CA');
  }
  const cli=(...args)=>spawnSync(process.execPath,[fileURLToPath(new URL('../review.mjs',import.meta.url)),...args],{
    encoding:'utf8',env:{...process.env,FIELDNEWS_DB:file}
  });
  assert.match(cli('supervisor-list').stdout,/u0/);
  assert.equal(cli('supervisor-reject','u1','FR').status,1);
  assert.equal(cli('supervisor-reject','u1','CA').status,0);
  assert.equal(cli('supervisor-approve','u0','CA').status,0);
  assert.equal(supervisorStatus(store.db,'u0').status,'active');
  assert.equal(supervisorStatus(store.db,'u1').status,'rejected');
  assert.equal(cli('correct','share','yes','https://example.org/news','Updated local details.').status,0);
  assert.equal(store.story('u2','s0').oversight.correction.note,'Updated local details.');
});
