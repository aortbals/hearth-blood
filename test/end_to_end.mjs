// Runs the real binary against a pretend Comfort cloud and an independent HomeKit controller.
//
//   blood build -o hearth && cd test && npm install && npm test
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { HttpClient, IPDiscovery } from 'hap-controller'

// Uses PORT and the two below it, or the next three that are free, so two runs can share a machine.
const free = (port) => new Promise((done) => {
  const probe = net.createServer().once('error', () => done(false)).listen(port, () => probe.close(() => done(true)))
})
let PORT = Number(process.env.PORT ?? 51899)
while (!(await Promise.all([PORT, PORT - 1, PORT - 2].map(free))).every(Boolean)) PORT += 10
const CLOUD = PORT - 1
const WEB = PORT - 2
const dir = mkdtempSync(join(tmpdir(), 'hearth-'))
const binary = process.env.HEARTH ?? new URL('../hearth', import.meta.url).pathname
const step = (text) => console.log(`ok  ${text}`)

// ---- The pretend cloud ----
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2',
  '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' })
const unit = { deviceSerial: 'SER1', roomTemp: 21.5, spHeat: 20, spCool: 24, power: 0, operationMode: 'off', previousOperationMode: 'heat', connected: true, humidity: null }
const extra = { fanSpeed: 'auto', airDirection: 'auto', modelNumber: 'MSZ-FX12NL', displayConfig: { standby: false } }
const commands = []
let logins = 0
let calls = 0
let refuse = false
let down = false
const cloud = https.createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')), maxVersion: 'TLSv1.2' }, async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const json = body ? JSON.parse(body) : null
  const answer = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) }
  calls++
  if (down) return answer({ error: 'maintenance' }, 503)
  const path = req.url.replace(/^\/v3/, '')
  if (path === '/login') { logins++; assert.equal(json.password, 'pretend "password"'); return answer({ token: { access: 'a', refresh: 'r' } }) }
  if (req.headers.authorization !== 'Bearer a') return answer({ error: 'unauthorized' }, 401)
  if (path === '/sites') return answer([{ id: 'site', name: 'Home' }])
  if (path === '/sites/site/zones') return answer([{ id: 'zone', name: 'Office', adapter: unit }])
  if (path === '/devices/SER1/profile') return answer([{ hasModeHeat: true, hasVaneSwing: true, minimumSetPoints: { heat: 10, cool: 16, auto: 16 }, maximumSetPoints: { heat: 31, cool: 31, auto: 31 } }])
  if (path === '/devices/SER1') return answer({ ...unit, ...extra })
  if (path === '/devices/send-command') {
    if (refuse) return answer({ error: 'no' }, 400)
    commands.push(json)
    const { fanSpeed, airDirection, ...rest } = json.commands
    Object.assign(unit, rest)
    if (fanSpeed) extra.fanSpeed = fanSpeed
    if (airDirection) extra.airDirection = airDirection
    if (rest.operationMode) unit.power = rest.operationMode === 'off' ? 0 : 1
    return answer({ devices: ['SER1'] })
  }
  answer({}, 404)
})
await new Promise((done) => cloud.listen(0, '127.0.0.1', done))
// Mitsubishi's servers hang up without TLS's goodbye. This does the same to every other connection:
// it passes everything on except alerts, which are records of type 21.
let connections = 0
const wire = net.createServer((phone) => {
  const rude = connections++ % 2 === 0
  const inner = net.connect(cloud.address().port, '127.0.0.1')
  for (const side of [phone, inner]) side.on('error', () => { phone.destroy(); inner.destroy() })
  phone.pipe(inner)
  if (!rude) return inner.pipe(phone)
  let held = Buffer.alloc(0)
  inner.on('data', (part) => {
    held = Buffer.concat([held, part])
    while (held.length >= 5 && held.length >= 5 + held.readUInt16BE(3)) {
      const size = 5 + held.readUInt16BE(3)
      if (held[0] !== 21) phone.write(held.subarray(0, size))
      held = held.subarray(size)
    }
  })
  inner.on('end', () => phone.end())
})
await new Promise((done) => wire.listen(CLOUD, done))

