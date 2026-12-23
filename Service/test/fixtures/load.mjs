// Used only by the isolated UI and API test servers.
import {sampleEdition} from './sample.mjs'
import {readFileSync} from 'node:fs'

export function loadFixture(store, path) {
  if (store.updatedAt) return
  const items = (path ? JSON.parse(readFileSync(path, 'utf8')) : sampleEdition()).filter(x=>x.review?.safety==='passed')
  const date = Math.max(...items.map(item => Date.parse(item.publishedAt)))
  store.importNews(items, new Date(date).toISOString())
}
