/**
 * Режим обсуждения (спека 017): директива `prompts/opinions.md`.
 *
 * Проверяем AC-001…AC-004, AC-012, AC-014: по умолчанию директивы нет,
 * `/dspec discuss` (состояние спеки) включает её на plan, `auto` — по маркеру
 * или пустой спеке без FR, build/verify — никогда, при off файл не читается,
 * директива стоит последним блоком сообщения.
 */

import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { buildStageMessage } from '../../lib/index.js'
import { PLUGIN_DIR } from '../../lib/stage-message.js'
import {
  ROLE_IDS,
  ROLES,
  effectiveOpinions,
  pickRoles,
  rolesLine,
  shouldDiscuss,
  unknownRoles,
} from '../../lib/opinions.js'
import { createCommandContext } from '../../lib/commands/context.js'
import { createSpecCommand, runStage } from '../../lib/commands/spec.js'
import { parseSettingsArg } from '../../lib/settings.js'

// Заголовок директивы: других промптов с ним нет.
const MARK = '## Режим обсуждения'
// Спека с FR и AC: маркеров нет, `auto` её не обсуждает.
const SPEC_WITH_FR = [
  '# Functional Specification: Демо',
  '- **Status:** Draft',
  '',
  '### FR-001 — Просмотр',
  '- [ ] AC-001 — When открыт список, then строки видны.',
].join('\n')
// Спека с открытым вопросом: маркер вне кода.
const SPEC_WITH_QUESTION = `${SPEC_WITH_FR}\n\n[NEEDS CLARIFICATION: какой формат дат?]`
// Пустая спека: ни одного FR.
const SPEC_EMPTY = '# Functional Specification: Демо\n\n- **Status:** Draft\n'

/**
 * Отличительная строка директивы: по ней видно, что содержимое файла попало
 * в сообщение. Читаем файл прямо здесь, а не через `readPrompt`.
 */
async function directiveMarker() {
  const text = await readFile(path.join(PLUGIN_DIR, 'prompts', 'opinions.md'), 'utf8')
  const line = text.split('\n').find((item) => item.startsWith('Сначала блок'))
  assert.ok(line !== undefined, 'в prompts/opinions.md нет строки-маркера')
  return line.trim()
}

/** Собрать plan-сообщение с заданными режимом и текстом спеки. */
const planMessage = (options = {}) => buildStageMessage({
  stage: 'plan',
  specDir: 'context/spec/001-demo',
  topic: 'Демо',
  specsDir: 'context/spec',
  ...options,
})

/**
 * Набор тестов: effectiveOpinions, shouldDiscuss и вставка директивы в сообщение.
 * @param {{ test: (label: string, fn: () => unknown) => Promise<void>, tmp: string }} ctx
 */