// ---- The bridge ----
writeFileSync(join(dir, 'config.json'), JSON.stringify({
  name: 'Hearth Test', port: PORT, web_port: WEB, state: join(dir, 'state.json'), ca_file: join(dir, 'cert.pem'),
  plugins: [{ plugin: 'comfort', settings: { username: 'test@example.com', password: 'pretend "password"', url: `https://localhost:${CLOUD}/v3` } }],
}), { mode: 0o600 })
let bridge
let log = ''
async function start(ready = 'listening on port') {
  log = ''
  bridge = spawn(binary, ['run', '--config', join(dir, 'config.json')])
  bridge.stderr.on('data', (d) => { log += d; if (process.env.VERBOSE) process.stderr.write(d) })
  bridge.on('exit', (code, signal) => { bridge.ended = { code, signal } })
  await until(() => log.includes(ready), 'the bridge listens')
}
async function stop() {
  bridge.kill('SIGTERM')
  await until(() => bridge.ended, 'the bridge stops')
  assert.deepEqual(bridge.ended, { code: 0, signal: null })
}
async function until(check, what, seconds = 20) {
  for (let i = 0; i < seconds * 20; i++) { if (await check()) return; await sleep(50) }
  throw new Error(`timed out: ${what}\n${log}`)
}
// The command line, as an agent would use it.
const run = (args, input = '') => new Promise((done) => {
  const p = spawn(binary, [...args, '--json', '--config', join(dir, 'config.json')])
  let out = ''
  p.stdout.on('data', (d) => { out += d })
  p.on('close', (status) => done({ status, json: JSON.parse(out) }))
  p.stdin.end(input)
})
const cli = async (args, input) => { const r = await run(args, input); assert.equal(r.status, 0, JSON.stringify(r.json)); return r.json }
const memory = () => Number(execFileSync('ps', ['-o', 'rss=', '-p', bridge.pid]).toString()) / 1024
process.on('exit', () => bridge?.kill('SIGKILL'))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1))

await start()
const code = log.match(/code (\d{3}-\d\d-\d{3})/)[1]
const id = JSON.parse(readFileSync(join(dir, 'state.json'))).identity.id
assert.equal(statSync(join(dir, 'state.json')).mode & 0o777, 0o600)
step('starts, and keeps its state private')

async function discover(wanted) {
  const discovery = new IPDiscovery()
  const found = new Promise((done) => {
    const look = (s) => { if (s.id === id && s.sf === wanted) done(s) }
    discovery.on('serviceUp', look)
    discovery.on('serviceChanged', look)
  })
  discovery.start()
  const service = await Promise.race([found, sleep(15000).then(() => null)])
  discovery.stop()
  return service
}
const service = await discover(1)
assert.ok(service, 'Bonjour announces an unpaired bridge')
assert.equal(service.port, PORT)
assert.equal(service.ci, 2)
step(`found by Bonjour at ${service.address}`)

const client = (data) => new HttpClient(id, '127.0.0.1', PORT, data, { usePersistentConnections: true })
await assert.rejects(client().pairSetup(code.replace(/\d$/, (d) => String((Number(d) + 1) % 10))))
step('refuses a wrong setup code')
const phone = client()
await phone.pairSetup(code)
const pairing = phone.getLongTermData()
step('pairs with the right one')
assert.ok(await discover(0), 'Bonjour stops inviting pairing')
step('Bonjour says it is paired')
await assert.rejects(client().pairSetup(code))
step('refuses a second pairing')

// A new bridge opens before its plugins have answered, so the units may take a moment.
let home
await until(async () => (home = (await phone.getAccessories()).accessories).length > 1, 'the units appear')
assert.equal(home.length, 3)
assert.ok(home.every((a) => a.services.some((s) => s.type.replace(/^0+/, '').startsWith('3E'))))
const find = (aid, type) => home.find((a) => a.aid === aid).services.flatMap((s) => s.characteristics).find((c) => c.type.replace(/^0+/, '').split('-')[0] === type)
const [climate, fan] = home.slice(1).map((a) => a.aid)
const at = (aid, type) => `${aid}.${find(aid, type).iid}`
const ACTIVE = at(climate, 'B0'), TARGET = at(climate, 'B2'), HEAT = at(climate, '12'), NOW = at(climate, 'B1'), ROOM = at(climate, '11')
assert.equal(find(climate, '11').value, 21.5)
assert.equal(find(climate, 'B0').value, 0)
assert.equal(find(climate, '12').minValue, 10)
step('lists the heater-cooler and its fan')

