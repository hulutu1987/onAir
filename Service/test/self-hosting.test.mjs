import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {projectID,databaseURL,firebaseTarget} from '../firebase-target.mjs'
import {prepare} from '../prepare-store-secrets.mjs'
import {database} from '../edge/database.mjs'

const endpoint=databaseURL+'/v1/'+'a'.repeat(48)
const publisher={type:'service_account',project_id:projectID,client_email:'newsman-collector@'+projectID+'.iam.gserviceaccount.com',
  private_key_id:'test-fixture',private_key:'unused-test-value'}

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'onair-store-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const account=join(dir,'input.json')
  const reader=join(dir,'newsman-cloud.json')
  writeFileSync(reader,JSON.stringify({endpoint}))
  writeFileSync(account,JSON.stringify(publisher))
  return {dir,account,reader,read:name=>JSON.parse(readFileSync(join(dir,name),'utf8'))}
}

test('Firebase reader and collector pin the same project and reject redirects or extra paths',()=>{
  assert.deepEqual(firebaseTarget(endpoint),{project:projectID,path:'/v1/'+'a'.repeat(48)})
  for(const url of [null,endpoint+'/edition',endpoint+'#anchor',endpoint+'?id',endpoint.replace('https:','http:'),
      endpoint.replace('firebaseio.com','firebaseio.com.bad.invalid'),endpoint.replace(projectID,'other-'+projectID)])
    assert.equal(firebaseTarget(url),null)
  assert.throws(()=>database({NEWSMAN_ENDPOINT:endpoint,PUBLISHER:JSON.stringify({...publisher,project_id:'other'})}))
})
test('self-host secret files isolate writer and admin, preserve original setup and require private permissions',t=>{
  const {dir,account,read}=fixture(t)
  prepare(dir,account)
  const api=read('api.secrets.json'),collector=read('collector.secrets.json')
  assert.deepEqual(api,{NEWSMAN_ENDPOINT:endpoint,OWNER:api.OWNER})
  assert.match(api.OWNER,/^[A-Za-z0-9_-]{43}$/)
  assert.deepEqual(collector,{NEWSMAN_ENDPOINT:endpoint,PUBLISHER:JSON.stringify(publisher)})
  if(process.platform!=='win32')for(const role of ['collector','api'])
    assert.equal(statSync(join(dir,role+'.secrets.json')).mode & 0o077,0)
  assert.throws(()=>prepare(dir,account),{code:'EEXIST'})
  assert.deepEqual(read('api.secrets.json'),api)
})
test('invalid publisher identity, malformed files or wrong project stop before creating credentials',t=>{
  const {dir,account,reader}=fixture(t)
  writeFileSync(account,JSON.stringify({...publisher,client_email:'worker@example.invalid'}))
  assert.throws(()=>prepare(dir,account),/dedicated collector/)
  writeFileSync(account,'{"invalid":"hidden example"')
  assert.throws(()=>prepare(dir,account),e=>!e.message.includes('hidden example'))
  writeFileSync(reader,JSON.stringify({endpoint:'https://other.invalid'}))
  assert.throws(()=>prepare(dir,account),/Firebase project/)
  assert.equal(readdirSync(dir).length,2)
})
