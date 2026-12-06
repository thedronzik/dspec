/**
 * `/dspec settings [k=v]` — таблица действующих настроек, присваивание и мастер
 * (вопрос → ключ → значение).
 *
 * Область действия (спека 018, FR-002): `spec <k>=<v>` пишет значение только
 * активной спеке (её `state.json`, поле `settings`), `default <k>=<v>` и прежняя
 * форма `<k>=<v>` — в `.dspec/config.json`. `spec reset <k>` удаляет собственное
 * значение спеки: действует общее или дефолт (FR-004). Вложенные ключи
 * (`orchestrator.*`) не затирают соседние поля.
 */

import { readConfig, readSessionState, readSpecState, writeConfig, writeSpecState } from '../state.js'
import {
  applyAnswer,
  parseSettingsArg,
  settingsHint,
  settingsMenu,
  settingsTableFor,
  wizardKeyOptions,
  wizardValueOptions,
  withSpecSetting,
  withoutSpecSetting,
} from '../settings.js'
import { readEffectiveSettings, readSettingsLayers, scopeName, specDirOfState } from '../settings-scope.js'

/** Вопрос мастера настроек: «менять что-то?» → 'edit' | 'show' | undefined. */
async function settingsGate(commandContext, invocation) {
  const result = await commandContext.askUser(invocation, [{
    id: 'change',
    header: 'Настройки',
    question: 'Менять что-то?',
    options: [
      { label: 'только посмотреть', description: 'Оставить настройки как есть' },
      { label: 'выбрать настройку', description: 'Открыть выбор ключа и значения' },
    ],
  }])
  if (result === undefined) return undefined
  const answer = result.answers?.find((item) => item.id === 'change')
  return (answer?.selected ?? []).includes('выбрать настройку') ? 'edit' : 'show'
}

/** Мастер: ключ → значение; undefined — отмена или недоступный диалог. */
async function settingsWizard(commandContext, invocation, current) {
  const { askUser } = commandContext
  const keyResult = await askUser(invocation, [{
    id: 'key',
    header: 'Настройки',
    question: 'Какую настройку менять?',
    options: wizardKeyOptions(current),
  }])
  if (keyResult === undefined) return undefined
  const key = keyResult.answers?.find((item) => item.id === 'key')?.selected?.[0]
  if (key === undefined || key === 'ничего не менять') return undefined

  const valueResult = await askUser(invocation, [{
    id: 'value',
    header: 'Настройки',
    question: `Новое значение ${key}`,
    options: wizardValueOptions(current, key),
  }])
  if (valueResult === undefined) return undefined
  const answer = valueResult.answers?.find((item) => item.id === 'value')
  const value = (answer?.custom ?? '').trim() || answer?.selected?.[0]
  if (value === undefined || value === '') return undefined
  return applyAnswer(current, key, value)
}

/** Активная спека сессии: `{ state, specDir }`; без спеки каталог undefined. */
async function activeSpecOf(commandContext, invocation, workspace) {
  const { id } = commandContext.sessionInfoOf(invocation)
  const state = await readSessionState(workspace, commandContext.config, id)
  return { state, specDir: specDirOfState(workspace, commandContext.config, state) }
}

/** Сообщение о записи значения: что изменилось и в какой области (FR-002). */
function setText({ key, before, after, scope }) {
  const arrow = before === undefined || before === after ? `${key}: ${after}` : `${key}: ${before} → ${after}`
  return `${arrow} (${scopeName(scope)})`
}

