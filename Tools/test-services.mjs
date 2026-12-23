// UI test fixtures only. No file-backed account, live feed, or outside network requests.
import { applySupervisor, reviewSupervisor } from '../Service/supervisors.mjs'
import { Store } from '../Service/store.mjs'
import { makeServer } from '../Service/server.mjs'
import { loadFixture } from '../Service/test/fixtures/load.mjs'
import { readFileSync } from 'node:fs'
const jpeg = readFileSync(new URL('../Service/test/fixtures/safe-image.jpg',import.meta.url))
class Fixture extends Store {
  constructor(creator,supervisor) {
    super(':memory:')
    this.creator = creator
    loadFixture(this)
    this.supervisor=supervisor
    if (!creator) {
      this.country='CA'
      const author=this.verify(super.session())
      const publish=i=>this.publish(author,{
        title:'Community library opens in Canada · '+i, body:'The doors opened to readers in district '+i+'.',
        country:this.country, topic:'国际', format:'short', images:[],
        review:{safety:'passed',status:'uncertain',sourceStatus:'unverified',reason:'Test fixture'}
      }).id
      // Keep the latest original untouched for the first Creators / Supervisor row.
      this.ids=supervisor ? Array.from({length:10},(_,i)=>publish(i+1)) : []
      publish(11)
    }
  }
  verify(session) {
    const id = this.identify('Bearer ' + session.token)
    this.profile(id,{name:'Test Reporter',contact:id+'@example.invalid',jpeg})
    this.review(this.db.prepare('SELECT submissionID FROM profiles WHERE userID=?').get(id).submissionID,true)
    return id
  }
  session() {
    const session = super.session()
    if (this.creator) this.verify(session)
    if(this.supervisor){
      for(let i=0;i<9;i++) this.vote(this.identify('Bearer '+super.session().token),this.ids[i],'yes')
      const reader=this.identify('Bearer '+session.token)
      for (const id of this.ids) this.vote(reader,id,'yes')
      applySupervisor(this.db,reader,this.country)
      reviewSupervisor(this.db,reader,true,this.country)
    }
    return session
  }
}
for (const port of [18791,18792,18794]) {
  const db=new Fixture(port===18792,port===18794)
  const app=makeServer(db)
  app.listen(port,'127.0.0.1',()=>console.log('Test fixture listening', port))
}
