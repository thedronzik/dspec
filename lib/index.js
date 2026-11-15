/**
 * dspec — спек-машина для DeepSeek Harness.
 *
 * M0: команда /dspec умеет три вещи:
 *   - `/dspec <тема>`  — создать каталог спеки и запустить этап spec;
 *   - `/dspec`         — показать статус активной спеки и следующий шаг;
 *   - `/dspec approve` — открыть гейт Г1 (перед кодом) при готовых артефактах.
 * Остальные подкоманды отвечают, начиная с какого этапа появятся (M1–M4).
 */

import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createSpec,
  deriveStage,
  listSpecs,
  matchSpec,
  readConfig,
  readState,
  writeState,
} from './state.js'

export const name = 'dspec'
export const inject = ['commands']

const PLUGIN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export const DEFAULTS = {
  specsDir: 'context/spec',
  stateFile: '.dspec/state.json',
  configFile: '.dspec/config.json',
  evidence: 'required',
  review: 'advisory',
  slicesPerRun: 0,
  regressionSlice: false,
  autopilot: { maxStages: 12, maxDelegations: 40, stopOn: ['gate', 'failure', 'question', 'scope'], allowScopeCreep: false },
}

const STAGE_NEXT = {
  draft: 'tech',
  planned: 'tasks',
  sliced: 'гейт Г1: /dspec approve после проверки артефактов',
  approved: 'implement',
  implemented: 'verify',
  verified: 'гейт Г2: /dspec approve, если принимаете результат',
  completed: 'спека закрыта',
  reopened: 'правка по CR, затем снова /dspec',
}

/** Рабочий каталог из invocation, с безопасным фолбэком. */
export function workspaceOf(invocation) {
  const header = invocation?.agent?.session?.header
  for (const candidate of [header?.cwd, header?.workspace, header?.directory, process.cwd()]) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate
  }
  return process.cwd()
}

/** Разбор строки аргументов: подкоманда + остаток. */
export function parseArgs(rawInput) {
  const text = String(rawInput ?? '').trim()
  if (text === '') return { command: 'status', rest: '' }
  const [head, ...tail] = text.split(/\s+/)
  const known = new Set(['approve', 'status', 'switch', 'tech', 'tasks', 'implement', 'verify', 'reconcile', 'review', 'go', 'fix', 'settings'])
  if (known.has(head.toLowerCase())) return { command: head.toLowerCase(), rest: tail.join(' ') }
  return { command: 'new', rest: text }
}

async function readTemplate(file) {
  return readFile(path.join(PLUGIN_DIR, 'templates', file), 'utf8')
}

async function readPrompt(file) {
  return readFile(path.join(PLUGIN_DIR, 'prompts', file), 'utf8')
}

/** Отпечаток одобренных артефактов: любая правка сбрасывает гейт. */
export async function artifactsHash(specDir) {
  const hash = createHash('sha256')
  for (const file of ['functional-spec.md', 'technical-considerations.md', 'tasks.md']) {
    try {
      hash.update(`${file}:`)
      hash.update(await readFile(path.join(specDir, file), 'utf8'))
    } catch {
      hash.update(`${file}:missing`)
    }
  }
  return hash.digest('hex').slice(0, 16)
}

/** Доставить сообщение модели: сначала фабрика ядра, затем обычный followup. */
export async function deliver(invocation, text) {
  const agent = invocation?.agent
  if (typeof agent?.followup !== 'function') return false
  const content = [{ type: 'text', text }]
  const source = { kind: 'dspec', form: 'command' }
  try {
    const llm = await import('@deepseek-ai/dsh-llm')
    if (typeof llm.createUserMessage === 'function') {
      await agent.followup(llm.createUserMessage({ content, source }))
      return true
    }
  } catch {
    // ядро недоступно из профиля — идём вторым путём
  }
  try {
    await agent.followup({ content, source })
    return true
  } catch {
    return false
  }
}

/** Собрать сообщение этапа spec: ядро правил + текст этапа + подстановки. */
export async function buildSpecMessage({ specDir, topic, specsDir }) {
  const [kernel, prompt, template] = await Promise.all([
    readPrompt('_kernel.md'),
    readPrompt('spec.md'),
    readTemplate('functional-spec.md'),
  ])
  const body = prompt
    .replaceAll('{{SPEC_DIR}}', specDir)
    .replaceAll('{{TOPIC}}', topic)
    .replaceAll('{{TEMPLATE}}', template)
    .replaceAll('{{SPECS_DIR}}', specsDir)
  return `${kernel}\n\n---\n\n${body}\n\n---\nАргументы: ${topic}`
}