/** Обработчик `/dspec settings`. */
export async function settingsCommand(commandContext, invocation, { workspace, rest }) {
  const { config } = commandContext
  const current = await readConfig(workspace, config.configFile, config)
  const parsed = parseSettingsArg(rest)

  // Неизвестное слово — меню подкоманд, а не общий отказ.
  if (parsed.error !== undefined) {
    return { kind: 'error', text: [parsed.error, '', settingsMenu()].join('\n') }
  }

  const active = await activeSpecOf(commandContext, invocation, workspace)
  /** Действующий пункт ключа: спека → конфиг → дефолт (`settings-scope.js`). */
  const settingOf = async (key) => {
    const rows = readEffectiveSettings(await readSettingsLayers(workspace, config, active.specDir))
    return rows.find((entry) => entry.key === key) ?? { key, value: '', scope: 'default' }
  }
  /** Таблица по конфигу с диска и состоянию активной спеки — с областью. */
  const table = async (common = current) => settingsTableFor({
    defaults: config,
    common,
    specState: await readSpecState(active.specDir ?? ''),
  })

  // Значение активной спеки (FR-002): пишется только её state.json, общий
  // конфиг не трогается; стадия, одобрение и прочие поля сохраняются.
  if (parsed.mode === 'set' && parsed.scope === 'spec') {
    if (active.specDir === undefined) {
      return {
        kind: 'error',
        text: `нет активной спеки: значение ${parsed.key} можно сохранить общим — /dspec settings ${parsed.key}=${parsed.value}`,
      }
    }
    const before = (await settingOf(parsed.key)).value
    const saved = await readSpecState(active.specDir)
    await writeSpecState(active.specDir, withSpecSetting(saved, parsed.key, parsed.value))
    return {
      kind: 'success',
      text: `${setText({ key: parsed.key, before, after: parsed.value, scope: 'spec' })}\n\n${await table()}`,
    }
  }

  if (parsed.mode === 'reset') {
    if (parsed.key === '') {
      return { kind: 'success', text: [`Укажите ключ: /dspec settings spec reset <ключ>`, '', await table()].join('\n') }
    }
    if (active.specDir === undefined) {
      return { kind: 'error', text: `нет активной спеки: сбрасывать нечего — ${parsed.key} и так общее или по умолчанию` }
    }
    const saved = await readSpecState(active.specDir)
    await writeSpecState(active.specDir, withoutSpecSetting(saved, parsed.key))
    return { kind: 'success', text: [`${parsed.key}: сброшено\n\n${await table()}`].join('') }
  }

  // Общее значение: пишется в `.dspec/config.json` (прежние формы и мастер).
  const saveCommon = async (patch) => {
    // Для вложенных ключей (orchestrator.*) не затираем соседние поля.
    let full = patch
    if (patch.orchestrator !== undefined) {
      full = { ...patch, orchestrator: { ...(current.orchestrator ?? {}), ...patch.orchestrator } }
    }
    await writeConfig(workspace, config.configFile, full)
    // writeConfig отдаёт только файл: для таблицы нужны дефолты.
    return readConfig(workspace, config.configFile, config)
  }

  if (parsed.mode === 'set') {
    const before = (await settingOf(parsed.key)).value
    const next = await saveCommon(parsed.patch)
    return {
      kind: 'success',
      text: `${setText({ key: parsed.key, before, after: parsed.value, scope: 'common' })}\n\n${await table(next)}`,
    }
  }

  const shown = await table()
  // `show` — только таблица; пустой аргумент — таблица и вопрос.
  if (parsed.mode === 'show' && rest.trim() !== '') return { kind: 'success', text: shown }
  const gate = parsed.mode === 'edit' ? 'edit' : await settingsGate(commandContext, invocation)
  // Диалог недоступен — таблица и подсказка, команда не падает.
  if (gate === undefined) return { kind: 'success', text: `${shown}\n\n${settingsHint()}` }
  if (gate === 'show') return { kind: 'success', text: shown }

  const changed = await settingsWizard(commandContext, invocation, current)
  if (changed === undefined) return { kind: 'success', text: `Изменения отменены.\n\n${shown}\n\n${settingsHint()}` }
  if (changed.error !== undefined) return { kind: 'error', text: `${changed.error}\n\n${shown}` }

  const next = await saveCommon(changed.patch)
  return {
    kind: 'success',
    text: `${changed.key}: ${changed.before} → ${changed.after}\n\n${await table(next)}`,
  }
}
