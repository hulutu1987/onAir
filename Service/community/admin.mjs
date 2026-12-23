import {Buffer} from 'node:buffer'
import {pendingSupervisors,reviewSupervisor,correctStory} from '../supervisors.mjs'
import {inspectSubmission,reviewVideo} from '../videos.mjs'
import {check} from '../fields.mjs'

export function administer(store,input){
  const {action,id,country}=input, db=store.db
  switch(action){
    case 'status':
      return {updatedAt:store.updatedAt??null,revision:store.revision,
        ...db.prepare(`SELECT (SELECT count(*) FROM users) AS accounts,(SELECT count(*) FROM devices) AS paired,
          (SELECT count(*) FROM comments) AS comments,(SELECT count(*) FROM profiles) AS profiles,
          (SELECT count(*) FROM stories WHERE removed=0 AND kind='original') AS submissions,
          (SELECT count(*) FROM stories WHERE rank IS NOT NULL) AS media`).get()}
    case 'bootstrap':return store.migrate(input.rows)
    case 'verify-migration':return {matched:store.countMatching(input.rows)}
    case 'list':
      return {
        videos:db.prepare("SELECT id,duration,submittedAt,json_extract(submission,'$.title') AS title FROM nm_videos WHERE state='pending' ORDER BY submittedAt").all(),
        profiles:db.prepare("SELECT submissionID, name, submittedAt FROM profiles WHERE status='pending' ORDER BY submittedAt").all(),
        supervisors:pendingSupervisors(db),
        comments:db.prepare(`SELECT c.id, c.text, c.transcript, COUNT(*) AS reports
          FROM commentReports r JOIN comments c ON c.id=r.commentID GROUP BY c.id ORDER BY reports DESC`).all(),
        reports:db.prepare(`SELECT s.id,json_extract(i.payload,'$.title') AS title,COUNT(*) AS reports,
          (SELECT reason FROM reports WHERE storyID=s.id ORDER BY reportedAt DESC LIMIT 1) AS reason
          FROM reports r JOIN stories s ON s.id=r.storyID JOIN stories i ON i.id=COALESCE(s.target,s.id)
          WHERE s.removed=0 GROUP BY s.id ORDER BY reports DESC`).all()
      }
    case 'inspect-video':return inspectSubmission(db,id)
    case 'approve-video':case 'reject-video':return reviewVideo(store,id,action==='approve-video')
    case 'inspect': {
      const row=store.application(id)
      return {name:row.name,contact:row.contact,jpeg:Buffer.from(row.jpeg).toString('base64')}
    }
    case 'approve':case 'reject':store.review(id,action==='approve');break
    case 'supervisor-approve':case 'supervisor-reject':reviewSupervisor(db,id,action==='supervisor-approve',country);break
    case 'remove-comment':
      check(db.prepare('DELETE FROM comments WHERE id=?').run(id).changes,'Comment unavailable.',404);break
    case 'remove-story':store.remove(id);break
    case 'correct':correctStory(db,id,input.vote,input.sourceURL,input.note);break
    default:check(false,'Unsupported review action.',400)
  }
  return {ok:true}
}
