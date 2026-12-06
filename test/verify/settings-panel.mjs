/**
 * Настройки спеки 018 в панели: слои значений и поле `settings` снимка.
 * Приоритет «спека → `.dspec/config.json` → дефолт», `scope` у каждого ключа,
 * снимок без активной спеки и старый ответ без поля `settings`.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../../lib/index.js'
import { readEffectiveSettings } from '../../lib/settings-scope.js'
import { SETTINGS_SPEC } from '../../lib/settings.js'
import { writeSpecState } from '../../lib/state.js'

/** Подделка DSH: только маршрут панели, снимок по GET. */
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
  host.request = async (url = '/dspec/api') => {
    const chunks = []
    await host.route.handler({ method: 'GET', url }, {
      writeHead: (status, headers) => chunks.push({ status, headers }),
      end: (body) => chunks.push(JSON.parse(body)),
    })
    return { status: chunks[0].status, headers: chunks[0].headers, body: chunks[1], payload: chunks[1]?.payload }
  }
  return host
}

/**
 * Набор тестов: слои настроек и снимок панели с полем settings.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('018/T-001: readEffectiveSettings — приоритет слоёв и scope у каждого ключа', () => {
    const rows = readEffectiveSettings({
      defaults: { evidence: 'required', review: 'advisory', opinions: 'off' },
      common: { review: 'blocking', opinions: 'auto', batching: 'all' },
      specState: { settings: { review: 'off', slicesPerRun: 2 } },
    })
    assert.equal(rows.length, SETTINGS_SPEC.length)
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]))
    // Спека сильнее общего конфига, общий — сильнее дефолта.
    assert.deepEqual([byKey.review.value, byKey.review.scope], ['off', 'spec'])
    assert.deepEqual([byKey.slicesPerRun.value, byKey.slicesPerRun.scope], ['2', 'spec'])
    assert.deepEqual([byKey.opinions.value, byKey.opinions.scope], ['auto', 'common'])
    assert.deepEqual([byKey.evidence.value, byKey.evidence.scope], ['required', 'default'])
    // Спека без поля settings (старый state.json) не ломает расчёт.
    const legacy = readEffectiveSettings({ defaults: { evidence: 'off' }, specState: { stage: 'working' } })
    assert.equal(legacy.find((row) => row.key === 'evidence').scope, 'default')
    assert.equal(readEffectiveSettings({}).length, SETTINGS_SPEC.length)
  })

  await test('018/T-001: settings в снимке — спека → config.json → дефолт, у ключа есть scope', async () => {
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'dspec-panel-settings-'))
    try {
      const specDir = path.join(workspace, 'context', 'spec', '018-demo')
      await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), '# Спека\n- **Topic:** Демо\n- **Status:** Draft\n', 'utf8')
      await writeFile(path.join(workspace, '.dspec', 'sessions', 'abc.json'),
        JSON.stringify({ spec: '018-demo', session: { id: 'abc', name: 'сессия' } }), 'utf8')
      // У спеки своё значение review, у конфига — общие opinions и batching.
      await writeSpecState(specDir, { stage: 'draft', settings: { review: 'blocking' } })
      await writeFile(path.join(workspace, '.dspec', 'config.json'),
        JSON.stringify({ opinions: 'auto', batching: 'all' }), 'utf8')

      const { payload } = await hostOf(workspace).request('/dspec/api?sessionId=abc')
      // AC-001: видны все ключи SETTINGS_SPEC с текущим значением и вариантами.
      assert.equal(payload.settings.length, SETTINGS_SPEC.length)
      for (const entry of SETTINGS_SPEC) {
        const item = payload.settings.find((row) => row.key === entry.key)
        assert.ok(item !== undefined, `в снимке нет ключа ${entry.key}`)
        assert.equal(item.title, entry.title)
        assert.equal(typeof item.value, 'string', `${entry.key}: значение строкой`)
        assert.ok(Array.isArray(item.allowed), `${entry.key}: варианты списком`)
        assert.ok(['spec', 'common', 'default'].includes(item.scope), `${entry.key}: область ${item.scope}`)
      }
      const byKey = Object.fromEntries(payload.settings.map((row) => [row.key, row]))
      // Приоритет: своё значение спеки сильнее общего конфига и дефолта.
      assert.deepEqual([byKey.review.value, byKey.review.scope], ['blocking', 'spec'])
      // Общее значение — из `.dspec/config.json`; остальное — дефолт плагина.
      assert.deepEqual([byKey.opinions.value, byKey.opinions.scope], ['auto', 'common'])
      assert.deepEqual([byKey.batching.value, byKey.batching.scope], ['all', 'common'])
      assert.deepEqual([byKey.evidence.value, byKey.evidence.scope], ['required', 'default'])
      // Перечислимые ключи несут варианты, числовые — поле с шагом.
      assert.ok(byKey.evidence.allowed.includes('off'))
      assert.deepEqual([byKey.slicesPerRun.control, byKey.slicesPerRun.step], ['number', 1])
      assert.equal(byKey.evidence.control, 'toggle')

      // Существующие ключи ответа панели не изменились: settings добавлен.
      for (const key of ['ok', 'spec', 'topic', 'stage', 'next', 'checks', 'progress', 'gates', 'project', 'sessionName', 'lastCommand', 'report', 'warnings', 'specs']) {
        assert.ok(key in payload, `снимок потерял ключ ${key}`)
      }

      // Снимок без активной спеки не падает: значения общие, области без `spec`.
      const idle = (await hostOf(workspace).request('/dspec/api?sessionId=other')).payload
      assert.equal(idle.ok, true)
      assert.equal(idle.spec, '')
      assert.equal(idle.settings.length, SETTINGS_SPEC.length)
      assert.equal(idle.settings.some((row) => row.scope === 'spec'), false, 'без спеки своих значений нет')
      assert.equal(idle.settings.find((row) => row.key === 'opinions').value, 'auto')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
}
