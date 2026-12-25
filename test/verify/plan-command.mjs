/**
 * Спека 024, Slice 1: команда `/dspec plan [замечание]` для активной спеки.
 *
 * Команда запускает этап планирования, называет недостающие артефакты и
 * проблемы проверок, стадию не пишет (её пересчитывает `deriveStage`), без
 * активной спеки отвечает ошибкой и ничего не создаёт, а аргумент после `plan`
 * уходит в сообщение как замечание к плану, не создавая новую спеку.
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../../lib/index.js'
import { deriveStage } from '../../lib/state.js'
import { GOOD_SPEC } from './checks.mjs'

/** Чистый план: один слайс, покрывающий FR-001…FR-003 эталонной спеки. */
const CLEAN_TASKS = '- [ ] **Slice 1: работа и тест [FR-001,FR-002,FR-003]**\n  - [ ] T-001 — тест [Agent: reviewer]\n'

/** Подделка DSH: обработчик команды `dspec` и доставленные промпты. */
function planHost(answer) {
  let handler
  const delivered = []
  apply({
    get: (name) => (name === 'userQuestions' && answer !== undefined ? { ask: async () => answer } : undefined),
    effect: () => () => {},
    on: () => {},
    inject: () => {},
    systemPrompt: { section: () => {} },
    commands: { register: (definition) => { handler = definition.handler } },
  }, {})
  const agent = (dir) => ({
    session: { header: { id: 'sess', cwd: dir } },
    followup: async (message) => { delivered.push(message); return true },
  })
  return { run: (dir, rawInput) => handler({ rawInput, agent: agent(dir) }), delivered }
}

/** Каталог спеки `001-demo` и указатель активной спеки в сессии `sess`. */
async function workspaceWithActive(prefix, files = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  const specDir = path.join(dir, 'context', 'spec', '001-demo')
  await mkdir(specDir, { recursive: true })
  await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
  await writeFile(path.join(specDir, 'functional-spec.md'), files.spec ?? GOOD_SPEC)
  if (files.tasks !== undefined) await writeFile(path.join(specDir, 'tasks.md'), files.tasks)
  await writeFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), JSON.stringify({ spec: '001-demo' }))
  return { dir, specDir }
}

/** Состояние спеки на диске: нет файла — пустой объект (команда его не писала). */
async function stateOnDisk(specDir) {
  if (!existsSync(path.join(specDir, 'state.json'))) return {}
  return JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
}

/** Текст доставленного промпта: строка как есть или сообщение ядра с блоками. */
function promptText(message) {
  if (typeof message === 'string') return message
  const content = Array.isArray(message?.content) ? message.content : []
  return content.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('\n')
}

/**
 * Набор тестов: команда `/dspec plan`.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void> }} ctx
 */
