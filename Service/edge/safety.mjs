import {AsyncLocalStorage} from 'node:async_hooks'
import {orderScreened,screenPublisherText} from '../safety/portable.mjs'

// A candidate URL can survive text review for the image check. Only the
// JPEGs approved for this invocation can pass the public edition exporter.
const media = new AsyncLocalStorage()
export const withReviewed = (ids, run) => media.run(ids,run)
export const readCover = id => media.getStore()?.has(id) === true

export async function reviewEdition(items,{photos=true}={}) {
  const output = screenPublisherText(items)
  for (const item of output) {
    if (!photos || !media.getStore() || item.imageSourceURL !== item.url ||
        !item.imageCredit || !item.imageURL?.startsWith('https://')) {
      item.imageURL = item.imageCredit = item.imageSourceURL = null
    }
  }
  return orderScreened(output)
}
