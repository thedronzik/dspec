/**
 * Бюджет промптов и шаблонов: prompt-cost и потолок размера.
 * bench/prompt-cost.mjs: таблица дельт, новые промпты и бюджет из базовой линии.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildFixMessage, buildStageMessage } from '../../lib/index.js'

/**
 * Набор тестов: bench/prompt-cost.mjs: таблица дельт, новые промпты и бюджет из базовой линии.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  await test('промпты и шаблоны не выходят за бюджет', async () => {
    const { checkBudget, measurePrompts, readBaseline } = await import('../../bench/prompt-cost.mjs')
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
    const baseline = readBaseline(path.join(root, 'bench', 'prompt-baseline.json'))
    assert.ok(baseline.budget !== undefined, 'в базовой линии есть блок budget')
    const result = checkBudget(baseline.budget, measurePrompts(root))
    assert.deepEqual(result.problems, [], `бюджет промптов превышен: ${result.problems.join('; ')}`)

    const over = checkBudget({ 'prompts/plan.md': 10 }, new Map([['prompts/plan.md', 400]]))
    assert.equal(over.ok, false)
    assert.match(over.problems[0], /prompts\/plan\.md: 400 символов, бюджет 10 \(\+390\)/)
    const gone = checkBudget({ 'prompts/fix.md': 100 }, new Map())
    assert.match(gone.problems[0], /prompts\/fix\.md: нет файла/)
  })

  await test('сообщения этапов сохраняют контрольные правила', async () => {
    const rules = [
      /1\.\s+Доказательство обязательно/u,
      /2\.\s+Запрещено/u,
      /3\.\s+Сверься с чек-листом/u,
      /4\.\s+Не устраняется/u,
      /5\.\s+Не меняй AC/u,
      /6\.\s+Ответ:/u,
      /7\.\s+Только активная спека/u,
      /8\.\s+Минимум инструментов/u,
      /9\.\s+Только активная спека: другие каталоги/u,
      /10\.\s+Стек языка/u,
      /11\.\s+Отчёт по проверке/u,
      /12\.\s+Модели:/u,
      /13\.\s+Стек, команды проверки/u,
      /14\.\s+Последний блок ответа/u,
      /✓ имя-этапа: done/u,
      /■ имя-этапа: blocked — причина/u,
    ]
    const common = { specDir: '001-test', topic: 'тест', specsDir: 'context/spec' }
    const messages = {
      plan: await buildStageMessage({ ...common, stage: 'plan' }),
      build: await buildStageMessage({ ...common, stage: 'build' }),
      verify: await buildStageMessage({ ...common, stage: 'verify' }),
      fix: await buildFixMessage({ specDir: '001-test', specsDir: 'context/spec', crId: 'CR-001', note: 'тест' }),
    }
    for (const [stage, text] of Object.entries(messages)) {
      for (const rule of rules) assert.match(text, rule, `${stage}: пропало правило ${rule}`)
      assert.match(text, new RegExp(`✓ ${stage}: done`), `${stage}: нет итоговой строки успеха`)
      assert.match(text, new RegExp(`■ ${stage}: blocked — причина`), `${stage}: нет итоговой строки блокировки`)
    }
    assert.match(messages.plan, /When …,\s*then/u, 'форма AC')
    assert.match(messages.plan, /AC-\*/u, 'требование отчёта по каждому AC')
  })

  await test('prompt-cost: колонки, дельта к v1.5.0, отдельный блок новых, код 1 при пропаже файла', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-prompt-cost-'))
    try {
      await mkdir(path.join(dir, 'prompts'), { recursive: true })
      await mkdir(path.join(dir, 'templates'), { recursive: true })
      await writeFile(path.join(dir, 'prompts', 'plan.md'), 'x'.repeat(400), 'utf8')
      await writeFile(path.join(dir, 'prompts', 'build.md'), 'x'.repeat(100), 'utf8')
      await writeFile(path.join(dir, 'prompts', 'project.md'), 'x'.repeat(250), 'utf8')
      await writeFile(path.join(dir, 'templates', 'tasks.md'), 'x'.repeat(50), 'utf8')
      const baselineFile = path.join(dir, 'prompt-baseline.json')
      await writeFile(
        baselineFile,
        JSON.stringify({ reference: 'v1.5.0', source: 'фикстура', v150: { 'plan.md': 300, 'build.md': 120 } }),
        'utf8',
      )

      const { compare, estimateTokens, formatReport, main, measurePrompts } = await import('../../bench/prompt-cost.mjs')

      assert.equal(estimateTokens(400), 160, 'ceil(400/2.5) = 160')
      assert.equal(estimateTokens(1), 1, 'ceil(0.4) = 1')

      const current = measurePrompts(dir)
      assert.equal(current.get('prompts/plan.md'), 400)
      assert.equal(current.get('prompts/project.md'), 250)
      assert.equal(current.get('templates/tasks.md'), 50)

      const result = compare({ 'plan.md': 300, 'build.md': 120 }, current)
      const plan = result.rows.find((row) => row.file === 'prompts/plan.md')
      const build = result.rows.find((row) => row.file === 'prompts/build.md')
      assert.equal(plan.delta, 100, 'plan: 400 − 300')
      assert.equal(Math.round(plan.deltaPct * 10) / 10, 33.3)
      assert.equal(build.delta, -20, 'build: 100 − 120')
      assert.deepEqual(result.missing, [])
      assert.deepEqual(result.addedNew.map((row) => row.file), ['prompts/project.md'])
      assert.deepEqual(result.addedTemplates.map((row) => row.file), ['templates/tasks.md'])
      assert.equal(result.total.v150, 420)
      assert.equal(result.total.now, 500)
      assert.equal(result.total.delta, 80)
      assert.equal(result.addedNow, 250)

      const printed = []
      const errors = []
      const code = main(
        ['--baseline', baselineFile, '--dir', dir],
        { out: (text) => printed.push(text), err: (text) => errors.push(text) },
      )
      assert.equal(code, 0)
      const text = printed.join('\n')
      assert.match(text, /\| файл \| 1\.5\.0, симв\. \| сейчас, симв\. \| дельта, симв\. \| 1\.5\.0, ток\. \| сейчас, ток\. \| дельта, ток\. \|/, 'колонки таблицы')
      assert.match(text, /prompts\/plan\.md` \| 300 \| 400 \| \+100/, 'дельта plan в таблице')
      assert.match(text, /\*\*итого, 2 файлов v1\.5\.0\*\* \| \*\*420\*\* \| \*\*500\*\* \| \*\*\+80/, 'суммарная строка')
      assert.match(text, /## Новые промпты, в 1\.5\.0 их не было/, 'блок новых промптов')
      assert.match(text, /prompts\/project\.md` \| 250 \| 100/, 'новый промпт с размером')
      assert.match(formatReport(result, { baseline: { reference: 'v1.5.0', source: 'фикстура' } }), /v1\.5\.0/, 'источник чисел')

      const absentFile = path.join(dir, 'prompt-baseline-gone.json')
      await writeFile(
        absentFile,
        JSON.stringify({ reference: 'v1.5.0', source: 'фикстура', v150: { 'plan.md': 300, 'fix.md': 900 } }),
        'utf8',
      )
      const absentOut = []
      const absentErr = []
      const absentCode = main(
        ['--baseline', absentFile, '--dir', dir],
        { out: (text) => absentOut.push(text), err: (text) => absentErr.push(text) },
      )
      assert.equal(absentCode, 1, 'файл из базы отсутствует — код 1')
      assert.match(absentErr.join('\n'), /prompts\/fix\.md/, 'в stderr имя пропавшего файла')
      assert.match(absentOut.join('\n'), /нет файла/, 'в таблице файл помечен')

      const brokenCode = main(
        ['--baseline', path.join(dir, 'нет.json'), '--dir', dir],
        { out: () => {}, err: () => {} },
      )
      assert.equal(brokenCode, 1, 'база не читается — код 1')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
