import {platformNames} from '../feeds/social.mjs'
export {allowedBlueskyImage,detectPlatform,publisherLink,normalizePostURL,collectBluesky as collectSocial} from '../feeds/social.mjs'

export function platformStatus() {
  // These two platforms are only available through the trends service.
  return [...platformNames,'Truth Social'].map(platform=>{
    const selected=platform==='X'||platform==='Truth Social'
    return {platform,configured:selected||platform==='Bluesky',
      mode:selected?'trends':platform==='Bluesky'?'public':'import'}
  })
}
