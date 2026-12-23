export const css=`
:root{color-scheme:light;--ink:#101d34;--muted:#5b6779;--red:#d42512;--line:#dfe3ea;--paper:white;--soft:#f4f6f9;--inverse:white}
*{box-sizing:border-box}html{background:var(--paper);color:var(--ink);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif;text-size-adjust:100%;-webkit-text-size-adjust:100%}
body,h1,p,figure,figcaption{margin:0}body{overflow-wrap:anywhere}
a{color:inherit;text-decoration:none}button,a{touch-action:manipulation}
a:focus-visible,button:focus-visible{outline:3px solid #478fe7;outline-offset:3px}
.wrap{margin:auto;width:min(100% - 44px,718px)}
header{border-bottom:1px solid var(--line)}
nav,.brand,.row,.button,.meta,.kicker,.links{display:flex;align-items:center}
nav,.row{justify-content:space-between;gap:12px}
nav{min-height:76px}
.brand{font-size:28px;font-weight:850;letter-spacing:-1.4px;line-height:1;gap:10px}
.brand img,.row img,.large{border-radius:23%}
.button,button{font:inherit;font-size:14px;font-weight:700;display:inline-flex;justify-content:center;align-items:center;gap:8px;color:var(--inverse);background:var(--ink);border:0;border-radius:999px;padding:11px 18px;min-height:44px;white-space:nowrap;cursor:pointer}
.button svg,.links svg{width:17px;height:17px;flex:none}
.button:active,button:active{opacity:.8}
main{padding:42px 0 32px}
.kicker{gap:9px;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;color:var(--red);font-weight:800}
.kicker:before{content:'';width:8px;height:8px;border-radius:50%;background:currentColor}
h1{font:700 clamp(31px,5.4vw,51px)/1.1 Georgia,"Times New Roman",serif;letter-spacing:-.034em;margin:14px 0 18px;text-wrap:balance}
h1:lang(zh){font:800 clamp(26px,5.4vw,41px)/1.36 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;letter-spacing:0;text-wrap:pretty}
.meta{font-size:14px;gap:5px 12px;flex-wrap:wrap}
.meta time,figcaption,.note,.row p,.byline,.details{color:var(--muted)}
.meta time{font-size:13px}.meta b{max-width:100%}.byline{margin-top:5px;font-size:14px}
figure{margin-top:26px}figure img{width:100%;height:auto;max-height:70vh;object-fit:contain;display:block;border-radius:15px;background:var(--soft)}
figcaption{font-size:12px;margin-top:7px;text-align:right}
.copy{font-size:clamp(18px,2.2vw,21px);line-height:1.63;margin:24px 0 20px;white-space:pre-line}
.copy p+p{margin-top:16px}.copy:lang(zh){line-height:1.8}
.original{display:inline-flex;gap:8px;align-items:center;font-weight:700;color:var(--red);min-height:44px}
.original svg{width:18px;height:18px}
aside{margin:20px 0;font-size:15px;padding:14px 18px;background:var(--soft);border-left:3px solid var(--red);border-radius:3px 10px 10px 3px}
aside a,.details a,.note a{font-weight:700;text-decoration:underline;text-underline-offset:3px}
.note{font-size:13px;line-height:1.65;margin:13px 0 0}
.brand-panel{padding:22px;border:1px solid var(--line);border-radius:20px;background:var(--soft);margin-top:32px}
.row .brand{font-size:22px;letter-spacing:-1px;margin-bottom:4px}
.row img{flex:none}.row .intro{flex:1}.row p,.details{font-size:14px}
.links{flex-wrap:wrap;gap:10px}.links a{margin-top:12px}
.links:empty{display:none}
.details{margin-top:15px;border-top:1px solid var(--line);padding-top:14px}
.landing{margin:9vh auto 0;max-width:490px;text-align:center;padding-bottom:56px}
.landing h1{margin:20px 0 12px}.landing .links{justify-content:center}.landing p{color:var(--muted);font-size:17px;line-height:1.6}.landing .button{margin-top:20px}
.help{background:var(--soft);font-size:14px;padding:12px 16px;border-radius:13px;margin:18px auto 0}
.help button{background:transparent;color:var(--red);padding:5px 0 0;min-height:35px}
.help p{margin:0}
footer{font-size:12px;text-align:center;color:var(--muted);padding:6px 0 calc(20px + env(safe-area-inset-bottom))}
.footlinks{border-top:1px solid var(--line);flex-wrap:wrap;justify-content:center;gap:0 20px;margin:12px auto;padding-top:10px;font-size:14px;font-weight:600;color:var(--ink)}
.footlinks a,.jump a{display:inline-flex;align-items:center;min-height:44px}
.footlinks a:hover{color:var(--red);text-decoration:underline}
.desk{font-size:17px;line-height:1.6}
.desk h2{font-size:22px;letter-spacing:-.025em;line-height:1.25;margin:36px 0 12px;padding-top:21px;border-top:1px solid var(--line);scroll-margin:14px}
.desk li+li,.desk p+p{margin-top:12px}
.desk ul{padding-left:1.3em}.desk li::marker{color:var(--red)}
.desk .deck{font:normal 21px/1.45 Georgia,"Times New Roman",serif;text-wrap:pretty}
.desk .operator,.desk .updated,.desk .hint,.desk .warning{color:var(--muted);font-size:15px;line-height:1.5}
.desk .operator{font-weight:600;margin:16px 0 24px}
.desk a:not(.button){color:var(--red);font-weight:650;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:3px}
.desk .jump{display:flex;flex-wrap:wrap;gap:0 22px;font-size:15px;margin:16px 0}
.desk form{padding:clamp(17px,5vw,30px);margin-top:24px;border:1px solid var(--line);background:var(--soft);border-radius:16px;scroll-margin-top:12px}
.desk form h2{margin:0 0 14px;padding:0;border:none}
.desk form label{display:block;margin-top:20px;font-weight:700}
.desk form .hint{margin-top:6px}
.desk form .warning{border-left:3px solid var(--red);padding-left:12px;color:var(--ink)}
.desk input,.desk textarea{font:inherit;font-size:16px;line-height:1.5;color:var(--ink);background:var(--paper);border:1px solid #8695aa;width:100%;padding:12px;border-radius:8px;min-width:0;margin-top:8px}
.desk textarea{resize:vertical}
.desk input:focus-visible,.desk textarea:focus-visible{outline:3px solid #478fe7;outline-offset:2px}
.desk form .check{display:flex;align-items:flex-start;gap:11px;font-weight:400;cursor:pointer;font-size:16px}
.desk .check input{width:20px;height:20px;flex:none;margin:3px 0 0;accent-color:var(--ink)}
.desk form button{margin:20px 0 10px;min-height:48px;font-size:16px;padding:12px 22px;white-space:normal}
.desk form button:hover{opacity:.9}
[hidden]{display:none!important}
@media(max-width:575px){
.desk{font-size:16px}.desk .deck{font-size:19px}.desk form button{width:100%}.desk h2{font-size:20px}
nav{min-height:66px}.brand{font-size:24px;gap:8px}.brand img{width:35px;height:35px}
main{padding:26px 0 22px}.wrap{width:calc(100% - 36px)}
.button{padding:10px 15px;font-size:14px}
h1{margin:11px 0 14px;line-height:1.14}
figure{margin-top:20px}figure img{border-radius:11px}
.copy{margin:17px 0 12px}
.brand-panel{margin-top:24px;padding:16px;border-radius:16px}
.row{gap:11px}.row img{width:44px;height:44px}.row .brand{font-size:20px}.row p,.details{font-size:13px}
}
@media(max-width:365px){.row img{display:none}.button{font-size:13px;padding:10px 12px}.brand{font-size:22px}}
@media(prefers-color-scheme:dark){:root{color-scheme:dark;--ink:#f2f4f7;--paper:#101622;--muted:#aab6c8;--line:#333e51;--soft:#1b2434;--red:#ff7b68;--inverse:#101622}}
`

