/**
 * Цитата этапа и готовность стадии (спека 016): одна стадия в строке `◆`, без
 * строки прогресса, ошибки проверок отдельной строкой, `ready` из проверок,
 * маркер `[NEEDS CLARIFICATION: …]` держит `draft`.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../../lib/index.js'
import { checkSpec, openQuestions } from '../../lib/checks.js'
import { deriveStage, stageFromFiles } from '../../lib/state.js'
import { formatSpecQuote } from '../../lib/status-ui.js'
import { specWithFrs } from './checks.mjs'

/** Цитата с полными данными: ◆ с темой, гейты и следующий шаг. */
const quoted = (extra = {}) => formatSpecQuote({
  spec: '016-quote',
  stage: 'ready',
  topic: 'правка цитаты в конце ответа',
  next: '/dspec build',
  action: 'проверить артефакты и начать работы',
  gates: { gate1: 'pending', gate1At: '', gate2: 'pending' },
  ...extra,
})

/** Каталог workspace со спекой: specText и tasks — содержимое артефактов. */
async function writeSpec(dir, { specText, tasks }) {
  const specDir = path.join(dir, 'context', 'spec', '001-demo')
  await mkdir(specDir, { recursive: true })
  await writeFile(path.join(specDir, 'functional-spec.md'), specText)
  await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
  await writeFile(path.join(specDir, 'tasks.md'), tasks)
  await mkdir(path.join(dir, '.dspec'), { recursive: true })
  return specDir
}

/** Подделка DSH: обработчик команды dspec и доставленный модели промпт. */
function host() {
  const state = { handler: undefined, delivered: [] }
  apply({
    get: () => undefined,
    effect: () => () => {},
    on: () => {},
    inject: () => {},
    systemPrompt: { section: () => {} },
    commands: { register: (definition) => { state.handler = definition.handler } },
  }, {})
  const agent = (dir) => ({
    session: { header: { cwd: dir } },
    followup: async (message) => {
      state.delivered.push(message)
      return true
    },
  })
  return {
    run: (dir, rawInput) => state.handler({ rawInput, agent: agent(dir) }),
    delivered: state.delivered,
  }
}

/** Каталог времени жизни теста: mkdtemp в системном tmp. */
async function tempWorkspace(prefix) {
  return mkdtemp(path.join(os.tmpdir(), prefix))
}

