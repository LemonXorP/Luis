// The renderer supplies a fingerprint of the fully composited, clean frame it actually
// presented. An optional image handle must point to an immutable snapshot of that frame.
const nonempty = value => typeof value === 'string' && value.length > 0

function requireStrings(object, fields) {
  for (const field of fields) {
    if (!nonempty(object?.[field])) throw new TypeError(`Expected a nonempty ${field}`)
  }
}

function sameEntry(a, b) {
  return a && b && a.hash === b.hash && a.motion === b.motion
}

function receipt(job, state, reason = null) {
  return Object.freeze({
    id: job.id, state, reason, source: job.source, parent: job.parent,
    cacheKey: job.key, epoch: job.epoch, workOrder: job.workOrder,
  })
}

export class ContinuationPlayer {
  #frames = []
  #epoch = 0
  #jobs = new Map()
  #pending = null
  #playing = null
  #touching = false
  #seq = 0
  #options

  constructor(options) {
    requireStrings(options, ['instanceId', 'packageVersion', 'modelVersion', 'recipeVersion', 'outputProfile'])
    requireStrings(options.exitAnchor, ['hash', 'motion'])
    this.#options = {
      cache: new Map(), now: () => performance.now(), historySize: 12,
      ...options, exitAnchor: Object.freeze({...options.exitAnchor}),
    }
    if (!Number.isInteger(this.#options.historySize) || this.#options.historySize < 1) {
      throw new RangeError('historySize must be a positive integer')
    }
  }