const read = async (...ids) => Object.fromEntries((await phone.getCharacteristics(ids)).characteristics.map((c) => [`${c.aid}.${c.iid}`, c.value]))
const other = client(pairing)
const events = []
other.on('event', (e) => events.push(...e.characteristics))
await other.subscribeCharacteristics([ACTIVE, HEAT, ROOM, NOW])
await phone.setCharacteristics({ [ACTIVE]: 1, [TARGET]: 1, [HEAT]: 23.5 })
assert.deepEqual(await read(ACTIVE, HEAT), { [ACTIVE]: 1, [HEAT]: 23.5 })
await until(() => commands.length === 1, 'the cloud gets the command')
assert.deepEqual(commands[0], { deviceSerial: 'SER1', commands: { operationMode: 'heat', spHeat: 23.5 } })
await until(() => events.some((e) => `${e.aid}.${e.iid}` === ACTIVE && e.value === 1), 'the other phone hears')
await until(() => events.some((e) => `${e.aid}.${e.iid}` === NOW && e.value === 2), 'and that it is heating')
step('turns the unit on in one command and tells other phones')

for (const x of [20, 40, 60, 80]) await phone.setCharacteristics({ [at(fan, '29')]: x })
await until(() => commands.length === 2, 'one fan command')
await sleep(1000)
assert.equal(commands.length, 2)
assert.deepEqual(commands[1].commands, { fanSpeed: 'powerful' })
step('sends only the last of a run of slider moves')

if (process.env.DEMO) {
  console.log(`\nDashboard, with fake devices (Ctrl-C to stop):\n${(await cli(['link'])).url.replace(/\/\/[\d.]+/, '//localhost')}`)
  await new Promise(() => {})
}

refuse = true
await phone.setCharacteristics({ [HEAT]: 25 })
await until(async () => (await read(HEAT))[HEAT] === 23.5, 'the old temperature returns')
refuse = false
step('takes back a change the cloud refused')

const out = await phone.setCharacteristics({ [HEAT]: 90 }).catch((e) => e)
assert.match(JSON.stringify(out.body ?? out), /-70410/)
assert.equal((await read(HEAT))[HEAT], 23.5)
step('refuses a temperature out of range')

await sleep(4000)
const idle = calls
await sleep(32_000)
assert.equal(calls, idle)
step('leaves the cloud alone while nobody is looking')

unit.connected = false
await Promise.all([1, 2, 3].map(() => phone.getCharacteristics([ROOM])))
await until(async () => (await phone.getCharacteristics([ROOM])).characteristics[0].status === -70402, 'opening the Home app finds the unit gone', 5)
assert.equal(calls, idle + 1)
unit.connected = true
unit.roomTemp = 23
const gone = commands.length
await phone.setCharacteristics({ [HEAT]: 22 })
await until(() => commands.length > gone, 'an automation still reaches a unit last seen out of reach')
await until(() => events.some((e) => `${e.aid}.${e.iid}` === ROOM && e.value === 23), 'it is back, with changes made elsewhere', 15)
step('looks when a phone asks, once, and still sends changes to a unit it could not see')

const raw = (bytes, port = PORT) => new Promise((done) => {
  const s = net.connect(port, '127.0.0.1', () => s.write(bytes))
  let got = ''
  s.on('data', (d) => { got += d })
  s.on('error', () => done(got)); s.on('close', () => done(got))
  setTimeout(() => s.destroy(), 300)
})
assert.match(await raw('GET /accessories HTTP/1.1\r\nHost: x\r\n\r\n'), /^HTTP\/1.1 470/)
assert.match(await raw('PUT /characteristics HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}'), /^HTTP\/1.1 470/)
step('tells strangers nothing')

