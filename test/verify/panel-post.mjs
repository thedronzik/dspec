/**
 * Переключатель режима обсуждения в панели: слайс 5 спеки 017.
 * `POST /dspec/api` несёт id сессии и пишет спеку этой сессии (FR-006,
 * AC-019), пустой или неизвестный id — `400` без записи (AC-020), сбой
 * переключателя остаётся в панели и не отправляет сообщение в чат (FR-005).
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { apply } from '../../lib/index.js'
import { writeSpecState } from '../../lib/state.js'
import { loadPanel } from './panel-stub.mjs'

/** Подделка DSH: маршрут панели принимает GET и POST с телом из опций. */
function hostOf(workspace) {
  const host = {}
  apply({
    get: (name) => (name === 'workingDirectory' ? { defaultDirectory: workspace } : undefined),
    effect: () => () => {},
    on: () => {},
    inject: (deps, callback) => callback({ webServer: { register: (value) => { host.route = value; return () => {} } }, effect: (fn) => fn() }),
    systemPrompt: { section: () => {} },
    commands: { register: () => {} },
  }, {})
  host.request = async ({ method = 'GET', url = '/dspec/api', body } = {}) => {
    const chunks = []
    const req = { method, url }
    req.on = (name, handler) => {
      if (name === 'data' && body !== undefined) handler(Buffer.from(body))
      if (name === 'end') handler()
      if (name === 'error') { /* ошибок в тестах не шлём */ }
    }
    await host.route.handler(req, {
      writeHead: (status, headers) => chunks.push({ status, headers }),
      end: (text) => chunks.push(JSON.parse(text)),
    })
    return { status: chunks[0].status, headers: chunks[0].headers, ...chunks[1] }
  }
  return host
}

