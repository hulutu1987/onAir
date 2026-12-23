// Local only. No HTTP API or client-supplied field can set verified status.
import { writeFileSync } from 'node:fs';
import { Store } from './store.mjs';
import { pendingSupervisors, reviewSupervisor, correctStory } from './supervisors.mjs';

process.umask(0o077);
const db = new Store();
const [action = 'list', id, output] = process.argv.slice(2);
try {
  switch (action) {
    case 'supervisor-list':
      console.table(pendingSupervisors(db.db));
      break;
    case 'supervisor-approve':
    case 'supervisor-reject': {
      if (!id || !output) throw new Error(action + ' <userID> <居住国两位代码>');
      const approved = action === 'supervisor-approve';
      const result = reviewSupervisor(db.db, id, approved, output);
      console.log(approved ? '已批准本国监督权限。' : '已驳回监督者申请。', result.country);
      break;
    }
    case 'correct': {
      const [sourceURL, ...words] = process.argv.slice(5);
      if (!id || !output || !sourceURL || !words.length)
        throw new Error('correct <storyID> yes|no <https来源网址> <核实后的更正说明>');
      console.table([correctStory(db.db, id, output, sourceURL, words.join(' '))]);
      break;
    }
    case 'comment-reports':
      console.table(db.db.prepare(`SELECT c.id, c.storyID, c.text, c.transcript, COUNT(*) AS reports
        FROM commentReports r JOIN comments c ON c.id=r.commentID GROUP BY c.id ORDER BY reports DESC`).all());
      break;
    case 'remove-comment':
      if (!id || !db.db.prepare('DELETE FROM comments WHERE id=?').run(id).changes) throw Error('找不到评论。');
      console.log('评论与相关语音已移除。');
      break;
    case 'list':
      console.table(db.db.prepare(`SELECT submissionID, name, submittedAt FROM profiles
        WHERE status = 'pending' ORDER BY submittedAt ASC`).all());
      break;
    case 'inspect': {
      const row = db.application(id);
      if (!output) throw new Error('请指定新的本地 JPEG 路径，仅供审核人员临时查看。');
      writeFileSync(output, row.jpeg, { mode: 0o600, flag: 'wx' });
      console.table([{ id, name: row.name, contact: row.contact }]);
      console.log('核验本人真实姓名、头像与联系方式，审核后请移除导出的照片。');
      break;
    }
    case 'approve':
    case 'reject':
      if (!id) throw new Error('请提供申请编号 submissionID。');
      db.review(id, action === 'approve');
      console.log(action === 'approve' ? '已通过审核。' : '已驳回申请。');
      break;
    case 'reports':
      console.table(db.db.prepare(`SELECT r.storyID, json_extract(item.payload,'$.title') AS title,
        r.reportedAt, r.reason FROM reports r JOIN stories s ON r.storyID=s.id
        JOIN stories item ON item.id=COALESCE(s.target,s.id) ORDER BY reportedAt`).all());
      break;
    case 'remove':
      if (!id) throw new Error('请提供新闻编号 storyID。');
      db.remove(id);
      console.log('已撤下新闻和对应转发，积分已调整。');
      break;
    default:
      throw new Error('supervisor-list | supervisor-approve <user> <CC> | supervisor-reject <user> <CC> | correct <id> yes|no <https-url> <note> | comment-reports | remove-comment <id> | list | inspect <submissionID> <path.jpg> | approve <submissionID> | reject <submissionID> | reports | remove <storyID>');
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally { db.close(); }
