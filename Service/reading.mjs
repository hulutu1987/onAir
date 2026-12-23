import { check } from './inputs.mjs';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);

// No sessions, contact details, votes or discussions are exposed on a shared page.
export function readPage(db,id) {
  const row = db.prepare(`SELECT s.payload,s.publishedAt,s.kind,u.publicName,a.verdict,a.sourceURL,a.note,a.correctedAt
    FROM stories s LEFT JOIN users u ON u.id=s.owner LEFT JOIN nm_adjustments a ON a.storyID=s.id
    WHERE s.id=? AND s.target IS NULL AND (s.kind='original' OR a.verdict IS NOT NULL) AND s.removed=0`).get(id);
  check(row,'This story is unavailable.',404);
  const {title,body,review,pictures=[],summary,source,url}=JSON.parse(row.payload);
  check(review?.safety==='passed', 'This story is awaiting review.',404);
  const own=row.kind==='original';
  const verdict=row.verdict==='yes'?'True':'False';
  const annotation=row.verdict ? `<aside><strong>Correction · ${verdict}</strong>
    <p dir="auto">${escape(row.note)}</p><a href="${escape(row.sourceURL)}" rel="noreferrer">Review evidence</a>
    <small>${escape(new Date(row.correctedAt).toISOString())}</small></aside>` : '';
  const photos=pictures.filter(pic=>/^\/media\/[a-z0-9-]+$/i.test(pic.url)).map(pic=>
    `<figure><img alt="" src="${escape(pic.url)}"><figcaption>${escape(pic.caption)}</figcaption></figure>`).join('');
  const original=/^https?:\/\//i.test(url) ? `<a rel="noreferrer" href="${escape(url)}">View original</a>` : '';
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escape(title)} · onAir</title><meta property="og:title" content="${row.verdict?'Correction · ':''}${escape(title)}">
  <meta property="og:description" content="${escape(row.note || summary)}"><style>body{color:#15181d;max-width:42rem;margin:3rem auto;padding:0 1.3rem;font:18px/1.6 system-ui;overflow-wrap:anywhere}strong{color:#d93028}h1{line-height:1.14}small,figcaption{color:#626874}p{white-space:pre-wrap}img{width:100%}figure{margin:1rem 0}aside{padding:1em;background:#f9f1ee}</style>
  <main><strong>onAir</strong><h1 dir="auto">${escape(title)}</h1><small>${escape(row.publicName || source)} · ${escape(row.publishedAt)} ${row.verdict?'':'· Reader submission, facts unverified'}</small>${annotation}<p dir="auto">${escape(own?body:summary)}</p>${original}${photos}</main></html>`;
}
