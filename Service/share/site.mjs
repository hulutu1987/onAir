import {html,install,shell} from './view.mjs'
import {emailAddress} from './support.mjs'

const pages=new Map([
  ['/privacy',['Privacy policy','See what onAir uses when you read, contribute or contact the editorial desk, and how to control or delete it.']],
  ['/terms',['Terms and community guidelines','These rules apply to stories, videos, links, comments, ratings and reviews on onAir.']],
  ['/support',['Help and contact','Contact the onAir editorial desk about a story, a safety concern, your data or a problem with the app.']],
  ['/copyright',['Report a copyright issue','If you own rights to material shown in onAir or represent the rights holder, send a notice to the editorial desk.']],
  ['/delete-account',['Delete your onAir account','Request deletion of your account and associated data here, even if you have uninstalled onAir.']],
  ['/download',['Get onAir','Follow ten global headlines, browse the 24-hour wire and explore stories by topic.']]
])
export const isDocument=path=>path==='/'||pages.has(path)

function desk(env){
  const value=env.ONAIR_OPERATOR, contact=emailAddress(env.ONAIR_CONTACT)
  const operator=typeof value==='string'&&value.trim()&&value.length<=128&&!/[\x00-\x1f\x7f]/.test(value)?
    value.trim():'onAir editorial desk (independent individual publisher)'
  return `<p class="operator">${html(operator)}${contact?` · <a href="mailto:${html(contact)}">${html(contact)}</a>`:''}</p>`
}

const requestPolicy=`We use your email to reply. The desk deletes the request from its queue when closed or after 30 days, whichever comes first.`
const deletion=`<h2>What deletion removes</h2>
<p>Deletion is permanent. It removes your onAir account, profile, posts, reposts, uploaded media, comments and audio, votes, ratings, points, reports, blocks, saved stories, draft history, interests, notification registrations and synced settings. Linked devices lose access.</p>
<p>A change to an aggregate rating can take another ranking cycle to appear. Deletion cannot recall downloaded files, screenshots, messages sent to other apps or previews cached by other services. On offline devices, clear local app data to remove remaining copies.</p>`

