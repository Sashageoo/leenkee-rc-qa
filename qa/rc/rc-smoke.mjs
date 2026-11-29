/**
 * Independent RC QA — full functional regression.
 * RC is protected by HTTP Basic; credentials come from GitHub Secrets.
 *
 * Local:
 *   RC_URL=https://rc.leenkee.com RC_ACCESS_USER=... RC_ACCESS_PASSWORD=... node qa/rc/rc-smoke.mjs
 */
import { chromium } from 'playwright'
import fs from 'node:fs/promises'

const base = (process.env.RC_URL || 'https://rc.leenkee.com').replace(/\/$/, '')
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
if (!accessUser || !accessPassword) {
  throw new Error('RC_ACCESS_BASIC (user:pass) or RC_ACCESS_USER + RC_ACCESS_PASSWORD is required (GitHub Secrets only)')
}
const httpCredentials = { username: accessUser, password: accessPassword }
const credentials = {
  owner: { username: process.env.RC_OWNER_USERNAME || 'rcowner', pin: process.env.RC_OWNER_PIN || '483920' },
  friend: { username: process.env.RC_FRIEND_USERNAME || 'rcfriend', pin: process.env.RC_FRIEND_PIN || '483920' },
  follower: { username: process.env.RC_FOLLOWER_USERNAME || 'rcfollower', pin: process.env.RC_FOLLOWER_PIN || '483920' },
  stranger: { username: process.env.RC_STRANGER_USERNAME || 'rcstranger', pin: process.env.RC_STRANGER_PIN || '483920' },
}
const artifacts = 'qa/rc/artifacts'
await fs.mkdir(artifacts, { recursive: true })

const result = { base, checked_at: new Date().toISOString(), checks: [], failures: [] }
const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}
const check = (name, ok, detail = '') => {
  result.checks.push({ name, ok, detail })
  if (!ok) result.failures.push({ name, detail })
}

const browser = await chromium.launch({ headless: true })
let context
try {
  async function primeGate(browserContext) {
    const gate = await browserContext.newPage()
    await gate.goto(base + '/__rc_access/login', { waitUntil: 'domcontentloaded' })
    await gate.waitForTimeout(250)
    await gate.close()
  }

  async function login(who) {
    const response = await context.request.post(base + '/api/leenkee/auth/login', {
      data: {
        username: credentials[who].username,
        pin: credentials[who].pin,
        device_name: `independent-qa-${who}`,
      },
    })
    if (!response.ok()) throw new Error(`${who} login failed: ${response.status()} ${await response.text()}`)
    const data = await response.json()
    if (!data.session_token) throw new Error(`${who} login returned no token`)
    return data.session_token
  }

  async function tokenPage(token) {
    const page = await context.newPage()
    await page.addInitScript(value => localStorage.setItem('leenkee_session_token', value), token)
    page.on('console', message => {
      if (message.type() === 'error') console.error('[browser]', message.text())
    })
    return page
  }

  context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block', httpCredentials })
  context.setDefaultTimeout(30000)
  await primeGate(context)

  // 1. Shared shell, feed tabs, recommendations entry points.
  const ownerToken = await login('owner')
  const page = await tokenPage(ownerToken)
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' })
  await page.waitForLoadState('networkidle')
  await page.screenshot({ path: `${artifacts}/rc-home-owner.png`, fullPage: false })
  const sidebarItems = await page.locator('.sb-sidebar .sb-item').count()
  check('owner-home-and-sidebar', sidebarItems >= 5, `sidebar_items=${sidebarItems}`)
  const tabs = await page.locator('.mode-tabs .mode-tab, [class*="tab"]').count()
  check('feed-recommendation-tabs', tabs >= 3, `tabs=${tabs}`)

  // 2. All seeded opening types.
  const itemsResponse = await context.request.get(base + '/api/leenkee/items', { headers: { Authorization: `Bearer ${ownerToken}` } })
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
      check(`opening-${kind}`, false, String(error?.message || error).split('\n')[0])
      await page.screenshot({ path: `${artifacts}/rc-opening-${kind}-failure.png`, fullPage: false })
    }
  }
  await page.screenshot({ path: `${artifacts}/rc-content-owner.png`, fullPage: false })

  // 3. In-app share opens the Leenkee panel.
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
    await page.waitForTimeout(400)
    const panel = await page.locator('[data-testid="item-share-panel"]').count()
    check('in-app-share-panel', panel === 1, `count=${panel}`)
    await page.keyboard.press('Escape')
  } else {
    check('in-app-share-panel', false, 'share button missing')
  }

  // 4. Note editor opens and can be cancelled without saving.
  const note = items.find(item => item.content_item?.content_type === 'note')
  if (note) {
    await page.goto(`${base}/content/${encodeURIComponent(note.id)}`, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(700)
    const edit = page.getByRole('button', { name: 'Редактировать' }).first()
    if (await edit.count()) {
      await edit.click()
      await page.waitForTimeout(400)
      check('note-editor-open', (await page.locator('.native-note-editor, .block-note-editor, textarea').count()) > 0)
      await page.keyboard.press('Escape')
    } else {
      check('note-editor-open', false, 'edit control missing')
    }
  } else {
    check('note-editor-open', false, 'no note seed')
  }

  // 5. Save a disposable URL through the RC API, then remove it.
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
  for (const [name, path] of [['offers', '/offers'], ['self-cards', '/self-cards'], ['vibecards', '/profile?tab=vibecards']]) {
    await page.goto(base + path, { waitUntil: 'domcontentloaded' })
    await page.waitForTimeout(500)
    check(`surface-${name}`, (await page.locator('body').count()) === 1 && !page.url().includes('/__rc_access/login'))
  }

  // 6b. Published RC offers and vibecards are present.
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
        await page.waitForTimeout(1200)
        check('self-card-public-static', (await page.locator('iframe').count()) === 1)
      }
    }
  }

  // 8. ACL matrix: friend sees friends-only; follower sees followers-only; stranger 404.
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
  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', httpCredentials })
  await primeGate(mobileContext)
  await mobileContext.addInitScript(value => localStorage.setItem('leenkee_session_token', value), ownerToken)
  const mobile = await mobileContext.newPage()
  await mobile.goto(base + '/', { waitUntil: 'domcontentloaded' })
  await mobile.waitForTimeout(700)
  const desktopSidebarDisplay = await mobile.locator('.sb-sidebar').evaluate(el => getComputedStyle(el).display)
  const bottomNav = await mobile.locator('.bottom-nav').count()
  await mobile.screenshot({ path: `${artifacts}/rc-mobile-home.png`, fullPage: false })
  check('mobile-sidebar-hidden', desktopSidebarDisplay === 'none', desktopSidebarDisplay)
  check('mobile-bottom-nav', bottomNav > 0, `count=${bottomNav}`)

  result.ok = result.failures.length === 0
  if (!result.ok) process.exitCode = 1
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  result.ok = false
  result.error = String(error?.stack || error)
  result.failures.push({ name: 'fatal', detail: result.error })
  console.error(JSON.stringify(result, null, 2))
  process.exitCode = 1
} finally {
  await browser.close()
  await fs.writeFile(`${artifacts}/rc-smoke-result.json`, JSON.stringify(result, null, 2))
}

