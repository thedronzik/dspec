/**
 * Спека 027, четвертый проход (CR-002): FR-016, AC-029 — регистр предложения.
 * Был вынесен из settings-redesign2.mjs, чтобы тот оставался короче 400 строк.
 */
import assert from 'node:assert/strict'
import { loadPanel } from './panel-stub.mjs'
import { SETTINGS_SPEC } from '../../lib/settings.js'
import { readEffectiveSettings } from '../../lib/settings-scope.js'

const { panel, tRu, tEn } = await loadPanel()

/** Коды прописных латиницы/кириллицы: строки словарей приходят из другого realm, regex ненадёжен. */
const UPPER = new Set([[0x41, 0x5a], [0x410, 0x42f], [0x401, 0x401]].flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)))
const LOWER = new Set([[0x61, 0x7a], [0x430, 0x44f], [0x451, 0x451]].flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, k) => a + k)))
/** FR-016 (AC-029): проблема регистра — null для обычного текста с заглавной первой буквы,
 * либо строка-описание для строчной первой буквы, которая не является техническим токеном. */
const registerProblem = (text, { allowTokens = true } = {}) => {
  const trimmed = String(text).trim()
  if (UPPER.has(trimmed.charCodeAt(0))) return null
  return allowTokens && tokenStart(trimmed) ? null : `«${text}»: нет заглавной первой буквы`
}
/** Есть ли строчная первая буква (обратная сторона правила AC-029). */
const isLowerStart = (text) => LOWER.has(text.trim().charCodeAt(0))
/** Первая значимая буква слова — заглавная: «Г1», «Вкл», «Проект». */
const startsUpper = (word) => UPPER.has(word.charAt(0).charCodeAt(0))
/** Начало строки — команда, технический токен/ключ или имя собственное: строчная допустима только здесь. */
// Для английских слов в нижнем регистре допускаются только однословные токены-ключи; «no data»,
// «stage draft», «open …» — обычная подпись, не технический токен.
const tokenStart = (text) => {
  const t = text.trim()
  if (/^[/@]/.test(t)) return true
  if (/^[a-z][A-Za-z0-9_]*[.:]\w/.test(t)) return true
  if (/^(?:on|off|auto|slice|all|high|low|blocking|advisory|required)\b/.test(t)) return true
  // Имя панели «dspec: …» — имя собственное, допустимо в начале подписи (dspec: показать панель).
  return /^dspec\b/.test(t)
}
/** Имена собственные и сокращения, которые допустимо писать полностью заглавными (внутри строки тоже). */
const OWN = new Set(['DSH', 'PROJECT.md', 'AC', 'CLI', 'PASS', 'FAIL', 'FR', 'API', 'HTTP', 'Enter'])
/** Имена подкоманд /dspec: их подписи-команды (Handoff, Build…) в нижнем регистре — технический токен. */
const COMMAND_NAMES = new Set(['plan', 'build', 'accept', 'status', 'opinion', 'handoff', 'debt', 'project', 'settings', 'discuss'])
const isCommandName = (text) => COMMAND_NAMES.has(text.trim().toLowerCase()) && OWN.has(text.trim()) === false && /^[A-Z]/.test(text.trim())
/** Имя собственное/имя файла (PROJECT.md, DSH, AC, …) или одно слово-команда (build, detach…). */
const isOwnName = (text) => {
  const t = text.trim()
  if (OWN.has(t) || /\.(md|json)$/.test(t)) return true
  // Одиночное слово латиницей в нижнем регистре — технический токен команды, а не подпись.
  return /^[A-Za-z]+$/.test(t) && t === t.toLowerCase()
}

