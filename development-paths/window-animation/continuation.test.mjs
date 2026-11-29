import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {ContinuationPlayer} from './continuation.mjs'

// Deterministic one-pixel RGBA fixtures. They test the media-adapter contract without a
// generator, GPU, microphone or motion sensor. These bytes are lossless decoded frames.
const pixels = level => Uint8Array.of(level, level, level, 255)
const digest = rgba => createHash('sha256').update(rgba).digest('hex')
const idle = pixels(1)
const neutral = {hash: digest(idle), motion: 'still'}
const frame = (rgba, presentedAt, more = {}) => ({
  hash: digest(rgba), motion: 'still', pts: presentedAt, presentedAt,
  clean: true, sourceId: 'fixture', ...more,
})
const clip = (first = idle, last = idle) => ({first, last, inMotion: 'still', outMotion: 'still'})
const verifyClip = (media, {parent, exitAnchor}) => ({
  entryOK: digest(media.first) === parent.hash && media.inMotion === parent.motion,
  exitOK: digest(media.last) === exitAnchor.hash && media.outMotion === exitAnchor.motion,
})
function setup(extra = {}) {
  let time = 50
  const cache = new Map()
  const p = new ContinuationPlayer({
    instanceId: 'local-fixture', packageVersion: 'v1', modelVersion: 'none',
    recipeVersion: 'spec-01', outputProfile: 'rgba-test-1x1', exitAnchor: neutral,
    cache, now: () => time, verifyClip, ...extra,
  })
  const request = (id, more = {}) => p.request({id, action: 'voice.start', receivedAt: time, ttlMs: 200, ...more})
  return {p, cache, request, clock(t) { time = t }}
}

test('VAD backdating selects frame 17, tie picks last recorded presentSeq; work order serializes', async () => {
  const {p, request} = setup()
  p.recordPresented(frame(pixels(15), 15))
  p.recordPresented(frame(pixels(16), 17))
  const f17 = p.recordPresented(frame(pixels(17), 17, {image: () => 'not serializable'}))
  p.recordPresented(frame(pixels(18), 18))
  const r = await request('first', {occurredAt: 17})
  assert.equal(r.reason, 'no-provider')
  assert.equal(r.parent, f17)
  const order = JSON.parse(JSON.stringify(r.workOrder))
  assert.deepEqual(order.parent, {hash: digest(pixels(17)), motion: 'still', presentSeq: 3, presentedAt: 17, pts: 17, sourceId: 'fixture'})
  assert.equal(order.occurredAt, 17)
  assert.equal(order.receivedAt, 50)
  assert.equal(order.expiresAt, 250)
  assert.equal(order.clock, 'renderer-monotonic-ms')
  assert.equal(order.remainingBudgetMsAtDispatch, 200)
  assert.equal(p.takeReady('first').state, 'skipped')
})

test('missing history, dirty frames, reversed presentation order and invalid clocks', async () => {
  const {p, request} = setup({historySize: 1})
  p.recordPresented(frame(idle, 10))
  p.recordPresented(frame(idle, 20))
  assert.throws(() => p.recordPresented(frame(idle, 21, {clean: false})))
  assert.throws(() => p.recordPresented(frame(idle, 19)))
  assert.throws(() => request('future', {occurredAt: 52}))
  assert.equal((await request('old', {occurredAt: 10})).reason, 'no-parent-frame')
  p.invalidate('hidden', {clearFrames: true})
  assert.equal((await request('hidden')).reason, 'no-parent-frame')
})

test('offline hit permits playback; exit must be presented by this event', async () => {
  const {p, cache, request} = setup()
  const start = p.recordPresented(frame(idle, 10))
  cache.set(p.keyFor(start, 'voice.start'), clip())
  const ready = await request('e1', {online: false})
  assert.equal(ready.state, 'ready')
  assert.equal(ready.source, 'cache')
  assert.equal(p.takeReady('e1').state, 'playing')
  assert.equal(p.finish('e1').state, 'waiting-exit')
  p.recordPresented(frame(idle, 51, {sourceId: 'old', endOfClip: true}))
  assert.equal(p.finish('e1').state, 'waiting-exit')
  p.recordPresented(frame(pixels(2), 52, {sourceId: 'e1', endOfClip: true}))
  assert.equal(p.finish('e1').state, 'waiting-exit')
  p.recordPresented(frame(idle, 53, {sourceId: 'e1', endOfClip: true}))
  assert.equal(p.finish('e1').state, 'idle')
})