const privacy=`
<p class="updated">Updated <time datetime="2026-12-26">26 December 2026</time></p>
<div class="jump"><a href="#information">Information we use</a><a href="#review">AI review</a><a href="#retention">Retention</a><a href="/delete-account">Delete account</a></div>
<h2 id="information">Information we use</h2>
<p>This policy covers the onAir app and its public pages. Use our <a href="/support">contact form</a> for a privacy question, to request a copy of your information or to correct it.</p>
<ul>
<li><strong>Reading and sync.</strong> The app uses an account ID and session credentials to recognize your account across linked devices. Bookmarks, interests, drafts, draft media and settings can sync to the account service. A synced draft stays private until you submit it for review.</li>
<li><strong>Creator profile.</strong> To publish or repost, creators submit their real name, portrait and an email address or phone number. Reviewers use this information to verify the creator. The approved name and portrait accompany posts. Contact details are visible to the account holder and authorized reviewers.</li>
<li><strong>Participation.</strong> We process your submissions, comments, voice recordings and transcripts, edits, votes and ratings to display discussions, calculate points and improve ranking. Reports, blocks, the country you select for a story or local review, and moderation decisions help enforce the <a href="/terms">community rules</a>.</li>
<li><strong>Personalized news.</strong> By default, onAir uses up to 30 days of your bookmarks, ratings, reposts, comment activity, “Not interested” choices and reports on reviewed media to order Interests and select important alerts. For bookmarks we use the article date. This ranking runs on our servers without reading comment text or sending your activity to X or xAI. Turn off <strong>Personalize news</strong> in the latest app’s Settings on any linked device to return to topic-based delivery. Turning it off keeps your original actions and notification controls.</li>
<li><strong>Not interested.</strong> We sync up to 1,000 hidden story IDs and timestamps across your devices. Undo removes the choice. A hidden story stays out of ordinary lists and important alerts, even with personalization off. Choices received while personalization is off do not train future preferences. Global headlines, the Live timeline and breaking alerts remain available.</li>
<li><strong>Notifications.</strong> If enabled, the app sends the platform, device registration token, installation identifier, time zone and preferences needed to deliver alerts through Apple Push Notification service or Firebase Cloud Messaging. Headlines can appear on your lock screen. Turn alerts off in onAir or in system settings.</li>
<li><strong>Support and security.</strong> Our forms send your email, request type and message to support. Network providers process IP addresses and request details to route traffic, select a nearby news server and prevent abuse. The forms use a daily IP-based digest for rate limiting.</li>
</ul>
<h2 id="review">What stays on your phone and what goes to AI</h2>
<p>Voice transcription, translation and local writing assistance use supported device features. Language models may need to download. Microphone and photo permissions are controlled in system settings. Posting a voice comment sends the recording and transcript to onAir.</p>
<p>If you confirm a Google Gemma 4 edit, onAir sends the title, body and format of that draft to Cloudflare Workers AI for a suggestion. No photos, videos, contact fields or reading history are included. Keep sensitive information out of the text. You can review or discard the suggestion before changing your draft. This editing request does not publish your work. onAir keeps short-lived usage counters for rate limits and does not save a separate copy of the editing request. You can use local formatting without cloud editing.</p>
<p>When you agree to screening and submit a profile, story, link or comment, onAir uses Cloudflare Workers AI to check the submitted text, linked authors’ handles, captions, voice transcripts and images for safety. A profile check uses the portrait. It does not send your profile name or contact fields to the model. Avoid including personal details in submitted text or pictures.</p>
<p>Reviewers check creator applications and uploaded videos. Video frames and raw voice recordings are not sent to the text and image model. A safety check can make mistakes and cannot establish that a report is true. To decline cloud screening, cancel the submission. You can still read news.</p>
<h2>Who receives information</h2>
<p>Cloudflare hosts the website and services and processes images. Firebase distributes public news. The ranking service receives counts and score totals by story and hour without reader identifiers. These providers can process requests outside your country.</p>
<p>Readers can see published contributions and comments, including usernames and attached media. Public links and their previews can show the headline, summary, credited cover, byline, date, source link and corrections. Public pages can also show the text of a published community report and the names of people who submitted or reposted it.</p>
<h2>Publisher pages, images and video</h2>
<p>To display a report, the app may request a publisher’s page and extract readable text on your device. It can also load original images and related coverage. These requests can reach publishers and their media hosts even if you stay in onAir. Opening a source link or playing a video can contact the publisher, YouTube or a streaming provider. MP4 and HLS playback can involve several requests.</p>
<p>Providers may receive your IP address, the page or media requested, the time and browser or device information. Their privacy policies apply to those requests. A site or embedded player may use its own cookies. onAir prepares watermarked PDFs and images on your device. If you export or share a copy, the destination you choose handles the file.</p>
<p>These web pages do not set tracking cookies or load advertising or analytics scripts.</p>
<h2 id="retention">Retention and deletion</h2>
<p>We keep account information and synced content while the account is active, unless removed earlier. The library can retain up to five previous draft versions. Unreferenced temporary uploads are eligible for cleanup after 24 hours. Pending submissions remain available for review.</p>
<p>Rating adjustments use the most recent seven days of hourly aggregates. Older snapshots are cleared after 30 days on the next cleanup cycle. ${requestPolicy}</p>
<p>Use <strong>Profile → Delete account</strong> in the app or <a href="/delete-account">request deletion on the web</a>. Uninstalling the app alone does not delete a cloud account.</p>
${deletion}`

