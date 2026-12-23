import { Store } from '../Service/store.mjs'
import { createInterface } from 'node:readline/promises'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

process.umask(0o077)
const store = new Store()
const term = createInterface({input:process.stdin, output:process.stdout})
console.log('onAir · 本机创作者审核\n请仅由负责核验的人员使用，申请中的联系方式和头像不得对外分享。')
try {
  const list = store.db.prepare("SELECT submissionID,name FROM profiles WHERE status='pending' ORDER BY submittedAt").all()
  if (!list.length) console.log('当前没有待处理的创作者申请。')
  else {
    list.forEach((who, i) => console.log(i+1, who.name))
    const num = Number(await term.question('输入需要核验的序号，直接回车退出。\n'))
    if (list[num-1]) {
      const id = list[num-1].submissionID
      const {name,contact,jpeg} = store.application(id)
      const dir = mkdtempSync(join(tmpdir(),'fieldnews-review-'))
      const path = join(dir,'portrait.jpg')
      console.log('申请人', name, '\n联系方式',contact)
      console.log('请查看本人照片，按空格键关闭预览。')
      try {
        writeFileSync(path,jpeg,{mode:0o600,flag:'wx'})
        execFileSync('/usr/bin/qlmanage',['-p',path],{stdio:'ignore'})
      } finally { rmSync(dir,{recursive:true,force:true}) }
      const answer = await term.question('已人工核实姓名、本人头像及联系方式后输入“核实通过”，资料不符输入“驳回”，回车保留待审。\n')
      if (['核实通过','驳回'].includes(answer)) {
        store.review(id,answer==='核实通过')
        console.log('审核结果已保存。申请人可在“我的”中刷新状态。')
      } else console.log('未修改申请。')
    }
  }
} catch(error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  term.close()
  store.close()
}
