/**
 * Механические проверки: спека, задачи, отчёт и прогресс.
 * parseSlices, checkSpec, checkTasks, checkReport, checkReportCoverage, progress.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import { checkReport, checkReportCoverage, checkSpec, checkTasks, parseSlices, progress, reportStatuses } from '../../lib/checks.js'

// Общие фикстуры проверок: ими пользуются наборы checks, tasks-разбор, router и prompts.
export const GOOD_TASKS = [
  '- [x] **Slice 1: схема и миграция [FR-001,FR-002]**',
  '  - [x] T-001 — миграция таблицы [Agent: coder]',
  '  - [x] T-002 — тест чтения [Agent: reviewer]',
  '- [ ] **Slice 2: экспорт CSV [FR-003]**',
  '  - [ ] T-003 — генератор CSV [Agent: coder]',
  '  - [ ] T-004 — тест экспорта [Agent: reviewer]',
].join('\n')

export const GOOD_SPEC = [
  '# Functional Specification: Экспорт',
  '',
  '### FR-001 — Миграция',
  '- [ ] AC-001 — When запущена миграция, then таблица создана.',
  '',
  '### FR-002 — Чтение',
  '- [ ] AC-002 — When открыт список, then строки видны.',
  '',
  '### FR-003 — Экспорт',
  '- [ ] AC-003 — When нажата кнопка, then файл сохранён.',
].join('\n')

/**
 * Спека с заданным числом FR (по одному AC в форме When …, then …) — для
 * fixtures, где задачи покрывают ровно эти требования (FR-003, спека 016).
 */
export function specWithFrs(count) {
  const lines = ['# Functional Specification: Тест', '']
  for (let index = 1; index <= count; index += 1) {
    const id = String(index).padStart(3, '0')
    lines.push(`### FR-${id} — Требование ${id}`, `- [ ] AC-${id} — When шаг ${id}, then результат ${id}.`, '')
  }
  return lines.join('\n')
}

