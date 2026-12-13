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
const credentials = {
  owner: { username: process.env.RC_OWNER_USERNAME || 'rcowner', pin: process.env.RC_OWNER_PIN },
  friend: { username: process.env.RC_FRIEND_USERNAME || 'rcfriend', pin: process.env.RC_FRIEND_PIN },
  follower: { username: process.env.RC_FOLLOWER_USERNAME || 'rcfollower', pin: process.env.RC_FOLLOWER_PIN },
  stranger: { username: process.env.RC_STRANGER_USERNAME || 'rcstranger', pin: process.env.RC_STRANGER_PIN },
}
for (const [role, account] of Object.entries(credentials)) {
  if (!account.pin?.trim()) throw new Error('Missing RC_' + role.toUpperCase() + '_PIN')
}
const artifacts = 'qa/rc/artifacts'
await fs.mkdir(artifacts, { recursive: true })

const result = { base, checked_at: new Date().toISOString(), checks: [], failures: [] }
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}
let stage = 'startup'
const enter = label => { stage = label; console.log('STAGE', label) }
const check = (name, ok, detail = '') => {
  const label = name.startsWith('opening-') && !/^opening-(video|site|document|photo|note|shorts|music|product|article)$/.test(name) ? 'opening-other' : name
  name = label
  console.log(ok ? 'PASS' : 'FAIL', label, /^status=\d{3}$/.test(detail) ? detail : '')
  result.checks.push({ name, ok, detail })
  if (!ok) result.failures.push({ name, detail })
}

async function openOwnerHome(page, timeout = 30000) {
  const pending = new Map()
  const failed = {}
  const key = req => (new URL(req.url()).origin === base ? 'rc-' : 'external-') + req.resourceType()
  const started = req => pending.set(req, key(req))
  const done = req => pending.delete(req)
  const failure = req => {
    done(req)
    const type = key(req)
    failed[type] = (failed[type] || 0) + 1
  }
  page.on('request', started)
  page.on('requestfinished', done)
  page.on('requestfailed', failure)
  try {
    enter('home-response')
    const response = await page.goto(base + '/', { waitUntil: 'commit', timeout })
    console.log('HOME_HTTP', response?.status(), 'RC_ORIGIN', new URL(page.url()).origin === base)
    assert(response?.status() === 200 && new URL(page.url()).origin === base, 'Unexpected home response')
    enter('home-sidebar')
    await page.locator('.sb-sidebar .sb-item').nth(4).waitFor({ state: 'visible', timeout })
    enter('home-tabs')
    await page.locator('.mode-tabs .mode-tab, [class*="tab"]').nth(2).waitFor({ state: 'attached', timeout })
  } finally {
    page.off('request', started)
    page.off('requestfinished', done)
    page.off('requestfailed', failure)
    console.log('HOME_PENDING', [...new Set(pending.values())].join(','), 'FAILED_TYPES', JSON.stringify(failed))
  }
}