const terms=`
<p class="updated">Updated <time datetime="2026-12-23">23 December 2026</time></p>
<h2>Using onAir</h2>
<p>onAir combines publisher links, live updates and community contributions. Check the date, byline and original source before relying on a claim. Search trends, reader scores and automated checks can influence what you see. They do not prove a story is accurate. Translation and transcription may change meaning.</p>
<p>Keep sign-in credentials private. Link only devices you control. To publish or repost, use your real name, your own portrait and a working contact method. Do not impersonate anyone or misrepresent your role.</p>
<p>Read and accept these terms and the <a href="/privacy#review">Cloudflare AI screening notice</a> before submitting content. If you decline, you can still read the news.</p>
<h2>Before contributing</h2>
<p>Submit only material you have the right to share, including the pictures, music and voices in your clips. Obtain permission from people whose private information you include. Identify the original source, distinguish opinion from reporting, label materially altered media and correct errors promptly.</p>
<p>You keep your rights in your work. By submitting it, you allow onAir to store, review, format, translate and display it for the service. Published contributions may be shared through public links. Remove a post in the app if you no longer want it displayed. Copies already saved or shared may remain.</p>
<h2>What is prohibited</h2>
<ul>
<li>Child exploitation, abuse or violence involving children, sexual content, graphic injuries, graphic depictions of terror or calls for violence.</li>
<li>Threats, harassment, hate speech, bullying, stalking, publishing private information or sharing intimate material without permission.</li>
<li>False attribution, deliberately deceptive reporting, scams, spam, impersonation or material that infringes another person’s rights.</li>
<li>Manipulating points or ratings, coordinating dishonest reviews, bypassing moderation or interfering with the service.</li>
</ul>
<h2>Reporting and review</h2>
<p>From a story’s menu, choose <strong>Report content or copyright</strong> or block the user. For a comment, choose <strong>Report and hide</strong> or <strong>Block reader</strong>. Manage blocks under <strong>Profile → Blocked users</strong>.</p>
<p>Automated checks screen submissions. Reviewers can decline a submission, remove content, correct a report or withdraw a reviewer role. To report harm, request a correction or ask for a second review, <a href="/support">contact the desk</a>. Give a public link and describe what happened. Do not send graphic material.</p>
<h2>Publishers and downloads</h2>
<p>Original publishers retain their rights. Story text, original photos, related coverage and videos depend on availability and publisher restrictions. An original article may require a subscription. Follow the terms on the source page and the rules of the video provider.</p>
<p>Only save and share material you have permission to use. Available PDF and image exports carry onAir and source watermarks. A source credit, translation or watermark does not grant permission to republish. Use the <a href="/copyright">copyright form</a> to flag material you own or represent.</p>
<p>See our <a href="/privacy">privacy policy</a> for data use and deletion options.</p>`

const forms={
  '/support':{
    title:'Send a message',label:'How can we help?',
    hint:'Include a public story link for a correction or safety report. For a technical issue, tell us what you tried and what happened.',
    confirm:'I agree that onAir can use these details to handle my request.',
    button:'Send message',receipt:'Message received',
    after:'The editorial desk will review your message and use your reply address for follow-up.',
    intro:`<div class="jump"><a href="#request">Contact the desk</a><a href="/delete-account">Delete account</a><a href="/copyright">Copyright complaint</a></div>`,
    more:`<h2>Reporting a story or comment</h2>
    <p>Choose <strong>Report content or copyright</strong> from the story menu or <strong>Report and hide</strong> from a comment. To appeal a decision, send the public link and a short explanation in the form above.</p>
    <h2>Accounts and devices</h2>
    <p>To use your account on another phone, open <strong>Profile → Link devices</strong> on your signed-in device. Enter the code only in onAir on a phone you control. If you want to leave the service, <a href="/delete-account">request permanent account deletion</a>.</p>
    <h2>Sources and corrections</h2>
    <p>onAir aggregates news from publishers and identifies community authors. Follow the source link for the publisher’s report. Send corrections to the desk with the publication date and supporting public source.</p>`
  },
  '/copyright':{
    title:'Send a copyright notice',label:'Work and location',
    hint:'Give your name and role, the original work or its public URL, the onAir story link or title and date, and the exact text, image or video in question.',
    confirm:'I own the rights or represent the rights holder. I believe this use is unauthorized and the information I supplied is accurate.',
    button:'Submit notice',receipt:'Notice received',
    after:'The editorial desk will review the identified material and may contact you for proof of ownership or clarification.',
    intro:'',more:`<h2>What happens next</h2><p>We check the cited publication and the reported use. We may remove material or correct its attribution. To challenge a removal, <a href="/support">send a review request</a> with the public link and evidence of your permission to share the work.</p>`
  },
  '/delete-account':{
    title:'Request deletion online',label:'Public profile name or onAir post link (optional)',
    hint:'If you have a verified email on your account, use it as your reply address. Otherwise enter an email where the desk can reach you.',
    confirm:'This is my account. I request permanent deletion of the account and its associated data.',
    button:'Request account deletion',receipt:'Deletion request received',
    after:'The desk will contact you by email to verify ownership. Your account has not been deleted. Never send a sign-in code or recovery key.',
    intro:`<p>Still signed in? Open <strong>Profile → Delete account → Delete permanently</strong> for immediate deletion. You can also use the form below without installing the app.</p>`,
    more:`<h2>How we verify ownership</h2>
    <p>The desk follows up by email and checks ownership before deleting an account. A public name or story link helps us find an account but cannot prove ownership. If you have no verifiable contact details, use a signed-in device, including any linked phone. We cannot delete an account we cannot verify.</p>${deletion}`
  }
}
function requestForm(path){
  const f=forms[path],deleting=path==='/delete-account'
  const message=deleting?'<input id="message" name="message" maxlength="160" autocomplete="off">':
    '<textarea id="message" name="message" rows="5" maxlength="1600" required aria-describedby="hint"></textarea>'
  return `${f.intro}<form id="request" method="post" action="${path}" accept-charset="UTF-8" autocomplete="off">
<h2>${f.title}</h2>
<p class="warning" id="caution">Never include a password, recovery key, pairing code or identity document.</p>
<label for="email">Reply email</label>
${deleting?`<p class="hint" id="hint">${f.hint}</p>`:''}
<input id="email" name="email" type="email" required maxlength="254" autocomplete="email" aria-describedby="caution${deleting?' hint':''}">
<label for="message">${f.label}</label>
${deleting?'':`<p class="hint" id="hint">${f.hint} Up to 1,600 characters.</p>`}
${message}
<div hidden><label>Leave this blank<input name="website" tabindex="-1" autocomplete="off"></label></div>
<label class="check"><input type="checkbox" name="confirm" value="yes" required><span>${f.confirm}</span></label>
<button type="submit">${f.button}</button>
<p class="hint">${requestPolicy} <a href="/privacy">Privacy policy</a></p></form>${f.more}`
}