/**
 * Набор тестов: parseSlices, checkSpec, checkTasks, checkReport, checkReportCoverage, progress.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test }) {
  const GOOD_TASKS = [
    '- [x] **Slice 1: схема и миграция [FR-001,FR-002]**',
    '  - [x] T-001 — миграция таблицы [Agent: coder]',
    '  - [x] T-002 — тест чтения [Agent: reviewer]',
    '- [ ] **Slice 2: экспорт CSV [FR-003]**',
    '  - [ ] T-003 — генератор CSV [Agent: coder]',
    '  - [ ] T-004 — тест экспорта [Agent: reviewer]',
  ].join('\n')

  const GOOD_SPEC = [
    '# Functional Specification: Экспорт',
    '',
    '### FR-001 — Миграция',
    '- [ ] AC-001 — When запущена миграция, then таблица создана.',
    '',
    '### FR-002 — Чтение',
    '- [ ] AC-002 — When открыт список, then строки видны.',
    '',
    '### FR-003 — Экспорт',
    '- [ ] AC-003 — When нажата кнопка, then файл сохранён.',
  ].join('\n')

  await test('parseSlices: слайсы, FR, задачи и [x]', () => {
    const { slices } = parseSlices(GOOD_TASKS)
    assert.equal(slices.length, 2)
    assert.equal(slices[0].title, 'схема и миграция')
    assert.deepEqual(slices[0].frs, ['FR-001', 'FR-002'])
    assert.deepEqual(slices[0].tasks[0], {
      id: 'T-001',
      title: 'миграция таблицы',
      agent: 'coder',
      done: true,
    })
    assert.equal(slices[1].tasks[0].done, false)
    assert.equal(slices[1].tasks[1].agent, 'reviewer')
  })

  await test('parseSlices: пустой и кривой вход не бросает', () => {
    assert.deepEqual(parseSlices(''), { slices: [] })
    assert.deepEqual(parseSlices(undefined), { slices: [] })
    assert.deepEqual(parseSlices('- задач нет'), { slices: [] })
  })

  await test('checkSpec: шаблон не проходит', async () => {
    const template = await readFile(new URL('../../templates/functional-spec.md', import.meta.url), 'utf8')
    const checks = checkSpec(template)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /незаполненные заготовки/.test(problem)), checks.problems.join('; '))
  })

  await test('checkSpec: реальная спека проходит', async () => {
    const real = await readFile(
      new URL('../../examples/cases/01-new-spec/expected/functional-spec.md', import.meta.url),
      'utf8',
    )
    assert.deepEqual(checkSpec(real), { ok: true, problems: [] })
  })

  await test('checkSpec: FR без AC и AC без When/then', () => {
    const checks = checkSpec([
      '# Спека',
      '### FR-001 — Есть критерий',
      'AC-001 — When да, then нет.',
      '### FR-002 — Без критерия',
      '### FR-003 — Кривой критерий',
      'AC-003 — без формы.',
    ].join('\n'))
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /FR-002/.test(problem)), checks.problems.join('; '))
    assert.ok(checks.problems.some((problem) => /AC-003/.test(problem)), checks.problems.join('; '))
  })

  await test('checkSpec: пустой вход — проблемы, не исключение', () => {
    const checks = checkSpec('')
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.length > 0)
  })

  await test('checkSpec: заготовка называет строку и фрагмент', () => {
    const spec = [
      '# Спека',
      '### FR-001 — Схема',
      '- [ ] AC-001 — When файл лежит в `{{SESSION_FILE}}`, then он читается.',
    ].join('\n')
    const text = checkSpec(spec).problems.join('; ')
    assert.match(text, /незаполненные заготовки/)
    assert.match(text, /functional-spec\.md:3/)
    assert.match(text, /SESSION_FILE/)
    assert.match(text, /AC-001/)
  })

  await test('checkSpec: заготовка в описании слайса называет слайс, а не задачу', () => {
    const tasks = [
      '- [ ] **Slice 8: состояние [FR-001]**',
      '  > Готово когда: путь `{{SPEC_PATH}}` [Agent: coder]',
      '  - [ ] T-014 — тест схемы [Agent: reviewer]',
    ].join('\n')
    const spec = '### FR-001 — Схема\n- [ ] AC-001 — When a, then b.'
    const text = checkTasks(tasks, spec).problems.join('; ')
    assert.match(text, /tasks\.md:2 \(Slice 8\)/)
    assert.doesNotMatch(text, /T-014/)
  })

  await test('checkSpec: угловые скобки в примерах кода — не заготовки', () => {
    const spec = [
      '# Спека',
      '### FR-001 — Схема',
      '- [ ] AC-001 — When файл лежит в `.dspec/sessions/<id>.json`, then он читается.',
      '- [ ] AC-002 — When тег `<style>` с атрибутом, then пример не ошибка.',
    ].join('\n')
    assert.deepEqual(checkSpec(spec), { ok: true, problems: [] })
  })

  await test('checkSpec: описание разметки с многоточием — не заготовка', () => {
    const spec = [
      '# Спека',
      '### FR-001 — Схема',
      '- [ ] AC-001 — When в тексте запись с многоточием, then это не заготовка.',
      'Служебная метка — две фигурные скобки с многоточием: `{{…}}`.',
    ].join('\n')
    assert.deepEqual(checkSpec(spec), { ok: true, problems: [] })
  })

  await test('checkTasks: заготовка называет задачу', () => {
    const tasks = [
      '- [ ] **Slice 1: схема [FR-001]**',
      '  - [ ] T-010 — сделать `{{ACTION}}` [Agent: coder]',
      '  - [ ] T-011 — тест схемы [Agent: reviewer]',
    ].join('\n')
    const spec = '### FR-001 — Схема\n- [ ] AC-001 — When a, then b.'
    const text = checkTasks(tasks, spec).problems.join('; ')
    assert.match(text, /T-010/)
    assert.match(text, /ACTION/)
  })

  await test('checkTasks: угловые скобки в задаче — не заготовка', () => {
    const tasks = [
      '- [ ] **Slice 1: схема [FR-001]**',
      '  - [ ] T-010 — пример пути `.dspec/sessions/<id>.json` [Agent: coder]',
      '  - [ ] T-011 — тест схемы [Agent: reviewer]',
    ].join('\n')
    const spec = '### FR-001 — Схема\n- [ ] AC-001 — When a, then b.'
    assert.deepEqual(checkTasks(tasks, spec), { ok: true, problems: [] })
  })

  await test('checkTasks: согласованные задачи проходят', () => {
    assert.deepEqual(checkTasks(GOOD_TASKS, GOOD_SPEC), { ok: true, problems: [] })
  })

  await test('checkTasks: FR не покрыт слайсом', () => {
    const spec = `${GOOD_SPEC}\n### FR-004 — Лимит\nAC-004 — When много, then предупреждение.`
    const checks = checkTasks(GOOD_TASKS, spec)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /FR-004/.test(problem)), checks.problems.join('; '))
  })

  await test('checkTasks: нет тест-задачи и нет Agent', () => {
    const tasks = [
      '- [ ] **Slice 1: схема [FR-001]**',
      '  - [ ] T-001 — миграция',
      '- [ ] **Slice 2: экспорт [FR-002]**',
      '  - [ ] T-002 — генератор [Agent: coder]',
      '  - [ ] T-003 — тест экспорта [Agent: reviewer]',
    ].join('\n')
    const spec = [
      '### FR-001 — Схема',
      'AC-001 — When да, then нет.',
      '### FR-002 — Экспорт',
      'AC-002 — When да, then нет.',
    ].join('\n')
    const checks = checkTasks(tasks, spec)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /T-001/.test(problem) && /Agent/.test(problem)), checks.problems.join('; '))
    assert.ok(checks.problems.some((problem) => /без тест-задачи/.test(problem)), checks.problems.join('; '))
    const onlySpec = '### FR-001 — Схема\nAC-001 — When да, then нет.'
    const slice = (task) => `- [ ] **Slice 1: схема [FR-001]**\n  - [ ] T-001 — ${task}`
    for (const task of ['Проверить на тестовом контуре [Agent: coder]', 'миграция [Agent: reviewer]'])
      assert.deepEqual(checkTasks(slice(task), onlySpec), { ok: true, problems: [] }, task)
  })

  await test('checkTasks: слайс без задач', () => {
    const tasks = `${GOOD_TASKS}\n- [ ] **Slice 3: пусто [FR-003]**`
    const checks = checkTasks(tasks, GOOD_SPEC)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /без задач/.test(problem)), checks.problems.join('; '))
  })

  await test('checkReport: PASS с доказательством и FAIL с описанием проходят', () => {
    const report = [
      '# Verification Report',
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|----|----|----------|----------------|--------|',
      '| FR-001 | AC-001 | тест | `pnpm test`, вывод OK | PASS |',
      '| FR-002 | AC-002 | тест | падает: ожидали 2, получили 3 | FAIL |',
    ].join('\n')
    assert.deepEqual(checkReport(report), { ok: true, problems: [] })
  })

  await test('checkReport: PASS без доказательства и FAIL без описания', () => {
    const report = [
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|----|----|----------|----------------|--------|',
      '| FR-001 | AC-001 | тест | | PASS |',
      '| FR-002 | AC-002 | тест | | FAIL |',
    ].join('\n')
    const checks = checkReport(report)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /AC-001: PASS без доказательства/.test(problem)), checks.problems.join('; '))
    assert.ok(checks.problems.some((problem) => /AC-002: FAIL без описания/.test(problem)), checks.problems.join('; '))
  })

  await test('checkReport: заготовка в доказательстве — не доказательство', () => {
    const report = [
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|----|----|----------|----------------|--------|',
      '| FR-001 | AC-001 | тест | {{EVIDENCE}} | PASS |',
    ].join('\n')
    const checks = checkReport(report)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /AC-001: PASS без доказательства/.test(problem)), checks.problems.join('; '))
  })

  await test('checkReport: нет таблицы AC-статусов', () => {
    const checks = checkReport('# Отчёт\n\nВсё хорошо, PASS.')
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /таблицы AC-статусов/.test(problem)), checks.problems.join('; '))
  })

  await test('checkReport: колонка «Результат» вместо «Статус» — это таблица AC-статусов', () => {
    const report = [
      '| AC | Чем проверено | Результат |',
      '|----|---------------|-----------|',
      '| AC-001 | `node --test`, 77/77 | PASS |',
      '| AC-002 | тест `limit 0`, вывод OK | PASS |',
    ].join('\n')
    assert.deepEqual(checkReport(report), { ok: true, problems: [] })
  })

  await test('checkReport: статус без заголовка колонки распознаётся по значениям', () => {
    const report = [
      '| AC | Пункт |',
      '|----|-------|',
      '| AC-001 | PASS — вывод `node --test` |',
    ].join('\n')
    // Доказательства в такой таблице тоже нет — остаётся одна проблема, не две.
    const checks = checkReport(report)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /нет колонки Доказательство/.test(problem)), checks.problems.join('; '))
  })

  await test('checkReport: таблица с AC, но без статуса — не AC-статусы', () => {
    const report = ['| AC | Пункт |', '|----|-------|', '| AC-001 | сделать |'].join('\n')
    const checks = checkReport(report)
    assert.ok(checks.problems.some((problem) => /таблицы AC-статусов/.test(problem)), checks.problems.join('; '))
  })

  await test('progress: слайсы, задачи и текущая задача', () => {
    assert.deepEqual(progress(GOOD_TASKS), {
      slicesDone: 1,
      slicesTotal: 2,
      tasksDone: 2,
      tasksTotal: 4,
      currentTask: 'T-003',
    })
    assert.deepEqual(progress(''), {
      slicesDone: 0,
      slicesTotal: 0,
      tasksDone: 0,
      tasksTotal: 0,
      currentTask: null,
    })
  })

  await test('checkReport: матрица сверки не считается таблицей AC-статусов', () => {
    const report = [
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|----|----|----------|----------------|--------|',
      '| FR-001 | AC-001 | тест | вывод OK | PASS |',
      '',
      '| FR | AC | Раздел техспеки | Задачи | Доказательство | Статус |',
      '|----|----|-----------------|--------|----------------|--------|',
      '| FR-001 | AC-001 | §2.1 | T-001 | | PASS |',
    ].join('\n')
    assert.deepEqual(checkReport(report), { ok: true, problems: [] })
  })

  await test('checkReport: evidence=off пропускает PASS без доказательства', () => {
    const report = [
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|----|----|----------|----------------|--------|',
      '| FR-001 | AC-001 | вручную | | PASS |',
    ].join('\n')
    assert.equal(checkReport(report).ok, false)
    assert.deepEqual(checkReport(report, { requireEvidence: false }), { ok: true, problems: [] })
  })

  await test('checkReportCoverage: AC отчёта должны быть в спеке', () => {
    const spec = '### FR-001 — Тест\nAC-001 — When да, then нет.'
    const report = [
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|----|----|----------|----------------|--------|',
      '| FR-001 | AC-001 | тест | вывод | PASS |',
      '| FR-001 | AC-099 | тест | вывод | PASS |',
    ].join('\n')
    const checks = checkReportCoverage(report, spec)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /AC-099/.test(problem)), checks.problems.join('; '))
    assert.deepEqual(checkReportCoverage('| AC-001 | PASS |', spec), { ok: true, problems: [] })
    assert.deepEqual(checkReportCoverage(report, ''), { ok: true, problems: [] })
  })

  await test('reportStatuses: FAIL и NOT TESTED попадают в незакрытые', () => {
    const report = [
      '| FR | AC | Проверка | Доказательство | Статус |',
      '|----|----|----------|----------------|--------|',
      '| FR-001 | AC-001 | тест | вывод | PASS |',
      '| FR-001 | AC-002 | тест | ожидали 2, получили 3 | FAIL |',
      '| FR-001 | AC-003 | — | нет окружения | NOT TESTED |',
    ].join('\n')
    assert.deepEqual(reportStatuses(report), { fail: ['AC-002'], notTested: ['AC-003'] })
    assert.deepEqual(reportStatuses(''), { fail: [], notTested: [] })
  })

  await test('checkSpec: перенос строки и упоминание чужого FR не ломают разбор', () => {
    const spec = [
      '# Спека',
      '### FR-001 — Первое',
      '- [ ] AC-001 — When пользователь открыл список,',
      '  then строки видны, как в FR-002.',
      '',
      '### FR-002 — Второе',
      '- [ ] AC-002 — When нажата кнопка, then файл сохранён.',
    ].join('\n')
    assert.deepEqual(checkSpec(spec), { ok: true, problems: [] })
  })

  await test('checkSpec: дубль номера AC назван дублем', () => {
    const spec = [
      '# Спека',
      '### FR-001 — Первое',
      '- [ ] AC-001 — When нажата кнопка, then файл сохранён.',
      '### FR-002 — Второе',
      '- [ ] AC-001 — When нажата вторая кнопка, then файл закрыт.',
    ].join('\n')
    const checks = checkSpec(spec)
    assert.equal(checks.ok, false)
    assert.ok(checks.problems.some((problem) => /AC-001: номер повторяется/.test(problem)), checks.problems.join('; '))
  })
}
