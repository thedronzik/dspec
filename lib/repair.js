/**
 * Починка после провала проверок: вместо тупика — проблемы, вопрос и точная
 * следующая команда. Общий помощник для `/dspec build` и `/dspec accept`.
 */

/** Вопрос о способе исправления: три варианта, без свободного текста. */
export function repairQuestions({ title = 'Проверки не прошли' } = {}) {
  return [{
    id: 'repair',
    header: title,
    question: 'Как исправляем?',
    options: [
      { label: 'исправить сейчас', description: 'Модель поправит артефакты по списку проблем' },
      { label: 'показать, что править', description: 'Только список правок и следующая команда' },
      { label: 'отмена', description: 'Ничего не менять' },
    ],
  }]
}

/** Выбор пользователя из ответа мастера: 'fix' | 'show' | undefined (отмена/нет ответа). */
export function repairChoice(result) {
  const answer = result?.answers?.find((item) => item.id === 'repair')
  const selected = answer?.selected?.[0]
  if (selected === 'исправить сейчас') return 'fix'
  if (selected === 'показать, что править') return 'show'
  return undefined
}

/** Вопрос приёмки: есть незакрытые AC — как поступить. */
export function gateQuestions() {
  return [{
    id: 'gate',
    header: 'Гейт Г2',
    question: 'Есть незакрытые AC. Как поступим?',
    options: [
      { label: 'провести ручные проверки', description: 'Модель задаст вопросы по каждому AC и обновит отчёт' },
      { label: 'принять с замечаниями', description: 'Закрыть спеку и отметить незакрытые AC в отчёте' },
      { label: 'вернуться к работам', description: 'Оставить спеку в verified и запустить /dspec build' },
      { label: 'отмена', description: 'Ничего не менять' },
    ],
  }]
}

/** Выбор из вопроса приёмки: 'manual' | 'accept' | 'build' | undefined. */
export function gateChoice(result) {
  const selected = result?.answers?.find((item) => item.id === 'gate')?.selected?.[0]
  if (selected === 'провести ручные проверки') return 'manual'
  if (selected === 'принять с замечаниями') return 'accept'
  if (selected === 'вернуться к работам') return 'build'
  return undefined
}

/** Промпт модели: ручные проверки по открытым AC с обновлением отчёта. */
export function manualTestsPrompt({ specDir, open, reportPath = 'verification-report.md' }) {
  return [
    `РЕЖИМ: MANUAL TESTS. Спека: ${specDir}. Код не пиши, спеку не закрывай.`,
    '',
    `Незакрытые AC: ${open.join(', ')}.`,
    '',
    'Порядок:',
    '1. По каждому AC задай один вопрос через ask_user_question: что наблюдалось',
    '   (PASS/FAIL), какая команда или сценарий это показал.',
    '2. Если проверку можно выполнить самому (команда, чтение файла) — выполни и приложи вывод.',
    '3. Обнови таблицу AC-статусов в ' + reportPath + ': статус и доказательство по факту.',
    '4. Спеку не закрывай: после правок пользователь повторит /dspec accept.',
    '',
    'DSPEC_DONE: manual-tests',
  ].join('\n')
}

/** Строка «принято с замечаниями» для дописывания в отчёт. */
export function acceptanceNote(open, date = new Date()) {
  const day = date.toISOString().slice(0, 10)
  return `\n\nПринято с замечаниями (${day}): ${open.join(', ')}.\n`
}

/** Список проблем с префиксом файла и точная следующая команда. */
export function repairText({ problems, specDir, command = '/dspec build', hint = '' }) {
  const lines = [
    `Артефакты не прошли проверки (${specDir}):`,
    ...problems.map((problem) => `- ${problem}`),
  ]
  if (hint !== '') lines.push('', hint)
  lines.push('', `Поправьте артефакты и повторите ${command}.`)
  return lines.join('\n')
}

/** Сообщение модельному ходу: что править, чем и когда остановиться. */
export function repairPrompt({ specDir, problems, command = '/dspec build', files = 'functional-spec.md, technical-considerations.md, tasks.md' }) {
  const isReport = /verification-report\.md/u.test(files)
  return [
    `РЕЖИМ: REPAIR. Спека: ${specDir}. Код не пиши.`,
    '',
    'Механические проверки не прошли:',
    ...problems.map((problem) => `- ${problem}`),
    '',
    'Правила:',
    `1. Правь только ${files}.`,
    isReport
      ? '2. Не меняй статусы AC на PASS без доказательства: правь формат и ссылки, а не результат.'
      : '2. Не переписывай AC под результат и не удаляй критерии, чтобы пройти проверку.',
    isReport
      ? '3. Таблица AC-статусов: | FR | AC | Проверка | Доказательство | Статус |.'
      : '3. Каждый AC — одна строка вида «- [ ] AC-NNN — When …, then …».',
    isReport ? '4. Старые записи и доказательства не удаляй.' : '4. Номера AC сквозные и не повторяются.',
    '5. После правок ничего не запускай: остановись и напиши «готово, проверь».',
    '',
    `Дальше пользователь повторит ${command}.`,
    'DSPEC_DONE: repair',
  ].join('\n')
}
