// A second publisher's photo is usable only with a separately credited,
// dated article in the collector's reviewed references for this exact event.
export function attributedCover(row) {
  if (!row.imageURL || !row.imageCredit || !row.url || /^File photo\b/i.test(row.imageCredit)) return false
  if (row.imageSourceURL === row.url) return !row.imagePublisher || row.imagePublisher === row.source
  const url=URL.parse(row.imageSourceURL)
  return !!(row.review?.safety==='passed' && row.review.sourceStatus==='matched' &&
    typeof row.imagePublisher==='string' && row.imagePublisher.trim() && row.imagePublisher!==row.source &&
    /^\/media\/safe-[a-f0-9]{64}$/.test(row.imageURL) &&
    url?.protocol==='https:' && !url.port && !url.username && !url.password && Array.isArray(row.related) &&
    row.related.some(ref=>ref && !ref.original && ref.url===row.imageSourceURL &&
      ref.source===row.imagePublisher && ref.title &&
      Math.abs(Date.parse(ref.publishedAt)-Date.parse(row.publishedAt))<=12*3600000))
}

export function dropCover(row) {
  delete row.imageURL
  delete row.imageCredit
  delete row.imageSourceURL
  delete row.imagePublisher
}

export function uniqueCovers(stories) {
  const seen = new Set()
  const priority = s => s.englishRank ?? (s.ranking?.home ? 11 : 12)
  for (const s of stories.toSorted((a,b) => priority(a) - priority(b))) {
    if (!attributedCover(s) || seen.has(s.imageURL)) {
      dropCover(s)
    } else seen.add(s.imageURL)
  }
  return stories
}

// NASA publishes credits next to individual figures in its own RSS articles.
// Accept named NASA photography only. Skip logos, partner/copyright notices,
// art, APOD and photos with missing or ambiguous attribution.
export function nasaPhoto(item, article) {
  const html = item['content:encoded']
  if (typeof html !== 'string' || !article.startsWith('https://www.nasa.gov/') ||
      /copyright|©|all rights reserved|courtesy of|used (?:by|with) permission/i.test(html)) return
  for (const match of html.matchAll(/<figure\b[^>]*>([\s\S]*?)<\/figure>\s*<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/gi)) {
    const [,figure,caption] = match
    const photos = [...figure.matchAll(/<img\s[^>]*?\ssrc="([^"]+)"/gi)]
    const credits = [...caption.matchAll(/<div class="hds-credits">\s*(?:Credit:\s*)?(NASA\/[A-Z][a-zA-Z'.-]+(?: [A-Z][a-zA-Z'.-]+){1,3})\s*<\/div>/g)]
    if (photos.length !== 1 || credits.length !== 1 || /logo|meatball|insignia|artwork|illustration/i.test(figure+caption)) continue
    const src = photos[0][1].split('?')[0]
    if (!/^https:\/\/www\.nasa\.gov\/wp-content\/uploads\/\d{4}\/\d\d\/[\w-]{6,170}\.jpe?g$/i.test(src)) continue
    return {imageURL:src+'?w=960', imageCredit:credits[0][1], imageSourceURL:article}
  }
}
