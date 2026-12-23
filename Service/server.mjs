import {readVideo,clipPath} from './videos.mjs';
import { route, feedReads } from './routes.mjs';
import { RequestError, check } from './inputs.mjs';
import { validPublishedEdition } from './published.mjs';
import { readPage } from './reading.mjs';
import { checkSubmission, readCover } from './safety.mjs';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { root as safetyRoot } from './safety/setup.mjs';
import { collectEdition } from './edition.mjs';
import { cloudOnly, target } from './live.mjs';
import { Store } from './store.mjs';

const refreshEvery = 5 * 60 * 1000;
const activeWindow = 3 * 60 * 1000;

export function makeServer(store, {moderate = checkSubmission} = {}) {
  async function screen(input) {
    const report=await moderate(input);
    check(report?.safety==='passed', 'Safety review unavailable. Your submission was not posted.',503);
    return report;
  }
  let uploads = 0;
  return createServer({ requestTimeout: 45_000, headersTimeout: 15_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    let upload = false;
    try {
      const path = req.url.split('?', 1)[0];
      const page = /^\/read\/([\w-]+)$/.exec(path);
      if (page && req.method==='GET') {
        const html=readPage(store.db,page[1]);
        res.setHeader('Content-Type','text/html; charset=utf-8');
        res.setHeader('Content-Security-Policy',"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
        res.setHeader('Referrer-Policy','no-referrer');
        res.end(html);
        return;
      }
      const clip=clipPath.exec(path);
      if(clip && ['GET','HEAD'].includes(req.method)){
        const answer=readVideo(store,store.identify(req.headers.authorization),clip[1],req.headers.range,req.method==='HEAD');
        res.writeHead(answer.status,answer.headers);
        res.end(answer.body);
        return;
      }
      const media = /^\/media\/([\w-]+)$/.exec(path);
      if (media && req.method === 'GET') {
        const buffer = media[1].startsWith('safe-') ? readCover(media[1]) : store.media(media[1]);
        check(buffer, 'Image unavailable.',404);
        if (media[1].startsWith('safe-')) res.setHeader('Cache-Control','private, max-age=86400, immutable');
        res.setHeader('Content-Type', 'image/jpeg');
        res.end(buffer);
        return;
      }
      if (req.method!=='GET' && (path === '/videos' || path === '/stories' || path === '/profile' || path.endsWith('/comments') || path==='/links')) {
        check(uploads < 3, 'Server busy. Try uploading again shortly.', 429);
        uploads++;
        upload = true;
      }
      res.end(JSON.stringify(await route(store, req, path, screen)));
    } catch (error) {
      if (!(error instanceof RequestError)) console.error('Request failed:', error.code ?? error.name);
      res.statusCode = error instanceof RequestError ? error.status : 500;
      res.end(JSON.stringify({ error: res.statusCode === 500 ? 'Service unavailable. Please retry.' : error.message }));
    } finally {
      if (upload) uploads--;
      if (!req.readableEnded) req.resume();
    }
  });
}

// Older local builds ranked a bundled archive before the first real update.
// Retire only those ranks. Keep the underlying rows for bookmarks and reposts.
export function bootstrap(store) {
  if (!store.updatedAt || store.edition.editionOrigin === 'live') return;
  store.atomic(() => {
    store.archiveMedia(store.db.prepare("SELECT id,payload FROM stories WHERE rank>=0 AND kind='media' AND removed=0").all());
    store.db.exec("DELETE FROM metadata WHERE key IN ('updatedAt','wire','mediaListings')");
  });
}

// The local reader and the paired phone share one collection, never their SQL databases.
export async function importPublished(store,dir,now=Date.now(),request=fetch) {
  const file=await readFile(join(dir,'newsman-cloud.json'),'utf8').catch(()=>null);
  if(!file) return false;
  const {endpoint}=JSON.parse(file);
  target(endpoint);
  async function get(path,limit) {
    const response=await request(endpoint+'/'+path+'.json',{redirect:'error',signal:AbortSignal.timeout(14000)});
    if(!response.ok) {await response.body?.cancel();throw Error('Cloud read failed');}
    const data=[];
    let size=0;
    for await(const chunk of response.body) {
      if((size+=chunk.length)>limit) throw Error('Unexpected response size');
      data.push(chunk);
    }
    return JSON.parse(Buffer.concat(data).toString('utf8'));
  }
  const updatedAt=await get('edition/updatedAt',128);
  const age=now-Date.parse(updatedAt);
  if(!(age>=0 && age<2*refreshEvery))return false;
  if(alreadyImported(store,updatedAt))return true;
  const {payload,updatedAt:outer}=await get('edition',2_500_000);
  const feed=JSON.parse(payload);
  if(outer!==updatedAt || feed.updatedAt!==outer)return false;
  return acceptEdition(store,feed,dir,now,get);
}

export async function importShared(store,dir,now=Date.now()) {
  const file=await readFile(join(dir,'current.json'),'utf8').catch(()=>null);
  return file ? acceptEdition(store,JSON.parse(file),dir,now) : false;
}

function alreadyImported(store,stamp) {
  return store.edition.editionOrigin==='live' && (store.updatedAt>stamp ||
    store.updatedAt===stamp && (store.edition.editionStatus.wireCount==null || store.wire!=null));
}

async function acceptEdition(store,feed,dir,now,get) {
  const age=now-Date.parse(feed.updatedAt);
  if(!(age>=0 && age<2*refreshEvery) || !validPublishedEdition(feed))return false;
  if(alreadyImported(store,feed.updatedAt)) return true;
  for(const story of feed.stories) {
    if(!story.imageURL) continue;
    if(!/^\/media\/safe-[0-9a-f]{64}$/.test(story.imageURL)) return false;
    const id=story.imageURL.slice(7);
    if(readCover(id)) continue;
    const bytes=await readFile(join(dir,'Service/data/safety/covers',id)).catch(async error=>{
      if(!get)throw error;
      return Buffer.from(await get('photos/'+id,6*1024*1024),'base64');
    });
    if('safe-'+createHash('sha256').update(bytes).digest('hex')!==id) return false;
    await mkdir(join(safetyRoot,'covers'),{recursive:true,mode:0o700});
    await writeFile(join(safetyRoot,'covers',id),bytes,{mode:0o600});
  }
  store.importNews(feed.stories,feed.updatedAt,feed.editionStatus,feed.wire);
  return true;
}

export function makeNewsRefresh(store,{
  shared=process.env.NEWSMAN_LIVE_DIR ?? join(homedir(),'Library/Application Support/newsman/aggregator'),
  request=fetch, collect=collectEdition, wakeTimeout=3000
}={}) {
  let nextAttempt=0, activeUntil=0, pending, waking;
  async function update() {
    try {
      const prior=store.updatedAt;
      if(shared && await importPublished(store,shared,Date.now(),request).catch(()=>false)) {
        if(prior!==store.updatedAt) console.log('[feeds] 已从 Firebase 同步版面',store.updatedAt);
        return;
      }
      // While cloud publishers own the feed, keep the last good SQLite edition
      // during an outage. Never resurrect the retired Mac's current.json.
      if(await cloudOnly(shared)) return;
      if(shared && await importShared(store,shared).catch(()=>false)) {
        if(prior!==store.updatedAt) console.log('[feeds] 同步聚合版本',store.updatedAt);
        return;
      }
      if(Date.now()<nextAttempt) return;
      nextAttempt=Date.now()+refreshEvery;
      const rows=store.db.prepare("SELECT id,publishedAt FROM stories WHERE kind='media' AND publishedAt>=?")
        .all(new Date(Date.now()-7*86400000).toISOString());
      const seen=new Map(rows.map(row=>[row.id,row.publishedAt]));
      const feed=await collect(seen,store.edition.editionStatus?.lastFailureAt,store.wire);
      if(await cloudOnly(shared)) return;
      store.importNews(feed.stories,feed.updatedAt,feed.editionStatus,feed.wire);
      console.log('[feeds] 更新',store.updatedAt,feed.stories.length);
    } catch (err) {
      store.recordFetchFailure();
      console.warn('[feeds] 抓取失败，保留现有榜单。', err.message);
    }
  }
  async function refresh({background=false}={}) {
    if(background && Date.now()>=activeUntil && await cloudOnly(shared)) return;
    return pending ??= update().finally(()=>{pending=null});
  }
  async function wake() {
    if(!await cloudOnly(shared)) return;
    // Both mobile clients allow five seconds for a paired request. If the
    // network is slow, keep updating in the background and serve SQLite now.
    let timer;
    try {
      await Promise.race([refresh(),new Promise(resolve=>{timer=setTimeout(resolve,wakeTimeout)})]);
    } finally { clearTimeout(timer); }
  }
  // The paired HTTPS wrapper reuses makeServer's handler with this same Store.
  // Only authenticated feed reads count. Multiple readers share one wake-up.
  feedReads.set(store,()=>{
    const now=Date.now();
    if(now>=activeUntil && !waking) waking=wake().finally(()=>{waking=null});
    activeUntil=now+activeWindow;
    return waking;
  });
  return refresh;
}

export function scheduleNews(store) {
  const refresh=makeNewsRefresh(store);
  void refresh();
  return setInterval(()=>void refresh({background:true}), 30_000);
}

if (import.meta.main) {
  process.umask(0o077);
  const store = new Store();
  bootstrap(store);
  const server = makeServer(store);
  server.listen(Number(process.env.PORT ?? 8790), '127.0.0.1', () => {
    console.log(`onAir http://127.0.0.1:${server.address().port}`);
    if (process.env.FIELDNEWS_OFFLINE !== '1') scheduleNews(store);
  });
}
