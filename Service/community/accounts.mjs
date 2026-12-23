import {createHash, randomBytes, randomInt} from 'node:crypto'
import {CommunityStore} from '../model.mjs'
import {check} from '../fields.mjs'
import {archiveSchema} from './public-story.mjs'

const hash=s=>createHash('sha256').update(s).digest()
export const pairTTL=180_000
export class Accounts extends CommunityStore {
  constructor(db) {
    super(db)
    db.exec(archiveSchema)
    db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        tokenHash BLOB PRIMARY KEY, userID TEXT NOT NULL REFERENCES users ON DELETE CASCADE,
        connected INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS device_owner ON devices(userID);
      CREATE TABLE IF NOT EXISTS recovery_keys(
        owner TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        keyHash BLOB UNIQUE NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS pairing (
        userID TEXT PRIMARY KEY REFERENCES users ON DELETE CASCADE, codeHash BLOB UNIQUE NOT NULL, expires INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS attempts (
        bucket TEXT PRIMARY KEY, untilAt INTEGER NOT NULL, total INTEGER NOT NULL
      ) STRICT;
      INSERT OR IGNORE INTO metadata VALUES('revision','0');
    `)
  }
  get revision(){return Number(this.db.prepare("SELECT value FROM metadata WHERE key='revision'").get().value)}
  advance(){
    this.db.exec("UPDATE metadata SET value=CAST(value AS INTEGER)+1 WHERE key='revision'")
    return this.revision
  }
  identify(header) {
    const token=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(header??'')?.[1]
    const key=token&&hash(token)
    const row=token && this.db.prepare('SELECT id FROM users WHERE tokenHash=? UNION ALL SELECT userID AS id FROM devices WHERE tokenHash=?').get(key,key)
    check(row,'Your session has expired. Please reconnect.',401)
    return row.id
  }
  // Store only a short-lived, one-way bucket. No IPs or raw codes in storage.
  limit(group,id,limit,windowMs,now=Date.now()) {
    const bucket=hash(group+'|'+id).toString('hex')
    this.db.prepare('DELETE FROM attempts WHERE untilAt<=?').run(now)
    const n=this.db.prepare('SELECT total FROM attempts WHERE bucket=?').get(bucket)?.total??0
    check(n<limit,'Please wait before trying again.',429)
    this.db.prepare('INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(bucket) DO UPDATE SET total=total+1').run(bucket,now+windowMs)
  }
  issue(user,now=Date.now()) {
    this.limit('pair',user,6,60000,now)
    const code=String(randomInt(0,10_000_000_000)).padStart(10,'0')
    const expires=now+pairTTL
    this.db.prepare('DELETE FROM pairing WHERE expires<=?').run(now)
    this.db.prepare('INSERT INTO pairing VALUES(?,?,?) ON CONFLICT(userID) DO UPDATE SET codeHash=excluded.codeHash,expires=excluded.expires')
      .run(user,hash(code),expires)
    return {code,expiresAt:new Date(expires).toISOString()}
  }
  // Optional, single-use recovery when no signed-in device is available.
  // Only send the secret at creation. Rotating it revokes the previous one.
  recovery(user){
    this.limit('recovery-create',user,5,60000)
    const key=randomBytes(24).toString('base64url')
    this.db.prepare('INSERT INTO recovery_keys VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET keyHash=excluded.keyHash')
      .run(user,hash(key))
    return {key}
  }
  recover(reader,key,ip){
    this.limit('recovery-ip',ip,18,pairTTL)
    this.limit('recovery-reader',reader,6,pairTTL)
    const invalid='The recovery key is invalid or has already been used.'
    check(typeof key==='string'&&/^[a-zA-Z0-9_-]{32}$/.test(key),invalid)
    return this.atomic(()=>{
      const row=this.db.prepare('SELECT owner FROM recovery_keys WHERE keyHash=?').get(hash(key))
      check(row,invalid)
      check(row.owner!==reader,'Already signed in to this account.')
      const token=randomBytes(32).toString('base64url')
      this.db.prepare('DELETE FROM recovery_keys WHERE owner=?').run(row.owner)
      this.db.prepare('DELETE FROM pairing WHERE userID=?').run(row.owner)
      this.db.prepare('INSERT INTO devices VALUES(?,?,?)').run(hash(token),row.owner,Date.now())
      return {token,userID:row.owner}
    })
  }
  redeem(reader,code,ip,now=Date.now()) {
    this.limit('redeem-ip',ip,18,pairTTL,now)
    this.limit('redeem-reader',reader,6,pairTTL,now)
    const invalid='This code is invalid or expired.'
    check(typeof code==='string' && /^\d{10}$/.test(code),invalid)
    return this.atomic(()=>{
      const row=this.db.prepare('SELECT userID FROM pairing WHERE codeHash=? AND expires>?').get(hash(code),now)
      check(row,invalid)
      check(row.userID!==reader,'Already signed in to this account.')
      const token=randomBytes(32).toString('base64url')
      this.db.prepare('DELETE FROM pairing WHERE userID=?').run(row.userID)
      this.db.prepare('INSERT INTO devices VALUES(?,?,?)').run(hash(token),row.userID,now)
      return {token,userID:row.userID}
    })
  }
  // One-time bootstrap for the existing passwordless mobile sessions. Only
  // identity IDs and token digests are eligible, no plaintext credentials.
  migrate(rows) {
    check(Array.isArray(rows)&&rows.length>0&&rows.length<=100,'Invalid migration.')
    return this.atomic(()=>{
      check(!this.db.prepare("SELECT 1 FROM metadata WHERE key='sessions-imported'").get(),'Already imported.',409)
      const insert=this.db.prepare('INSERT INTO users(id,tokenHash) VALUES(?,?)')
      for(const row of rows) {
        check(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.id)&&/^[a-f0-9]{64}$/.test(row.hash),'Invalid session.')
        insert.run(row.id,Buffer.from(row.hash,'hex'))
      }
      this.db.prepare("INSERT INTO metadata VALUES('sessions-imported',?)").run(String(rows.length))
      return {imported:rows.length}
    })
  }
  countMatching(rows) {
    const statement=this.db.prepare('SELECT 1 FROM users WHERE id=? AND tokenHash=?')
    return rows.filter(row=>statement.get(row.id,Buffer.from(row.hash,'hex'))).length
  }
}