function responsePage(path,status){
  const success=status===200,form=forms[path]
  const failure={
    400:'Check your address and the information you entered. Remove any account credentials or codes and confirm the request.',
    403:'Open the form directly on the onAir website and try again.',
    413:'Shorten the message to 1,600 characters or fewer. Send public links instead of attachments.',
    415:'Use the form on this page to submit a text request.',
    429:'There have been too many requests. Wait a little before trying again.',
    503:'The desk could not confirm receipt. Please try again later.'
  }
  const title=success?form.receipt:'Request not confirmed'
  const description=success?form.after:failure[status]
  return {title,description,copy:`<p><a href="${success?'/support':path}">${success?'Return to support':'Reopen the form'}</a></p>`}
}

export function documentPage(ctx,path,status){
  if(path==='/')path='/download'
  const download=path==='/download'
  let [title,description]=pages.get(path)
  let copy=''
  if(status!==null)({title,description,copy}=responsePage(path,status))
  else if(download){
    const {links,note}=install(ctx)
    copy=`${links}${note?`<aside>${note}</aside>`:''}
<h2>Read at your pace</h2>
<p>Check the source and publication date, switch between a translation and the original, or filter live updates by topic. Where available, see original photos, read the story text and compare related reports. The app can extract readable text from a publisher’s page.</p>
<h2>Watch and save</h2>
<p>Play available YouTube videos, MP4 clips and HLS streams in the app. Save supported reports as PDFs or export photos with onAir and source watermarks. Follow the publisher’s terms. For questions about rights, <a href="/copyright">contact the desk</a>.</p>
<h2>Contribute a report</h2>
<p>Verified creators can submit local reporting and media. Read the <a href="/terms">terms and community guidelines</a> before contributing.</p>
<div class="jump"><a href="/support">Get help</a><a href="/privacy">Privacy policy</a><a href="/delete-account">Account deletion</a></div>`
  }else if(path==='/privacy')copy=privacy
  else if(path==='/terms')copy=terms
  else copy=requestForm(path)
  const action=path==='/support'?'<a class="button" href="/download">Get onAir</a>':'<a class="button" href="/support">Help &amp; contact</a>'
  const meta=`<meta property="og:type" content="website"><meta property="og:image" content="${ctx.origin}/eagle.jpg">`
  const content=`<article class="desk">
<div class="kicker">${download?'Global news':path==='/privacy'||path==='/terms'?'About onAir':'Reader support'}</div>
<h1>${html(title)}</h1><p class="deck">${html(description)}</p>
${desk(ctx.env)}${copy}</article>`
  return shell(ctx,{action,path,title,description,content,meta,document:true})
}
