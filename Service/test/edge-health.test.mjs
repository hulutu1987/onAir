import {test} from 'node:test'
import assert from 'node:assert/strict'
import {operatorHealth} from '../edge/health.mjs'

const now=Date.now(), at=new Date(now-1_000).toISOString()
const current={publisher:'edge-primary',updatedAt:at}
const state={mode:'active',primary:{at,role:'primary',status:'published'},standby:{at,role:'standby',status:'fresh'},
  last:{mode:'active',role:'primary',updatedAt:at}}

test('health checks require recent and successful heartbeats from both nodes',()=>{
  assert.equal(operatorHealth(state,current,now).healthy,true)
  for(const invalid of [{status:'failed'},{at:null},{at:'invalid'},{at:new Date(now-721000).toISOString()},
                        {at:new Date(now+99999).toISOString()},{role:'primary'}]){
    const standby={...state.standby,...invalid}
    assert.equal(operatorHealth({...state,standby},current,now).healthy,false)
  }
})

test('health checks match the active publisher and the observed edition to the last commit',()=>{
  for(const last of [{mode:'probe'},{role:'standby'},{updatedAt:'old'}])
    assert.equal(operatorHealth({...state,last:{...state.last,...last}},current,now).healthy,false)
  for(const invalid of [{mode:'off'},{primary:null},{standby:null},{last:null}])
    assert.equal(operatorHealth({...state,...invalid},current,now).healthy,false)
})
