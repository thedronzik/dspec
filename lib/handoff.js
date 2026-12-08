/**
 * Handoff для смены сессии: короткая карточка спеки, чтобы новый чат
 * не тянул историю прошлой переписки. Пишется в каталог спеки.
 */

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { parseSlices } from './markdown.js'

/** Первый заголовок спеки без служебного префикса. */
function titleOf(specText, fallback) {
  const match = /^#\s+(?:Functional Specification:\s*)?(.+)$/mu.exec(specText)
  return match === null ? fallback : match[1].trim()
}

/** Первый абзац раздела Why — цель одной строкой. */
function goalOf(specText) {
  const match = /^##\s+Why\s*\n+([^\n#]+)/imu.exec(specText)
  return match === null ? '' : match[1].trim()
}

/** Открытые вопросы из маркеров [NEEDS CLARIFICATION: …]. */
function questionsOf(specText) {
  return [...specText.matchAll(/\[NEEDS CLARIFICATION(?::\s*([^\]]*))?\]/gu)]
    .map((match) => (match[1] ?? '').trim())
    .filter((text) => text !== '')
}

/** Текст handoff: цель, объём, открытые вопросы и что читать дальше. */
export async function buildHandoff({ specDir, specId, stage }) {
  const read = async (file) => readFile(path.join(specDir, file), 'utf8').catch(() => '')
  const [specText, tasksText] = await Promise.all([read('functional-spec.md'), read('tasks.md')])
  const { slices } = parseSlices(tasksText)
  const frs = new Set(specText.match(/FR-\d{3}/gu) ?? [])
  const acs = new Set(specText.match(/AC-\d{3}/gu) ?? [])
  const questions = questionsOf(specText)
  const titles = slices.map((slice) => slice.title).slice(0, 12)
  return [
    `# Handoff: ${titleOf(specText, specId)}`,
    '',
    `- **Спека:** \`${specId}\``,
    `- **Стадия:** \`${stage}\``,
    `- **Цель:** ${goalOf(specText) || 'см. functional-spec.md'}`,
    `- **Объём:** FR ${frs.size}, AC ${acs.size}, слайсов ${slices.length}.`,
    ...(titles.length === 0 ? [] : [`- **Слайсы:** ${titles.join('; ')}.`]),
    `- **Открытые вопросы:** ${questions.length === 0 ? 'нет' : questions.join('; ')}.`,
    '',
    '## Что читать',
    '',
    '- `functional-spec.md` — требования и AC.',
    '- `technical-considerations.md` — решение и риски.',
    '- `tasks.md` — слайсы и задачи.',
    '',
    'Историю прошлой сессии не тяни: этой карточки и артефактов достаточно.',
    '',
  ].join('\n')
}

/** Записать handoff в каталог спеки и вернуть текст. */
export async function writeHandoff({ specDir, specId, stage }) {
  const text = await buildHandoff({ specDir, specId, stage })
  await writeFile(path.join(specDir, 'handoff.md'), text, 'utf8')
  return text
}