// Never invoke an external app on page load. Browser policy and user choice
// determine whether the HTTPS link already opened a verified app.
export const behavior=`
const openApp=document.getElementById('launch')
const help=document.getElementById('help')
const copy=document.getElementById('copy')
const cover=document.querySelector('figure img')
if(cover){
  function hide(){cover.closest('figure').hidden=true}
  cover.addEventListener('error',hide)
  if(cover.complete&&!cover.naturalWidth)hide()
}
if(openApp){
  const android=/Android/i.test(navigator.userAgent)
  const iOS=/iPhone|iPad|iPod/i.test(navigator.userAgent)||navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1
  if(android)openApp.href=openApp.dataset.intent
  if(!android&&!iOS){
    openApp.href='#get'
    openApp.textContent=openApp.dataset.desktop
  }
  openApp.addEventListener('click',()=>{
    if(!android&&!iOS)return
    help.hidden=false
    setTimeout(()=>{if(!document.hidden)help.scrollIntoView({block:'nearest'})},1300)
  })
  copy.addEventListener('click',async()=>{
    const url=document.querySelector('link[rel="canonical"]').href
    try{await navigator.clipboard.writeText(url);copy.textContent=copy.dataset.done}
    catch{const field=document.getElementById('address');field.hidden=false;field.value=url;field.select()}
  })
}
`
