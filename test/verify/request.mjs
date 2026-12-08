/**
 * Кросс-анализ request.md: маркеры перекрытия, блок в сообщении plan и
 * механическая проверка следа в Change Log.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { buildStageMessage } from '../../lib/index.js'
import { checkSpec } from '../../lib/checks.js'
import { requestSignals, requestTraceProblem } from '../../lib/request-analysis.js'
import { GOOD_SPEC } from './checks.mjs'

/**
 * Набор тестов: маркеры, блок сообщения и проверка Change Log.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('requestSignals: маркеры перекрытия получают R-* и не дублируются', () => {
    const text = [
      '# Текст',
      '',
      '1. Вместо старого экрана — новый.',
      '2. Это не нужно, уберите.',
      '3. Вместо старого экрана — новый.',
      '4. Обычное уточнение без конфликта.',
    ].join('\n')
    const result = requestSignals(text)
    assert.equal(result.total, 2)
    assert.deepEqual(result.signals.map((item) => item.id), ['R-001', 'R-002'])
    assert.match(result.signals[0].text, /Вместо старого экрана/)
    assert.match(result.signals[1].text, /не нужно/)
  })

  await test('requestTraceProblem: без маркеров проверка не мешает', () => {
    assert.equal(requestTraceProblem('Обычное уточнение', GOOD_SPEC), '')
  })

  await test('requestTraceProblem: маркер без строки request.md в Change Log — проблема', () => {
    const problem = requestTraceProblem('Вместо старого — новый экран', GOOD_SPEC)
    assert.match(problem, /request\.md/)
    assert.match(problem, /R-001/)
  })

  await test('requestTraceProblem: trace request.md: R-001 закрывает проверку', () => {
    const spec = `${GOOD_SPEC}\n\n## Change Log\n\n- 2026-12-08 — request.md: R-001 — вместо старого экрана.\n`
    assert.equal(requestTraceProblem('Вместо старого — новый экран', spec), '')
    assert.deepEqual(checkSpec(spec, { requestText: 'Вместо старого — новый экран' }), { ok: true, problems: [] })
  })

  await test('checkSpec: без trace спека не проходит (и это видно в plan-сообщении)', async () => {
    const problem = checkSpec(GOOD_SPEC, { requestText: 'Вместо старого — новый экран' })
    assert.equal(problem.ok, false)
    assert.match(problem.problems.join('; '), /request\.md/)
  })

  await test('plan-сообщение: маркеры request.md попадают в блок R-*', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-request-'))
    try {
      const specDir = path.join(dir, 'context', 'spec', '001-demo')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'request.md'), '# Текст\n\nВместо старого экрана — новый.\n')
      const message = await buildStageMessage({
        stage: 'plan',
        specDir: 'context/spec/001-demo',
        topic: 'Демо',
        specsDir: 'context/spec',
        workspace: dir,
        requestFile: 'context/spec/001-demo/request.md',
      })
      assert.match(message, /## Маркеры перекрытия в тексте к задаче/)
      assert.match(message, /R-001/)
      assert.match(message, /Вместо старого экрана/)
      assert.match(message, /request\.md: R-00N/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
