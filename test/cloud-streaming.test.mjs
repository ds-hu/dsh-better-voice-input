/**
 * Shared cloud realtime session lifecycle: credentials, language checks, handshake/finish
 * timeouts, cumulative partials, final transcripts and teardown. Vendor wire formats are covered
 * by test/cloud-stream-<vendor>.test.mjs files; this file keeps the vendor-neutral contract
 * honest so a new adapter cannot invent its own failure semantics.
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { ProviderError } from '../packages/core/lib/http.js'
import { createCloudStreaming } from '../packages/cloud/lib/streaming/session.js'
import { createFakeTransport, startHarnessSession, testPcm, tick } from './support/cloud-stream-harness.mjs'

/**
 * @param {any} context - session context handed to the protocol.
 * @returns {any} a protocol that speaks a tiny JSON test format.
 */
function jsonProtocol(context) {
  return {
    url: () => 'wss://example.test/stream',
    headers: () => ({ authorization: 'Bearer test-key' }),
    open() {
      context.opened = 'open'
      context.emit.send(JSON.stringify({ type: 'open' }))
    },
    push(pcm) {
      context.pushedBytes = (context.pushedBytes ?? 0) + pcm.byteLength
      context.emit.send(pcm)
    },
    finish() {
      context.finished = true
      context.emit.send(JSON.stringify({ type: 'finish' }))
    },
    message(data) {
      if (typeof data !== 'string') throw new ProviderError('parse', 'test protocol expects text frames')
      const message = JSON.parse(data)
      if (typeof message.partial === 'string') context.emit.partial(message.partial)
      if (typeof message.final === 'string') context.emit.final(message.final)
      if (message.fail === true) context.emit.fail(new ProviderError('http', 'vendor rejection', { status: 400 }))
    },
  }
}

test('a live session relays audio, cumulative partials and the final transcript', async () => {
  const settingsSeen = []
  const { handle, transport } = await startHarnessSession((context) => {
    settingsSeen.push(context.settings)
    context.languageSeen = context.language
    return jsonProtocol(context)
  })
  assert.equal(transport.openedUrl, 'wss://example.test/stream')
  assert.deepEqual(transport.openedHeaders, { authorization: 'Bearer test-key' })
  assert.deepEqual(settingsSeen, [{}])
  assert.deepEqual(transport.sentText, ['{"type":"open"}'], 'open() frames go through the shared send channel')

  const first = await handle.push(testPcm(640))
  assert.equal(first.partial, '')
  transport.emitMessage(JSON.stringify({ partial: '你好' }))
  const second = await handle.push(testPcm(320))
  assert.equal(second.partial, '你好')
  assert.deepEqual(transport.sentBinary.map((chunk) => chunk.byteLength), [640, 320])

  const finishing = handle.finish()
  await tick()
  transport.emitMessage(JSON.stringify({ final: '你好，世界。' }))
  const result = await finishing
  assert.deepEqual(transport.sentText, ['{"type":"open"}', '{"type":"finish"}'])
  assert.equal(result.text, '你好，世界。')
  assert.equal(result.audioSeconds, 960 / (16000 * 2))
  assert.ok(result.inferenceSeconds >= 0)
  assert.equal(transport.closed, true, 'the socket is released after the final transcript')
})

test('the session waits for a final transcript emitted after finish()', async () => {
  const { handle, transport } = await startHarnessSession(jsonProtocol, { finishTimeoutMs: 1000 })
  const finishing = handle.finish()
  await tick()
  transport.emitMessage(JSON.stringify({ final: 'late final' }))
  const result = await finishing
  assert.equal(result.text, 'late final')
})

test('missing required credentials fail before a socket is opened', async () => {
  await assert.rejects(
    startHarnessSession(jsonProtocol, {
      fields: [{ key: 'apiKey', type: 'secret', required: true }],
      settings: {},
    }),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'missing-credential')
      return true
    },
  )
})

test('an unadvertised language is rejected before a socket is opened', async () => {
  await assert.rejects(startHarnessSession(jsonProtocol, { language: 'fr' }), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'unsupported')
    assert.match(error.message, /does not support language/)
    return true
  })
})

test('a rejected websocket upgrade surfaces as an http provider error', async () => {
  await assert.rejects(
    startHarnessSession(jsonProtocol, {
      openError: new ProviderError('http', 'websocket upgrade rejected with HTTP 401', { status: 401 }),
    }),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'http')
      assert.equal(error.status, 401)
      return true
    },
  )
})

test('a vendor that never sends its final transcript times out', async () => {
  const { handle, transport } = await startHarnessSession(jsonProtocol, { finishTimeoutMs: 60 })
  await handle.push(testPcm(320))
  await assert.rejects(handle.finish(), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'timeout')
    assert.match(error.message, /did not return a final transcript/)
    return true
  })
  assert.equal(transport.closed, true, 'a timed-out session still releases the socket')
})

test('a socket closed before the final transcript fails the pending take', async () => {
  const { handle, transport } = await startHarnessSession(jsonProtocol)
  transport.emitClose()
  await assert.rejects(handle.push(testPcm(320)), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'network')
    assert.match(error.message, /closed before the final transcript/)
    return true
  })
})

test('cancel releases the socket and makes later pushes fail', async () => {
  const { handle, transport } = await startHarnessSession(jsonProtocol)
  await handle.push(testPcm(320))
  await handle.cancel()
  assert.equal(transport.closed, true)
  await assert.rejects(handle.push(testPcm(320)), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'unsupported')
    return true
  })
  await assert.rejects(handle.finish(), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'unsupported')
    return true
  })
})

test('a protocol failure frame becomes a terminal provider error', async () => {
  const { handle, transport } = await startHarnessSession(jsonProtocol)
  transport.emitMessage(JSON.stringify({ fail: true }))
  await assert.rejects(handle.finish(), (error) => {
    assert.ok(error instanceof ProviderError)
    assert.equal(error.code, 'http')
    assert.equal(error.status, 400)
    return true
  })
})

test('sending after the session teardown is a network error, not a crash', async () => {
  /** @type {any} */
  let captured
  const { handle, transport } = await startHarnessSession((context) => {
    captured = context.emit
    return jsonProtocol(context)
  })
  transport.emitMessage(JSON.stringify({ final: 'done' }))
  await tick()
  await handle.finish()
  assert.equal(transport.closed, true)
  assert.throws(
    () => captured.send('late frame'),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'network')
      return true
    },
  )
})

test('createCloudStreaming refuses descriptors without a streaming adapter', () => {
  assert.throws(() => createCloudStreaming({ id: 'bvi-cloud-test', streaming: true }), TypeError)
})

test('an invalid protocol object fails start instead of hanging the relay', async () => {
  await assert.rejects(
    startHarnessSession(() => ({ url: () => 'wss://example.test/stream' })),
    (error) => {
      assert.ok(error instanceof ProviderError)
      assert.equal(error.code, 'unsupported')
      assert.match(error.message, /invalid protocol/)
      return true
    },
  )
})

test('the fake transport starts with no handshake side effects', () => {
  const transport = createFakeTransport()
  assert.equal(transport.openedUrl, '')
  assert.deepEqual(transport.sentText, [])
  assert.deepEqual(transport.sentBinary, [])
})
