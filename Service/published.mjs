import {readingArticle} from './feeds/sources.mjs'
import {validVideo} from './feeds/video.mjs'
import {attributedCover} from './feeds/covers.mjs'
import {articleID} from './feeds/parse.mjs'
import {publicationTime} from './feeds/publication.mjs'
import {isVoice,validVoiceRef} from './feeds/voices.mjs'
import {validWire} from './feeds/wire.mjs'
import {sourceOf} from './safety/portable.mjs'
import {validReadingSources} from './feeds/reading.mjs'
import {validText} from './feeds/text.mjs'

// Both readers receive a public, machine-published edition. Recheck the
// publisher and URL-derived identity instead of trusting the review label
// alone. Reader submissions travel through the separate community routes.
export function validPublishedEdition(feed) {
  const {editionOrigin,editionStatus:s,updatedAt,stories,top,me,wire}=feed??{}
  const time=publicationTime(updatedAt)
  if(editionOrigin!=='live' || !Number.isFinite(time) || s?.lastSuccessAt!==updatedAt ||
      me?.status!=='guest' || me.id!=='' || !Array.isArray(stories) || stories.length<10 ||
      stories.length>160 || s.storyCount!==stories.length || !Array.isArray(top) || top.length!==10 ||
      !validWire(wire,time) || s.wireCount!==wire.length)return false
  const ids=new Set(), posts=new Set()
  let home=0, english=0
  for(const row of stories) {
    if(row?.review?.safety!=='passed' || row.review.sourceStatus!=='matched' ||
        row.kind || row.author || row.forwardedBy || row.submittedBy || row.linkShared || row.originalID ||
        row.original || readingArticle(row.source,row.url) || (row.imagePublisher && !attributedCover(row)) || typeof row.url!=='string' || row.id!==articleID(row.url) || ids.has(row.id) ||
        !(publicationTime(row.publishedAt)<=time) || sourceOf(row)!=='matched' ||
        !Array.isArray(row.related))return false
    let personal=false
    for(const ref of row.related){
      if(isVoice(ref)){
        if(personal||row.platform||row.review.status==='flagged'||posts.has(ref.url)||
            !validVoiceRef(ref,time)||time-publicationTime(row.publishedAt)>12*3600000)return false
        personal=true
        posts.add(ref.url)
      }else if(!ref||sourceOf(ref)!=='matched')return false
    }
    if(row.video!==undefined && (row.review?.sourceStatus!=='matched'||!validVideo(row.video,row.source)))return false
    if(row.fullText!==undefined&&!validText(row.fullText,row))return false
    if(row.readingSources!==undefined&&!validReadingSources(row,time))return false
    ids.add(row.id)
    if(row.ranking?.home) {
      if(top[home]?.id!==row.id||!Array.isArray(top[home].related)||
          JSON.stringify(top[home].related)!==JSON.stringify(row.related))return false
      if(JSON.stringify(top[home].video)!==JSON.stringify(row.video))return false
      if(JSON.stringify(top[home].readingSources)!==JSON.stringify(row.readingSources))return false
      const detail=top[home].fullText
      if(!!detail!==!!row.fullText || detail && (!validText(detail,row) ||
        detail.byline!==row.fullText.byline || detail.licenseURL!==row.fullText.licenseURL ||
        JSON.stringify(detail.paragraphs)!==JSON.stringify(row.fullText.paragraphs)))return false
      home++
    }
    if(row.englishRank)english++
  }
  return home===10 && english===10
}