/**
 * Набор тестов: сбой переключателя, id сессии в теле POST и адресат записи.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  /** Рабочий каталог со спекой demo и указателем сессии sess. */
  const makeWorkspace = async (name, { sessions = ['sess'], shared, specs = ['006-demo'] } = {}) => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), `dspec-panel-${name}-`))
    await mkdir(path.join(workspace, '.dspec'), { recursive: true })
    for (const spec of specs) {
      const specDir = path.join(workspace, 'context', 'spec', spec)
      await mkdir(specDir, { recursive: true })
      await writeSpecState(specDir, { stage: 'working' })
    }
    for (const id of sessions) {
      const pointer = { spec: specs[0], session: { id, name: `сессия ${id}` } }
      await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
      await writeFile(path.join(workspace, '.dspec', 'sessions', `${id}.json`), JSON.stringify(pointer), 'utf8')
    }
    if (shared !== undefined) await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify(shared), 'utf8')
    return workspace
  }

  await test('AC-017: сбой переключателя не зовёт run и не трогает композер', async () => {
    const source = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
    // Модель попапа знает строку «обсуждение» и переключатель.
    assert.match(source, /label\.discuss/)
    assert.match(source, /function discussModel/)
    assert.match(source, /async function postOpinions/)
    assert.match(source, /method: 'POST'/)
    assert.match(source, /toggleDiscuss/)
    // В данных панели нет id сессии как поля: он уходит на сервер из props.
    assert.equal(/sessionId:/.test(source), false, 'в панели завёлся id сессии')
    // AC-019: тело POST несёт id сессии — то же поле, что уходит в GET (fetchStatus).
    assert.match(source, /const body = \{ sessionId, opinions: on === true \}/)
    assert.match(source, /await postOpinions\(sessionIdRef\.current \?\? '', next\)/)
    // FR-005/AC-017: сбой переключателя не зовёт `run` — ни submit, ни setDraft:
    // в панели остаётся строка ошибки с подсказкой про `/dspec discuss`.
    const toggleAt = source.indexOf('const toggleDiscuss = async () => {')
    assert.ok(toggleAt > 0, 'нет toggleDiscuss')
    const toggleBody = source.slice(toggleAt, source.indexOf('\n      }\n', toggleAt))
    assert.ok(toggleBody.length > 0, 'toggleDiscuss пуст')
    assert.ok(!/\brun\(/.test(toggleBody), 'сбой переключателя отправляет сообщение в чат')
    assert.ok(!/inputActions\.(submit|setDraft)/.test(toggleBody), 'сбой переключателя трогает композер')
    assert.match(toggleBody, /setDiscussError\(discussFailure\(/)
    assert.ok(!source.includes('run(`/dspec discuss'), 'осталась отправка /dspec discuss в чат')
    // Строка ошибки строится чистыми функциями клиента: команда CLI и словарь.
    const { panel, tRu } = await loadPanel()
    assert.equal(tRu('discuss.hint'), 'в CLI — /dspec discuss')
    assert.equal(panel.discussCliLine(tRu, true), '/dspec discuss')
    assert.equal(panel.discussCliLine(tRu, false), '/dspec discuss off')
    const text = panel.discussFailure('HTTP 400 no-active-spec', panel.discussCliLine(tRu, true), tRu('discuss.hint'))
    assert.match(text, /HTTP 400 no-active-spec/)
    assert.match(text, /в CLI — \/dspec discuss/)
  })

  await test('AC-020: пустой sessionId — 400 и ни один state.json не меняется', async () => {
    const shared = { spec: '006-demo', session: { id: 'sess', name: 'сессия sess' } }
    const workspace = await makeWorkspace('empty-id', { shared })
    try {
      const host = hostOf(workspace)
      const specFile = path.join(workspace, 'context', 'spec', '006-demo', 'state.json')
      const sharedFile = path.join(workspace, '.dspec', 'state.json')
      const before = { spec: await readFile(specFile, 'utf8'), shared: await readFile(sharedFile, 'utf8') }
      for (const body of [
        JSON.stringify({ opinions: 'on' }),
        JSON.stringify({ sessionId: '', opinions: 'on' }),
        JSON.stringify({ sessionId: '  ', opinions: 'on' }),
        JSON.stringify({ sessionId: null, opinions: 'on' }),
      ]) {
        const answer = await host.request({ method: 'POST', body })
        assert.equal(answer.status, 400, `тело ${body}: ${answer.status}`)
        assert.equal(answer.ok, false)
        assert.equal(answer.error, 'missing-sessionId', `тело ${body}`)
      }
      // Без записи: state.json спеки и общий state те же байт в байт.
      assert.equal(await readFile(specFile, 'utf8'), before.spec)
      assert.equal(await readFile(sharedFile, 'utf8'), before.shared)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('AC-020: неизвестная сессия — 400 без записи в общий .dspec/state.json', async () => {
    // Общий state активен и чужой: без проверки сессии режим ушёл бы в него.
    const shared = { spec: '006-demo', session: { id: 'sess', name: 'сессия sess' } }
    const workspace = await makeWorkspace('ghost', { shared })
    try {
      const host = hostOf(workspace)
      const specFile = path.join(workspace, 'context', 'spec', '006-demo', 'state.json')
      const sharedFile = path.join(workspace, '.dspec', 'state.json')
      const before = { spec: await readFile(specFile, 'utf8'), shared: await readFile(sharedFile, 'utf8') }
      const ghost = await host.request({ method: 'POST', body: '{"sessionId":"ghost","opinions":"on"}' })
      assert.equal(ghost.status, 400)
      assert.equal(ghost.ok, false)
      assert.equal(ghost.error, 'no-active-spec')
      assert.equal(ghost.reason, 'unknown-session')
      assert.equal(existsSync(path.join(workspace, '.dspec', 'sessions', 'ghost.json')), false)
      assert.equal(await readFile(specFile, 'utf8'), before.spec)
      assert.equal(await readFile(sharedFile, 'utf8'), before.shared)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  await test('AC-019: с id сессии режим пишется в state.json её спеки, общий state цел', async () => {
    // Вторая спека и вторая сессия: переключатель первой не должен их видеть.
    const workspace = await makeWorkspace('target', {
      sessions: ['sess', 'second'],
      specs: ['006-demo', '007-other'],
      shared: { spec: '006-demo' },
    })
    try {
      const host = hostOf(workspace)
      const specFile = path.join(workspace, 'context', 'spec', '006-demo', 'state.json')
      const otherFile = path.join(workspace, 'context', 'spec', '007-other', 'state.json')
      const sharedFile = path.join(workspace, '.dspec', 'state.json')
      const otherBefore = await readFile(otherFile, 'utf8')
      const sharedBefore = await readFile(sharedFile, 'utf8')
      const on = await host.request({ method: 'POST', body: '{"sessionId":"second","opinions":"on"}' })
      assert.equal(on.status, 200, JSON.stringify(on))
      assert.equal(on.payload.spec, '006-demo')
      assert.equal(on.payload.opinions, 'on')
      // Режим — в state.json спеки сессии second; указатель, чужая спека и общий state целы.
      assert.equal(JSON.parse(await readFile(specFile, 'utf8')).opinions, true)
      assert.equal(await readFile(otherFile, 'utf8'), otherBefore)
      assert.equal(await readFile(sharedFile, 'utf8'), sharedBefore)
      const pointer = JSON.parse(await readFile(path.join(workspace, '.dspec', 'sessions', 'second.json'), 'utf8'))
      assert.deepEqual(pointer, { spec: '006-demo', session: { id: 'second', name: 'сессия second' } })
      // Выключение тем же адресатом.
      const off = await host.request({ method: 'POST', body: '{"sessionId":"second","opinions":"off"}' })
      assert.equal(off.status, 200)
      assert.equal(JSON.parse(await readFile(specFile, 'utf8')).opinions, false)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
}
