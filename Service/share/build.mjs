import {resolve} from 'node:path'
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
const here=import.meta.dirname
const args=process.argv.slice(2)
const store=args.includes('--store')
const out=resolve(args.find(arg=>arg!=='--store')??resolve(here,'dist'))
const {build}=createRequire(resolve(process.env.NEWSMAN_BUILD_TOOLS??resolve(here,'../edge'),'package.json'))('esbuild')
const bytes=readFileSync(resolve(here,'eagle.jpg'))
if(bytes.length>150000 || bytes.readUInt16BE(0)!==0xffd8)throw Error('Unexpected web artwork')
const result=await build({entryPoints:[resolve(here,'worker.mjs')],platform:'browser',format:'esm',
  bundle:true,write:false,minify:true,target:'es2022',legalComments:'none',
  define:{__ONAIR_ART__:JSON.stringify(bytes.toString('base64'))}})
const body=result.outputFiles[0].text
if(body.length>300000||/CLIENT_TICKET|PRIVATE KEY|\/v1\/[a-f0-9]{48}|firebaseio\.com/.test(body))throw Error('Unsafe web bundle')
const config={name:store?'onair':'onair-preview',main:'onair.mjs',compatibility_date:'2026-05-01',no_bundle:true,workers_dev:true,
  preview_urls:false,observability:{enabled:false},
  services:[{binding:'STORIES',service:store?'onair-api':'onair-community',entrypoint:'PublicStory'}],
  vars:{IOS_DOWNLOAD:process.env.ONAIR_IOS_DOWNLOAD||'',ANDROID_DOWNLOAD:process.env.ONAIR_ANDROID_DOWNLOAD||'',
    ...(store&&{STORE:'1',ONAIR_OPERATOR:process.env.ONAIR_OPERATOR?.trim()||'',
      ONAIR_CONTACT:process.env.ONAIR_CONTACT?.trim()||'support@example.invalid',
      ANDROID_APP_SIGNING_SHA256:process.env.ANDROID_APP_SIGNING_SHA256?.trim()||'',
      APPLE_BUNDLE_ID:process.env.APPLE_BUNDLE_ID?.trim()||'',
      APPLE_APP_ID_PREFIX:process.env.APPLE_APP_ID_PREFIX?.trim()||''})}}
mkdirSync(out,{recursive:true})
writeFileSync(resolve(out,config.main),body)
writeFileSync(resolve(out,'wrangler.json'),JSON.stringify(config,null,2)+'\n')
console.log('onAir',body.length,'bytes')