const base = `http://127.0.0.1:${WEB}`
let cookie = ''
const api = async (method, path, body, headers = { 'X-Hearth': '1' }) => {
  const r = await fetch(`${base}/api/${path}`, { method, headers: { ...headers, cookie }, body: body && JSON.stringify(body) })
  return { status: r.status, json: await r.json(), cookie: r.headers.get('set-cookie') }
}
for (const [path, type] of [['/', 'text/html'], ['/app.css', 'text/css'], ['/app.js', 'text/javascript'], ['/docs.html', 'text/html']]) {
  const r = await fetch(base + path)
  assert.equal(r.status, 200)
  assert.ok(r.headers.get('content-type').startsWith(type))
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'.*script-src 'self'/)
}
const everyAction = [['GET', 'status'], ['GET', 'settings'], ['GET', 'activity'], ['POST', 'write'], ['PUT', 'settings'], ['POST', 'restart'], ['POST', 'unpair'], ['POST', 'link'], ['POST', 'sign-out-all'], ['PUT', 'plugins/comfort'], ['DELETE', 'plugins/comfort']]
for (const [method, path] of everyAction) assert.equal((await api(method, path, method === 'GET' ? undefined : {})).status, 401, path)
assert.equal((await api('POST', 'sign-in', { link: '0'.repeat(32) })).status, 400)
assert.equal((await api('POST', 'sign-in', {})).status, 400)
const newLink = async () => (await cli(['link'])).url.match(/^http:\/\/[\d.]+:(\d+)\/#\/sign-in\/([0-9a-f]{32})$/)
const [, port, link] = await newLink()
assert.equal(Number(port), WEB)
const signIn = await api('POST', 'sign-in', { link })
assert.equal(signIn.status, 200)
assert.match(signIn.cookie, /HttpOnly; SameSite=Strict/)
assert.equal((await api('POST', 'sign-in', { link })).status, 400)
cookie = signIn.cookie.split(';')[0]
assert.ok(!log.includes(link))
step('signs a browser in with a link that works once, and nobody without one')

const status = async () => (await api('GET', 'status')).json
const shown = await status()
assert.equal(shown.paired, true)
assert.equal(shown.plugins[0].problem, '')
const office = shown.plugins[0].accessories[0], values = office.services[0].values
assert.equal(office.name, 'Office')
assert.equal(values['11'].value, 23)
const options = await api('GET', 'settings')
const everything = JSON.stringify([shown, options.json, (await api('GET', 'session')).json])
for (const secret of ['pretend', link, cookie.split('=')[1], JSON.parse(readFileSync(join(dir, 'state.json'))).token, JSON.parse(readFileSync(join(dir, 'state.json'))).identity.seed]) assert.ok(!everything.includes(secret))
assert.equal(options.json.plugins[0].fields.find((f) => f.key === 'password').set, true)
assert.equal((await api('POST', 'write', [{ aid: office.aid, iid: values.D.iid, value: 20 }], {})).status, 403)
assert.match(await raw('GET /api/status HTTP/1.1\r\nHost: x\r\n\r\n'), /^HTTP\/1.1 470/)
step('never shows a secret, and refuses requests from other sites')

events.length = 0
assert.equal((await api('POST', 'write', [{ aid: office.aid, iid: values['12'].iid, value: 21 }])).status, 404)
step('lets the dashboard show devices but not control them')

const sofar = commands.length
assert.equal((await cli(['set', 'office', 'heat-to=70F'])).name, 'Office')
await until(() => commands.length > sofar, 'the command line reaches the unit')
// The Comfort app keeps 70F as 21.5C. HomeKit is told a little less, so it shows 70 too.
assert.equal(commands.at(-1).commands.spHeat, 21.5)
await until(() => events.some((e) => `${e.aid}.${e.iid}` === HEAT && e.value === 21.3), 'phones hear of it')
assert.equal((await cli(['status'])).plugins[0].name, 'comfort')
assert.equal((await cli(['pair'])).code, code)
assert.match((await cli(['pair'])).link, /^X-HM:\/\/[0-9A-Z]{13}$/)
assert.equal((await api('GET', 'settings')).json.qr.length, 21)
for (const [args, why] of [[['set', 'Office', 'heat-to=99'], /did not accept/], [['set', 'Nowhere', 'mode=off'], /no device/], [['plugins', 'add', 'nope'], /no plugin/], [['unpair'], /--yes/], [['settings', 'set', 'port=80'], /1024/], [['settings', 'set', 'web_port=' + CLOUD], /in use/]]) {
  const r = await run(args)
  assert.equal(r.status, 1)
  assert.match(r.json.error, why)
}
assert.equal((await api('GET', 'settings')).json.name, 'Hearth Test')
const recent = (await cli(['activity'])).activity
assert.deepEqual(recent.filter((n) => n.type === '12').slice(-2).map((n) => [n.device, n.by, n.value]), [['Office', 'Apple Home', 22], ['Office', 'Command line', 21.1]])
assert.deepEqual((await api('GET', 'activity')).json.activity.length, recent.length)
assert.ok(recent.some((n) => n.by === 'Apple Home' && n.type === 'B0'))
const use = await cli(['status'])
assert.ok(use.memory > 1e6 && use.memory < 64e6, `${use.memory} bytes of memory`)
step('does the same from the command line, and explains refusals')

const connected = (await status()).phones
assert.ok(connected >= 2)
for (const port of [WEB, PORT]) {
  await Promise.all(Array.from({ length: 60 }, () => raw('GET /', port)))
  assert.equal((await status()).phones, connected)
}
assert.equal((await phone.getCharacteristics([ACTIVE])).characteristics[0].value, 1)
step('keeps phones connected through a crowd on either port')

const before = memory()
for (let round = 0; round < 10; round++) {
  await Promise.all(Array.from({ length: 40 }, () => {
    const junk = Buffer.from(Array.from({ length: 1 + Math.random() * 600 }, () => Math.random() * 256))
    const heads = ['', 'POST /pair-setup HTTP/1.1\r\nContent-Length: 40\r\n\r\n', 'POST /pair-verify HTTP/1.1\r\nContent-Length: 40\r\n\r\n']
    return raw(Buffer.concat([Buffer.from(heads[Math.floor(Math.random() * 3)]), junk]))
  }))
}
assert.equal(bridge.ended, undefined, `the bridge survives\n${log}`)
const again = client(pairing)
assert.equal((await again.getCharacteristics([ACTIVE])).characteristics[0].value, 1)
step(`survives 400 junk connections (memory ${before.toFixed(1)} MB before, ${memory().toFixed(1)} MB after)`)

const seen = logins
await stop()
await start()
assert.ok(!log.includes('not paired'))
const back = client(pairing)
const same = (await back.getAccessories()).accessories
assert.deepEqual(same.map((a) => a.aid), home.map((a) => a.aid))
assert.equal(logins, seen + 1)
step('keeps its pairing and identifiers across a restart')

await cli(['settings', 'set', 'name=Renamed'])
assert.equal((await status()).name, 'Renamed')
await until(() => log.includes('restarting') && log.split('listening on port').length > 2, 'it listens again')
assert.equal((await client(pairing).getCharacteristics([ACTIVE])).characteristics[0].value, 1)
await cli(['plugins', 'set', 'comfort', 'username=new@example.com'])
const saved = JSON.parse(readFileSync(join(dir, 'config.json')))
assert.deepEqual(saved.plugins[0].settings, { username: 'new@example.com', password: 'pretend "password"', url: `https://localhost:${CLOUD}/v3` })
assert.equal(statSync(join(dir, 'config.json')).mode & 0o777, 0o600)
assert.equal((await api('GET', 'status')).status, 200)
step('changes settings by restarting itself, keeping the pairing, sign-ins, other settings and secrets')

const second = (await api('POST', 'link')).json.url.split('/').at(-1)
await cli(['sign-out-all'])
assert.equal((await api('GET', 'status')).status, 401)
assert.equal((await api('POST', 'sign-in', { link: second })).status, 400)
cookie = (await api('POST', 'sign-in', { link: (await newLink())[2] })).cookie.split(';')[0]
step('signs every browser out, and cancels unused links')

down = true
await stop()
await start('dashboard: ')
await until(async () => (await status()).plugins[0].problem.includes('503'), 'the page says what is wrong')
assert.equal((await status()).open, false)
await assert.rejects(new Promise((done, fail) => net.connect(PORT, '127.0.0.1', done).on('error', fail)))
down = false
step('stays closed to HomeKit when it restarts during an outage, and says why')
await until(() => log.includes('listening on port'), 'it recovers by itself', 45)
step('recovers when the cloud does')

assert.equal((await cli(['plugins', 'remove', 'comfort'])).ok, true)
assert.deepEqual((await status()).plugins, [])
// Without certificates the new plugin gives up before it connects, so no test reaches the real cloud.
await stop()
writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, 'config.json'))), ca_file: '/nowhere' }), { mode: 0o600 })
await start()
assert.match((await run(['plugins', 'add', 'comfort', 'username=test@example.com'])).json.error, /Password is missing/)
await cli(['plugins', 'add', 'comfort', 'username=test@example.com', 'password=-'], 'pretend "password"\n')
assert.equal(JSON.parse(readFileSync(join(dir, 'config.json'))).plugins[0].settings.password, 'pretend "password"')
await until(async () => (await status()).plugins[0].problem.includes('CA certificate'), 'the plugin runs')
await cli(['plugins', 'remove', 'comfort'])
step('removes and adds a plugin')
await until(() => log.trimEnd().endsWith(`listening on port ${PORT}`), 'HomeKit opens again')

await client(pairing).removePairing(back.pairingProtocol?.iOSDevicePairingID ?? Buffer.from(pairing.iOSDevicePairingID, 'hex'))
await until(() => log.includes('unpaired from HomeKit'), 'it is unpaired')
assert.ok(await discover(1), 'Bonjour invites pairing again')
step('can be unpaired')
console.log(`    memory in use: ${memory().toFixed(1)} MB`)
await stop()
step('stops cleanly')
process.exit(0)
