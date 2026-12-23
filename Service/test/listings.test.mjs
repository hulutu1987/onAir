import test from 'node:test'
import assert from 'node:assert/strict'
import {sampleEdition} from './fixtures/sample.mjs'
import {Store} from '../store.mjs'

const items = sampleEdition()
const stamp = n => new Date(Date.parse(items[0].publishedAt)+60_000*n).toISOString()

function setup(t) {
  const store = new Store(':memory:')
  t.after(()=>store.close())
  const reader = store.identify('Bearer '+store.session().token)
  const write = (stories,n) => {
    const changes = () => store.db.prepare('SELECT total_changes() AS n').get().n
    const before = changes()
    store.importNews(stories,stamp(n),{lastSuccessAt:stamp(n)},[])
    return changes()-before
  }
  return {store,reader,write}
}

function reordered(rows,n) {
  return rows.toReversed().map((item,i)=>({...item, score:rows.length-i, englishRank:i<10?i+1:null,
    ranking:{...item.ranking,position:i+1,home:i<10}, review:{...item.review,reviewedAt:stamp(n)}}))
}

test('a full reorder writes three metadata rows and no story rows, preserving all feed and detail fields',t=>{
  const {store,reader,write}=setup(t)
  assert.equal(items.length,160)
  write(items,1)
  const before=store.feed(reader)
  const updated=reordered(items,2)
  assert.equal(write(updated,2),3)
  assert.equal(write(updated,2),0)
  const expected=reordered(before.stories,2)
  const now=store.feed(reader)
  assert.deepEqual(now.stories,expected)
  assert.deepEqual(now.top,expected.slice(0,10))
  const saved=store.savedStories(reader,updated.map(x=>x.id))
  for(const row of expected) {
    assert.deepEqual(saved.get(row.id),row)
    assert.deepEqual(store.story(reader,row.id),row)
  }
  updated[0].title+=' (updated)'
  assert.equal(write(updated,2),1)
  assert.equal(store.story(reader,updated[0].id).title,updated[0].title)
})

test('old inline ranks survive migration and archives preserve the last visible version for saved stories and reposts',t=>{
  const {store,reader,write}=setup(t)
  const insert=store.db.prepare("INSERT INTO stories(id,kind,publishedAt,payload,rank) VALUES (?,'media',?,?,?)")
  for(const [rank,{id,publishedAt,...payload}] of items.entries()) {
    insert.run(id,publishedAt,JSON.stringify({...payload,englishRank:payload.englishRank??null,pictures:[],format:null}),rank)
  }
  const before=store.feed(reader)
  assert.deepEqual(before.stories.map(x=>x.id),items.map(x=>x.id))
  write(items,1)
  assert.deepEqual(store.feed(reader).stories,before.stories)
  store.profile(reader,{name:'Reader',contact:'reader@example.invalid',jpeg:Buffer.of(0)})
  store.review(store.db.prepare('SELECT submissionID FROM profiles WHERE userID=?').get(reader).submissionID,true)
  const id=items[0].id
  const share=store.repost(reader,id)
  const updated=reordered(items,2)
  write(updated,2)
  const article=store.story(reader,id), repost=store.story(reader,share.id)
  assert.equal(article.review.reviewedAt,stamp(2))
  assert.equal(repost.score,1)
  assert.deepEqual(repost.ranking,article.ranking)
  assert.equal(store.feed(reader).stories[0].id,share.id)
  assert.equal(write(updated.slice(0,-1),3),4)
  assert.deepEqual(store.story(reader,id),article)
  assert.deepEqual(store.savedStories(reader,[id]).get(id),article)
  assert.deepEqual(store.story(reader,share.id),repost)
  assert.ok(!store.feed(reader).stories.some(x=>x.id===id))
  assert.equal(write(updated,4),4)
  assert.deepEqual(store.story(reader,id),article)
  store.remove(id)
  write(items,5)
  assert.throws(()=>store.story(reader,id),{status:404})
  assert.throws(()=>store.story(reader,share.id),{status:404})
})