export async function run({ test }) {
  await test('027/Slice7-T-028/AC-029: все строки интерфейса в регистре предложения — заглавная первая буква', () => {
    // FR-016 (AC-029). CR-002: прежняя проверка требовала строчную первую букву — это был дефект,
    // а не цель. Правило в обе стороны: (1) каждая видимая строка ru/en начинается с заглавной
    // первой буквы, кроме технических токенов (команды `/dspec …`, ключи, значения, имена собственные);
    // (2) контроль — строчная версия той же строки не является заглавной и ловится как токен только
    // если это действительно токен; (3) внутри строки не осталось заглавных, кроме имён собственных.
    const ruDict = panel.dictionaries.ru
    const enDict = panel.dictionaries.en
    assert.deepEqual(Object.keys(ruDict).sort(), Object.keys(enDict).sort())
    const wordsOf = (text) => text.match(/[A-Za-zА-Яа-яЁё]+(?:\.(?:md|json|js|mjs|yml|yaml|txt|ts|css|html|svg|png)\b)?/g) ?? ['', '']
    // Внутри строки заглавной может начинаться только имя собственное/сокращение:
    // слова после первого должны быть строчными (или из OWN), иначе «Нет Данных» тоже «пройдёт».
    const wordProblem = (text) => wordsOf(text).slice(1)
      .find((word) => !OWN.has(word) && !/^[a-zа-яё]+\.(md|json|js|mjs|txt|yml|yaml)$/.test(word) && UPPER.has(word.charCodeAt(0)))
    for (const [locale, dict] of [['ru', ruDict], ['en', enDict]]) {
      for (const [key, text] of Object.entries(dict)) {
        assert.equal(typeof text, 'string')
        assert.ok(text.trim() !== '', `${locale}/${key}: пустая строка`)
        // Символы-иконки и прочерк без букв («—», «↻», «×», «⚙») — не подписи: буквы не проверяются.
        if (wordsOf(text).join('') === '') continue
        if (tokenStart(text)) {
          // Шаблон команды `{name} — назначение` или строка-команда/ключ: назначение после « — » проверяем отдельно.
          const purpose = text.split(' — ').slice(1).join(' — ')
          // FR-016 (AC-029): назначение после « — » у команд-шаблонов — обычный текст, с заглавной первой буквы.
          if (/^\/dspec /.test(text) && purpose.length > 0 && /[A-Za-zА-Яа-яЁё]/.test(purpose)) {
            const c0 = purpose.charCodeAt(0)
            assert.equal(UPPER.has(c0) || !LOWER.has(c0), true, `${locale}/${key}: назначение «${purpose}» без заглавной`)
          }
        } else {
          // Обычная подпись: первая буква (даже если это «Г1» или «Вкл») — заглавная.
          assert.equal(registerProblem(text), null, `${locale}/${key}`)
          assert.equal(startsUpper(wordsOf(text)[0]), true, `${locale}/${key}: «${text}»`)
          // Обратная сторона: подпись со строчной первой буквы обязана считаться нарушением —
          // только для естественного слова (содержит строчную после первой буквы и не имя собственное/команда).
          const lowered = text.charAt(0).toLowerCase() + text.slice(1)
          const naturalWord = text.length > 1 && /[a-zа-яё]/.test(text.slice(1)) && !isOwnName(text) && !isCommandName(text)
          if (!tokenStart(text) && !isOwnName(text) && !isCommandName(text) && naturalWord) {
            assert.notEqual(registerProblem(lowered, { allowTokens: false }), null, `${locale}/${key}: контроль в обратную сторону не сработал для «${lowered}»`)
          }
        }
        // Внутри строки — только имена собственные/сокращения, а первое слово назначения после « — » — с заглавной
        // (FR-016/AC-029: назначение — отдельный обычный текст). Пустой «—» и иконки «↻» без букв пропускаем.
        const letters = wordsOf(text)
        if (/^(?:\/dspec |@)/.test(text) && text.includes(' — ')) {
          const purpose = text.split(' — ').slice(1).join(' — ')
          const words = wordsOf(purpose)
          if (words[0] !== '' && UPPER.has(words[0].charCodeAt(0))) {
            // Проверяем внутренние слова назначения по отдельности: первое с заглавной допустимо.
            assert.equal(wordProblem(words[0] === words[0] ? words.join(' ') : purpose), undefined, `${locale}/${key}: «${text}» — заглавная внутри назначения`)
          }
        } else if (letters[0] !== '') {
          assert.equal(wordProblem(text), undefined, `${locale}/${key}: «${text}» — заглавная внутри в «${wordProblem(text)}»`)
        }
      }
      // Команды нативного попапа: подпись и описание в регистре предложения, кроме токена PROJECT.md и токенов-ключей.
      for (const key of ['plan', 'build', 'accept', 'status', 'opinion', 'handoff', 'debt', 'project', 'settings', 'discuss']) {
        const option = panel.subcommandOptions((k) => dict[k]).find((o) => o.id === key)
        assert.ok(option !== undefined)
        for (const part of [option.label, option.detail]) {
          if (!/[A-Za-zА-Яа-яЁё]/.test(part)) continue
          // Одиночный токен на подписи (handoff, build) — допустим строчным: это команда.
          if (part === key || part === 'dspec' || part === 'PROJECT.md') continue
          assert.equal(isLowerStart(part) && !tokenStart(part), false, `${locale}/command.${key}: «${part}» — без заглавной буквы`)
        }
      }
    }
    // Отображаемая модель: заголовки страниц, групп, подписи и подсказки — с заглавной.
    const modelRu = panel.popoverModel(panel.normalizePayload({ spec: '027', stage: 'working', settings: readEffectiveSettings({}) }), tRu)
    assert.deepEqual(Object.values(modelRu.pages.titles), ['Выбор спеки', 'Новая спека', 'Настройки'])
    for (const title of Object.values(modelRu.pages.titles)) assert.equal(registerProblem(title), null, `«${title}»`)
    assert.deepEqual([...modelRu.settings.groups].map((group) => group.label), ['Прогон', 'Проверки и приёмка', 'Обсуждение', 'PROJECT.md'])
    for (const group of modelRu.settings.groups) assert.equal(registerProblem(group.label), null, `«${group.label}»`)
    for (const item of modelRu.settings.items) {
      assert.equal(registerProblem(item.tip.purpose), null, `${item.key}: purpose «${item.tip.purpose}»`)
      for (const row of item.tip.values) {
        // Значение слева (`off`, `auto`, `1+`) — технический токен; пояснение справа — с заглавной.
        assert.equal(registerProblem(row.text), null, `${item.key}/${row.value}: «${row.text}»`)
        // Строка диапазона числовой настройки («От … шаг …», «From …») — тоже с заглавной.
        if (/^(?:От|From) /.test(row.value)) assert.equal(registerProblem(row.value), null, `${item.key}: «${row.value}»`)
      }
      // Подпись настройки в самой модели карточки (`item.label`), а не только в словаре.
      // «PROJECT.md: строк» — имя файла-владелец впереди; «Effort оркестратора» — слово латиницей в начале.
      assert.equal(startsUpper(wordsOf(item.label)[0]), true, `${item.key}: label «${item.label}» без заглавной`)
      assert.equal(wordProblem(item.label), undefined, `${item.key}: label «${item.label}»`)
      if (!item.label.startsWith('PROJECT.md')) {
        assert.notEqual(registerProblem(item.label.charAt(0).toLowerCase() + item.label.slice(1)), null, `${item.key}: label «${item.label}» должен ловиться в строчном виде`)
      }
      for (const [name, tip] of Object.entries(item.tips)) for (const value of typeof tip === 'function' ? item.allowed.map(tip) : [tip]) {
        assert.ok(typeof value === 'string' && value !== '', `${item.key}/${name}: пустой тултип`)
        // Тултип контрола: либо команда `/dspec … — назначение` (начинается с токена), либо подсказка с заглавной.
        if (value.startsWith('/dspec ')) {
          const purpose = value.split(' — ').slice(1).join(' — ')
          assert.equal(registerProblem(purpose), null, `${item.key}/${name}: «${value}»`)
        } else {
          assert.equal(registerProblem(value), null, `${item.key}/${name}: «${value}»`)
        }
      }
      for (const key of ['settings.toggle', 'settings.info', 'settings.decrease', 'settings.increase', 'settings.saveCommonTitle']) {
        assert.equal(registerProblem(tRu(key)), null, `${key}: «${tRu(key)}»`)
      }
    }
    // Сырые заголовки настроек из SETTINGS_SPEC — в регистре предложения: первая буква заглавная,
    // кроме имени файла PROJECT.md впереди; перевёрнутое правило (строчная допустима) ловит «батчинг».
    for (const entry of SETTINGS_SPEC) {
      assert.equal(startsUpper(wordsOf(entry.title)[0]), true, `${entry.key}: title «${entry.title}» без заглавной`)
      assert.equal(wordProblem(entry.title), undefined, `${entry.key}: title «${entry.title}»`)
      assert.equal(registerProblem(entry.purpose), null, `${entry.key}: purpose «${entry.purpose}»`)
      for (const [option, text] of Object.entries(entry.valueHints)) {
        assert.equal(registerProblem(text), null, `${entry.key}/${option}: valueHint «${text}»`)
        assert.notEqual(registerProblem(text.charAt(0).toLowerCase() + text.slice(1)), null, `${entry.key}/${option}: строчная версия должна ловиться`)
      }
    }
    // Подпись из хоста (readEffectiveSettings → settingsItem) и из самого SETTINGS_SPEC: item.label строится из title как есть.
    const fromHost = panel.popoverModel(panel.normalizePayload({ spec: '027', settings: readEffectiveSettings({}) }), tRu).settings.items
    const fromSpec = panel.popoverModel(panel.normalizePayload({ spec: '027', settings: SETTINGS_SPEC.map((e) => ({ key: e.key, title: e.title, value: '', allowed: Array.isArray(e.rule) ? e.rule : [] })) }), tRu).settings.items
    for (const items of [fromHost, fromSpec]) {
      assert.equal(items.length, 12)
      for (const item of items) assert.equal(startsUpper(wordsOf(item.label)[0]), true, `${item.key}: item.label «${item.label}» без заглавной`)
    }
    // Примеры из AC-029: все ключевые подписи — с заглавной первой буквы.
    const expected = {
      'label.session': 'Сессия', 'action.session': 'Сессия', 'label.topic': 'Тема', 'label.progress': 'Прогресс',
      'label.settings': 'Настройки', 'action.settings': 'Настройки', 'picker.title': 'Выбор спеки', 'input.title': 'Новая спека',
      'actions.movement': 'Движение спеки', 'actions.more': 'Дополнительно', 'settings.makeCommon': 'Сохранить глобально',
      'settings.defaultOption': 'По умолчанию', 'settings.common': 'Глобальное', 'settings.group.run': 'Прогон',
      'settings.group.checks': 'Проверки и приёмка', 'settings.group.discuss': 'Обсуждение', 'settings.group.project': 'PROJECT.md',
      'label.discuss': 'Обсуждение', 'settings.decrease': 'Уменьшить', 'settings.increase': 'Увеличить', 'settings.back': 'Назад',
      'gate.approved': 'Одобрен', 'gate.notApproved': 'Не одобрен', 'gate.reportReady': 'Отчёт готов', 'gate.reportMissing': 'Отчёт не открыт',
      'collapsed.noData': 'Нет данных', 'discuss.on': 'Вкл', 'discuss.off': 'Выкл', 'discuss.auto': 'Авто', 'warnings': 'Предупреждения',
    }
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(tRu(key), value, `ru/${key}`)
      assert.equal(registerProblem(tRu(key)), null, `ru/${key}: «${tRu(key)}»`)
    }
    for (const [key, value] of Object.entries({ 'label.session': 'Session', 'label.topic': 'Topic', 'label.progress': 'Progress',
      'label.settings': 'Settings', 'action.settings': 'Settings', 'actions.movement': 'Spec movement', 'actions.more': 'More',
      'settings.makeCommon': 'Save globally', 'settings.defaultOption': 'Default', 'settings.common': 'Global', 'settings.group.run': 'Run',
      'settings.group.checks': 'Checks and acceptance', 'settings.group.discuss': 'Discussion', 'picker.title': 'Choose a spec',
      'input.title': 'New spec', 'settings.back': 'Back', 'settings.decrease': 'Decrease', 'settings.increase': 'Increase' })) {
      assert.equal(tEn(key), value, `en/${key}`)
      assert.equal(registerProblem(tEn(key)), null, `en/${key}: «${tEn(key)}»`)
    }
    // Строки-значения (значения режимов в контролах) — технические токены: строчная первая буква допустима
    // (это не подпись, а значение для команды), registerProblem проверяет только токены-исключения.
    for (const token of ['off', 'on', 'auto', 'blocking', 'advisory', 'slice', 'all']) {
      assert.equal(tokenStart(token), true, `токен «${token}»`)
      assert.equal(registerProblem(token), null, `токен «${token}»`)
    }
    assert.equal(registerProblem('настройки') !== null, true, 'строчная русская подпись должна ловиться')
    assert.equal(registerProblem('settings') !== null, true, 'строчное английское слово должно ловиться как не-токен')
    // Подсказка обсуждения в модели: показывает команду текущего действия клика.
    const offDiscuss = panel.popoverModel(panel.normalizePayload({ spec: '027', opinions: 'off' }), tRu).discuss
    const onDiscuss = panel.popoverModel(panel.normalizePayload({ spec: '027', opinions: 'on' }), tRu).discuss
    assert.equal(offDiscuss.command, '/dspec discuss')
    assert.equal(onDiscuss.command, '/dspec discuss off')
    assert.match(offDiscuss.title, /^\/dspec discuss — /)
    assert.match(onDiscuss.title, /^\/dspec discuss off — /)
    for (const value of [offDiscuss.title, onDiscuss.title]) {
      const purpose = value.split(' — ').slice(1).join(' — ')
      assert.equal(wordProblem(purpose), undefined, `discuss.title: «${value}» — «${wordProblem(purpose)}»`)
    }
  })

}