const browser = await chromium.launch({ headless: true })
let context
try {
  async function primeGate(browserContext) {
    enter(mode + "-entry")
    if (mode === 'direct') {
      const res = await browserContext.request.get(base + '/', { maxRedirects: 0 })
      assert(res.status() === 200 && res.headers()['content-type']?.includes('text/html'), 'Direct guest entry failed')
      assert(/\bnoindex\b/i.test(res.headers()['x-robots-tag'] || ''), 'Missing noindex')
      assert(!(await browserContext.cookies()).some(c => c.name === 'rc_gate'), 'Unexpected RC cookie')
      return
    }
    const authorization = Buffer.from(accessUser + ':' + accessPassword).toString('base64')
    const gateResponse = await browserContext.request.get(base + '/__rc_access/login', {
      headers: { Authorization: 'Basic ' + authorization }, maxRedirects: 0,
    })
    const issued = (await browserContext.cookies(base)).some(c => c.name === 'rc_gate')
    console.log('GATE_HTTP', gateResponse?.status(), 'COOKIE_PRESENT', issued)
    assert(gateResponse.status() === 200, 'Gate HTTP error')
    assert(issued, 'Gate cookie missing')
    const cache = new Map()
    await browserContext.route(/^https:\/\/rc\.leenkee\.com\/assets\/[\w-]+\.(js|css)$/, async route => {
      const url = route.request().url()
      try {
        if(cache.has(url)) return await route.fulfill(cache.get(url))
        const asset = await browserContext.request.get(url, {maxRedirects:0, timeout:15000})
        const body = await asset.body()
        console.log('ASSET',new URL(url).pathname,asset.status(),body.length)
        if (asset.status()!==200) return route.abort()
        cache.set(url,{status:200, contentType:asset.headers()['content-type'],body})
        await route.fulfill(cache.get(url))
      } catch { console.log('ASSET timeout',new URL(url).pathname);await route.abort().catch(()=>{}) }
    })
  }

  async function login(who) {
    enter('login-' + who)
    const response = await context.request.post(base + '/api/leenkee/auth/login', {
      data: {
        username: credentials[who].username,
        pin: credentials[who].pin,
        device_name: `independent-qa-${who}`,
      },
    })
    console.log('LOGIN_HTTP', who, response.status())
    if (!response.ok()) throw new Error(`${who} login failed: ${response.status()}`)
    const data = await response.json()
    if (!data.session_token) throw new Error(`${who} login returned no token`)
    return data.session_token
  }

  async function tokenPage(token) {
    const page = await context.newPage()
    await page.addInitScript(value => localStorage.setItem('leenkee_session_token', value), token)
    return page
  }

  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })
  context.setDefaultTimeout(30000)
  await primeGate(context)

  // 1. Shared shell, feed tabs, recommendations entry points.
  enter('section-1')
  const ownerToken = await login('owner')
  enter('owner-home')
  const page = await tokenPage(ownerToken)
  await openOwnerHome(page)
  const sidebarItems = await page.locator('.sb-sidebar .sb-item').count()
  check('owner-home-and-sidebar', sidebarItems >= 5, `sidebar_items=${sidebarItems}`)
  const tabs = await page.locator('.mode-tabs .mode-tab, [class*="tab"]').count()
  check('feed-recommendation-tabs', tabs >= 3, `tabs=${tabs}`)

  // 2. All seeded opening types.
  enter('section-2')
  const itemsResponse = await context.request.get(base + '/api/leenkee/items', { headers: { Authorization: `Bearer ${ownerToken}` } })
  console.log('ITEMS_HTTP', itemsResponse.status())
  assert(itemsResponse.ok(), `owner items failed: ${itemsResponse.status()}`)
  const items = (await itemsResponse.json()).items || []
  const types = [...new Set(items.map(item => item.content_item?.content_type).filter(Boolean))]
  check('seeded-opening-types', types.length >= 8, types.join(','))
  const heroKinds = []
  for (const item of items) {
    const kind = item.content_item?.content_type
    if (!kind) continue
    await page.goto(`${base}/content/${encodeURIComponent(item.id)}`, { waitUntil: 'domcontentloaded' })
    try {
      await page.waitForSelector('.oi-page', { state: 'attached', timeout: 20000 })
      if (kind === 'note') {
        check('opening-note', true, 'note page rendered')
      } else {
        await page.waitForSelector(`.oi-hero--${kind}`, { state: 'attached', timeout: 20000 })
        heroKinds.push(kind)
        check(`opening-${kind}`, true, 'hero rendered')
      }
    } catch (error) {
      check(`opening-${kind}`, false, 'opening failed')
    }
  }

  // 3. In-app share opens the Leenkee panel.
  enter('section-3')
  const product = items.find(item => item.content_item?.content_type === 'product') || items[0]
  await page.goto(`${base}/content/${encodeURIComponent(product.id)}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.oi-page', { state: 'attached', timeout: 20000 })
  const shareSelector = 'button:has-text("Поделиться"), [aria-label="Поделиться"]'
  try {
    await page.waitForSelector(shareSelector, { state: 'attached', timeout: 20000 })
  } catch { /* handled below */ }
  const share = page.getByRole('button', { name: 'Поделиться' }).first()
  if (await share.count()) {
    await share.click()
    await page.locator('[data-testid="item-share-panel"]').first().waitFor({timeout:12000}).catch(()=>{})
    const panel = await page.locator('[data-testid="item-share-panel"]').count()
    check('in-app-share-panel', panel === 1, `count=${panel}`)
    await page.keyboard.press('Escape')
  } else {
    check('in-app-share-panel', false, 'share button missing')
  }

  // 4. Note editor opens and can be cancelled without saving.
  enter('section-4')
  const note = items.find(item => item.content_item?.content_type === 'note')
  if (note) {
    await page.goto(`${base}/content/${encodeURIComponent(note.id)}`, { waitUntil: 'domcontentloaded' })
    const edit = page.getByRole('button', { name: 'Редактировать' }).first()
    await edit.waitFor({timeout:12000}).catch(()=>{})
    if (await edit.count()) {
      await edit.click()
      await page.locator('.native-note-editor, .block-note-editor, textarea').first().waitFor({timeout:12000}).catch(()=>{})
      check('note-editor-open', (await page.locator('.native-note-editor, .block-note-editor, textarea').count()) > 0)
      await page.keyboard.press('Escape')
    } else {
      check('note-editor-open', false, 'edit control missing')
    }
  } else {
    check('note-editor-open', false, 'no note seed')
  }

  // 5. Save a disposable URL through the RC API, then remove it.
  enter('section-5')
  const saveResponse = await context.request.post(base + '/api/leenkee/items', {
    headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
    data: { url: `https://example.com/rc-qa-${Date.now()}`, origin_type: 'direct', audience: 'private' },
  })
  if (saveResponse.ok()) {
    const saved = await saveResponse.json()
    check('save-new-item', Boolean(saved.id), saved.id || '')
    const del = await context.request.delete(`${base}/api/leenkee/items/${encodeURIComponent(saved.id)}`, { headers: { Authorization: `Bearer ${ownerToken}` } })
    check('delete-disposable-item', del.ok(), `status=${del.status()}`)
  } else {
    check('save-new-item', false, `status=${saveResponse.status()}`)
  }

  // 6. Offers / self-cards / vibecards surfaces.
  enter('section-6')
  for (const [name, path] of [['offers', '/offers'], ['self-cards', '/self-cards'], ['vibecards', '/profile?tab=vibecards']]) {
    await page.goto(base + path, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(500)
    check(`surface-${name}`, (await page.locator('body').count()) === 1 && !page.url().includes('/__rc_access/login'))
  }

  // 6b. Published RC offers and vibecards are present.
  enter('section-6b')
  const offersResponse = await context.request.get(base + '/api/leenkee/offers', { headers: { Authorization: `Bearer ${ownerToken}` } })
  if (offersResponse.ok()) {
    const offers = await offersResponse.json()
    const offerItems = offers.items || offers.offers || []
    check('offers-present', offerItems.length > 0, `count=${offerItems.length}`)
  } else {
    check('offers-present', false, `status=${offersResponse.status()}`)
  }
  const vibeResponse = await context.request.get(base + '/api/leenkee/vibe-cards/mine?status=published', { headers: { Authorization: `Bearer ${ownerToken}` } })
  if (vibeResponse.ok()) {
    const vibe = await vibeResponse.json()
    const cards = vibe.items || vibe.cards || []
    check('vibecards-present', cards.length > 0, `count=${cards.length}`)
  } else {
    check('vibecards-present', false, `status=${vibeResponse.status()}`)
  }

  // 7. Existing static self-card must open in the static viewer.
  enter('section-7')
  const meResponse = await context.request.get(base + '/api/leenkee/self-cards/me', { headers: { Authorization: `Bearer ${ownerToken}` } })
  if (meResponse.ok()) {
    const me = await meResponse.json()
    const face = (me.faces || []).find(item => item.status === 'published')
    if (face) {
      const shareResponse = await context.request.post(base + '/api/leenkee/self-cards/shares', {
        headers: { Authorization: `Bearer ${ownerToken}`, 'Content-Type': 'application/json' },
        data: { face_id: face.id, facet_id: null, comment: '', recipient_username: null },
      })
      if (shareResponse.ok()) {
        const shareData = await shareResponse.json()
        await page.goto(base + (shareData.url || `/c/${shareData.token}`), { waitUntil: 'domcontentloaded' })
        await page.locator('iframe').first().waitFor({state:'attached',timeout:12000}).catch(()=>{})
        check('self-card-public-static', (await page.locator('iframe').count()) === 1)
      }
    }
  }

  // 8. ACL matrix: friend sees friends-only; follower sees followers-only; stranger 404.
  enter('section-8')
  const friendToken = await login('friend')
  const friendFeedResponse = await context.request.get(base + '/api/leenkee/events?scope=friends&limit=50&offset=0', {
    headers: { Authorization: `Bearer ${friendToken}` },
  })
  const friendFeedItems = friendFeedResponse.ok() ? ((await friendFeedResponse.json()).items || []) : []
  check('friend-feed-content', friendFeedResponse.ok() && friendFeedItems.length > 0, `items=${friendFeedItems.length}`)
  const followerToken = await login('follower')
  const strangerToken = await login('stranger')
  const friendsItem = items.find(item => item.visibility === 'friends')
  const followersItem = items.find(item => item.visibility === 'followers')
  async function acl(item, token) {
    if (!item) return 0
    const response = await context.request.get(`${base}/api/leenkee/friends/items/${encodeURIComponent(item.id)}`, { headers: { Authorization: `Bearer ${token}` } })
    return response.status()
  }
  check('acl-friend-friends-item', (await acl(friendsItem, friendToken)) === 200)
  check('acl-follower-friends-item', (await acl(friendsItem, followerToken)) === 404)
  check('acl-follower-followers-item', (await acl(followersItem, followerToken)) === 200)
  check('acl-stranger-followers-item', (await acl(followersItem, strangerToken)) === 404)

  // 9. Mobile shell.
  enter('section-9')
  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  await primeGate(mobileContext)
  await mobileContext.addInitScript(value => localStorage.setItem('leenkee_session_token', value), ownerToken)
  const mobile = await mobileContext.newPage()
  enter('mobile-response')
  const mobileResponse = await mobile.goto(base + '/', { waitUntil: 'commit' })
  assert(mobileResponse?.status() === 200 && new URL(mobile.url()).origin === base, 'Unexpected mobile response')
  enter('mobile-nav')
  await mobile.locator('.bottom-nav').first().waitFor({ state: 'visible' })
  const desktopSidebarDisplay = await mobile.locator('.sb-sidebar').evaluate(el => getComputedStyle(el).display)
  const bottomNav = await mobile.locator('.bottom-nav').count()
  check('mobile-sidebar-hidden', desktopSidebarDisplay === 'none', desktopSidebarDisplay)
  check('mobile-bottom-nav', bottomNav > 0, `count=${bottomNav}`)

  result.ok = result.failures.length === 0
  if (!result.ok) process.exitCode = 1

} catch (error) {
  const location = /rc-smoke\.mjs:(\d+):/.exec(String(error?.stack))?.[1] || 'unknown'
  console.error('FATAL', stage, 'line', location, error?.name === 'TimeoutError' ? 'timeout' : 'error')
  result.ok = false
  result.error = 'RC regression failed'
  result.failures.push({ name: 'fatal', detail: result.error })

  process.exitCode = 1
} finally {
  console.log('TOTAL', result.checks.length, 'FAILURES', result.failures.length)
  await browser.close()
  for (const item of [...result.checks, ...result.failures]) delete item.detail
  await fs.writeFile(`${artifacts}/rc-smoke-result.json`, JSON.stringify(result, null, 2))
}

