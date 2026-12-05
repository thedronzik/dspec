/**
 * `/dspec settings [k=v]` — таблица настроек, прямое присваивание и мастер
 * (вопрос → ключ → значение). Вложенные ключи (`orchestrator.*`) не затирают
 * соседние поля.
 */

import { readConfig, writeConfig } from '../state.js'
import {
  applyAnswer,
  parseSettingsArg,
  settingsHint,
  settingsMenu,
  settingsTable,
  settingsValue,
  wizardKeyOptions,
  wizardValueOptions,
} from '../settings.js'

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

/** Обработчик `/dspec settings`. */
export async function settingsCommand(commandContext, invocation, { workspace, rest }) {
  const { config } = commandContext
  const current = await readConfig(workspace, config.configFile, config)
  const parsed = parseSettingsArg(rest)

  // Неизвестное слово — меню подкоманд, а не общий отказ.
  if (parsed.error !== undefined) {
    return { kind: 'error', text: [parsed.error, '', settingsMenu()].join('\n') }
  }

  const saveSettings = async (patch) => {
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
    const before = String(settingsValue(current, parsed.key))
    const next = await saveSettings(parsed.patch)
    return {
      kind: 'success',
      text: `${parsed.key}: ${before} → ${parsed.value}\n\n${settingsTable(next)}`,
    }
  }

  const table = settingsTable(current)
  // `show` — только таблица; пустой аргумент — таблица и вопрос.
  if (parsed.mode === 'show' && rest.trim() !== '') return { kind: 'success', text: table }
  const gate = parsed.mode === 'edit' ? 'edit' : await settingsGate(commandContext, invocation)
  // Диалог недоступен — таблица и подсказка, команда не падает.
  if (gate === undefined) return { kind: 'success', text: `${table}\n\n${settingsHint()}` }
  if (gate === 'show') return { kind: 'success', text: table }

  const changed = await settingsWizard(commandContext, invocation, current)
  if (changed === undefined) return { kind: 'success', text: `Изменения отменены.\n\n${table}\n\n${settingsHint()}` }
  if (changed.error !== undefined) return { kind: 'error', text: `${changed.error}\n\n${table}` }

  const next = await saveSettings(changed.patch)
  return {
    kind: 'success',
    text: `${changed.key}: ${changed.before} → ${changed.after}\n\n${settingsTable(next)}`,
  }
}
