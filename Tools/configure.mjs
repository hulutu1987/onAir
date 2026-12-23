// Configure a fresh checkout. All four values will be public in the built app.
// This command never reads an account, signs in, provisions resources or deploys.
import {readFileSync, writeFileSync, lstatSync} from 'node:fs'
import {parseArgs} from 'node:util'
import {emailAddress} from '../Service/share/support.mjs'

const usage = `Run in a fresh onAir checkout:
node Tools/configure.mjs --tenant my-tenant --project my-project-id \\
  --app-id org.example.reader --contact desk@example.org [--dry-run]
Use your workers.dev tenant label, Firebase project ID, unique app ID and public support email.
No passwords, tokens, signing material or service account files are accepted.`

const android = 'Android/app/src/'
const settings = [
  ['onair-api.example.invalid', 'api', [
    'iOS/Sources/Core/PublicationPolicy.swift',
    android+'main/java/com/fieldnews/reader/PublicEdition.kt', 'Tools/store-status.mjs'
  ]],
  ['onair.example.invalid', 'site', [
    'iOS/Sources/Core/PublicationPolicy.swift', 'iOS/Sources/Core/NewsLinks.swift',
    'iOS/ReaderChecks/ReaderChecks.swift', 'iOS/UniversalLinks.entitlements',
    android+'main/java/com/fieldnews/reader/PublicEdition.kt',
    android+'main/java/com/fieldnews/reader/StoryLinks.kt',
    android+'test/java/com/fieldnews/reader/StoryLinksTest.kt', android+'main/AndroidManifest.xml',
    'Service/share/worker.mjs', 'Tools/store-status.mjs'
  ]],
  ['onair-project-id','project',['Service/firebase-target.mjs']],
  ['support@example.invalid','contact',['Service/share/build.mjs','Tools/store-status.mjs']],
  ['com.example.onair','appID',[
    'iOS/FieldNews.xcodeproj/project.pbxproj', 'iOS/Info.plist', 'iOS/project.yml',
    ...['FieldNewsApp','Account/AccountPage','Account/WireNotifications','Core/LibrarySync',
      'Core/NewsAPI','Core/NewsStore','Editor/ComposerDraft','Reading/PlaybackCheck']
      .map(name=>'iOS/Sources/'+name+'.swift'),
    'Android/app/build.gradle', 'Service/share/worker.mjs','Service/community/providers.mjs',
    'Service/test/notification-providers.test.mjs'
  ]]
]

export function configure(args, root=new URL('../',import.meta.url)) {
  const {values:v} = parseArgs({args, options:{
    tenant:{type:'string'}, project:{type:'string'}, 'app-id':{type:'string'},
    contact:{type:'string'}, 'dry-run':{type:'boolean'}, help:{type:'boolean'}
  }})
  if(v.help) return usage
  const {tenant, project, contact, 'app-id':appID} = v
  if(!tenant || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(tenant))
    throw Error('Expected a single DNS label for --tenant.')
  if(!project || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || project==='onair-project-id')
    throw Error('Expected a Firebase project ID of 6 to 30 characters.')
  if(!appID || appID.length>160 || !/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+$/.test(appID) || appID==='com.example.onair')
    throw Error('Use a unique lower-case reverse DNS app ID, e.g. org.example.reader.')
  if(!emailAddress(contact) || contact.includes("'") || contact.endsWith('.invalid'))
    throw Error('Expected a public support email without quotes.')
  const values={api:'onair-api.'+tenant+'.workers.dev',site:'onair.'+tenant+'.workers.dev',project,contact,appID}
  const edits=new Map()
  for(const [placeholder,key,files] of settings) {
    for(const file of files) {
      const path=new URL(file,root)
      if(!lstatSync(path).isFile()) throw Error('Expected a source file at '+file)
      const source=edits.get(file)??readFileSync(path,'utf8')
      if(!source.includes(placeholder)) throw Error('Expected a fresh checkout. Check '+file)
      edits.set(file,source.replaceAll(placeholder,()=>values[key]))
    }
  }
  if(!v['dry-run']) for(const [file,text] of edits) writeFileSync(new URL(file,root),text)
  return (v['dry-run']?'Would configure ':'Configured ')+edits.size+' source files for '+values.site+'. No services were deployed.'
}
if(import.meta.main) {
  try { console.log(configure(process.argv.slice(2))) }
  catch(error) { console.error(error.message+'\n'+usage); process.exitCode=1 }
}