/**
 * Набор тестов: цитата, ошибки, проверки готовности и переходы draft/ready.
 * Временные каталоги создаются в системном tmp и удаляются каждым тестом.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('AC-001: стадия ровно один раз — в первой строке `◆` вместе с темой', () => {
    const quote = quoted()
    assert.match(quote.split('\n')[0], /^> - \*\*◆ 016-quote · ready · правка цитаты в конце ответа\*\*$/)
    // Слово стадии в цитате одно: второй подписи состояния нет.
    assert.equal((quote.match(/ready/g) ?? []).length, 1, 'стадия напечатана повторно')
    assert.equal((quote.match(/◆/g) ?? []).length, 1, 'строка ◆ не одна')
    assert.doesNotMatch(quote, /\*\*status\*\*|\*\*stage\*\*/, 'вторая сущность состояния вернулась')
  })

  await test('AC-002: строки progress нет ни при каких данных, даже при полных slices/tasks', () => {
    assert.doesNotMatch(quoted(), /progress/)
    // Параметр progress, если его всё же передали, печати не добавляет.
    const legacy = formatSpecQuote({
      spec: '001-a',
      stage: 'working',
      progress: { slicesDone: 9, slicesTotal: 9, tasksDone: 48, tasksTotal: 48, currentTask: 'T-045' },
    })
    assert.doesNotMatch(legacy, /progress|slices|tasks/)
  })

  await test('AC-003: гейты и next на месте; без данных строк нет', () => {
    const quote = quoted()
    assert.match(quote, /^> - 🚦 \*\*gates:\*\* G1 not approved · G2 not open$/m)
    assert.match(quote, /^> - ▶ \*\*next:\*\* \/dspec build — проверить артефакты и начать работы$/m)
    // Порядок строк фиксирован: ◆, gates, next — цитату копируют в ответ целиком.
    assert.deepEqual(quote.split('\n').map((line) => line.split(' ')[2]), ['**◆', '🚦', '▶'])
    // Нет гейтов и шага — нет и строк.
    assert.doesNotMatch(formatSpecQuote({ spec: '001-a', stage: 'draft' }), /\*\*gates:\*\*|\*\*next:\*\*/)
  })

  await test('AC-004: тема длиннее 60 символов обрезается многоточием', () => {
    const line = formatSpecQuote({ spec: '001-a', stage: 'draft', topic: 'о'.repeat(70) }).split('\n')[0]
    const topic = line.slice(line.lastIndexOf(' · ') + 3, -2)
    assert.equal(topic.length, 60, 'тема не длиннее 60 символов вместе с многоточием')
    assert.ok(topic.endsWith('…'), 'тема обрезана многоточием')
    assert.ok(line.endsWith(`${topic}**`), 'цитата не перенесла остальные строки')
    // Короткая тема печатается целиком.
    assert.match(formatSpecQuote({ spec: '001-a', stage: 'draft', topic: 'кратко' }), /^> - \*\*◆ 001-a · draft · кратко\*\*$/m)
  })

  await test('AC-005: ошибки — число, первая причина и (+K)', () => {
    const one = formatSpecQuote({ spec: '001-a', stage: 'draft', errors: ['functional-spec.md: AC-002 без формы When …'] })
    assert.match(one, /^> - ⛔ \*\*errors:\*\* 1 — functional-spec\.md: AC-002 без формы When …$/m)
    assert.doesNotMatch(one, /\(\+/, 'одна причина — без счётчика остальных')
    const three = formatSpecQuote({ spec: '001-a', stage: 'draft', errors: ['первая', 'вторая', 'третья'] })
    assert.match(three, /^> - ⛔ \*\*errors:\*\* 3 — первая \(\+2\)$/m)
  })

  await test('AC-006: без проблем строки errors нет, остальной состав не меняется', () => {
    const base = quoted()
    assert.doesNotMatch(base, /\*\*errors\*\*/)
    for (const empty of [[], ['', '   '], undefined, null]) {
      assert.equal(quoted({ errors: empty }), base, `errors=${JSON.stringify(empty)} изменили цитату`)
    }
  })

  await test('AC-007: многострочная причина попадает в цитату одной строкой', () => {
    const quote = formatSpecQuote({ spec: '001-a', stage: 'draft', errors: ['tasks.md: слайс «x»\nне покрыт FR-001'] })
    const errors = quote.split('\n').filter((line) => line.includes('**errors:**'))
    assert.equal(errors.length, 1, 'строка errors одна')
    assert.match(errors[0], /^> - ⛔ \*\*errors:\*\* 1 — tasks\.md: слайс «x» не покрыт FR-001$/)
  })

  await test('пустые данные: ни пустых строк, ни двойных « · »', () => {
    // Без данных цитата — одна строка со стадией draft по умолчанию.
    assert.deepEqual(formatSpecQuote({}).split('\n'), ['> - **◆ draft**'])
    // Пустые спека, тема и шаг не оставляют висящего разделителя.
    assert.deepEqual(formatSpecQuote({ spec: '001-a', stage: 'ready', topic: '  ' }).split('\n'), ['> - **◆ 001-a · ready**'])
    for (const quote of [quoted(), formatSpecQuote({ spec: '001-a', stage: 'ready', topic: '  ' })]) {
      assert.doesNotMatch(quote, /\s·\s*$|\s·\s·/, 'двойной или висящий разделитель')
      assert.doesNotMatch(quote, /^> $/m, 'пустая строка цитаты')
    }
  })

  await test('AC-008: чистые артефакты без маркеров дают ready', () => {
    const files = { hasTasks: true, hasTech: true, tasksText: '- [ ] **Slice 1: x [FR-001]**\n', specOk: true, tasksOk: true }
    assert.equal(stageFromFiles(files), 'ready')
    // Каждый провал готовности (или открытый вопрос) — draft (AC-009).
    for (const broken of [{ specOk: false }, { tasksOk: false }, { hasTech: false }, { hasOpenQuestions: true }]) {
      assert.equal(stageFromFiles({ ...files, ...broken }), 'draft', JSON.stringify(broken))
    }
  })

  await test('AC-009: маркер в прозе — открытый вопрос, в коде — нет', () => {
    const prose = '# Спека\n\nFR-001 — x.\n- [ ] AC-001 — When a, then b.\n\n- Поле? [NEEDS CLARIFICATION: какое поле]\n'
    assert.equal(openQuestions(prose).length, 1)
    assert.ok(checkSpec(prose).problems.some((problem) => /открытые вопросы к пользователю/.test(problem)))
    // Инлайн-код и fenced code-блок — пример, а не вопрос.
    assert.equal(openQuestions(`${prose}Пример: \`[NEEDS CLARIFICATION: пример]\`\n`).length, 1)
    assert.equal(openQuestions(`${prose}\n\`\`\`text\n[NEEDS CLARIFICATION: в блоке]\n\`\`\`\n`).length, 1)
    const onlyCode = [
      '- `[NEEDS CLARIFICATION: inline]`',
      '',
      '~~~',
      '[NEEDS CLARIFICATION: в блоке]',
      '~~~',
    ].join('\n')
    assert.deepEqual(openQuestions(onlyCode), [])
    // Маркер в прозе после код-блока снова считается вопросом.
    assert.equal(openQuestions(`${onlyCode}\n\n- Вопрос? [NEEDS CLARIFICATION: после блока]\n`).length, 1)
  })

  await test('AC-009: build на draft не начинает работы, на ready одобряет', async () => {
    const dir = await tempWorkspace('dspec-quote-build-')
    try {
      const files = {
        specText: specWithFrs(3),
        tasks: '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n',
      }
      const panel = host()
      // Draft с открытым вопросом — не начало работ, какие бы стадии ни были в state.
      const specDir = await writeSpec(dir, { ...files, specText: `${files.specText}\n- Поле? [NEEDS CLARIFICATION: какое поле]\n` })
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'draft' }))
      const blocked = await panel.run(dir, 'build')
      assert.equal(blocked.kind, 'error', blocked.text)
      assert.match(blocked.text, /Текущая стадия: draft/)
      assert.equal(panel.delivered.length, 0, 'на draft ушёл промпт')
      assert.equal(await deriveStage(specDir, { stage: 'draft' }), 'draft')
      // Вопрос решён, маркер снят: готовность доказана файлами, стадия ready.
      await writeFile(path.join(specDir, 'functional-spec.md'), files.specText)
      assert.equal(await deriveStage(specDir, { stage: 'draft' }), 'ready')
      const started = await host().run(dir, 'build')
      assert.equal(started.kind, 'success', started.text)
      assert.match(started.text, /Запущено \(001-demo\)/)
      const saved = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(saved.stage, 'working')
      assert.equal(typeof saved.approvedAt, 'string')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-010: build на ready одобряет объём и ведёт стадию в working', async () => {
    const dir = await tempWorkspace('dspec-quote-ready-')
    try {
      const specDir = await writeSpec(dir, {
        specText: specWithFrs(3),
        tasks: '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n',
      })
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'draft' }))
      assert.equal(await deriveStage(specDir, {}), 'ready')
      const started = await host().run(dir, 'build')
      assert.equal(started.kind, 'success', started.text)
      assert.match(started.text, /Запущено \(001-demo\)/)
      const saved = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(saved.stage, 'working')
      assert.equal(typeof saved.approvedAt, 'string')
      assert.equal(typeof saved.approvalHash, 'string')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-010: правка артефактов после одобрения сбрасывает его в ready', async () => {
    const dir = await tempWorkspace('dspec-quote-stale-')
    try {
      const { artifactsHash } = await import('../../lib/approval.js')
      const specDir = await writeSpec(dir, {
        specText: specWithFrs(3),
        tasks: '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n',
      })
      const approved = JSON.stringify({
        spec: '001-demo',
        stage: 'working',
        approvedAt: '2026-12-05T09:00:00.000Z',
        approvalHash: await artifactsHash(specDir),
      })
      await writeFile(path.join(dir, '.dspec', 'state.json'), approved)
      // Артефакты изменились после одобрения.
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n  - [ ] T-002 — ещё [Agent: coder]\n')
      const out = await host().run(dir, 'build')
      // Следующий build сбрасывает одобрение и возвращает спеку в ready.
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /одобрение сброшено/)
      const saved = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(saved.stage, 'working')
      assert.equal(typeof saved.approvedAt, 'string', 'новое одобрение записано')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-010: правка артефактов после одобрения сбрасывает его в draft при битых проверках', async () => {
    const dir = await tempWorkspace('dspec-quote-stale-draft-')
    try {
      const { artifactsHash } = await import('../../lib/approval.js')
      const specDir = await writeSpec(dir, {
        specText: specWithFrs(3),
        tasks: '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n',
      })
      const approved = JSON.stringify({
        spec: '001-demo',
        stage: 'working',
        approvedAt: '2026-12-05T09:00:00.000Z',
        approvalHash: await artifactsHash(specDir),
      })
      await writeFile(path.join(dir, '.dspec', 'state.json'), approved)
      // Артефакты изменились и больше не проходят проверки покрытия.
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: работа [FR-001]**\n  - [ ] T-001 — тест [Agent: reviewer]\n')
      const out = await host().run(dir, 'build')
      // Сброс одобрения (ready) и пересчёт по файлам дают draft: работы не идут.
      assert.equal(out.kind, 'error', out.text)
      assert.match(out.text, /Текущая стадия: draft/)
      assert.equal(await deriveStage(specDir, { stage: 'draft' }), 'draft')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-011: старые стадии пересчитываются без потери approvedAt/acceptedAt', async () => {
    const dir = await tempWorkspace('dspec-quote-legacy-')
    try {
      const specDir = await writeSpec(dir, {
        specText: specWithFrs(3),
        tasks: '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n',
      })
      const legacy = { stage: 'sliced', approvedAt: '2026-12-01T09:00:00.000Z', acceptedAt: '2026-12-03T15:00:00.000Z' }
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify(legacy))
      // Старые значения нормализуются, а по файлам спека готова: стадия ready.
      for (const stage of ['sliced', 'planned', 'reopened', 'draft']) {
        assert.equal(await deriveStage(specDir, { ...legacy, stage }), 'ready', stage)
      }
      const reread = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(reread.approvedAt, legacy.approvedAt)
      assert.equal(reread.acceptedAt, legacy.acceptedAt)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-012: сняли маркер — стадия сама вернулась в ready', async () => {
    const dir = await tempWorkspace('dspec-quote-marker-')
    try {
      const clean = specWithFrs(3)
      const specDir = await writeSpec(dir, {
        specText: `${clean}\n- Поле X? [NEEDS CLARIFICATION: какое поле X]\n`,
        tasks: '- [ ] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n',
      })
      assert.equal(await deriveStage(specDir, { stage: 'ready' }), 'draft')
      // Ответ получен, маркер снят — без команды стадия снова ready.
      await writeFile(path.join(specDir, 'functional-spec.md'), clean)
      assert.equal(await deriveStage(specDir, { stage: 'draft' }), 'ready')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('fix после done: замечание снимает приёмку и возвращает пересчёт по файлам', async () => {
    const dir = await tempWorkspace('dspec-quote-fix-')
    try {
      const accepted = `${specWithFrs(3).replace('# Functional Specification: Тест', '# Functional Specification: Тест\n\n- **Status:** Completed')}`
      const specDir = await writeSpec(dir, {
        specText: accepted,
        tasks: '- [x] **Slice 1: работа [FR-001,FR-002,FR-003]**\n  - [x] T-001 — тест [Agent: reviewer]\n',
      })
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify({ stage: 'done', acceptedAt: '2026-12-05T10:00:00.000Z' }))
      await writeFile(path.join(dir, '.dspec', 'state.json'), JSON.stringify({ spec: '001-demo', stage: 'done', acceptedAt: '2026-12-05T10:00:00.000Z' }))
      const out = await host().run(dir, 'поправить AC-002')
      assert.equal(out.kind, 'success', out.text)
      // Спека 026: markdown статусом не переписывается; стадию решает state.json,
      // отметка о переоткрытии (reportStaleAt) блокирует legacy Status: Completed.
      assert.match(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), /Status:\**\s*Completed/)
      const saved = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(saved.stage, 'ready')
      assert.equal(typeof saved.reportStaleAt, 'string')
      assert.equal('acceptedAt' in saved, false, 'дата приёмки сброшена')
      // Отчёт в течение правки не обновлялся: пересчёт даёт ready (ждёт Г1).
      assert.equal(await deriveStage(specDir, saved), 'ready')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
