/**
 * Разбор tasks.md: голден-фикстуры и единственное определение парсера.
 * golden tasks.md, parseTasks и место разбора задач в lib/markdown.js.
 */

import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { allTasksDone } from '../../lib/state.js'
import { pickMaxSubagents } from '../../lib/approval.js'
import { checkTasks, parseSlices, progress } from '../../lib/checks.js'
import { parseSlices as parseSlicesFromMarkdown, parseTasks } from '../../lib/markdown.js'

/**
 * Набор тестов: golden tasks.md, parseTasks и место разбора задач в lib/markdown.js.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  /**
   * Голден-фикстуры tasks.md трёх видов: обычные слайсы, quick (`T-NNN` без слайса)
   * и задача `[-]`. Результаты сняты до выноса разбора в `lib/markdown.js`.
   */
  const GOLDEN_SPEC = [
    '### FR-001 — Миграция',
    '- [ ] AC-001 — When запущена миграция, then таблица создана.',
    '### FR-002 — Чтение',
    '- [ ] AC-002 — When открыт список, then строки видны.',
    '### FR-003 — Экспорт',
    '- [ ] AC-003 — When нажата кнопка, then файл сохранён.',
  ].join('\n')
  const NO_SLICE_PROBLEMS = [
    'в tasks.md нет ни одного слайса Slice N',
    'FR-001 не покрыт ни одним слайсом',
    'FR-002 не покрыт ни одним слайсом',
    'FR-003 не покрыт ни одним слайсом',
  ]
  const GOLDEN_TASKS = [
    {
      name: 'обычные слайсы',
      text: [
        '- [ ] **Slice 1: схема и миграция [FR-001,FR-002]**',
        '  - [x] T-001 — миграция таблицы [Agent: coder]',
        '  - [x] T-002 — тест миграции [Agent: reviewer]',
        '- [ ] **Slice 2: экспорт [FR-003]**',
        '  - [ ] T-003 — генератор [Agent: coder]',
        '  - [ ] T-004 — тест экспорта [Agent: reviewer]',
        '',
      ].join('\n'),
      checkTasks: { ok: true, problems: [] },
      allTasksDone: false,
      progress: { slicesDone: 1, slicesTotal: 2, tasksDone: 2, tasksTotal: 4, currentTask: 'T-003' },
    },
    {
      name: 'quick: T-NNN без слайсов',
      text: '- [x] T-001 — сделано [Agent: coder]\n- [x] T-002 — тест [Agent: reviewer]\n',
      checkTasks: { ok: false, problems: NO_SLICE_PROBLEMS },
      allTasksDone: true,
      progress: { slicesDone: 0, slicesTotal: 0, tasksDone: 0, tasksTotal: 0, currentTask: null },
    },
    {
      name: 'quick: T-NNN с открытой задачей',
      text: '- [x] T-001 — сделано\n- [ ] T-002 — открыто\n',
      checkTasks: { ok: false, problems: NO_SLICE_PROBLEMS },
      allTasksDone: false,
      progress: { slicesDone: 0, slicesTotal: 0, tasksDone: 0, tasksTotal: 0, currentTask: null },
    },
    {
      name: 'задача [-]',
      text: [
        '- [x] **Slice 1: схема [FR-001]**',
        '  - [x] T-001 — сделано [Agent: coder]',
        '  - [-] T-002 — перенесено на приёмку [Agent: reviewer]',
        '',
      ].join('\n'),
      checkTasks: { ok: false, problems: ['FR-002 не покрыт ни одним слайсом', 'FR-003 не покрыт ни одним слайсом'] },
      allTasksDone: true,
      progress: { slicesDone: 1, slicesTotal: 1, tasksDone: 2, tasksTotal: 2, currentTask: null },
    },
  ]

  await test('golden tasks.md: checkTasks/allTasksDone/progress как до рефакторинга', () => {
    for (const fixture of GOLDEN_TASKS) {
      assert.deepEqual(checkTasks(fixture.text, GOLDEN_SPEC), fixture.checkTasks, `${fixture.name}: checkTasks`)
      assert.equal(allTasksDone(fixture.text), fixture.allTasksDone, `${fixture.name}: allTasksDone`)
      assert.deepEqual(progress(fixture.text), fixture.progress, `${fixture.name}: progress`)
    }
    // Разбор задач один: parseSlices (checks.js через реэкспорт) и markdown.js совпадают.
    for (const fixture of GOLDEN_TASKS) {
      assert.deepEqual(parseSlices(fixture.text), parseSlicesFromMarkdown(fixture.text), `${fixture.name}: parseSlices`)
    }
  })

  await test('parseTasks: quick-задачи без слайса и [-] видны гейту', () => {
    assert.deepEqual(parseTasks('- [ ] T-001 — открыто\n- [x] T-002 — готово\n- [-] T-003 — перенесено\n'), [
      { id: 'T-001', flag: ' ', done: false, deferred: false },
      { id: 'T-002', flag: 'x', done: true, deferred: false },
      { id: 'T-003', flag: '-', done: true, deferred: true },
    ])
    assert.deepEqual(parseTasks(''), [])
    assert.deepEqual(parseTasks(undefined), [])
    assert.deepEqual(parseTasks('просто текст без задач'), [])
    // Задача без заголовка слайса не попадает в slices, но видна parseTasks.
    assert.deepEqual(parseSlices('- [x] T-001 — готово\n'), { slices: [] })
    assert.equal(allTasksDone('- [x] T-001 — готово\n'), true)
    // Открытый заголовок слайса и открытые чекбоксы не-T-NNN держат гейт,
    // как прежняя регулярка: закрытые T-задачи сами по себе не «готово».
    assert.equal(allTasksDone('- [ ] **Slice 1: x [FR-001]**\n  - [x] T-001 — a\n'), false)
    assert.equal(allTasksDone('- [x] **Slice 1: x [FR-001]**\n  - [x] T-001 — a\n'), true)
    assert.equal(allTasksDone('- [x] T-001 — a\n- [ ] заметка\n'), false)
    assert.equal(allTasksDone(''), false)
  })

  await test('разбор задач живёт только в lib/markdown.js', async () => {
    const libDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib')
    const names = (await readdir(libDir)).filter((name) => name.endsWith('.js')).sort()
    const sources = new Map()
    for (const name of names) sources.set(name, await readFile(path.join(libDir, name), 'utf8'))

    // Определение одно — в markdown.js; остальные только импортируют и реэкспортируют.
    const definers = names.filter((name) => /function\s+parseSlices\b/.test(sources.get(name)))
    assert.deepEqual(definers, ['markdown.js'], `parseSlices определён в: ${definers.join(', ')}`)

    const checks = sources.get('checks.js')
    assert.match(checks, /from '\.\/markdown\.js'/, 'checks.js берёт разбор задач из markdown.js')
    assert.ok(checks.includes('export { parseSlices } from'), 'checks.js реэкспортирует parseSlices для старых импортов')
    assert.match(sources.get('state.js'), /import \{[^}]*\bparseTasks\b[^}]*\} from '\.\/markdown\.js'/s, 'state.js на markdown.js')

    // Собственных парсеров строк и таблиц в checks.js не осталось.
    for (const parser of ['splitRow', 'isSeparatorRow', 'parseTables', 'allMatches']) {
      assert.ok(!new RegExp(`function\\s+${parser}\\b`).test(checks), `checks.js не определяет ${parser}`)
    }
  })

  await test('pickMaxSubagents: авто-потолок по числу тяжёлых слайсов', () => {
    const slice = (n, tasks = 5) => `- [ ] **Slice ${n}: s [FR-001]**\n`
      + Array.from({ length: tasks }, (_, i) => `  - [ ] T-${n}0${i} — x`).join('\n')
    const text = (n) => Array.from({ length: n }, (_, i) => slice(i + 1)).join('\n')
    assert.equal(pickMaxSubagents(2, text(2)), 1)
    assert.equal(pickMaxSubagents(2, text(4)), 2)
    assert.equal(pickMaxSubagents(2, text(1)), 1)
    assert.equal(pickMaxSubagents(2, ''), 2)
    assert.equal(pickMaxSubagents(0, text(4)), 0)
    assert.equal(pickMaxSubagents(1, text(4)), 1)
    assert.equal(pickMaxSubagents(3, text(4)), 3)
    // Три задачи, но четыре файла — слайс тоже тяжёлый.
    const files = '- [ ] **Slice 1: s [FR-001]**\n'
      + '  - [ ] T-101 — src/a.js src/b.js src/c.js README.md\n'
      + '  - [ ] T-102 — src/a.js\n'
      + '  - [ ] T-103 — tests/x.test.mjs\n'
    assert.equal(pickMaxSubagents(2, files), 1)
  })

  await test('lib/markdown.js и lib/checks.js не длиннее 400 строк', async () => {
    const libDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib')
    for (const name of ['markdown.js', 'checks.js']) {
      const lines = (await readFile(path.join(libDir, name), 'utf8')).split('\n')
      const count = lines.at(-1) === '' ? lines.length - 1 : lines.length
      assert.ok(count <= 400, `${name}: ${count} строк, лимит 400`)
    }
  })
}
