import {ownedClip,uploadVideo,submitVideo} from './videos.mjs';
import {rateStory} from './ratings.mjs';
import { supervisorStatus, applySupervisor, rate } from './supervisors.mjs';
import { addComment, comments, changeComment } from './discussion.mjs';
import { inWindow } from './feeds/wire.mjs';
import { platformStatus, normalizePostURL, detectPlatform } from './feeds/social.mjs';
import { field, topics, check, profileInput, RequestError, storyInput } from './inputs.mjs';

const MiB = 1024 * 1024;
const ok = {ok:true};
export const feedReads = new WeakMap();

export async function json(request, limit = 8192) {
  const message = 'Upload too large. Reduce the image size and try again.';
  check(!(Number(request.headers['content-length']) > limit), message, 413);
  let len = 0;
  const body = [];
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    len += part.length;
    check(len <= limit, message, 413);
    body.push(part);
  }
  if (!len) return {};
  check(/^application\/json\b/i.test(request.headers['content-type'] ?? ''), 'Use JSON.', 415);
  try {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(body)));
    if (data && typeof data === 'object' && !Array.isArray(data)) return data;
  } catch {}
  throw new RequestError(400, 'Invalid request.');
}

export async function route(store, req, path, moderate) {
  const method = req.method;
  if (path === '/session' && method === 'POST') {
    await json(req);
    return store.session();
  }
  if (path === '/health' && method === 'GET') return { ok: true, updatedAt: store.updatedAt ?? null, ...store.edition };

  const reader = store.identify(req.headers.authorization);
  if (path === '/feed' && method === 'GET') {
    await feedReads.get(store)?.();
    const feed=store.feed(reader);
    const wire=store.wire;
    if(wire) {
      const hidden=store.hiddenWireIDs(reader), now=Date.now();
      const live=wire.filter(item=>!hidden.has(item.id) && inWindow(item.publishedAt,now));
      const visible=new Set(live.map(item=>item.id));
      feed.wire=live.filter(item=>!item.voice||visible.has(item.voice.id));
      if(feed.editionStatus) feed.editionStatus.wireCount=feed.wire.length;
    }
    return {...feed,platforms:[{platform:'Sina',configured:true,mode:'public'}, ...platformStatus()]};
  }
  if (path === '/supervisor') {
    if (method === 'GET') return supervisorStatus(store.db,reader);
    if (method === 'POST') {
      const data=await json(req);
      check(data.confirmed===true, 'Confirm where you live before applying.');
      return applySupervisor(store.db,reader,data.country);
    }
  }
  const thread=/^\/stories\/([\w-]+)\/comments(?:\/(?:older\/([\w-]+)|([\w-]+)(?:\/(voice|report))?))?$/.exec(path);
  if (thread) {
    const [,id,before,comment,action] = thread;
    const story=store.story(reader,id).originalID ?? id;
    if (method==='GET' && !comment) return comments(store.db,reader,story,before);
    if (method==='POST' && !comment && !before) return addComment(store,reader,id,await json(req,2*MiB),moderate);
    if (comment && ((method==='GET' && action==='voice') || (method==='POST' && action==='report') || (method==='DELETE' && !action))) {
      return changeComment(store.db,reader,story,comment,action ?? 'delete');
    }
    check(false,'Unsupported comment action.',405);
  }
  if (path === '/links' && method === 'POST') {
    store.requireCreator(reader);
    const input = await json(req);
    const url = normalizePostURL(field(input.url,'post URL',2048));
    const platform = url && detectPlatform(url);
    check(platform, 'Paste a full public post link from a supported platform.');
    check(topics.has(input.topic), 'Choose a topic.');
    const time = typeof input.publishedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(input.publishedAt)
      ? Date.parse(input.publishedAt) : NaN;
    check(Number.isFinite(time) && time > 0 && time <= Date.now(), 'Enter the original publication date, not a future date.');
    const data={title:field(input.title,'title',120),summary:field(input.summary,'summary',300),
      handle:field(input.handle,'original author',80),url,topic:input.topic,platform,publishedAt:new Date(time).toISOString()};
    const review=await moderate({...data,kind:'link',body:data.summary,images:[]});
    return store.shareLink(reader,{...data,review});
  }
  if (path === '/blocks' && method === 'GET') return store.blocks(reader);
  if (path === '/profile' && method === 'PUT') {
    const profile=await profileInput(await json(req,6*MiB));
    await moderate({kind:'creator',title:profile.name,body:'Profile photo',images:[{jpeg:profile.jpeg,caption:''}]});
    return store.profile(reader,profile);
  }
  if (path === '/account' && method === 'DELETE') {
    store.deleteAccount(reader);
    return ok;
  }
  if (path==='/videos' && method==='POST') {
    store.requireCreator(reader);
    store.limit?.('video',reader,8,600000);
    const {data}=await json(req,16*MiB+1024);
    check(store.identify(req.headers.authorization)===reader,'Session changed.',401);
    return uploadVideo(store,reader,data);
  }
  if (path === '/stories' && method === 'POST') {
    store.requireCreator(reader);
    const input=await json(req,34*MiB);
    if(input.videoID!=null)ownedClip(store.db,reader,input.videoID);
    const draft=await storyInput(input);
    const country=input.country || null;
    check(country===null || (typeof country==='string' && /^[A-Z]{2}$/.test(country)), 'Choose a valid country.');
    const review=await moderate({...draft,kind:'creator'});
    if(input.videoID!=null)return submitVideo(store,reader,input.videoID,{...draft,country,review});
    return store.publish(reader,{...draft,country,review});
  }
  const item = /^\/stories\/([\w-]+)(?:\/(vote|verdict|repost|report|rating))?$/.exec(path);
  if (item) {
    const [, id, action] = item;
    if (method === 'GET' && !action) return store.story(reader, id);
    if (method === 'DELETE' && !action) {
      store.remove(id, reader);
      return ok;
    }
    if (method === 'POST') {
      const data = await json(req);
      if(action==='rating'){
        check(store.identify(req.headers.authorization)===reader,'Session changed.',401);
        return rateStory(store,reader,id,data.score);
      }
      if (action === 'verdict') {
        store.story(reader,id);
        rate(store.db,reader,id,data.vote);
        return store.story(reader,id);
      }
      if (action === 'vote') return store.vote(reader, id, data.vote);
      if (action === 'repost') return store.repost(reader, id);
      if (action === 'report') {
        store.report(reader, id, data.reason);
        return ok;
      }
    }
  }
  const block = /^\/users\/([\w-]+)\/block$/.exec(path);
  if (block && (method === 'POST' || method === 'DELETE')) {
    await json(req);
    store.block(reader, block[1], method === 'POST');
    return ok;
  }
  throw new RequestError(404, 'Route not found.');
}
