// Local only. Use the generated files with Wrangler's --secrets-file.
// The reader Worker never receives the collector's write identity.
import {readFileSync,writeFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {resolve} from 'node:path'
import {firebaseTarget,projectID} from './firebase-target.mjs'

function readJSON(path){
  try{return JSON.parse(readFileSync(path,'utf8'))}
  catch{throw Error('Missing or invalid JSON. Check the private configuration files.')}
}

export function checkPublisher(account){
  if(account?.type!=='service_account'||account.project_id!==projectID||
    account.client_email!=='newsman-collector@'+projectID+'.iam.gserviceaccount.com'||
    !account.private_key_id||typeof account.private_key!=='string'||!account.private_key)
    throw Error('Expected the dedicated collector service account for the configured project.')
}

export function prepare(dir,accountFile){
  const endpoint=readJSON(resolve(dir,'newsman-cloud.json'))?.endpoint
  if(!firebaseTarget(endpoint))throw Error('Check the configured Firebase project and edition path.')
  const account=readJSON(accountFile)
  checkPublisher(account)
  const save=(name,values)=>writeFileSync(resolve(dir,name),JSON.stringify(values,null,2)+'\n',{flag:'wx',mode:0o600})
  save('api.secrets.json',{NEWSMAN_ENDPOINT:endpoint,OWNER:randomBytes(32).toString('base64url')})
  save('collector.secrets.json',{NEWSMAN_ENDPOINT:endpoint,PUBLISHER:JSON.stringify(account)})
}

if(import.meta.main){
  process.umask(0o077)
  if(process.argv.length!==3)throw Error('Supply one path to the collector service account JSON file.')
  prepare(resolve(import.meta.dirname,'../.build-live/cloud'),process.argv[2])
  console.log('Local secret files are ready in .build-live/cloud. No deployment performed.')
}
