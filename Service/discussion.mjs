import { randomUUID } from 'node:crypto';
import { check, field } from './inputs.mjs';

// Accept only bounded linear PCM. Rebuild the RIFF header and discard all metadata.
// The recorder uses 16 kHz, one channel, 16-bit samples, at most 30 seconds.
export function cleanVoice(encoded) {
  const valid = test => check(test, 'Use a recording of up to 30 seconds from the comment recorder.');
  valid(typeof encoded === 'string' && encoded.length <= 1_400_000 && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded));
  const input = Buffer.from(encoded, 'base64');
  valid(input.length >= 44 && input.toString('ascii',0,4)==='RIFF' && input.toString('ascii',8,12)==='WAVE');
  let pcm, format = false;
  for (let pos=12;pos+8<=input.length;) {
    const type=input.toString('ascii',pos,pos+4);
    const size=input.readUInt32LE(pos+4);
    pos+=8;
    valid(pos+size<=input.length);
    if (type==='fmt ') {
      valid(!format && size>=16 && input.readUInt16LE(pos)===1 && input.readUInt16LE(pos+2)===1 &&
        input.readUInt32LE(pos+4)===16000 && input.readUInt16LE(pos+12)===2 && input.readUInt16LE(pos+14)===16);
      format=true;
    }
    if (type==='data') {
      valid(!pcm && size>=3200 && size<=960000 && size%2===0);
      pcm=input.subarray(pos,pos+size);
    }
    pos+=size+(size%2);
  }
  valid(pcm && format);
  const header=Buffer.alloc(44);
  header.write('RIFF');header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);
  header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
  header.writeUInt32LE(16000,24);header.writeUInt32LE(32000,28);header.writeUInt16LE(2,32);
  header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);
  return {voice:Buffer.concat([header,pcm]),seconds:pcm.length/32000};
}

const visible = ` FROM comments c JOIN users u ON c.userID=u.id WHERE c.storyID=$story
  AND NOT EXISTS(SELECT 1 FROM blocks WHERE userID=$reader AND blocked=c.userID)
  AND NOT EXISTS(SELECT 1 FROM commentReports WHERE commentID=c.id AND userID=$reader)`;
const select = `SELECT c.id,c.text,c.transcript,c.seconds,c.createdAt,u.id AS userID,u.publicName,u.avatarID`;
const view = c => ({
  id:c.id, text:c.text,transcript:c.transcript,seconds:c.seconds,createdAt:c.createdAt,
  author:{id:c.userID,name:c.publicName ?? 'Reader ' + c.userID.substring(0,6),avatarURL:c.avatarID?'/media/'+c.avatarID:null}
});
export function comments(db,reader,story,before) {
  const args={reader,story};
  let cursor='';
  if (before) {
    const older=db.prepare('SELECT createdAt FROM comments WHERE id=? AND storyID=?').get(before,story);
    check(older,'The discussion changed. Refresh to reload.',409);
    cursor=' AND (c.createdAt, c.id) < ($time, $before)';
    Object.assign(args,{time:older.createdAt,before});
  }
  const rows=db.prepare(select+visible+cursor+' ORDER BY c.createdAt DESC, c.id DESC LIMIT 21').all(args);
  const count=db.prepare('SELECT count(*) AS n'+visible).get({reader,story}).n;
  return {comments:rows.slice(0,20).map(view),more:rows.length>20,total:count};
}
export async function addComment(store,reader,id,input,moderate) {
  const story = store.story(reader,id).originalID ?? id;
  const {voice=null,seconds=null} = input.voice == null ? {} : cleanVoice(input.voice);
  const text=field(input.text ?? '','comment',1000,{multiline:true,optional:!!voice});
  const transcript=voice ? field(input.transcript,'voice transcript',1000,{multiline:true}) : null;
  await moderate({title:'Reader comment',body:[text,transcript].filter(Boolean).join('\n'),kind:'comment',images:[]});
  // Repeat authorization after async moderation before saving audio or text.
  store.story(reader,id);
  store.me(reader);
  const comment=randomUUID();
  store.db.prepare('INSERT INTO comments VALUES(?,?,?,?,?,?,?,?)')
    .run(comment,story,reader,text,transcript,voice,seconds,new Date().toISOString());
  return comments(store.db,reader,story);
}
export function changeComment(db,reader,story,id,operation) {
  const row=db.prepare('SELECT c.userID,c.voice'+visible+' AND c.id=$id').get({reader,story,id});
  check(row,'Comment is unavailable.',404);
  if (operation==='voice') {
    check(row.voice,'Voice recording not found.',404);
    return {voice:Buffer.from(row.voice).toString('base64')};
  }
  if (operation==='report') {
    check(row.userID!==reader,'You can delete your own comment.');
    db.prepare('INSERT OR IGNORE INTO commentReports VALUES(?,?,?)').run(id,reader,new Date().toISOString());
  } else if (operation==='delete') {
    check(row.userID===reader,'You can only remove your own comments.',403);
    db.prepare('DELETE FROM comments WHERE id=? AND userID=?').run(id,reader);
  } else check(false,'Unknown action.',404);
  return comments(db,reader,story);
}