export async function run({ test }) {
  await test('AC-001: тема и стадия в сообщении plan — по реальному каталогу спеки', async () => {
    // Спека с узнаваемой темой и без техспеки/tasks.md: draft. Путь в runStage
    // обязан быть абсолютным — иначе тема падает в basename каталога, а стадия
    // считается по несуществующему пути (правка по ревью лида).
    const { dir } = await workspaceWithActive('dspec-024-plan-topic-', {
      spec: '# Functional Specification: Тема для плана\n\n- **Status:** Draft\n\nFR-001 — требование.\n- [ ] AC-001 — When да, then нет.\n',
    })
    try {
      const host = planHost()
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      const printed = promptText(host.delivered[0])
      // Тема из functional-spec.md, а не имя каталога `001-demo`.
      assert.match(printed, /Тема: \*\*Тема для плана\*\*/)
      assert.match(printed, /Аргументы: Тема для плана/)
      assert.doesNotMatch(printed, /Тема: \*\*001-demo\*\*/)
      assert.doesNotMatch(printed, /Аргументы: 001-demo/)
      // Стадия в цитате — реальная: draft, а не «каталог не найден».
      assert.match(printed, /> - \*\*◆ 001-demo · draft · Тема для плана\*\*/)
      assert.doesNotMatch(printed, /functional-spec\.md: нет файла functional-spec\.md/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-002: /dspec plan на ready-спеке без выбора — команды, без лишнего вызова', async () => {
    const { dir } = await workspaceWithActive('dspec-024-plan-ready-topic-', {
      spec: '# Functional Specification: Тема для плана\n\n- **Status:** Draft\n\nFR-001 — требование.\n- [ ] AC-001 — When да, then нет.\n',
      tasks: CLEAN_TASKS,
    })
    try {
      await writeFile(path.join(dir, 'context', 'spec', '001-demo', 'technical-considerations.md'), '# tech\n')
      // Сервиса вопросов нет — не угадываем: называем /dspec build и /dspec opinion.
      const host = planHost()
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /\/dspec build/)
      assert.match(out.text, /\/dspec opinion/)
      assert.equal(host.delivered.length, 0, 'без выбора ушёл лишний промпт')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
  await test('AC-001/AC-004: /dspec plan из draft шлёт этап plan с замечанием, стадию не пишет', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-024-plan-draft-')
    try {
      const specBefore = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
      const pointerBefore = await readFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), 'utf8')
      const host = planHost()
      const out = await host.run(dir, 'plan исправить технику')
      assert.equal(out.kind, 'success', out.text)
      // AC-001: оба отсутствующих артефакта названы и в ответе, и в сообщении.
      assert.match(out.text, /technical-considerations\.md/)
      assert.match(out.text, /tasks\.md/)
      assert.equal(host.delivered.length, 1, 'промпт этапа plan не отправлен')
      // Текст доставленного промпта: строка или объект сообщения ядра.
      const printed = promptText(host.delivered[0])
      assert.match(printed, /# Этап plan/)
      assert.match(printed, /## Чего не хватает\n- technical-considerations\.md — нет файла\n- tasks\.md — нет файла\n/)
      // Стадия цитаты — реальная: путь до runStage доходит абсолютным.
      assert.match(printed, /> - \*\*◆ 001-demo · draft · Экспорт\*\*/)
      // AC-004: аргумент — замечание к плану, а не новая спека. Тема — из
      // `functional-spec.md` («Экспорт»), а не имя каталога: runStage получает
      // абсолютный путь и читает тему по нему.
      assert.match(printed, /Аргументы: Экспорт \(замечание к плану: исправить технику\)/)
      const created = (await readdir(path.join(dir, 'context', 'spec'))).filter((name) => name !== '001-demo')
      assert.deepEqual(created, [], 'команда создала новую спеку')
      // Стадия не пишется: ни stage, ни reportStaleAt, ни cr; Status: прежний.
      const saved = await stateOnDisk(specDir)
      assert.equal(saved.stage, undefined, 'команда записала стадию')
      assert.equal(saved.reportStaleAt, undefined, 'команда пометила отчёт устаревшим')
      assert.equal(saved.cr, undefined, 'замечание записано как CR')
      assert.equal(await readFile(path.join(specDir, 'functional-spec.md'), 'utf8'), specBefore)
      assert.equal(await readFile(path.join(dir, '.dspec', 'sessions', 'sess.json'), 'utf8'), pointerBefore)
      assert.equal(await deriveStage(specDir, saved), 'draft')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-002: /dspec plan из ready — стадия ready без записи и без промпта', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-024-plan-ready-', { tasks: CLEAN_TASKS })
    try {
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      assert.equal(await deriveStage(specDir, {}), 'ready')
      const host = planHost()
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /\/dspec build/)
      // План полный — блока «Чего не хватает» нет ни в ответе, ни в сообщении.
      assert.doesNotMatch(out.text, /Чего не хватает/)
      assert.equal(host.delivered.length, 0, 'без выбора ушёл лишний промпт')
      assert.equal((await stateOnDisk(specDir)).stage, undefined, 'команда записала стадию')
      assert.equal(await deriveStage(specDir, {}), 'ready')
      // Пересчёт по файлам без отдельной команды: /dspec зовёт build.
      const status = await host.run(dir, '')
      assert.match(status.text, /\/dspec build/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-002: /dspec opinion — явный read-only этап, стадия не пишется', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-opinion-', { tasks: CLEAN_TASKS })
    try {
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      const host = planHost()
      const out = await host.run(dir, 'opinion')
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /Мнение по спеке \(context\/spec\/001-demo\)/)
      assert.equal(host.delivered.length, 1, 'opinion не отправлен')
      const printed = promptText(host.delivered[0])
      assert.match(printed, /# Этап opinion/)
      assert.match(printed, /> - \*\*◆ 001-demo · ready · Экспорт\*\*/)
      assert.equal((await stateOnDisk(specDir)).stage, undefined, 'opinion записал стадию')
      assert.equal(await deriveStage(specDir, {}), 'ready')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('plan на working: прогресс и /dspec build, работы не запускаются', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-plan-working-', { tasks: CLEAN_TASKS })
    try {
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify({
        stage: 'working',
        approvedAt: '2026-12-05T10:00:00.000Z',
        approvalHash: null,
      }))
      const host = planHost()
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /Работы идут/)
      assert.match(out.text, /\/dspec build/)
      assert.match(out.text, /задачи 0\/1/)
      assert.equal(host.delivered.length, 0, 'plan на working запустил build')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('plan на working: выбор «продолжить работы» запускает build', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-plan-working-build-', { tasks: CLEAN_TASKS })
    try {
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      await writeFile(path.join(specDir, 'state.json'), JSON.stringify({
        stage: 'working',
        approvedAt: '2026-12-05T10:00:00.000Z',
        approvalHash: null,
      }))
      const host = planHost({ answers: [{ id: 'working', selected: ['продолжить работы'] }] })
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      assert.equal(host.delivered.length, 1, 'build не отправлен')
      assert.match(promptText(host.delivered[0]), /# Этап build/)
      assert.match(out.text, /Запущено \(001-demo\)/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('plan на ready: выбор «мнение по спеке» отправляет opinion', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-plan-ready-opinion-', { tasks: CLEAN_TASKS })
    try {
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      const host = planHost({ answers: [{ id: 'ready', selected: ['мнение по спеке'] }] })
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      assert.equal(host.delivered.length, 1, 'opinion не отправлен')
      assert.match(promptText(host.delivered[0]), /# Этап opinion/)
      assert.match(out.text, /Мнение по спеке/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('plan на ready: выбор «взять в работу» запускает build', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-plan-ready-build-', { tasks: CLEAN_TASKS })
    try {
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      const host = planHost({ answers: [{ id: 'ready', selected: ['взять в работу'] }] })
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      // build-промпт, а не plan/opinion: спека взята в работу.
      assert.match(promptText(host.delivered[0]), /# Этап build/)
      assert.match(out.text, /Запущено \(001-demo\)/)
      assert.equal((await stateOnDisk(specDir)).stage, 'working')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-003: /dspec plan без активной спеки — ошибка без каталога и состояния', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-024-plan-none-'))
    try {
      const host = planHost()
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'error', out.text)
      assert.match(out.text, /Нет активной спеки/)
      assert.equal(host.delivered.length, 0, 'промпт отправлен без спеки')
      // Ни каталога спек, ни состояния: команда ничего не создала.
      assert.equal(existsSync(path.join(dir, 'context')), false, 'создан каталог спек')
      assert.equal(existsSync(path.join(dir, '.dspec')), false, 'создано состояние')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-007: /dspec build на draft называет /dspec plan и недостающий артефакт', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-024-build-draft-')
    try {
      const host = planHost()
      const out = await host.run(dir, 'build')
      assert.equal(out.kind, 'error', out.text)
      // Отказ: конкретные файлы и команда плана, а не повторный build.
      assert.match(out.text, /нет файла technical-considerations\.md/)
      assert.match(out.text, /нет файла tasks\.md/)
      assert.match(out.text, /\/dspec plan/)
      assert.equal(host.delivered.length, 0, 'работы начались на draft')
      // Стадия осталась draft: отказ ничего не одобрил и не записал.
      assert.equal(await deriveStage(specDir, await stateOnDisk(specDir)), 'draft')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('FR-003/AC-009: /dspec plan — известная команда, а не замечание', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-024-plan-known-')
    try {
      const host = planHost()
      const out = await host.run(dir, 'plan исправить технику')
      assert.equal(out.kind, 'success', out.text)
      // Ветка «неизвестная команда → замечание» оставила бы CR и отметку отчёта.
      assert.equal(existsSync(path.join(specDir, 'state.json')), false,
        `состояние записано как замечание: ${JSON.stringify(await stateOnDisk(specDir))}`)
      // Следующий /dspec называет ту же команду — /dspec plan (AC-008).
      const status = await host.run(dir, '')
      assert.match(status.text, /Дальше: добрать план: нет technical-considerations\.md, tasks\.md/)
      assert.match(status.text, /\/dspec plan/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('new: длинный запрос остаётся в request.md, а не в заголовке спеки', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-new-request-'))
    try {
      const request = [
        'Расшифровка текста постановки задачи клиента от меня:',
        '1. виджет - это желтый значок-подарка в правом нижнем углу',
        '2. при клике или 3-5 сек он раскрывается в фирменный виджет',
      ].join('\n')
      const host = planHost()
      const out = await host.run(dir, `new https://crm.com/task/191213\n${request}`)
      assert.equal(out.kind, 'success', out.text)

      const specDir = path.join(dir, 'context', 'spec', '191213-task')
      const specText = await readFile(path.join(specDir, 'functional-spec.md'), 'utf8')
      // Тема одна и короткая: текста запроса в шапке нет вовсе.
      assert.match(specText, /^# Functional Specification: Задача crm\.com 191213$/m)
      assert.doesNotMatch(specText, /Расшифровка|виджет - это/)
      assert.equal((specText.match(/Задача crm\.com 191213/g) ?? []).length, 1)
      assert.match(specText, /- \*\*Source:\*\* https:\/\/crm\.com\/task\/191213/)
      assert.doesNotMatch(specText, /\*\*Topic:\*\*/)

      // Полный запрос — в отдельном источнике, модель получает путь, а не копию.
      const requestText = await readFile(path.join(specDir, 'request.md'), 'utf8')
      assert.match(requestText, /Расшифровка текста постановки/)
      assert.match(requestText, /https:\/\/crm\.com\/task\/191213/)
      // Переводы строк сохранились: parseArgs не склеил ТЗ в одну строку.
      assert.match(requestText, /от меня:\n1\. виджет[^\n]*\n2\. при клике/)
      const prompt = promptText(host.delivered[0])
      assert.match(prompt, /request\.md/)
      assert.match(prompt, /## Текст пользователя к задаче/)
      assert.match(prompt, /Аргументы: Задача crm\.com 191213/)
      assert.doesNotMatch(prompt, /Расшифровка текста постановки/)

      // source в состоянии спеки — только ссылка, а не весь запрос.
      const state = JSON.parse(await readFile(path.join(specDir, 'state.json'), 'utf8'))
      assert.equal(state.source, 'https://crm.com/task/191213')
      assert.equal(state.id, '001')
      assert.equal(state.slug, 'task')
      assert.equal(state.task.id, '191213')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('new: повторный new по задаче дописывает комментарий, а не теряет', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'dspec-new-append-'))
    try {
      const host = planHost()
      const first = 'Расшифровка комментария к задаче:\n1. первый пункт уточняет задачу'
      const second = 'Расшифровка следующего комментария:\n1. этот пункт перекрывает первый; вместо него — второй'
      await host.run(dir, `new https://crm.com/task/191213\n${first}`)
      const out = await host.run(dir, `new https://crm.com/task/191213\n${second}`)
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /Текст добавлен в request\.md/)
      // new = new + plan: существующая спека тоже получила план, а не только указатель.
      assert.equal(host.delivered.length, 2)
      assert.match(promptText(host.delivered[1]), /# Этап plan/)
      const dirs = await readdir(path.join(dir, 'context', 'spec'))
      assert.equal(dirs.length, 1, 'повторный new создал дубль спеки')
      const requestText = await readFile(path.join(dir, 'context', 'spec', dirs[0], 'request.md'), 'utf8')
      assert.match(requestText, /первый пункт уточняет задачу/)
      assert.match(requestText, /## Дополнение от/)
      assert.match(requestText, /этот пункт перекрывает первый/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