test('same pixels with different motion, package, recipe, model, action or instance have different keys', () => {
  const {p} = setup()
  const anchor = p.recordPresented(frame(idle, 49))
  const key = p.keyFor(anchor, 'voice.start')
  assert.notEqual(key, p.keyFor({...anchor, motion: 'up:2'}, 'voice.start'))
  assert.notEqual(key, p.keyFor(anchor, 'motion.shake'))
  for (const field of ['instanceId', 'packageVersion', 'modelVersion', 'recipeVersion', 'outputProfile']) {
    const other = setup({[field]: 'different'})
    assert.notEqual(key, other.p.keyFor(anchor, 'voice.start'))
  }
})

test('wait for the exact on-screen phase before handing a ready clip to the renderer', async () => {
  const {p, request, cache, clock} = setup()
  const parent = p.recordPresented(frame(idle, 40))
  cache.set(p.keyFor(parent, 'voice.start'), clip())
  p.recordPresented(frame(pixels(2), 46))
  await request('late', {occurredAt: 44})
  assert.equal(p.takeReady('late').state, 'waiting-entry')
  p.recordPresented(frame(idle, 52, {motion: 'down'}))
  assert.equal(p.takeReady('late').state, 'waiting-entry')
  clock(60)
  p.recordPresented(frame(idle, 60))
  assert.equal(p.takeReady('late').state, 'playing')
  p.invalidate()
})

test('offline and no-provider misses cannot play a generated result', async () => {
  let calls = 0
  const {p, request} = setup({generate: () => { calls++; return clip() }})
  p.recordPresented(frame(idle, 40))
  assert.equal((await request('offline', {online: false})).reason, 'offline-miss')
  assert.equal(p.takeReady('offline').state, 'skipped')
  assert.equal(calls, 0)
  const noModel = setup()
  noModel.p.recordPresented(frame(idle, 40))
  const missing = await noModel.request('no-model')
  assert.equal(missing.reason, 'no-provider')
  assert.equal(missing.source, null)
})

test('idempotent requests share production; a newer event rejects out-of-order completion', async () => {
  const waiters = new Map()
  const {p, request, cache} = setup({generate: context => new Promise(resolve => {
    waiters.set(context.id, {resolve, signal: context.signal})
  })})
  p.recordPresented(frame(idle, 30))
  const first = request('one')
  const same = request('one')
  assert.equal(first, same)
  const next = request('two', {action: 'motion.shake'})
  assert.equal((await first).reason, 'superseded')
  assert.equal(waiters.get('one').signal.aborted, true)
  waiters.get('two').resolve(clip())
  assert.equal((await next).state, 'ready')
  waiters.get('one').resolve(clip())
  await Promise.resolve()
  assert.equal(p.takeReady('one').reason, 'superseded')
  assert.equal(cache.size, 1)
  assert.equal(p.takeReady('two').state, 'playing')
  assert.equal((await request('two')).state, 'playing')
  p.invalidate()
})

test('touch preempts a pending job and a new event still records the currently deformed parent', async () => {
  const {p, request, cache} = setup({generate: () => new Promise(() => {})})
  const f = p.recordPresented(frame(idle, 35))
  const pending = request('first')
  p.setTouching(true)
  assert.equal((await pending).reason, 'touch-interrupt')
  const deformed = p.recordPresented(frame(pixels(7), 45, {motion: 'rub-left'}))
  const busy = await request('during-touch')
  assert.equal(busy.reason, 'touch-active')
  assert.equal(busy.parent, deformed)
  p.setTouching(false)
  p.recordPresented(frame(idle, 50))
  cache.set(p.keyFor(f, 'voice.start'), clip())
  await request('waiting')
  p.setTouching(true)
  assert.equal(p.takeReady('waiting').reason, 'touch-interrupt')
  p.setTouching(false)
  assert.equal(p.takeReady('during-touch').reason, 'touch-active')
})

