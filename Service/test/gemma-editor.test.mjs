import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {Accounts} from '../community/accounts.mjs'
import {Library} from '../community/library.mjs'
import {editWithGemma,gemmaEnabled} from '../community/gemma-editor.mjs'

const input={title:'Test report',body:'Work begin on 12 sites.',format:'short',consent:true}
const revised={title:'Test report',body:'Work begins on 12 sites.'}
const success=out=>({choices:[{finish_reason:'stop',message:{role:'assistant',content:JSON.stringify(out)}}]})
function fixture(t) {
  const db=new DatabaseSync(':memory:'),store=new Accounts(db)
  t.after(()=>db.close())
  const user=store.identify('Bearer '+store.session().token)
  const calls=[]
  const env={PUBLIC_STORE:'1',AI:{async run(model,params){calls.push({model,params});return success(revised)}}}
  const lib=new Library(store,gemmaEnabled(env))
  return {env,calls,lib,user,edit:value=>editWithGemma(env,store,user,'test-network',value??input)}
}

test('consented suggestion sends only text and template data, without modifying the library',async t=>{
  const {calls,edit,lib,user}=fixture(t)
  const initial=lib.snapshot(user)
  assert.equal(initial.gemmaEditorEnabled,true)
  assert.deepEqual(await edit(),revised)
  assert.deepEqual(lib.snapshot(user),initial)
  assert.equal(calls.length,1)
  const {model,params}=calls[0]
  assert.match(model,/^@cf\/google\/gemma-4-/)
  assert.equal(params.store,false)
  assert.equal(params.tools,undefined)
  assert.equal(JSON.stringify(params).includes(user),false)
  assert.deepEqual(JSON.parse(params.messages[1].content),{title:input.title,body:input.body,format:'short',bodyLimit:300})
})

test('cloud editing requires explicit consent per request, strict fields and enabled binding',async t=>{
  const {edit,env,calls}=fixture(t)
  for(const bad of [{consent:false},{consent:1},{pictures:[]},{author:'hidden'},{format:'extra'},
    {body:' '},{title:'a\nb'},{title:'a'.repeat(121)},...['short','medium','long'].map((format,i)=>
      ({format,body:'文'.repeat([301,1001,2001][i])}))]){
    await assert.rejects(edit({...input,...bad}),e=>[400,428].includes(e.status))
  }
  assert.equal(gemmaEnabled({}),false)
  env.DISABLE_GEMMA_EDITOR='1'
  await assert.rejects(edit(),{status:503})
  assert.equal(calls.length,0)
})

test('network failures, partial or invalid edits never return untrusted data',async t=>{
  for(const result of [null,'private failure',{}, {choices:[{...success(revised).choices[0],finish_reason:'length'}]},
    success({...revised,extra:'x'}),success({...revised,body:'Work begins on 15 sites.'}),
    success({...revised,body:'Work begins on 12 sites. https://example.org'}),
    success({...revised,body:'12'+'a'.repeat(300)})]){
    const {edit,env}=fixture(t)
    env.AI.run=async()=>{if(typeof result==='string')throw Error(result);return result}
    await assert.rejects(edit(),e=>e.status===503&&!e.message.includes('private'))
  }
})

test('rate limits are reserved before model execution, shared across sessions and reset',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000})
  const {calls,edit}=fixture(t)
  await Promise.all([edit(),edit()])
  await assert.rejects(edit(),{status:429})
  assert.equal(calls.length,2)
  t.mock.timers.tick(60_001);await edit();await edit()
  t.mock.timers.tick(60_001);await edit()
  assert.equal(calls.length,5)
  await assert.rejects(edit(),{status:429})
  t.mock.timers.tick(86_400_001)
  assert.deepEqual(await edit(),revised)
})
