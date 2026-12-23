const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
const offsets = new Map(Object.entries({
  GMT: '+00:00', UTC: '+00:00', Z: '+00:00', EST: '-05:00', EDT: '-04:00',
  CST: '-06:00', CDT: '-05:00', MST: '-07:00', MDT: '-06:00', PST: '-08:00', PDT: '-07:00'
}))

// Never default to the machine's timezone or let Date.parse roll a bad day
// into the next month. News sources use zoned ISO timestamps or RSS dates.
export function publicationTime(stamp) {
  if (typeof stamp !== 'string' || stamp.length > 64) return NaN
  const rss = stamp.match(/^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s+)?(\d{1,2})\s+([a-z]{3})\s+(\d{4})\s+(\d\d:\d\d(?::\d\d)?)\s+([a-z]{1,3}|[+-]\d\d:?\d\d)$/i)
  if (rss) {
    const [,day,month,year,time,zone] = rss
    const number = months.indexOf(month.toLowerCase()) + 1
    stamp = [year,String(number).padStart(2,'0'),day.padStart(2,'0')].join('-') +
      'T' + time + (offsets.get(zone.toUpperCase()) ?? zone)
  }
  const iso = stamp.match(/^(\d{4})-(\d\d)-(\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/)
  if (!iso) return NaN
  const [,year,month,day] = iso
  if (new Date(Date.UTC(+year,+month-1,+day)).getUTCDate() !== +day) return NaN
  return Date.parse(stamp)
}

// A publisher may reset pubDate when editing a story. Keep the latest
// wording but preserve the earliest observed time for its canonical URL.
export function retainPublicationTimes(items, publishedAtById) {
  if (!publishedAtById?.size) return items
  return items.map(item => {
    const seen = publishedAtById.get(item.id)
    const date = typeof seen === 'number' ? seen : publicationTime(seen)
    if (!(date > 0 && date < item.date)) return item
    return {...item, date, publishedAt: new Date(date).toISOString()}
  })
}
