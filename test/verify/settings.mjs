/**
 * Настройки и починка: таблица, мастер, repair и PROJECT.md.
 * settingsTable, wizardKeyOptions, applyAnswer, repair* и свежесть PROJECT.md.
 */

import assert from 'node:assert/strict'
import { utimesSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { artifactsHash, DEFAULTS, parseSettingsArg, settingsText } from '../../lib/index.js'
import { effectiveOpinions, pickRoles, ROLE_IDS } from '../../lib/opinions.js'
import { projectFile, projectState } from '../../lib/project.js'
import { repairChoice, repairPrompt, repairQuestions, repairText } from '../../lib/repair.js'
import { applyAnswer, settingsTable, settingsValue, wizardKeyOptions, wizardValueOptions } from '../../lib/settings.js'
import { readEffectiveSettings } from '../../lib/settings-scope.js'
import { readSpecState, writeSpecState } from '../../lib/state.js'
import { settingsCommand } from '../../lib/commands/settings.js'
import { createCommandContext } from '../../lib/commands/context.js'
async function projectCase(prefix, body) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  try {
    await mkdir(path.join(dir, 'context', 'spec'), { recursive: true })
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
/**
 * Рабочий каталог со спекой и указателем сессии: настройки спеки пишутся в её
 * `state.json`, поэтому нужна настоящая спека с `stage` и одобрением.
 */
async function specCase(prefix, body) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  try {
    const specDir = path.join(dir, 'context', 'spec', '018-demo')
    await mkdir(path.join(dir, '.dspec', 'sessions'), { recursive: true })
    await mkdir(specDir, { recursive: true })
    await writeFile(path.join(specDir, 'functional-spec.md'), '# Спека\n- **Topic:** Демо\n', 'utf8')
    await writeSpecState(specDir, { stage: 'working', approvedAt: '2026-12-06T09:00:00.000Z' })
    await writeFile(path.join(dir, '.dspec', 'sessions', 'sess.json'),
      JSON.stringify({ spec: '018-demo', session: { id: 'sess', name: 'сессия' } }), 'utf8')
    await body(dir, specDir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** Файл есть и его содержимое: для проверки «конфиг не создан/не изменён». */
async function readOrNothing(file) {
  return readFile(file, 'utf8').then((text) => text, () => '')
}

/** Контекст команды и вызов /dspec settings с аргументом. */
function settingsRunner(dir, config = DEFAULTS) {
  const commandContext = createCommandContext({ ctx: { get: () => undefined }, config: { ...config } })
  const invocation = { agent: { session: { header: { id: 'sess', cwd: dir } } } }
  return (rest) => settingsCommand(commandContext, invocation, { workspace: dir, rest })
}

/**
 * Набор тестов: settingsTable, wizardKeyOptions, applyAnswer, repair* и свежесть PROJECT.md.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  await test('settingsTable: строки изменения — evidence, review, reviewMinSlices, batching, slicesPerRun, regressionSlice, projectMaxLines, projectMaxBytes, orchestrator.reasoningEffort, opinions, roles', () => {
    // Прежний вид: конфиг как есть, четыре колонки без области (спека 018).
    const config = {
      evidence: 'required',
      review: 'advisory',
      reviewMinSlices: 5,
      slicesPerRun: 0,
      maxSubagentsPerRun: 0,
      regressionSlice: false,
      batching: 'slice',
      projectMaxLines: 60,
      projectMaxBytes: 6144,
      orchestrator: { reasoningEffort: 'high' },
      opinions: 'on',
      roles: 'analyst,qa',
    }
    const table = settingsTable(config)
    const rows = table.split('\n').filter((line) => line.startsWith('| ') && !line.includes('---'))
    assert.equal(rows.length, 13, 'заголовок и 12 настроек')
    assert.ok(table.split('\n').length <= 30)
    // Спека 017: ключи обсуждения видны в таблице с текущим значением.
    assert.match(table, /\| opinions \| on \| off · on · auto \|/)
    assert.match(table, /\| roles \| analyst,qa \| auto · /)
    assert.equal(table.includes('undefined'), false, 'у мнений нет пустой строки: умолчания off и auto')
  })

  await test('мастер настроек: варианты ключа и значения, применение', () => {
    const config = { review: 'advisory', projectMaxLines: 60 }
    const keys = wizardKeyOptions(config)
    assert.equal(keys.length, 13, '12 ключей и «ничего не менять»')
    assert.ok(keys.some((option) => option.label === 'ничего не менять'))
    assert.ok(keys.find((option) => option.label === 'review').description.includes('advisory'))
    // Ключи обсуждения (спека 017): умолчания off и auto названы в описании.
    assert.ok(keys.find((option) => option.label === 'opinions').description.includes('off'))
    assert.ok(keys.find((option) => option.label === 'roles').description.includes('auto'))

    const values = wizardValueOptions(config, 'review')
    assert.ok(values.some((option) => option.label === 'advisory (текущее)'))
    assert.ok(values.some((option) => option.label === 'blocking'))

    // opinions: три режима, текущий помечен.
    const modes = wizardValueOptions({ opinions: 'auto' }, 'opinions').map((option) => option.label)
    assert.deepEqual(modes, ['off', 'on', 'auto (текущее)'])
    // roles: auto и каждая роль словаря — набор собирается в поле ответа.
    const roles = wizardValueOptions(config, 'roles').map((option) => option.label)
    assert.equal(roles[0], 'auto (текущее)')
    for (const id of ['analyst', 'techlead', 'tester', 'devops', 'designer', 'frontend', 'backend', 'data']) {
      assert.ok(roles.includes(id), `в мастере нет роли ${id}`)
    }

    const applied = applyAnswer(config, 'review', 'blocking')
    assert.equal(applied.key, 'review')
    assert.equal(applied.before, 'advisory')
    assert.equal(applied.after, 'blocking')
    assert.equal(applied.patch.review, 'blocking')
    assert.ok(applyAnswer(config, 'review', 'bad').error !== undefined)
  })

  await test('M4: parseSettingsArg', () => {  assert.equal(parseSettingsArg('').mode, 'show')
    assert.equal(parseSettingsArg('review=blocking').patch.review, 'blocking')
    assert.equal(parseSettingsArg('slicesPerRun=1').patch.slicesPerRun, 1)
    assert.equal(parseSettingsArg('maxSubagentsPerRun=2').patch.maxSubagentsPerRun, 2)
    assert.ok(parseSettingsArg('maxSubagentsPerRun=-1').error !== undefined)
    assert.equal(parseSettingsArg('batching=all').patch.batching, 'all')
    assert.equal(parseSettingsArg('reviewMinSlices=3').patch.reviewMinSlices, 3)
    assert.ok(parseSettingsArg('batching=parallel').error !== undefined)
    assert.ok(parseSettingsArg('reviewMinSlices=-1').error !== undefined)
    assert.ok(parseSettingsArg('autopilot.maxStages=7').error !== undefined, 'автопилот удалён — ключ должен отвергаться')
    assert.equal(parseSettingsArg('regressionSlice=true').patch.regressionSlice, true)
    assert.ok(parseSettingsArg('review=bad').error !== undefined)
    assert.ok(parseSettingsArg('unknown=1').error !== undefined)
    assert.ok(parseSettingsArg('slicesPerRun=-1').error !== undefined)
  })

  // --- Спека 017: режим обсуждения и роли ---

  await test('режим обсуждения: off|on|auto разбирается, другое значение отвергается', () => {
    for (const mode of ['off', 'on', 'auto']) {
      const parsed = parseSettingsArg(`opinions=${mode}`)
      assert.equal(parsed.mode, 'set', `opinions=${mode}: ${parsed.error}`)
      assert.deepEqual(parsed.patch, { opinions: mode })
      assert.equal(parsed.value, mode)
    }
    // То же через settingsValue: конфиг отдаёт ровно то, что записано.
    assert.equal(settingsValue({ opinions: 'auto' }, 'opinions'), 'auto')
    const bad = parseSettingsArg('opinions=sometimes')
    assert.ok(bad.error !== undefined, 'opinions=sometimes должен отвергаться')
    assert.match(bad.error, /off, on, auto/)
  })

  await test('AC-005: roles=auto разбирается и отдаёт весь словарь ролей', () => {
    const parsed = parseSettingsArg('roles=auto')
    assert.equal(parsed.mode, 'set', parsed.error)
    assert.deepEqual(parsed.patch, { roles: 'auto' })
    // Умолчание и `auto` — одно и то же: выбор отдан модели.
    assert.equal(settingsValue({}, 'roles'), 'auto')
    assert.equal(settingsValue({ roles: 'auto' }, 'roles'), 'auto')
    assert.deepEqual(pickRoles(parsed.patch.roles), ROLE_IDS)
  })

  await test('AC-006: roles=analyst,qa — список id разбирается и ограничивает роли', () => {
    // Дословный образец из спеки: `qa` есть в словаре рядом с `tester`.
    assert.equal(ROLE_IDS.includes('qa'), true, 'в словаре нет роли qa')
    const parsed = parseSettingsArg('roles=analyst,qa')
    assert.equal(parsed.mode, 'set', parsed.error)
    assert.equal(parsed.patch.roles, 'analyst,qa')
    assert.deepEqual(pickRoles(parsed.patch.roles), ['analyst', 'qa'])
    // Пробелы и регистр не мешают, повторы схлопываются, порядок ввода сохраняется.
    const spaced = parseSettingsArg('roles= Analyst , QA ')
    assert.equal(spaced.error, undefined, spaced.error)
    assert.equal(spaced.patch.roles, 'analyst,qa')
    assert.equal(parseSettingsArg('roles=qa,analyst,qa').patch.roles, 'qa,analyst')
    assert.equal(parseSettingsArg('roles=analyst,analyst').patch.roles, 'analyst')
  })

  await test('AC-007: roles=quux — ошибка со списком допустимых ролей, значение не применяется', () => {
    const parsed = parseSettingsArg('roles=quux')
    assert.ok(parsed.error !== undefined, 'quux должен отвергаться')
    assert.equal(parsed.patch, undefined, 'неверное значение не должно попасть в патч')
    assert.match(parsed.error, /quux/)
    for (const id of ROLE_IDS) assert.ok(parsed.error.includes(id), `в ошибке нет роли ${id}`)
    // Один неизвестный id в списке — тоже отказ, перечислены все допустимые.
    const mixed = parseSettingsArg('roles=analyst,quux')
    assert.ok(mixed.error !== undefined)
    assert.match(mixed.error, /quux/)
    for (const id of ROLE_IDS) assert.ok(mixed.error.includes(id), `в ошибке нет роли ${id}`)
    // Ошибка видна и в подсказке мастеру: applyAnswer не пропускает quux.
    assert.ok(applyAnswer({}, 'roles', 'quux').error !== undefined)
  })

  await test('AC-007: /dspec settings roles=quux отклоняет значение и перечисляет роли', async () => {
    await projectCase('dspec-roles-', async (dir) => {
      const commandContext = createCommandContext({ ctx: { get: () => undefined }, config: { ...DEFAULTS } })
      const invocation = { agent: { session: { header: { id: 'sess', cwd: dir } } } }
      const out = await settingsCommand(commandContext, invocation, { workspace: dir, rest: 'roles=quux' })
      assert.equal(out.kind, 'error')
      assert.match(out.text, /quux/, 'в отказе назван виновник')
      for (const id of ROLE_IDS) assert.ok(out.text.includes(id), `в отказе нет роли ${id}`)
      // Конфиг не создан: значение не применилось.
      const configFile = path.join(dir, '.dspec', 'config.json')
      const exists = await readFile(configFile, 'utf8').then(() => true, () => false)
      assert.equal(exists, false, 'неверное значение не должно писать конфиг')
      // Контроль: верный список применяется и виден в таблице.
      const ok = await settingsCommand(commandContext, invocation, { workspace: dir, rest: 'roles=analyst,qa' })
      assert.equal(ok.kind, 'success', ok.text)
      // Спека 018: область значения видна третьей ячейкой строки.
      assert.match(ok.text, /\| roles \| analyst,qa \|[^|\n]*\|[^|\n]*\| common \|/)
      const saved = JSON.parse(await readFile(configFile, 'utf8'))
      assert.equal(saved.roles, 'analyst,qa')
    })
  })

  await test('действующий режим: settingsValue + effectiveOpinions учитывают настройку', () => {
    // AC-001/AC-002: настройка opinions задаёт умолчание, состояние спеки сильнее.
    assert.equal(effectiveOpinions({}, { opinions: settingsValue({ opinions: 'on' }, 'opinions') }), 'on')
    assert.equal(effectiveOpinions({}, { opinions: settingsValue({ opinions: 'auto' }, 'opinions') }), 'auto')
    // Без настройки — off (умолчание settingsValue).
    assert.equal(effectiveOpinions({}, { opinions: settingsValue({}, 'opinions') }), 'off')
    // /dspec discuss (state.opinions) перебивает настройку.
    assert.equal(effectiveOpinions({ opinions: false }, { opinions: settingsValue({ opinions: 'on' }, 'opinions') }), 'off')
    assert.equal(effectiveOpinions({ opinions: true }, { opinions: settingsValue({ opinions: 'auto' }, 'opinions') }), 'on')
    // Значение из settingsValue сохраняется строкой — валидный режим, а не мусор.
    const parsed = parseSettingsArg('opinions=auto')
    assert.equal(effectiveOpinions({}, { opinions: parsed.patch.opinions }), 'auto')
  })

  await test('M4: settingsText печатает таблицу настроек', () => {
    const text = settingsText({
      evidence: 'required',
      review: 'advisory',
      reviewMinSlices: 5,
      slicesPerRun: 0,
      maxSubagentsPerRun: 0,
      regressionSlice: false,
      batching: 'slice',
      projectMaxLines: 60,
      projectMaxBytes: 6144,
      orchestrator: { reasoningEffort: 'high' },
    })
    assert.match(text, /Настройка \| Сейчас \| Варианты \| Что меняет/)
    assert.match(text, /\| review \| advisory \| off · advisory · blocking \|/)
    assert.match(text, /\| batching \| slice \|/)
    assert.ok(text.split('\n').length <= 30, 'таблица должна быть короткой')
  })

  await test('repairChoice: исправить / показать / отмена', () => {
    const answer = (label) => ({ answers: [{ id: 'repair', selected: [label] }] })
    assert.equal(repairChoice(answer('исправить сейчас')), 'fix')
    assert.equal(repairChoice(answer('показать, что править')), 'show')
    assert.equal(repairChoice(answer('отмена')), undefined)
    assert.equal(repairChoice(undefined), undefined)
  })

  await test('repair: вопросы и текст починки', () => {
    const questions = repairQuestions()
    assert.equal(questions[0].id, 'repair')
    assert.deepEqual(questions[0].options.map((option) => option.label), [
      'исправить сейчас',
      'показать, что править',
      'отмена',
    ])
    const text = repairText({ problems: ['AC-001: нет формы'], specDir: 'context/spec/001-demo', command: '/dspec build' })
    assert.match(text, /AC-001: нет формы/)
    assert.match(text, /\/dspec build/)
    const prompt = repairPrompt({ specDir: 'context/spec/001-demo', problems: ['x'], files: 'verification-report.md' })
    assert.match(prompt, /verification-report\.md/)
    assert.match(prompt, /✓ repair: done/)
  })

  await test('projectState: устаревание и отставание от манифеста', async () => {
    await projectCase('dspec-stale-', async (dir) => {
      const file = projectFile(dir)
      await writeFile(file, '# Проект\n- **Стек:** Node\n- **Проверка:** `x`\n- **Структура:** `src`\n- **Конвенции:** —\n- **Не делать:** —\n')
      const old = new Date(Date.now() - 40 * 86_400_000)
      utimesSync(file, old, old)
      assert.equal(projectState(dir, 'context/spec', {}).level, 'stale')

      const fresh = new Date()
      utimesSync(file, fresh, fresh)
      await writeFile(path.join(dir, 'package.json'), '{"name":"x"}')
      const future = new Date(Date.now() + 5 * 60_000)
      utimesSync(path.join(dir, 'package.json'), future, future)
      assert.equal(projectState(dir, 'context/spec', {}).level, 'behind')
    })
  })

  await test('PROJECT.md вне отпечатка объёма: artifactsHash не меняется', async () => {
    await projectCase('dspec-hash-', async (dir) => {
      const specDir = path.join(dir, 'context', 'spec', '001-demo')
      await mkdir(specDir, { recursive: true })
      await writeFile(path.join(specDir, 'functional-spec.md'), '# Спека\n### FR-001 — x\n- [ ] AC-001 — When a, then b.\n')
      await writeFile(path.join(specDir, 'technical-considerations.md'), '# Tech\n')
      await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y [Agent: coder]\n')
      const before = await artifactsHash(specDir)
      await writeFile(path.join(dir, 'context', 'spec', 'PROJECT.md'), '# Проект\n- **Стек:** Node\n')
      const after = await artifactsHash(specDir)
      assert.equal(before, after)
    })
  })

  // --- Спека 018: настройки в попапе и общие значения по умолчанию ---

  await test('018/T-003: spec <k>=<v> пишет state.json спеки, конфиг цел, стадия и одобрение не теряются', async () => {
    await specCase('dspec-spec-settings-', async (dir, specDir) => {
      const stateFile = path.join(specDir, 'state.json')
      const configFile = path.join(dir, '.dspec', 'config.json')
      const run = settingsRunner(dir)
      const saved = await readOrNothing(stateFile)

      const out = await run('spec review=blocking')
      assert.equal(out.kind, 'success', out.text)
      // AC-002: таблица команды сразу показывает новое значение и его область.
      assert.match(out.text, /\| review \| blocking \|[^|\n]*\|[^|\n]*\| spec \|/)

      const state = JSON.parse(await readFile(stateFile, 'utf8'))
      assert.equal(state.settings.review, 'blocking')
      // FR-002/AC-003: общий конфиг не тронут — его вовсе не создали.
      assert.equal(await readOrNothing(configFile), '', 'значение спеки не пишет общий конфиг')
      // Стадия и одобрение пережили запись настройки.
      assert.equal(state.stage, 'working')
      assert.equal(state.approvedAt, '2026-12-06T09:00:00.000Z')
      assert.notEqual(await readOrNothing(stateFile), saved)

      // Прежние формы команды пишут в `.dspec/config.json`, а не в спеку.
      const common = await run('review=advisory')
      assert.equal(common.kind, 'success', common.text)
      const config = JSON.parse(await readFile(configFile, 'utf8'))
      assert.equal(config.review, 'advisory')
      // Своё значение спеки сильнее общего: спека его не потеряла (AC-005).
      assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).settings.review, 'blocking')
      assert.match(common.text, /\| review \| blocking \|[^|\n]*\|[^|\n]*\| spec \|/)
    })
  })

  await test('018/T-003: parseSettingsArg — форма spec отдаёт область, прежние не меняются', () => {
    const spec = parseSettingsArg('spec review=blocking')
    assert.equal(spec.mode, 'set')
    assert.equal(spec.scope, 'spec')
    assert.equal(spec.key, 'review')
    assert.deepEqual(spec.patch, { review: 'blocking' })
    // Прежние формы: `key=value` — общее, пустой аргумент и show — таблица.
    assert.equal(parseSettingsArg('review=blocking').scope, 'common')
    assert.equal(parseSettingsArg('default review=blocking').scope, 'common')
    assert.equal(parseSettingsArg('').mode, 'show')
    assert.equal(parseSettingsArg('show').mode, 'show')
    assert.equal(parseSettingsArg('edit').mode, 'edit')
    // `spec` с недопустимым значением отвергается тем же парсером (AC-007).
    const bad = parseSettingsArg('spec review=bad')
    assert.match(bad.error, /off, advisory, blocking/)
    assert.equal(bad.patch, undefined)
  })

  await test('018/T-006: «как общее» пишет config.json, reset возвращает умолчание, дурное значение отвергают оба', async () => {
    await specCase('dspec-common-settings-', async (dir, specDir) => {
      const configFile = path.join(dir, '.dspec', 'config.json')
      const stateFile = path.join(specDir, 'state.json')
      const run = settingsRunner(dir)

      // AC-004: сохранение как общее пишет `.dspec/config.json`.
      const common = await run('default batching=all')
      assert.equal(common.kind, 'success', common.text)
      assert.equal(JSON.parse(await readFile(configFile, 'utf8')).batching, 'all')
      assert.match(common.text, /\| batching \| all \|[^|\n]*\|[^|\n]*\| common \|/)

      // AC-005: своё значение спеки сильнее общего — после смены общего оно прежнее.
      await run('spec batching=slice')
      await run('default batching=all')
      const scoped = await run('show')
      assert.match(scoped.text, /\| batching \| slice \|[^|\n]*\|[^|\n]*\| spec \|/)

      // AC-008: сброс удаляет собственное значение — действует общее.
      const reset = await run('spec reset batching')
      assert.equal(reset.kind, 'success', reset.text)
      assert.match(reset.text, /\| batching \| all \|[^|\n]*\|[^|\n]*\| common \|/)
      const state = JSON.parse(await readFile(stateFile, 'utf8'))
      assert.equal(state.settings === undefined || state.settings.batching === undefined, true, 'своё значение не снято')
      assert.equal(state.stage, 'working', 'сброс не теряет стадию')
      assert.equal(state.approvedAt, '2026-12-06T09:00:00.000Z', 'сброс не теряет одобрение')

      // AC-007: недопустимое значение отвергает и команда, и парсер попапа.
      const rejected = await run('spec review=bad')
      assert.equal(rejected.kind, 'error')
      assert.match(rejected.text, /off, advisory, blocking/)
      assert.match(parseSettingsArg('spec review=bad').error, /off, advisory, blocking/)
      // В state.json значение не попало.
      assert.equal(JSON.parse(await readFile(stateFile, 'utf8')).settings?.review, undefined)

      // Без активной спеки сбрасывать нечего: отказ, файлы не меняются.
      const idle = createCommandContext({ ctx: { get: () => undefined }, config: { ...DEFAULTS } })
      const ghost = await settingsCommand(idle, { agent: { session: { header: { id: 'ghost', cwd: dir } } } }, { workspace: dir, rest: 'spec reset batching' })
      assert.equal(ghost.kind, 'error')
    })
  })
}