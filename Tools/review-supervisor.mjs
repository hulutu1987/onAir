import { Store } from '../Service/store.mjs'
import { pendingSupervisors,reviewSupervisor } from '../Service/supervisors.mjs'
import { createInterface } from 'node:readline/promises'

process.umask(0o077)
const store = new Store()
const term = createInterface({input:process.stdin,output:process.stdout})
try {
  console.log('onAir · 本机监督者审核\n请核验申请编号与实际居住国。仅限本机授权审核员操作。')
  const list=pendingSupervisors(store.db)
  if(!list.length) console.log('暂无待审申请。')
  else {
    list.forEach(({reader,country,streak},index) => console.log(index+1,reader,country,streak+' 条评价'))
    const applicant=list[Number(await term.question('输入待核验序号，回车退出。\n'))-1]
    if (applicant) {
      const answer=await term.question('已核验后输入两位国家或地区代码确认通过，输入“驳回”拒绝，直接回车保留待审。\n')
      if (answer==='驳回' || answer.trim().toUpperCase()===applicant.country) {
        reviewSupervisor(store.db,applicant.reader,answer!=='驳回',applicant.country)
        console.log('处理完成。')
      } else console.log('未处理。')
    }
  }
} catch(err){console.error(err.message)} finally {term.close();store.close()}
