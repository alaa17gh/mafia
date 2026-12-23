// Plays a whole 5-player game in 5 phone-sized browsers against a running
// Worker (npx wrangler dev) and saves screenshots of every screen.
//   node tests/ui.e2e.mjs /tmp/shots   (needs playwright-core and a Chromium at /tmp/chromium)
import { chromium } from '/tmp/pw/node_modules/playwright-core/index.mjs'
import fs from 'node:fs'

const OUT = process.argv[2] || '/tmp/shots'
fs.mkdirSync(OUT, { recursive: true })
const BASE = process.argv[3] || 'http://127.0.0.1:8787/'
const browser = await chromium.launch({
  executablePath: '/tmp/chromium',
  args: ['--no-sandbox', '--no-zygote', '--disable-setuid-sandbox', '--in-process-gpu', '--use-gl=angle', '--use-angle=swiftshader', '--lang=ar'],
})
const names = ['علي', 'حسن', 'زينب', 'مريم', 'كرار']
const pages = []
for (const n of names) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar' })
  const page = await ctx.newPage()
  page.on('dialog', (d) => d.accept())
  page.on('pageerror', (e) => console.log('PAGEERROR', n, e.message))
  pages.push(page)
}
const shot = (p, name, full = false) => p.screenshot({ path: `${OUT}/${name}.png`, fullPage: full })
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const rpc = async (fn, args) => {
  const r = await fetch(`${BASE}api/${fn}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) })
  return (await r.json()).data
}
const closeAnnouncements = async (p) => {
  for (let i = 0; i < 6; i++) {
    const a = p.locator('.announce')
    if (!(await a.count())) return
    await a.click().catch(() => {})
    await wait(250)
  }
}

const [host, ...rest] = pages
await host.goto(BASE)
await host.waitForLoadState('networkidle').catch(() => {})
await wait(800)
await shot(host, '01-home')
await host.getByLabel('اسمك').fill(names[0])
await host.getByText('افتح غرفة جديدة').click()
await host.waitForURL(/#\/r\/\d{4}/)
const code = host.url().match(/r\/(\d{4})/)[1]
console.log('room', code)

for (let i = 0; i < rest.length; i++) {
  const p = rest[i]
  await p.goto(`${BASE}#/r/${code}`)
  await p.getByLabel('اسمك').fill(names[i + 1])
  if (i === 0) await shot(p, '02-join-by-link')
  await p.getByRole('button', { name: 'ادخل' }).click()
  await p.waitForSelector('.table')
}
await wait(1500)
await shot(host, '03-lobby-host', true)
await shot(rest[0], '04-lobby-guest')
// 5 players: switch the bettor off
await host.getByRole('group', { name: 'عدد المراهن' }).getByRole('button', { name: 'أقل' }).click()
await wait(1200)
await shot(host, '04b-lobby-counts', true)
const guestCount = await rest[1].getByRole('group', { name: 'عدد المراهن' }).locator('span').textContent()
if (guestCount !== '٠') throw new Error('guest did not see the bettor count change: ' + guestCount)
await host.getByRole('button', { name: 'ابدي اللعبة' }).click()
await wait(1500)

// learn roles (test only)
const roles = {}
for (const p of pages) {
  const token = await p.evaluate(() => localStorage.getItem('mafia:token'))
  const s = await rpc('get_state', { code, token })
  roles[s.me.role] = { p, id: s.me.id, name: s.me.name }
}
console.log(Object.fromEntries(Object.entries(roles).map(([r, v]) => [r, v.name])))

await shot(roles.mafia.p, '05-reveal-facedown')
for (const p of pages) {
  await p.locator('.card.big').click()
}
await wait(900)
await shot(roles.mafia.p, '06-reveal-mafia')
await shot(roles.godfather.p, '07-reveal-godfather')
for (const p of pages) await p.getByRole('button', { name: 'حفظت دوري' }).click()
for (const p of pages) await closeAnnouncements(p)

// night: mafia picks the detective
const seat = (p, name) => p.locator('.seat', { hasText: name })
await seat(roles.mafia.p, roles.detective.name).click()
await shot(roles.mafia.p, '08-night-mafia-picking')
await roles.mafia.p.getByRole('button', { name: 'تأكيد' }).click()
await wait(1500)
await shot(roles.godfather.p, '09-night-godfather-sees-kill')
await shot(roles.citizen?.p || roles.jester.p, '10-night-sleeping')
await roles.godfather.p.getByRole('tab', { name: /المافيا/ }).click()
await roles.godfather.p.getByLabel('رسالة').fill('المحقق خطر، اقتلوه')
await roles.godfather.p.getByRole('button', { name: 'إرسال' }).click()
await wait(1500)
await roles.mafia.p.getByRole('tab', { name: /المافيا/ }).click()
await shot(roles.mafia.p, '11-mafia-chat', true)

// doctor saves the detective; detective checks the godfather
await seat(roles.doctor.p, roles.detective.name).click()
await roles.doctor.p.getByRole('button', { name: 'تأكيد' }).click()
await seat(roles.detective.p, roles.godfather.name).click()
await roles.detective.p.getByRole('button', { name: 'تأكيد' }).click()
await wait(1500)
await shot(roles.detective.p, '12-detective-private-result')
await shot(host, '13-morning-announcement')
for (const p of pages) await closeAnnouncements(p)
await wait(300)
await shot(host, '14-day', true)

// day → vote, everyone votes the jester
await host.getByRole('button', { name: 'ابدي التصويت' }).click()
await wait(1500)
for (const p of pages) await closeAnnouncements(p)
const voters = pages.filter((p) => p !== roles.jester.p)
for (const p of voters.slice(0, 2)) {
  await seat(p, roles.jester.name).click()
  await p.getByRole('button', { name: 'صوّت', exact: true }).click()
}
await wait(1500)
await shot(roles.jester.p, '15-vote-in-progress')
for (const p of voters.slice(2)) {
  await seat(p, roles.jester.name).click()
  await p.getByRole('button', { name: 'صوّت', exact: true }).click()
}
await roles.jester.p.getByRole('button', { name: 'امتنع' }).click()
await wait(1500)
await shot(host, '16-jester-announcement')
for (const p of pages) await closeAnnouncements(p)
await wait(500)
await shot(host, '17-end-screen', true)
console.log('done')
await browser.close()