  recordPresented(frame) {
    requireStrings(frame, ['hash', 'motion', 'sourceId'])
    if (frame.clean !== true) throw new TypeError('Only clean presented frames may be recorded')
    if (!Number.isFinite(frame.presentedAt) || !Number.isFinite(frame.pts)) {
      throw new TypeError('presentedAt and pts must be finite')
    }
    if (frame.presentedAt < (this.#frames.at(-1)?.presentedAt ?? -Infinity)) {
      throw new RangeError('Record frames in presentation order')
    }
    const observed = Object.freeze({...frame, seq: ++this.#seq})
    this.#frames.push(observed)
    if (this.#frames.length > this.#options.historySize) this.#frames.shift()
    return observed
  }

  // Package version identifies the character master. Scope keys to the instance so a
  // personalized reaction cannot leak to another instance using a shared cache.
  keyFor(frame, action) {
    requireStrings(frame, ['hash', 'motion'])
    if (!nonempty(action)) throw new TypeError('Expected an action')
    const o = this.#options
    return JSON.stringify([
      'luis.continuation.v1', o.instanceId, o.packageVersion, frame.hash, frame.motion,
      action, o.modelVersion, o.recipeVersion, o.outputProfile, o.exitAnchor.hash, o.exitAnchor.motion,
    ])
  }

  request({id, action, receivedAt, occurredAt = receivedAt, ttlMs, online = true}) {
    requireStrings({id, action}, ['id', 'action'])
    if (!Number.isFinite(receivedAt) || !Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 2147483647) {
      throw new RangeError('An event needs a monotonic timestamp and a positive finite TTL within timer range')
    }
    const now = this.#options.now()
    if (receivedAt > now || !Number.isFinite(occurredAt) || occurredAt > receivedAt) {
      throw new RangeError('Require occurrence <= receipt <= now on the renderer clock')
    }
    // Keep event IDs across retries through their original validity window. Replays must
    // preserve the event envelope (including its timestamp and TTL).
    for (const [key, job] of this.#jobs) {
      if (job !== this.#pending && job !== this.#playing && job.expiresAt <= now) this.#jobs.delete(key)
    }
    const existing = this.#jobs.get(id)
    if (existing) return existing.result ? Promise.resolve(existing.result) : existing.promise

    // At equal clock times, choose the highest presentation sequence already recorded
    // when request is called. Earlier device timestamps never snap forward in history.
    const parent = this.#frames.findLast(frame => frame.presentedAt <= occurredAt) ?? null
    const job = {
      id, action, parent, source: null, key: parent && this.keyFor(parent, action),
      epoch: this.#epoch, expiresAt: receivedAt + ttlMs, controller: new AbortController(),
    }
    const o = this.#options
    job.workOrder = parent && Object.freeze({
      schema: 'luis.continuation.request.v1', eventId: id, action, occurredAt, receivedAt,
      clock: 'renderer-monotonic-ms', ttlMs, remainingBudgetMsAtDispatch: Math.max(0,job.expiresAt-now),
      expiresAt: job.expiresAt, instanceId: o.instanceId, packageVersion: o.packageVersion,
      parent: Object.freeze({
        hash: parent.hash, motion: parent.motion, presentSeq: parent.seq,
        presentedAt: parent.presentedAt, pts: parent.pts, sourceId: parent.sourceId,
      }),
      exitAnchor: o.exitAnchor, modelVersion: o.modelVersion, recipeVersion: o.recipeVersion,
      outputProfile: o.outputProfile, cacheKey: job.key,
    })
    job.promise = new Promise(resolve => { job.resolve = resolve })
    this.#jobs.set(id, job)
    if (job.expiresAt <= now) this.#skip(job, 'timeout')
    else if (!parent) this.#skip(job, 'no-parent-frame')
    else if (this.#touching) this.#skip(job, 'touch-active')
    else {
      if (this.#pending) this.#skip(this.#pending, 'superseded')
      job.epoch = ++this.#epoch
      this.#pending = job
      job.timer = setTimeout(() => this.#skip(job, 'timeout'), job.expiresAt - now)
      this.#prepare(job, online)
    }
    return job.promise
  }

  async #prepare(job, online) {
    try {
      const o = this.#options
      const context = Object.freeze({
        id: job.id, action: job.action, parent: job.parent, cacheKey: job.key,
        exitAnchor: o.exitAnchor, epoch: job.epoch, expiresAt: job.expiresAt,
        signal: job.controller.signal, workOrder: job.workOrder,
      })
      let clip
      if (o.cache.has(job.key)) {
        clip = o.cache.get(job.key)
        job.source = 'cache'
      } else {
        if (!online) return this.#skip(job, 'offline-miss')
        if (typeof o.generate !== 'function') return this.#skip(job, 'no-provider')
        job.source = 'provider'
        clip = await o.generate(context)
        if (!this.#canContinue(job)) return
      }
      if (clip == null) return this.#skip(job, 'no-clip')
      if (typeof o.verifyClip !== 'function') return this.#skip(job, 'no-verifier')
      // The adapter checks decoded endpoints against parent/exitAnchor, including motion.
      // A hash from the production manifest alone does not establish visual continuity.
      const verdict = await o.verifyClip(clip, context)
      if (!this.#canContinue(job)) return
      if (verdict?.entryOK !== true) return this.#skip(job, 'entry-rejected')
      if (verdict?.exitOK !== true) return this.#skip(job, 'exit-rejected')
      job.clip = clip
      if (job.source === 'provider') o.cache.set(job.key, clip)
      job.result = receipt(job, 'ready')
      job.resolve(job.result)
    } catch {
      if (this.#canContinue(job)) this.#skip(job, 'prepare-failed')
    }
  }

  #canContinue(job) {
    if (this.#pending !== job || job.epoch !== this.#epoch) return false
    if (this.#options.now() >= job.expiresAt) {
      this.#skip(job, 'timeout')
      return false
    }
    return true
  }

  #skip(job, reason) {
    clearTimeout(job.timer)
    job.result = receipt(job, 'skipped', reason)
    if (job === this.#pending) this.#pending = null
    if (job === this.#playing) this.#playing = null
    job.clip = undefined
    job.controller.abort()
    job.resolve(job.result)
    return job.result
  }

  // Call immediately before presentation. A ready clip waits for the same pose AND
  // motion to return. This advances playback ownership; recordPresented is its evidence.
  takeReady(id) {
    const job = this.#jobs.get(id)
    if (!job) return {id, state: 'skipped', reason: 'unknown-event'}
    if (job.result?.state === 'playing') return job.result
    if (!this.#canContinue(job)) return job.result
    if (!job.clip) return receipt(job, 'pending')
    if (!sameEntry(this.#frames.at(-1), job.parent)) return receipt(job, 'waiting-entry')
    clearTimeout(job.timer) // The TTL governs starting a reaction, not its duration.
    if (this.#playing) this.#skip(this.#playing, 'superseded')
    this.#pending = null
    this.#playing = job
    job.startSeq = this.#seq
    job.result = Object.freeze({...receipt(job, 'playing'), clip: job.clip})
    return job.result
  }

  // Return ownership only after the approved exit of this exact playback was presented.
  finish(id) {
    const job = this.#jobs.get(id)
    if (!job) return {id, state: 'skipped', reason: 'unknown-event'}
    if (job.result?.state !== 'playing') return job.result ?? receipt(job, 'pending')
    const frame = this.#frames.at(-1)
    if (!sameEntry(frame, this.#options.exitAnchor) || frame.seq <= job.startSeq ||
        frame.sourceId !== id || frame.endOfClip !== true) return receipt(job, 'waiting-exit')
    this.#playing = null
    job.clip = undefined
    job.result = receipt(job, 'idle')
    return job.result
  }

  setTouching(touching) {
    if (typeof touching !== 'boolean') throw new TypeError('Expected boolean touch ownership')
    if (touching && !this.#touching) this.invalidate('touch-interrupt')
    this.#touching = touching
  }

  // On visibility/instance changes also discard previous presentation history. A new
  // instance or character package needs its own player with its own immutable options.
  invalidate(reason = 'invalidated', {clearFrames = false} = {}) {
    this.#epoch++
    if (this.#pending) this.#skip(this.#pending, reason)
    if (this.#playing) this.#skip(this.#playing, reason)
    if (clearFrames) this.#frames = []
  }
}
