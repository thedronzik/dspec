/**
 * Тесты dspec M0–M1: без DSH и без модели.
 * Проверяем то, что легко сломать: транслит, нумерацию, создание каталога,
 * разбор аргументов, стадии, роутер, механические проверки и контекст промпта.
 */

import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { nextIndex, slugify, transliterate } from '../lib/slug.js'
import { createSpec, deriveStage, listSpecs, matchSpec } from '../lib/state.js'
import { artifactsHash, parseArgs } from '../lib/index.js'
import { contextSectionText, machineChecks, nextStep, stageOf } from '../lib/router.js'

let passed = 0
const failures = []

async function test(label, fn) {
  try {
    await fn()
    passed += 1
  } catch (error) {
    failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const tmp = await mkdtemp(path.join(os.tmpdir(), 'dspec-test-'))

await test('transliterate кириллицы', () => {
  assert.equal(transliterate('Экспорт отчёта'), 'eksport otcheta')
  assert.equal(transliterate('Ёжик'), 'ezhik')
})

await test('slugify: русская тема даёт латинский слаг', () => {
  assert.equal(slugify('Экспорт отчёта в XLSX'), 'eksport-otcheta-v-xlsx')
})

await test('slugify: пустая тема даёт fallback', () => {
  assert.equal(slugify('!!!', 'spec-003'), 'spec-003')
})

await test('nextIndex: ширина по существующим', () => {
  assert.equal(nextIndex([]), '001')
  assert.equal(nextIndex(['001', '002']), '003')
  assert.equal(nextIndex(['189793']), '189794')
  assert.equal(nextIndex(['001', '189793']), '189794')
})

await test('parseArgs: тема → new, пусто → status', () => {
  assert.deepEqual(parseArgs(''), { command: 'status', rest: '' })
  assert.deepEqual(parseArgs('экспорт отчёта'), { command: 'new', rest: 'экспорт отчёта' })
  assert.deepEqual(parseArgs('approve'), { command: 'approve', rest: '' })
  assert.deepEqual(parseArgs('switch 003'), { command: 'switch', rest: '003' })
})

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

await test('deriveStage: draft → planned → sliced', async () => {
  const workspace = path.join(tmp, 'ws2')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Тест стадий', '# {{TOPIC}}')
  assert.equal(await deriveStage(spec.specDir, {}), 'draft')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  assert.equal(await deriveStage(spec.specDir, {}), 'planned')
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y\n')
  assert.equal(await deriveStage(spec.specDir, {}), 'sliced')
})

await test('deriveStage: approved сильнее файлов', async () => {
  const workspace = path.join(tmp, 'ws3')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Одобренная', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
  assert.equal(await deriveStage(spec.specDir, { stage: 'approved' }), 'approved')
})

await test('artifactsHash: правка меняет отпечаток', async () => {
  const workspace = path.join(tmp, 'ws4')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Отпечаток', '# {{TOPIC}}')
  const before = await artifactsHash(spec.specDir)
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
  const after = await artifactsHash(spec.specDir)
  assert.notEqual(before, after)
})

await test('matchSpec: номер, слаг, фрагмент', async () => {
  const specs = [
    { id: '001', slug: 'alpha', dir: '001-alpha' },
    { id: '002', slug: 'beta', dir: '002-beta' },
  ]
  assert.equal(matchSpec(specs, '002')?.dir, '002-beta')
  assert.equal(matchSpec(specs, 'alpha')?.dir, '001-alpha')
  assert.equal(matchSpec(specs, 'bet')?.dir, '002-beta')
  assert.equal(matchSpec(specs, 'нет'), undefined)
})

await test('nextStep: шаг и текст для каждой стадии', () => {
  const expected = {
    draft: 'tech',
    planned: 'tasks',
    sliced: 'gate1',
    approved: 'implement',
    implemented: 'verify',
    verified: 'gate2',
    completed: 'done',
    reopened: 'spec',
  }
  for (const [stage, step] of Object.entries(expected)) {
    const next = nextStep(stage)
    assert.equal(next.step, step, `стадия ${stage}`)
    assert.equal(typeof next.text, 'string')
    assert.ok(next.text.length > 0, `стадия ${stage}: пустой текст шага`)
  }
})

await test('contextSectionText: активная спека даёт путь и стадию', async () => {
  const workspace = path.join(tmp, 'ws-context')
  await mkdir(path.join(workspace, '.dspec'), { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Активная спека', '# {{TOPIC}}')
  await writeFile(
    path.join(spec.specDir, 'functional-spec.md'),
    '# Functional Specification: Активная спека\n\n- **Status:** Draft\n\nFR-001 — требование.\nAC-001 — When да, then нет.\n',
  )
  await writeFile(path.join(workspace, '.dspec', 'state.json'), JSON.stringify({ spec: spec.dir, stage: 'draft' }))
  const text = contextSectionText({ workspace })
  assert.match(text, /001-aktivnaya-speka/)
  assert.match(text, /стадия `draft`/)
  assert.match(text, /Следующий шаг/)
})

await test('contextSectionText: без активной спеки — пустая строка', () => {
  assert.equal(contextSectionText({ workspace: path.join(tmp, 'ws-context-empty') }), '')
})

await test('machineChecks: шаблон не проходит', async () => {
  const workspace = path.join(tmp, 'ws-checks-template')
  await mkdir(workspace, { recursive: true })
  const template = await readFile(new URL('../templates/functional-spec.md', import.meta.url), 'utf8')
  const spec = await createSpec(workspace, 'context/spec', 'Шаблонная спека', template)
  const checks = machineChecks(spec.specDir)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /заполнен шаблон/.test(problem)), checks.problems.join('; '))
})

await test('machineChecks: спека без AC не проходит', async () => {
  const workspace = path.join(tmp, 'ws-checks-bad')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Без критериев', '# {{TOPIC}}')
  await writeFile(path.join(spec.specDir, 'functional-spec.md'), '# Без критериев\n\nFR-001 — требование.\n')
  const checks = machineChecks(spec.specDir)
  assert.equal(checks.ok, false)
  assert.ok(checks.problems.some((problem) => /AC-/.test(problem)), checks.problems.join('; '))
})

await test('machineChecks: FR и AC проходят', async () => {
  const workspace = path.join(tmp, 'ws-checks-ok')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'С критериями', '# {{TOPIC}}')
  await writeFile(
    path.join(spec.specDir, 'functional-spec.md'),
    '# С критериями\n\nFR-001 — требование.\nAC-001 — When да, then нет.\n',
  )
  assert.deepEqual(machineChecks(spec.specDir), { ok: true, problems: [] })
})

await test('stageOf: tech → planned, tasks → sliced', async () => {
  const workspace = path.join(tmp, 'ws-stageof')
  await mkdir(workspace, { recursive: true })
  const spec = await createSpec(workspace, 'context/spec', 'Стадии роутера', '# {{TOPIC}}')
  assert.equal(await stageOf(spec.specDir, {}), 'draft')
  await writeFile(path.join(spec.specDir, 'technical-considerations.md'), '# tech')
  assert.equal(await stageOf(spec.specDir, {}), 'planned')
  await writeFile(path.join(spec.specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n')
  assert.equal(await stageOf(spec.specDir, {}), 'sliced')
})

await rm(tmp, { recursive: true, force: true })

if (failures.length > 0) {
  console.error(`FAILED ${failures.length}, passed ${passed}`)
  for (const failure of failures) console.error(` - ${failure}`)
  process.exit(1)
}
console.log(`OK: ${passed} тестов`)
