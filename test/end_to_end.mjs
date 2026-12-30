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

const PORT = 51899
const CLOUD = 51898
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
let refuse = false
const cloud = https.createServer({ key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')), maxVersion: 'TLSv1.2' }, async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const json = body ? JSON.parse(body) : null
  const answer = (value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)) }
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
await new Promise((done) => cloud.listen(CLOUD, done))

// ---- The bridge ----
writeFileSync(join(dir, 'config.json'), JSON.stringify({
  name: 'Hearth Test', port: PORT, state: join(dir, 'state.json'), ca_file: join(dir, 'cert.pem'),
  plugins: [{ plugin: 'comfort', settings: { username: 'test@example.com', password: 'pretend "password"', url: `https://localhost:${CLOUD}/v3` } }],
}), { mode: 0o600 })
let bridge
let log = ''
async function start() {
  log = ''
  bridge = spawn(binary, [join(dir, 'config.json')])
  bridge.stderr.on('data', (d) => { log += d; if (process.env.VERBOSE) process.stderr.write(d) })
  bridge.on('exit', (code, signal) => { bridge.ended = { code, signal } })
  await until(() => log.includes('listening on port'), 'the bridge listens')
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
const memory = () => Number(execFileSync('ps', ['-o', 'rss=', '-p', bridge.pid]).toString()) / 1024
process.on('exit', () => bridge?.kill('SIGKILL'))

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

const home = (await phone.getAccessories()).accessories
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
await phone.setCharacteristics({ [ACTIVE]: 1, [TARGET]: 1, [HEAT]: 22.5 })
assert.deepEqual(await read(ACTIVE, HEAT), { [ACTIVE]: 1, [HEAT]: 22.5 })
await until(() => commands.length === 1, 'the cloud gets the command')
assert.deepEqual(commands[0], { deviceSerial: 'SER1', commands: { operationMode: 'heat', spHeat: 22.5 } })
await until(() => events.some((e) => `${e.aid}.${e.iid}` === ACTIVE && e.value === 1), 'the other phone hears')
await until(() => events.some((e) => `${e.aid}.${e.iid}` === NOW && e.value === 2), 'and that it is heating')
step('turns the unit on in one command and tells other phones')

for (const x of [20, 40, 60, 80]) await phone.setCharacteristics({ [at(fan, '29')]: x })
await until(() => commands.length === 2, 'one fan command')
await sleep(1000)
assert.equal(commands.length, 2)
assert.deepEqual(commands[1].commands, { fanSpeed: 'powerful' })
step('sends only the last of a run of slider moves')

refuse = true
await phone.setCharacteristics({ [HEAT]: 25 })
await until(async () => (await read(HEAT))[HEAT] === 22.5, 'the old temperature returns')
refuse = false
step('takes back a change the cloud refused')

const out = await phone.setCharacteristics({ [HEAT]: 90 }).catch((e) => e)
assert.match(JSON.stringify(out.body ?? out), /-70410/)
assert.equal((await read(HEAT))[HEAT], 22.5)
step('refuses a temperature out of range')

unit.roomTemp = 23
await until(() => events.some((e) => `${e.aid}.${e.iid}` === ROOM && e.value === 23), 'a change made elsewhere arrives', 45)
step('passes on changes made elsewhere')

const raw = (bytes) => new Promise((done) => {
  const s = net.connect(PORT, '127.0.0.1', () => s.write(bytes))
  let got = ''
  s.on('data', (d) => { got += d })
  s.on('error', () => done(got)); s.on('close', () => done(got))
  setTimeout(() => s.destroy(), 300)
})
assert.match(await raw('GET /accessories HTTP/1.1\r\nHost: x\r\n\r\n'), /^HTTP\/1.1 470/)
assert.match(await raw('PUT /characteristics HTTP/1.1\r\nHost: x\r\nContent-Length: 2\r\n\r\n{}'), /^HTTP\/1.1 470/)
step('tells strangers nothing')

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

await back.removePairing(back.pairingProtocol?.iOSDevicePairingID ?? Buffer.from(pairing.iOSDevicePairingID, 'hex'))
await until(() => log.includes('unpaired from HomeKit'), 'it is unpaired')
assert.ok(await discover(1), 'Bonjour invites pairing again')
step('can be unpaired')
console.log(`    memory in use: ${memory().toFixed(1)} MB`)
await stop()
step('stops cleanly')
process.exit(0)
