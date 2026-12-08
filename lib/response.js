/**
 * Контракт ответа этапа: проверяемая схема, а не только просьба в промпте.
 *
 * DSH не даёт плагину перехватить готовый ответ модели, поэтому проверка
 * используется тестами и может быть вызвана вручную/хуком позже. Она ловит
 * ровно то, что ломается чаще всего: нет `## Итог`, нет таблицы проверки,
 * нет своего блока этапа, нет цитаты или итоговой строки, потерян `Прогресс:`.
 */

/** Блок результата своего этапа. */
export const STAGE_BLOCK = {
  plan: '## План',
  build: '## Изменения',
  verify: '## Вердикт',
  fix: '## Правка',
  opinion: '## Мнение',
}

/** Итоговая строка этапа: успех или блокировка. */
function finishRe(stage) {
  return new RegExp(`(?:^|\\n)(?:✓ ${stage}: done|■ ${stage}: blocked — причина)\\s*$`, 'u')
}

/**
 * Проверить ответ модели по схеме этапа.
 *
 * @param {string} text — ответ модели целиком.
 * @param {{ stage?: string, progress?: string }} [options] — stage: plan/build/verify/fix/opinion;
 *   progress: ожидаемая строка `Прогресс: …` (если плагин её выдал).
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function checkResponse(text, { stage = 'plan', progress = '' } = {}) {
  const body = String(text ?? '')
  const problems = []
  const need = (pattern, label) => { if (!pattern.test(body)) problems.push(label) }

  need(/^## Итог\s*$/mu, 'нет блока ## Итог')
  need(/^\|\s*Что проверено\s*\|\s*Чем\s*\|\s*Факт\s*\|/mu, 'нет таблицы | Что проверено | Чем | Факт |')
  const block = STAGE_BLOCK[stage]
  if (block === undefined) problems.push(`неизвестный этап ${stage}`)
  else need(new RegExp(`^${block.replace('## ', '##\\s+')}\\s*$`, 'mu'), `нет блока ${block}`)

  // Цитата этапа — последняя строка `> ◆ …`; итоговая строка — после неё.
  const quoteAt = body.lastIndexOf('\n> ◆ ')
  if (quoteAt === -1) problems.push('нет цитаты этапа (> ◆ …)')
  else if (!finishRe(stage).test(body.slice(quoteAt))) problems.push(`после цитаты нет строки ✓ ${stage}: done или ■ ${stage}: blocked`)

  if (progress !== '') {
    const lines = body.split(/\r?\n/)
    const start = lines.findIndex((line) => /^##\s+Итог\s*$/u.test(line))
    const rest = start === -1 ? [] : lines.slice(start + 1)
    const end = rest.findIndex((line) => /^##\s+\S/u.test(line))
    const summary = (end === -1 ? rest : rest.slice(0, end)).join('\n')
    if (!summary.includes(progress)) problems.push(`в ## Итог нет строки «${progress}»`)
  }
  if (/\{\{[A-Z][A-Z_0-9]*\}\}/u.test(body)) problems.push('в ответе остались заготовки {{…}}')

  return { ok: problems.length === 0, problems }
}
