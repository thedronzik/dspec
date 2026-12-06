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
function planHost() {
  let handler
  const delivered = []
  apply({
    get: () => undefined,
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
      assert.match(printed, /> ◆ 001-demo · draft · Тема для плана/)
      assert.doesNotMatch(printed, /functional-spec\.md: нет файла functional-spec\.md/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  await test('AC-002: /dspec plan на ready-спеке — та же тема и стадия ready', async () => {
    const { dir } = await workspaceWithActive('dspec-024-plan-ready-topic-', {
      spec: '# Functional Specification: Тема для плана\n\n- **Status:** Draft\n\nFR-001 — требование.\n- [ ] AC-001 — When да, then нет.\n',
      tasks: CLEAN_TASKS,
    })
    try {
      await writeFile(path.join(dir, 'context', 'spec', '001-demo', 'technical-considerations.md'), '# tech\n')
      const host = planHost()
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      const printed = promptText(host.delivered[0])
      assert.match(printed, /Тема: \*\*Тема для плана\*\*/)
      assert.match(printed, /> ◆ 001-demo · ready · Тема для плана/)
      assert.doesNotMatch(printed, /## Чего не хватает/)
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
      assert.match(printed, /> ◆ 001-demo · draft · Экспорт/)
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

  await test('AC-002: /dspec plan из ready — стадия ready без записи', async () => {
    const { dir, specDir } = await workspaceWithActive('dspec-024-plan-ready-', { tasks: CLEAN_TASKS })
    try {
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
      assert.equal(await deriveStage(specDir, {}), 'ready')
      const host = planHost()
      const out = await host.run(dir, 'plan')
      assert.equal(out.kind, 'success', out.text)
      assert.match(out.text, /План \(context\/spec\/001-demo\)/)
      // План полный — блока «Чего не хватает» нет ни в ответе, ни в сообщении.
      assert.doesNotMatch(out.text, /Чего не хватает/)
      assert.doesNotMatch(promptText(host.delivered[0]), /Чего не хватает/)
      assert.equal((await stateOnDisk(specDir)).stage, undefined, 'команда записала стадию')
      assert.equal(await deriveStage(specDir, {}), 'ready')
      // Пересчёт по файлам без отдельной команды: /dspec зовёт build.
      const status = await host.run(dir, '')
      assert.match(status.text, /\/dspec build/)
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
}