test('hung preparation times out, and a ready clip cannot start past its deadline', async () => {
  const {p, request, cache, clock} = setup({generate: () => new Promise(() => {})})
  const f = p.recordPresented(frame(idle, 35))
  assert.equal((await request('hung', {ttlMs: 10})).reason, 'timeout')
  cache.set(p.keyFor(f, 'voice.start'), clip())
  await request('prepared', {ttlMs: 10})
  clock(61)
  assert.equal(p.takeReady('prepared').reason, 'timeout')
  assert.equal((await request('expired', {receivedAt: 40, ttlMs: 5})).reason, 'timeout')
})

test('verify decoded entry and exit before cache or playback; damaged or unverified candidates cannot play', async () => {
  for (const [media, reason] of [
    [clip(pixels(2)), 'entry-rejected'],
    [clip(idle, pixels(2)), 'exit-rejected'],
    [{...clip(), outMotion: 'moving'}, 'exit-rejected'],
    [null, 'no-clip'],
  ]) {
    const {p, request, cache} = setup({generate: () => media})
    p.recordPresented(frame(idle, 35))
    assert.equal((await request('qc')).reason, reason)
    assert.equal(cache.size, 0)
  }
  const {p, request} = setup({generate: () => clip(), verifyClip: null})
  p.recordPresented(frame(idle, 35))
  assert.equal((await request('missing')).reason, 'no-verifier')
})

async function startFirstClip(options) {
  const s = setup(options)
  const rest = s.p.recordPresented(frame(idle, 30))
  s.cache.set(s.p.keyFor(rest, 'voice.start'), clip())
  await s.request('playing')
  assert.equal(s.p.takeReady('playing').state, 'playing')
  s.p.recordPresented(frame(pixels(8), 49, {sourceId: 'playing'}))
  return s
}

test('an offline miss or an absent generator during playback leaves the old owner free to finish', async () => {
  for (const online of [true, false]) {
    const {p, request} = await startFirstClip()
    const miss = await request('interrupt', {action: 'motion.shake', online})
    assert.equal(miss.reason, online ? 'no-provider' : 'offline-miss')
    assert.equal(miss.workOrder.parent.hash, digest(pixels(8)))
    p.recordPresented(frame(idle, 51, {sourceId: 'playing', endOfClip: true}))
    assert.equal(p.finish('playing').state, 'idle')
  }
})

test('the old clip can finish during generation; a late result still requires its original phase', async () => {
  let resolve
  const {p, request} = await startFirstClip({generate: () => new Promise(r => { resolve = r })})
  const preparing = request('second', {action: 'motion.shake'})
  p.recordPresented(frame(idle, 51, {sourceId: 'playing', endOfClip: true}))
  assert.equal(p.finish('playing').state, 'idle')
  resolve(clip(pixels(8)))
  assert.equal((await preparing).state, 'ready')
  assert.equal(p.takeReady('second').state, 'waiting-entry')
  p.invalidate()
})

test('a provider failure preserves playback; an exact verified replacement takes ownership once', async () => {
  const {p, request, cache} = await startFirstClip({generate: async () => { throw Error('fixture') }})
  assert.equal((await request('failed', {action: 'motion.shake'})).reason, 'prepare-failed')
  assert.equal(p.takeReady('playing').state, 'playing')
  cache.set(p.keyFor(frame(pixels(8), 49), 'motion.shake'), clip(pixels(8)))
  await request('replacement', {action: 'motion.shake'})
  assert.equal(p.takeReady('playing').state, 'playing')
  assert.equal(p.takeReady('replacement').state, 'playing')
  assert.equal(p.finish('playing').reason, 'superseded')
  p.recordPresented(frame(idle, 52, {sourceId: 'replacement', endOfClip: true}))
  assert.equal(p.finish('replacement').state, 'idle')
})