export function apply(ctx, rawConfig) {
  const config = { ...DEFAULTS, ...(rawConfig ?? {}) }

  const status = async (workspace) => {
    const root = path.resolve(workspace, config.specsDir)
    const specs = await listSpecs(root)
    const state = await readState(workspace, config.stateFile)
    const localConfig = await readConfig(workspace, config.configFile, config)
    if (specs.length === 0) return 'Спек нет. Начните: /dspec <тема>'
    const lines = [`Спеки в ${config.specsDir}:`]
    for (const spec of specs) {
      const stage = await deriveStage(path.join(root, spec.dir), state.spec === spec.dir ? state : {})
      lines.push(`${state.spec === spec.dir ? '*' : ' '} ${spec.dir} — ${stage}`)
    }
    const active = specs.find((spec) => spec.dir === state.spec)
    if (active !== undefined) {
      const stage = await deriveStage(path.join(root, active.dir), state)
      lines.push('', `Активная: ${active.dir} · стадия ${stage}`, `Дальше: ${STAGE_NEXT[stage] ?? '—'}`)
      lines.push(`Настройки: evidence=${localConfig.evidence} review=${localConfig.review} slicesPerRun=${localConfig.slicesPerRun}`)
    }
    lines.push('', 'Команды: /dspec <тема> · /dspec · /dspec approve · /dspec switch <id> (M1–M4: tech/tasks/fix/go)')
    return lines.join('\n')
  }

  ctx.commands.register({
    name: 'dspec',
    description: 'Спека: создать, продолжить, одобрить (слайсы, гейты, доказательства)',
    input: { hint: '<тема> | approve | switch <id> | status' },
    async handler(invocation) {
      const workspace = workspaceOf(invocation)
      const { command, rest } = parseArgs(invocation.rawInput)
      try {
        if (command === 'status') return { kind: 'success', text: await status(workspace) }

        if (command === 'new') {
          const root = path.resolve(workspace, config.specsDir)
          const template = await readTemplate('functional-spec.md')
          const created = await createSpec(workspace, config.specsDir, rest, template)
          await writeState(workspace, config.stateFile, {
            spec: created.dir,
            stage: 'draft',
            createdAt: new Date().toISOString(),
          })
          const message = await buildSpecMessage({
            specDir: created.dir,
            topic: rest,
            specsDir: config.specsDir,
          })
          const sent = await deliver(invocation, message)
          return {
            kind: 'success',
            text: sent
              ? `Создано: ${config.specsDir}/${created.dir} (стадия draft). Промпт этапа spec отправлен модели.`
              : `Создано: ${config.specsDir}/${created.dir}. Напишите «выполняй этап spec», чтобы продолжить.`,
          }
        }

        if (command === 'switch') {
          if (rest === '') return { kind: 'error', text: 'Укажите спеку: /dspec switch 003' }
          const specs = await listSpecs(path.resolve(workspace, config.specsDir))
          const spec = matchSpec(specs, rest)
          if (spec === undefined) return { kind: 'error', text: `Спека "${rest}" не найдена.` }
          const state = await readState(workspace, config.stateFile)
          await writeState(workspace, config.stateFile, { ...state, spec: spec.dir })
          return { kind: 'success', text: `Активная спека: ${spec.dir}. Дальше: /dspec` }
        }

        if (command === 'approve') {
          const state = await readState(workspace, config.stateFile)
          if (state.spec === undefined) return { kind: 'error', text: 'Нет активной спеки. /dspec switch <id>' }
          const specDir = path.resolve(workspace, config.specsDir, state.spec)
          const stage = await deriveStage(specDir, state)
          if (stage === 'sliced') {
            const hash = await artifactsHash(specDir)
            await writeState(workspace, config.stateFile, {
              ...state,
              stage: 'approved',
              approvedAt: new Date().toISOString(),
              approvalHash: hash,
            })
            return { kind: 'success', text: `Гейт Г1 открыт (${state.spec}). Дальше: /dspec — реализация.` }
          }
          if (stage === 'verified') {
            await writeState(workspace, config.stateFile, {
              ...state,
              stage: 'completed',
              acceptedAt: new Date().toISOString(),
            })
            return { kind: 'success', text: `Гейт Г2 открыт (${state.spec}). Спека закрыта.` }
          }
          return {
            kind: 'error',
            text: `Гейт сейчас недоступен: стадия ${stage}. Г1 — на sliced, Г2 — на verified.`,
          }
        }

        if (['tech', 'tasks', 'implement', 'verify', 'reconcile', 'review', 'go', 'fix', 'settings'].includes(command)) {
          return {
            kind: 'success',
            text: `/${command} появится в следующих этапах (M1–M4). В M0 работают: /dspec <тема>, /dspec, /dspec approve, /dspec switch.`,
          }
        }

        return { kind: 'error', text: `Неизвестная команда: ${command}` }
      } catch (error) {
        return { kind: 'error', text: `/dspec: ${error instanceof Error ? error.message : String(error)}` }
      }
    },
  })
}