export async function run({ test, tmp }) {
  await test('opinions: словарь ролей — id, название и фокус', () => {
    assert.deepEqual(ROLE_IDS, ['analyst', 'techlead', 'tester', 'qa', 'devops', 'designer', 'frontend', 'backend', 'data'])
    assert.equal(ROLE_IDS.length, Object.keys(ROLES).length)
    // `qa` — отдельная роль приёмки: образец `roles=analyst,qa` из спеки 017.
    assert.equal(ROLES.qa.title, 'QA')
    assert.deepEqual(unknownRoles('analyst,qa'), [])
    assert.deepEqual(pickRoles('analyst,qa'), ['analyst', 'qa'])
    for (const id of ROLE_IDS) {
      assert.ok(ROLES[id].title.length > 0, `${id}: нет названия`)
      assert.ok(ROLES[id].focus.length > 0, `${id}: нет фокуса`)
    }
    // Строка ролей для директивы: id и название каждой роли.
    const line = rolesLine()
    for (const id of ROLE_IDS) assert.ok(line.includes(`\`${id}\` — ${ROLES[id].title}`), `${id}: нет в строке ролей`)
    assert.deepEqual(pickRoles('auto'), ROLE_IDS)
    assert.deepEqual(pickRoles('analyst, tester'), ['analyst', 'tester'])
    assert.deepEqual(unknownRoles('analyst,quux'), ['quux'])
    assert.deepEqual(unknownRoles('auto'), [])
  })

  await test('effectiveOpinions: состояние спеки сильнее конфига, по умолчанию off', () => {
    // AC-001: настройка не задана — off.
    assert.equal(effectiveOpinions({}, {}), 'off')
    assert.equal(effectiveOpinions(undefined, undefined), 'off')
    assert.equal(effectiveOpinions({}, { opinions: 'on' }), 'on')
    // AC-002: `/dspec discuss` пишет state.opinions = true.
    assert.equal(effectiveOpinions({ opinions: true }, { opinions: 'off' }), 'on')
    assert.equal(effectiveOpinions({ opinions: false }, { opinions: 'on' }), 'off')
    assert.equal(effectiveOpinions({ opinions: true }, {}), 'on')
    assert.equal(effectiveOpinions({}, { opinions: 'auto' }), 'auto')
    // Незнакомое значение режим не включает.
    assert.equal(effectiveOpinions({ opinions: 'yes' }, { opinions: 'bogus' }), 'off')
  })

  await test('shouldDiscuss: off — нет, on — да, build/verify — никогда', () => {
    assert.equal(shouldDiscuss({ stage: 'plan', specText: SPEC_WITH_FR, opinions: 'off' }), false)
    assert.equal(shouldDiscuss({ stage: 'plan', specText: SPEC_WITH_FR, opinions: 'on' }), true)
    assert.equal(shouldDiscuss({ stage: 'plan', specText: '', opinions: 'on' }), true)
    // AC-004: build и verify не обсуждаются даже при включённом режиме.
    for (const stage of ['build', 'verify']) {
      assert.equal(shouldDiscuss({ stage, specText: SPEC_WITH_FR, opinions: 'on' }), false)
      assert.equal(shouldDiscuss({ stage, specText: SPEC_EMPTY, opinions: 'auto' }), false)
    }
    // AC-003: auto — только маркер или спека без FR.
    assert.equal(shouldDiscuss({ stage: 'plan', specText: SPEC_WITH_QUESTION, opinions: 'auto' }), true)
    assert.equal(shouldDiscuss({ stage: 'plan', specText: SPEC_EMPTY, opinions: 'auto' }), true)
    assert.equal(shouldDiscuss({ stage: 'plan', specText: SPEC_WITH_FR, opinions: 'auto' }), false)
    // Маркер в инлайн-коде — не открытый вопрос.
    const quoted = `${SPEC_WITH_FR}\nПример: \`[NEEDS CLARIFICATION: x]\``
    assert.equal(shouldDiscuss({ stage: 'plan', specText: quoted, opinions: 'auto' }), false)
  })

  await test('AC-001: по умолчанию директивы в plan нет, сообщение прежнее', async () => {
    const message = await planMessage()
    assert.equal(message.includes(MARK), false, 'директива появилась без включения')
    assert.doesNotMatch(message, /### Мнения/)
    // Порядок прежний: ядро, этапный промпт, аргументы.
    const kernel = message.indexOf('Этап plan')
    const prompt = message.indexOf('## Источник задачи')
    const args = message.indexOf('\n---\nАргументы: Демо')
    assert.ok(kernel >= 0 && prompt > kernel && args > prompt, 'порядок блоков сообщения изменился')
  })

  await test('AC-002: state.opinions = true включает директиву на plan', async () => {
    const mode = effectiveOpinions({ opinions: true }, {})
    assert.equal(mode, 'on')
    const message = await planMessage({ opinions: mode, specText: SPEC_WITH_FR })
    assert.match(message, /### Мнения/)
    assert.match(message, /«замечаний нет»/)
    assert.match(message, /Рассмотренные варианты/)
    // Перечень ролей генерируется в коде: в директиве нет заготовки, есть все роли.
    assert.doesNotMatch(message, /\{\{ROLES\}\}/)
    for (const id of ROLE_IDS) assert.ok(message.includes(`\`${id}\``), `в директиве нет роли ${id}`)
  })

  await test('AC-003: auto — маркер или пустые FR дают директиву, чистая спека — нет', async () => {
    assert.match(await planMessage({ opinions: 'auto', specText: SPEC_WITH_QUESTION }), /### Мнения/)
    assert.match(await planMessage({ opinions: 'auto', specText: SPEC_EMPTY }), /### Мнения/)
    const clean = await planMessage({ opinions: 'auto', specText: SPEC_WITH_FR })
    assert.equal(clean.includes(MARK), false, 'auto на чистой спеке не должен включаться')
  })

  await test('AC-004: build и verify без директивы даже при opinions=on', async () => {
    for (const stage of ['build', 'verify']) {
      const message = await buildStageMessage({
        stage,
        specDir: 'context/spec/001-demo',
        topic: 'Демо',
        specsDir: 'context/spec',
        opinions: 'on',
        specText: SPEC_EMPTY,
      })
      assert.equal(message.includes(MARK), false, `${stage}: директива при opinions=on`)
      assert.doesNotMatch(message, /### Мнения/)
    }
  })

  await test('AC-012: при off файл директивы не читается, сообщение прежнее', async () => {
    const marker = await directiveMarker()
    // off: ни маркера заголовка, ни содержимого файла в сообщении.
    const base = await planMessage({ opinions: 'off', specText: SPEC_WITH_FR })
    const explicitOff = await planMessage({
      opinions: effectiveOpinions({ opinions: false }, { opinions: 'on' }),
      specText: SPEC_WITH_FR,
    })
    assert.equal(base, explicitOff, 'сообщение при off не совпадает с прежним')
    assert.equal(base.includes(MARK), false, 'при off попал заголовок директивы')
    assert.equal(base.includes(marker), false, 'при off попал текст директивы')
    // build/verify при opinions=on: текста директивы тоже нет (AC-004).
    for (const stage of ['build', 'verify']) {
      const message = await buildStageMessage({ stage, specDir: 'context/spec/001-demo', topic: 'Демо', specsDir: 'context/spec', opinions: 'on', specText: SPEC_EMPTY })
      assert.equal(message.includes(marker), false, `${stage}: попал текст директивы`)
    }
    // Контроль: при on то же самое содержимое в сообщении есть — проверка рабочая.
    const on = await planMessage({ opinions: 'on', specText: SPEC_WITH_FR })
    assert.equal(on.includes(marker), true, 'при on директивы нет — контроль не работает')
    // Файл не тронут: содержимое прежнее и перечень ролей в нём — заготовка.
    const raw = await readFile(path.join(PLUGIN_DIR, 'prompts', 'opinions.md'), 'utf8')
    assert.match(raw, /\{\{ROLES\}\}/)
    assert.equal(raw.includes(rolesLine()), false, 'перечень ролей не должен лежать в файле')
  })

  await test('AC-014: директива — последний блок, после ядра и этапного промпта', async () => {
    const message = await planMessage({
      opinions: 'on',
      specText: SPEC_WITH_FR,
      specQuote: '> ◆ 001-demo · draft · Демо',
    })
    const kernel = message.indexOf('Этап plan')
    const prompt = message.indexOf('## Источник задачи')
    const quote = message.indexOf('> ◆ 001-demo')
    const opinionsAt = message.indexOf(MARK)
    assert.ok(kernel >= 0 && prompt > kernel, 'ядро и этап на месте')
    assert.ok(opinionsAt > prompt, 'директива должна стоять после этапного промпта')
    assert.ok(opinionsAt > quote, 'директива должна идти после цитаты')
    // Последний блок: сообщение заканчивается директивой (перечнем ролей).
    assert.equal(message.trimEnd().endsWith(rolesLine()), true, 'директива не последним блоком')
    assert.equal(message.split(MARK).length - 1, 1, 'директива вставлена больше одного раза')
    // Перед директивой — разделитель блока, а не склейка с этапным промптом.
    assert.equal(message.slice(0, opinionsAt).endsWith('---\n\n'), true, 'нет разделителя перед директивой')
  })

  await test('roles=auto: весь словарь и требование выбрать 2–4 роли с обоснованием', async () => {
    // Авто — умолчание: сообщение с ним и без параметра ролей совпадает.
    const auto = await planMessage({ opinions: 'on', specText: SPEC_WITH_FR, roles: 'auto' })
    const implicit = await planMessage({ opinions: 'on', specText: SPEC_WITH_FR })
    assert.equal(auto, implicit, 'roles=auto должно быть умолчанием')
    // В перечне — все роли словаря «`id` — название: фокус».
    const line = rolesLine(ROLE_IDS)
    assert.ok(auto.includes(line), 'в сообщении нет перечня ролей словаря')
    for (const id of ROLE_IDS) assert.ok(auto.includes(`${ROLES[id].title}: ${ROLES[id].focus}`), `нет фокуса роли ${id}`)
    // Требование выбора: 2–4 роли и одна строка обоснования.
    assert.match(auto, /2–4 роли/, 'нет требования 2–4 ролей')
    assert.match(auto, /строкой почему они/, 'нет требования обосновать выбор строкой')
    // Строка «Роли: …» — одна: перечень подставлен вместо заготовки.
    assert.equal(auto.split('Роли: ').length - 1, 1, 'строка ролей должна быть одна')
  })

  await test('AC-006: roles=analyst,qa — блок только об этих ролях', async () => {
    // Дословный образец из спеки: обе роли есть в словаре.
    const pair = ['analyst', 'qa']
    const message = await planMessage({ opinions: 'on', specText: SPEC_WITH_FR, roles: pair.join(',') })
    assert.ok(message.includes(rolesLine(pair)), 'нет перечня из двух ролей')
    // Остальные роли в перечень не попали: выбирать моделью не из чего.
    for (const id of ROLE_IDS.filter((item) => !pair.includes(item))) {
      assert.equal(message.includes(`${ROLES[id].title}: ${ROLES[id].focus}`), false, `в перечне лишняя роль ${id}`)
    }
    // Пробелы и регистр в значении настройки не мешают: результат тот же.
    assert.equal(await planMessage({ opinions: 'on', specText: SPEC_WITH_FR, roles: ' Analyst , QA ' }), message)
    // Явный список переопределяет выбор: в перечне ровно два id.
    const rolesPart = message.slice(message.indexOf('Роли: '))
    assert.equal(rolesPart.split('`').length - 1, 4, 'в перечне должно быть ровно две роли')
    // Значение проходит разбор настроек без отказа.
    assert.equal(parseSettingsArg('roles=analyst,qa').error, undefined)
  })

  await test('роли 017: значение из parseSettingsArg доходит до сообщения', async () => {
    // Сквозная проверка: разобранная настройка — источник значения для сообщения.
    const parsed = parseSettingsArg('roles=auto')
    assert.equal(parsed.error, undefined, parsed.error)
    assert.equal(await planMessage({ opinions: 'on', specText: SPEC_WITH_FR, roles: parsed.patch.roles }), await planMessage({ opinions: 'on', specText: SPEC_WITH_FR }))
    // Неизвестный id не доходит до сообщения: parseSettingsArg его отвергает.
    assert.ok(parseSettingsArg('roles=quux').error !== undefined)
  })

  // --- Сквозные проверки через команды: режим читается из состояния спеки ---

  /** Контекст команды и invocation с перехватом доставленного сообщения. */
  const harness = (workspace) => {
    const commandContext = createCommandContext({
      ctx: { get: () => undefined },
      config: {
        specsDir: 'context/spec',
        configFile: '.dspec/config.json',
        stateFile: '.dspec/state.json',
        evidence: 'required',
        batching: 'slice',
        review: 'advisory',
        reviewMinSlices: 5,
        slicesPerRun: 0,
        regressionSlice: false,
      },
    })
    const delivered = []
    const invocation = {
      agent: {
        session: { header: { id: 'sess', cwd: workspace } },
        followup: async (message) => { delivered.push(JSON.stringify(message)); return true },
      },
    }
    return { commandContext, invocation, delivered }
  }

  /** Каталог спеки с готовыми артефактами, состоянием и указателем сессии. */
  const makeSpec = async (name, { spec = SPEC_WITH_FR, state = {} } = {}) => {
    const workspace = path.join(tmp, name)
    const specDir = path.join(workspace, 'context', 'spec', '001-demo')
    await mkdir(specDir, { recursive: true })
    await mkdir(path.join(workspace, '.dspec', 'sessions'), { recursive: true })
    await writeFile(path.join(specDir, 'functional-spec.md'), spec)
    await writeFile(path.join(specDir, 'technical-considerations.md'), '# tech\n')
    await writeFile(path.join(specDir, 'tasks.md'), '- [ ] **Slice 1: x [FR-001]**\n  - [ ] T-001 — y [Agent: coder]\n')
    await writeFile(
      path.join(workspace, '.dspec', 'sessions', 'sess.json'),
      JSON.stringify({ spec: '001-demo', session: { id: 'sess', name: 'Демо' } }),
    )
    await writeFile(path.join(specDir, 'state.json'), JSON.stringify({ stage: 'ready', ...state }))
    return { workspace, specDir }
  }

  await test('runStage: режим из state.json спеки — state.opinions включает директиву', async () => {
    // Без режима: директивы нет.
    const off = await makeSpec('ws-run-off')
    const offRun = harness(off.workspace)
    await runStage(offRun.commandContext, offRun.invocation, {
      workspace: off.workspace,
      stage: 'plan',
      specDir: off.specDir,
      specsDir: 'context/spec',
    })
    assert.equal(offRun.delivered.length, 1)
    assert.equal(offRun.delivered[0].includes(MARK), false, 'директива без включения')

    // state.opinions = true (как после /dspec discuss): директива есть.
    const on = await makeSpec('ws-run-on', { state: { opinions: true } })
    const onRun = harness(on.workspace)
    await runStage(onRun.commandContext, onRun.invocation, {
      workspace: on.workspace,
      stage: 'plan',
      specDir: on.specDir,
      specsDir: 'context/spec',
    })
    assert.match(onRun.delivered[0], /### Мнения/)
    // Состояние остаётся в спеке: команда его не перезаписывает.
    const saved = JSON.parse(await readFile(path.join(on.specDir, 'state.json'), 'utf8'))
    assert.equal(saved.opinions, true)

    // build при том же состоянии — без директивы (AC-004).
    const buildRun = harness(on.workspace)
    await runStage(buildRun.commandContext, buildRun.invocation, {
      workspace: on.workspace,
      stage: 'build',
      specDir: on.specDir,
      specsDir: 'context/spec',
    })
    assert.equal(buildRun.delivered[0].includes(MARK), false, 'build получил директиву')
  })

  await test('createSpecCommand: создание спеки учитывает настройку opinions', async () => {
    // opinions=on в .dspec/config.json: сообщение плана содержит директиву.
    const on = await makeSpec('ws-new-on')
    await writeFile(path.join(on.workspace, '.dspec', 'config.json'), JSON.stringify({ opinions: 'on' }))
    const onRun = harness(on.workspace)
    const out = await createSpecCommand(onRun.commandContext, onRun.invocation, {
      workspace: on.workspace,
      session: { id: 'fresh', name: '' },
      topic: 'Новая тема',
    })
    assert.equal(out.kind, 'success', out.text)
    assert.equal(onRun.delivered.length, 1)
    assert.match(onRun.delivered[0], /### Мнения/)

    // Настройки нет — в сообщении создания директивы нет.
    const plain = await makeSpec('ws-new-off')
    const plainRun = harness(plain.workspace)
    await createSpecCommand(plainRun.commandContext, plainRun.invocation, {
      workspace: plain.workspace,
      session: { id: 'fresh', name: '' },
      topic: 'Новая тема',
    })
    assert.equal(plainRun.delivered[0].includes(MARK), false, 'директива без настройки')
  })
}
