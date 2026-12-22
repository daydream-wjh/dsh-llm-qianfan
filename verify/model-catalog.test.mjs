/**
 * Offline checks for the model catalog advertised on the LLM seam.
 *
 * The live Token Plan listing only carries ids; context windows, output
 * ceilings and reasoning ladders come from the static catalog. These tests pin
 * the newly listed snapshot and GLM-5.4 entry so a refresh does not silently
 * regress into a discovered-only model with no capability metadata.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../index.js'

/** Mount the provider on a headless stub and return the registered adapter. */
function makeAdapter(config = { apiKey: 'test-key' }) {
  let adapter
  const ctx = {
    fiber: { entry: { options: { id: 'llm-qianfan' } } },
    llm: {
      registerAdapter(providers, candidate) {
        assert.deepEqual(providers, ['qianfan'])
        adapter = candidate
      },
      registerConfigurableProviders() {},
    },
  }
  apply(ctx, config)
  assert.ok(adapter, 'apply() must register the qianfan adapter')
  return adapter
}

/** Run one stream against a fake SSE response and return the wire request body. */
async function sentBody(adapter, options) {
  const originalFetch = globalThis.fetch
  let body
  globalThis.fetch = async (_url, init) => {
    body = JSON.parse(init.body)
    const payload = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'))
        controller.close()
      },
    })
    return { ok: true, status: 200, headers: new Headers(), body: payload }
  }
  try {
    for await (const _event of adapter.stream({
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      ...options,
    })) {
      // Exhaust the generator so the request and finish event are both built.
    }
  } finally {
    globalThis.fetch = originalFetch
  }
  assert.ok(body, 'the adapter must send a chat-completions request')
  return body
}

test('catalog: newly listed Token Plan models are advertised with their modalities', async () => {
  const models = await makeAdapter().listModels('qianfan')
  assert.equal(models.length, 13)
  assert.ok(!models.some((model) => model.id === 'unlimited-ocr-2'), 'OCR stays out of the chat catalog')
  assert.deepEqual(
    models.find((model) => model.id === 'deepseek-v4.1-flash-1214'),
    {
      provider: 'qianfan',
      id: 'deepseek-v4.1-flash-1214',
      name: 'DeepSeek V4.1 Flash 1214',
      inputModalities: ['text', 'image'],
    },
  )
  assert.deepEqual(
    models.find((model) => model.id === 'glm-5.4'),
    {
      provider: 'qianfan',
      id: 'glm-5.4',
      name: 'GLM-5.4',
      inputModalities: ['text', 'image'],
    },
  )
})

test('catalog: new models resolve with their documented limits and effort ladders', async () => {
  const adapter = makeAdapter()
  const deepseek = await adapter.resolveModel('qianfan', 'deepseek-v4.1-flash-1214')
  assert.equal(deepseek.context.contextWindow, 1441792)
  assert.equal(deepseek.defaultMaxTokens, 32768)
  assert.deepEqual(deepseek.inputModalities, ['text', 'image'])
  assert.deepEqual(deepseek.reasoning.efforts.map((effort) => effort.id), ['low', 'high', 'max'])
  assert.equal(deepseek.reasoning.defaultEffort, 'high')

  const glm = await adapter.resolveModel('qianfan', 'glm-5.4')
  assert.equal(glm.context.contextWindow, 1179648)
  assert.equal(glm.defaultMaxTokens, 32768)
  assert.deepEqual(glm.inputModalities, ['text', 'image'])
  assert.deepEqual(glm.reasoning.efforts.map((effort) => effort.id), ['low', 'high', 'max'])
  assert.equal(glm.reasoning.defaultEffort, 'max')
})

test('catalog: new models keep their own output ceilings and GLM-5.4 stays always-on', async () => {
  const deepseek = await sentBody(makeAdapter(), {
    model: 'deepseek-v4.1-flash-1214',
    maxTokens: 999999,
    reasoningEffort: 'low',
  })
  assert.equal(deepseek.max_tokens, 393216)
  assert.equal(deepseek.reasoning_effort, 'low')

  const glm = await sentBody(makeAdapter({ apiKey: 'test-key', thinking: 'disabled' }), {
    model: 'glm-5.4',
    maxTokens: 999999,
    reasoningEffort: 'low',
  })
  assert.equal(glm.max_tokens, 131072)
  assert.equal(glm.reasoning_effort, 'low')
  assert.equal(Object.hasOwn(glm, 'thinking'), false, 'forced thinking must not be sent a disabled switch')
})
