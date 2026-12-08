/**
 * Файлы спеки: создание каталога, артефакты приёмки.
 * createSpec, listSpecs, артефакты приёмки и Status при приёмке.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { allTasksDone, createSpec, deriveStage, listSpecs, markSpecCompleted, stateForSpec } from '../../lib/state.js'
import { checkReportCoverage, checkSpec, checkTasks } from '../../lib/checks.js'
import { GOOD_SPEC, GOOD_TASKS } from './checks.mjs'
import { completedMismatchWarning, missingAcceptArtifacts, stageWithReport } from '../../lib/index.js'

/**
 * Набор тестов: createSpec, listSpecs, артефакты приёмки и Status при приёмке.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({
  test, tmp }) {
    await test('createSpec: каталог, номер, шаблон', async () => {
      const workspace = path.join(tmp, 'ws1')
      await mkdir(workspace, { recursive: true })
      const template = '# {{ID}} {{SLUG}} {{TOPIC}} {{DATE}}'
      const first = await createSpec(workspace, 'context/spec', 'Экспорт отчёта в XLSX', template)
      assert.equal(first.dir, '001-eksport-otcheta-v-xlsx')
      const body = await readFile(path.join(first.specDir, 'functional-spec.md'), 'utf8')
      assert.match(body, /^# 001 eksport-otcheta-v-xlsx/)
      const second = await createSpec(workspace, 'context/spec', 'Вторая фича', template)
      assert.equal(second.dir, '002-vtoraya-ficha')
      const specs = await listSpecs(path.join(workspace, 'context/spec'))
      assert.equal(specs.length, 2)
    })

  await test('createSpec: в каталоге спеки только functional-spec.md', async () => {
      const workspace = path.join(tmp, 'ws-files')
      await mkdir(workspace, { recursive: true })
      const template = await readFile(new URL('../../templates/functional-spec.md', import.meta.url), 'utf8')
      const spec = await createSpec(workspace, 'context/spec', 'Инвентарь файлов', template)
      const files = await readdir(path.join(workspace, 'context/spec', spec.dir))
      assert.deepEqual(files, ['functional-spec.md'])
    })

  await test('createSpec: длинный запрос — в request.md, заголовок один и короткий', async () => {
      const workspace = path.join(tmp, 'ws-request')
      await mkdir(workspace, { recursive: true })
      const template = await readFile(new URL('../../templates/functional-spec.md', import.meta.url), 'utf8')
      const request = 'Расшифровка текста постановки задачи клиента от меня:\n1. виджет-подарок и подписка'
      const spec = await createSpec(workspace, 'context/spec', 'Задача Planfix 191213', template, 'planfix-191213', {
        request,
        source: 'https://bik.planfix.ru/task/191213',
      })
      const specText = await readFile(path.join(workspace, 'context/spec', spec.dir, 'functional-spec.md'), 'utf8')
      assert.match(specText, /^# Functional Specification: Задача Planfix 191213$/m)
      assert.doesNotMatch(specText, /Расшифровка/)
      assert.doesNotMatch(specText, /\*\*Topic:\*\*/)
      assert.match(specText, /- \*\*Source:\*\* https:\/\/bik\.planfix\.ru\/task\/191213/)
      const requestText = await readFile(spec.requestFile, 'utf8')
      assert.match(requestText, /^# Текст пользователя к задаче$/m)
      assert.match(requestText, /Расшифровка текста постановки/)
      assert.match(requestText, /https:\/\/bik\.planfix\.ru\/task\/191213/)
    })

  await test('checkSpec: текст запроса в заголовке — проблема, а не «тема»', () => {
      const long = GOOD_SPEC.replace('# Functional Specification: Экспорт', `# Functional Specification: ${'текст запроса '.repeat(20)}`)
      const checks = checkSpec(long)
      assert.ok(checks.problems.some((problem) => /текст запроса, а не тема/.test(problem)), checks.problems.join('; '))
    })

  await test('deriveStage: draft → ready по готовности артефактов', async () => {
      const workspace = path.join(tmp, 'ws2')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Тест стадий', '# {{TOPIC}}')
      assert.equal(await deriveStage(spec.specDir, {}), 'draft')
      // Техрешение без задач стадию не поднимает: исход — draft.
      await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
      assert.equal(await deriveStage(spec.specDir, {}), 'draft')
      // Непустого tasks.md мало (FR-003): нужны проходящие проверки спек и задач.
      const specText = [
        '# Functional Specification: Тест стадий',
        '',
        '- **Status:** Draft',
        '',
        '### FR-001 — Первое',
        '- [ ] AC-001 — When a, then b.',
      ].join('\n')
      const tasksText = [
        '- [ ] **Slice 1: работа и тест [FR-001]**',
        '  - [ ] T-001 — сделать [Agent: coder]',
        '  - [ ] T-002 — тест [Agent: reviewer]',
      ].join('\n')
      await writeFile(path.join(spec.specDir, 'functional-spec.md'), specText)
      await writeFile(path.join(spec.specDir, 'tasks.md'), tasksText)
      assert.equal(await deriveStage(spec.specDir, {}), 'ready')
      // Пустой и неполный tasks.md проверку не проходит — снова draft.
      await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y\n')
      assert.equal(await deriveStage(spec.specDir, {}), 'draft')
    })

  await test('deriveStage: одобрение (working) сильнее файлов', async () => {
      const workspace = path.join(tmp, 'ws3')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Одобренная', '# {{TOPIC}}')
      await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
      await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
      assert.equal(await deriveStage(spec.specDir, { stage: 'working' }), 'working')
      // Старое approved читается как working.
      assert.equal(await deriveStage(spec.specDir, { stage: 'approved' }), 'working')
    })

  await test('markSpecCompleted: Status в спеке становится Completed', async () => {
      const workspace = path.join(tmp, 'ws-mark')
      await mkdir(workspace, { recursive: true })
      const spec = await createSpec(workspace, 'context/spec', 'Приёмка', '# {{TOPIC}}')
      const file = path.join(spec.specDir, 'functional-spec.md')
      await writeFile(file, '# Спека\n\n- **Status:** Draft\n\nAC-001 — When a, then b.')
      assert.equal(await markSpecCompleted(spec.specDir), true)
      assert.match(await readFile(file, 'utf8'), /- \*\*Status:\*\* Completed/)
    })

  await test('метаданные плагина: значок и локали объявлены и на месте', async () => {
      const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
      assert.equal(manifest.exports['./icon'], './icon-ui.png')
      assert.equal(manifest.exports['./icon.png'], './icon.png')
      assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
      assert.ok(manifest.files.includes('icon.png'), 'icon.png не попадёт в пакет')
      assert.ok(manifest.files.includes('icon-ui.png'), 'icon-ui.png не попадёт в пакет')
      assert.ok(manifest.files.includes('assets'), 'assets не попадут в пакет')
      assert.ok(manifest.files.includes('locale'), 'locale не попадёт в пакет')
  
      const icon = await readFile(new URL('../../icon.png', import.meta.url))
      assert.equal(icon.subarray(1, 4).toString('latin1'), 'PNG', 'значок не PNG')
      assert.ok(icon.length <= 256 * 1024, `значок больше 256 КиБ: ${icon.length}`)
  
      for (const lang of ['en', 'ru']) {
        const locale = JSON.parse(await readFile(new URL(`../../locale/${lang}.json`, import.meta.url), 'utf8'))
        assert.equal(locale.meta.title, 'dspec', `${lang}: нет meta.title`)
        assert.ok(locale.meta.description.length > 40, `${lang}: описание слишком короткое`)
      }
    })

  await test('stateForSpec: только spec и createdAt', () => {
      const state = stateForSpec('004-demo')
      assert.deepEqual(Object.keys(state).sort(), ['createdAt', 'spec'])
      assert.equal(state.spec, '004-demo')
    })

  await test('приёмка: нет артефактов — блок и предупреждение', async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-accept-'))
      try {
        assert.deepEqual(missingAcceptArtifacts(dir), ['tasks.md', 'verification-report.md'])
        assert.match(completedMismatchWarning({ stage: 'completed' }, dir), /унаследован/)
        await writeFile(path.join(dir, 'tasks.md'), '- [x] x\n')
        await writeFile(path.join(dir, 'verification-report.md'), '# r\n')
        assert.deepEqual(missingAcceptArtifacts(dir), [])
        assert.equal(completedMismatchWarning({ stage: 'completed' }, dir), '')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })

  // Спека 020: в REFERENCE_SPEC ниже ссылки на чужую спеку (код, таблица,
  // Change Log) — упоминания; сверка отчёта по заявкам — в конце набора.
  const REFERENCE_SPEC = [
    '# Functional Specification: Экспорт',
    '',
    '`FR-060` — инлайн-код, FR-080 и AC-080 — Change Log, FR-090 — таблица.',
    '',
    '### FR-001 — Миграция',
    '- [ ] AC-001 — When запущена миграция, then таблица создана.',
    '',
    '| Спека | FR | AC |',
    '|-------|----|----|',
    '| 016 | FR-090 | `AC-090` |',
    '',
    '## Change Log',
    '- 2026-12-06 — упомянут FR-080 и AC-080.',
  ].join('\n')

  await test('checkTasks: упоминания не требуют слайса, определение требует (AC-001…AC-004)', () => {
    const tasks = (refs) => `- [ ] **Slice 1: база [${refs}]**\n`
      + '  - [ ] T-001 — a [Agent: coder]\n  - [ ] T-002 — тест [Agent: reviewer]'
    // AC-001/AC-004: таблица и Change Log покрытия не требуют.
    assert.deepEqual(checkTasks(tasks('FR-001'), REFERENCE_SPEC), { ok: true, problems: [] })
    // AC-003: номер в код-блоке — тоже упоминание.
    const fenced = [REFERENCE_SPEC, '', '```md', '### FR-092 — пример в код-блоке', '```'].join('\n')
    assert.deepEqual(checkTasks(tasks('FR-001'), fenced), { ok: true, problems: [] })
    // AC-002: заголовок и строка, начинающаяся с номера, — определение.
    const spec = `${REFERENCE_SPEC}\n\n### FR-093 — Заголовком\n\nFR-091 — Строкой.`
    const problems = checkTasks(tasks('FR-001'), spec).problems
    assert.deepEqual(problems.sort(), ['FR-091 не покрыт ни одним слайсом', 'FR-093 не покрыт ни одним слайсом'])
    assert.deepEqual(checkTasks(tasks('FR-001,FR-091,FR-093'), spec), { ok: true, problems: [] })
  })

  await test('checkSpec: упоминания в таблице, Change Log и коде проблем не дают', () => {
    assert.deepEqual(checkSpec(REFERENCE_SPEC), { ok: true, problems: [] })
    // Определённое строкой требование по-прежнему требует критериев.
    const problems = checkSpec(`${REFERENCE_SPEC}\n\nFR-091 — Требование строкой.`).problems
    assert.ok(problems.includes('FR-091: нет ни одного критерия AC'), problems.join('; '))
  })

  await test('AC-008/AC-009: три проверки согласны по определению и упоминанию', () => {
    // AC-008: одна и та же строка — один вердикт всех трёх проверок.
    const tasks = (ref) => `- [ ] **Slice 1: база [FR-001${ref ? ', FR-091' : ''}]**\n`
      + '  - [ ] T-001 — a [Agent: coder]\n  - [ ] T-002 — тест [Agent: reviewer]'
    for (const [line, defined] of [
      ['### FR-091 — Определение заголовком', true],
      ['FR-091 — Определение строкой', true],
      ['Текст с FR-091 в середине — упоминание', false],
      ['`FR-091` в инлайн-коде — упоминание', false],
    ]) {
      const spec = ['### FR-001 — База', '- [ ] AC-001 — When a, then b.', '', line].join('\n')
      const problems = checkTasks(tasks(false), spec).problems
      assert.equal(problems.includes('FR-091 не покрыт ни одним слайсом'), defined, `${line}: ${problems.join('; ')}`)
      // То же определение требует критериев и в checkSpec; упоминание — нет.
      assert.equal(checkSpec(spec).problems.includes('FR-091: нет ни одного критерия AC'), defined, line)
      // Слайс на определённое требование закрывает покрытие; заявки в коде нет.
      assert.equal(checkTasks(tasks(true), spec).ok, true, line)
      assert.equal(checkReportCoverage(`См. ${line}`, spec).ok, true, line)
    }
    // AC-009: штатная спека — прежние вердикты трёх проверок.
    assert.deepEqual(checkSpec(GOOD_SPEC), { ok: true, problems: [] })
    assert.deepEqual(checkTasks(GOOD_TASKS, GOOD_SPEC), { ok: true, problems: [] })
    const report = '| FR | AC | Доказательство | Статус |\n|---|---|---|---|\n'
      + '| FR-001 | AC-001 | вывод | PASS |\n| FR-002 | AC-002 | вывод | PASS |\n| FR-003 | AC-003 | вывод | PASS |'
    assert.deepEqual(checkReportCoverage(report, GOOD_SPEC), { ok: true, problems: [] })
  })

  // Спека 020, FR-002/FR-003: сверка отчёта по заявкам, а не по любому номеру.
  const COVERAGE_SPEC = [
    '# Functional Specification: Экспорт',
    '',
    '### FR-001 — Миграция',
    '- [ ] AC-001 — When запущена миграция, then таблица создана.',
    '',
    'Ссылка на `AC-090` другой спеки в инлайн-коде — не определение.',
  ].join('\n')
  const COVERAGE_TASKS = [
    '- [ ] **Slice 1: миграция [FR-001]**',
    '  - [ ] T-001 — миграция таблицы [Agent: coder]',
    '  - [ ] T-002 — тест миграции [Agent: reviewer]',
  ].join('\n')

  await test('checkReportCoverage: номер AC в инлайн-коде и код-блоке — не заявка (AC-005)', async () => {
    const { checkReportCoverage } = await import('../../lib/checks.js')
    const report = [
      '| AC | Доказательство | Статус |',
      '|----|----------------|--------|',
      '| AC-001 | вывод | PASS |',
      '',
      'Ссылка на `AC-090` другой спеки и',
      '```',
      'AC-091 — пример в код-блоке',
      '```',
    ].join('\n')
    assert.deepEqual(checkReportCoverage(report, COVERAGE_SPEC), { ok: true, problems: [] })
  })

  await test('checkReportCoverage: заявка обычным текстом без определения — проблема (AC-006, AC-007)', async () => {
    const { checkReportCoverage } = await import('../../lib/checks.js')
    // AC-006: обычный текст отчёта заявляет AC-042, в спеке его нет.
    const report = '| AC | Доказательство | Статус |\n|---|---|---|\n| AC-001 | вывод | PASS |\n\nПроверен AC-042 — опечатка.'
    const problems = checkReportCoverage(report, COVERAGE_SPEC).problems
    assert.deepEqual(problems, ['AC-042: в отчёте есть, в спеке нет'])
    // AC-007: AC-090 в спеке только инлайн-кодом — заявка текстом остаётся проблемой.
    assert.deepEqual(checkReportCoverage('Проверен AC-090 по спеке 016.', COVERAGE_SPEC).problems, [
      'AC-090: в отчёте есть, в спеке нет',
    ])
  })

  await test('AC-008: checkSpec, checkTasks и checkReportCoverage — один вердикт по строке', async () => {
    const { checkReportCoverage, checkSpec, checkTasks } = await import('../../lib/checks.js')
    for (const [line, defined] of [
      ['AC-092 — без формы.', true],
      ['`AC-092` — упоминание в инлайн-коде.', false],
    ]) {
      const spec = `${COVERAGE_SPEC}\n${line}`
      // Определение требует формы When/then, упоминание — нет.
      assert.equal(checkSpec(spec).problems.includes('AC-092: нет формы When …, then …'), defined, line)
      // Заявка обычным текстом сверяется с определением, в коде — не заявка.
      assert.equal(checkReportCoverage(line, COVERAGE_SPEC).ok, line.includes('`'), line)
      // Задачи покрытие FR не трогает: определений FR в строке нет.
      assert.deepEqual(checkTasks(COVERAGE_TASKS, spec), { ok: true, problems: [] }, line)
    }
  })
}