// RC regression. See README for required secrets and access modes.
import { chromium } from 'playwright'
import fs from 'node:fs/promises'

const base = (process.env.RC_URL || 'https://rc.leenkee.com').replace(/\/$/, '')
if (base !== 'https://rc.leenkee.com') throw new Error('Unexpected RC target')
const mode = process.env.RC_MODE || 'protected'
if (!['protected', 'direct'].includes(mode)) throw new Error('Invalid RC_MODE')
let accessUser = process.env.RC_ACCESS_USER || ''
let accessPassword = process.env.RC_ACCESS_PASSWORD || ''
const accessBasic = process.env.RC_ACCESS_BASIC || ''
if (accessBasic && (!accessUser || !accessPassword)) {
  const decoded = accessBasic.includes(':') ? accessBasic : Buffer.from(accessBasic, 'base64').toString('utf8')
  const separator = decoded.indexOf(':')
  if (separator > 0) {
    accessUser = decoded.slice(0, separator)
    accessPassword = decoded.slice(separator + 1)
  }
}
if (mode === 'protected' && (!accessUser || !accessPassword)) {
  throw new Error('RC_ACCESS_BASIC (user:pass) or RC_ACCESS_USER + RC_ACCESS_PASSWORD is required (GitHub Secrets only)')
}

for(const legacy of [false,true]){
 const label=legacy?'h1':'auto'
 const browser=await chromium.launch({args: legacy?['--disable-http2']:[]})
 try{
 const context=await browser.newContext({serviceWorkers:'block'})
 const auth='Basic '+ Buffer.from(accessUser+':'+accessPassword).toString('base64')
 const gate=await context.request.get(base+'/__rc_access/login',{headers:{Authorization:auth},maxRedirects:0})
 if(gate.status()!==200)throw Error('gate')
 const page=await context.newPage()
 const cdp=await context.newCDPSession(page)
 await cdp.send('Network.enable')
 const t=Date.now()
 const log=(...args)=>console.log('BROWSER',label,Date.now()-t,...args)
 const files=new Map()
 cdp.on('Network.requestWillBeSent',({requestId,request,type})=>{
  const u=new URL(request.url)
  const name=u.origin===base && /^\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(u.pathname)?u.pathname:type
  if(['Script','Document','Stylesheet'].includes(type)){files.set(requestId,name);log('send',name)}
 })
 cdp.on('Network.responseReceived',({requestId,response})=>{if(files.has(requestId))log('headers',files.get(requestId),response.protocol,response.status,response.connectionId)})
 cdp.on('Network.loadingFinished',({requestId,encodedDataLength})=>{if(files.has(requestId))log('end',files.get(requestId),encodedDataLength)})
 cdp.on('Network.loadingFailed',({requestId,errorText})=>{if(files.has(requestId))log('failed',files.get(requestId),errorText)})
 await page.goto(base+'/',{waitUntil:'commit'})
 try{await page.waitForLoadState('domcontentloaded',{timeout:15000});log('DCL')}catch{log('TIMEOUT')}
 log('ready',await page.evaluate(()=>document.readyState))
 }finally{await browser.close()}
}
