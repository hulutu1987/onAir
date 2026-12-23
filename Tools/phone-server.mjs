import {createServer} from 'node:https'
import {readFileSync} from 'node:fs'
import {timingSafeEqual, X509Certificate} from 'node:crypto'
import {Store} from '../Service/store.mjs'
import {bootstrap, makeServer, scheduleNews} from '../Service/server.mjs'
process.umask(0o077)
const dir=new URL('../.build-phone/',import.meta.url)
const read=name=>readFileSync(new URL(name,dir))
const {endpoint, ticket, certificate}=JSON.parse(read('phone.json'))
const {hostname,port,host}=new URL(endpoint)
if (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname)) throw Error('Use a private Wi-Fi address')
const cert=read('phone.crt')
const x509=new X509Certificate(cert)
if(x509.raw.toString('base64')!==certificate||!x509.checkIP(hostname)||Date.parse(x509.validTo)<Date.now()) throw Error('Rebuild the paired phone edition')
const store=new Store(decodeURIComponent(new URL('test.sqlite',dir).pathname))
bootstrap(store)
const handle=makeServer(store).listeners('request')[0]
const server=createServer({key:read('phone.key'),cert, minVersion:'TLSv1.2',requestTimeout:45000,headersTimeout:15000},(req,res)=>{
  const actual=Buffer.from(req.headers['x-newsman-preview']||'')
  if(req.headers.host!==host || actual.length!==ticket.length || !timingSafeEqual(actual,Buffer.from(ticket))) {
    res.writeHead(403); res.end(); return
  }
  const route=req.url.split('?')[0].replace(/\/(feed|post|share|link|comment|safe)-[\w-]+/g,'/item')
  res.once('finish',()=>console.log(new Date().toISOString(),req.method,route,res.statusCode))
  handle(req,res)
})
server.listen(Number(port),hostname,()=>{
  console.log('onAir iPhone 本地测试服务已启动，请让手机与 Mac 保持在同一无线网络。')
  scheduleNews(store)
})
