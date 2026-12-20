/**
 * Спека 027, Slice 7 — исправления по слепому ревью (AC-023, AC-025, AC-027).
 * Тултипы контролов настроек, обсуждения, выбора и создания спеки; диапазон
 * и шаг в подсказке числовых настроек; подпись настройки в модели — строчная.
 */
import assert from 'node:assert/strict'
import { loadPanel } from './panel-stub.mjs'
import { SETTINGS_SPEC } from '../../lib/settings.js'
import { readEffectiveSettings } from '../../lib/settings-scope.js'
import { settingsItem } from '../../lib/status-ui.js'

const { clientSource, panel, tRu, tEn } = await loadPanel()
const source = clientSource.replace(/\r\n/g, '\n')

function slice(start, end) {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `нет участка «${start}»`)
  const to = source.indexOf(end, from + start.length)
  assert.ok(to > from, `нет конца «${end}» после «${start}»`)
  return source.slice(from, to)
}

/** Модель настроек: активная спека, значения по слоям (своё — у `batching`, `slicesPerRun`, `review`). */
const LAYERS = { defaults: { batching: 'slice' }, common: { batching: 'all', opinions: 'auto' }, specState: { settings: { batching: 'slice', slicesPerRun: 3, review: 'off' } } }
function itemsOf(locale, payload = {}, layers = {}) {
  const t = (key) => panel.dictionaries[locale][key]
  // Тот же снимок, что шлёт хост: settingsItem добавляет range из readEffectiveSettings.
  const settings = readEffectiveSettings(layers).map(settingsItem)
  const model = panel.popoverModel(panel.normalizePayload({ spec: '027', settings, ...payload }), t)
  const source = panel.normalizePayload({ spec: '027', settings }).settings
  const byKey = Object.fromEntries(model.settings.items.map((item) => [item.key, item]))
  return { t, model, byKey, source: Object.fromEntries(source.map((item) => [item.key, item])) }
}

export async function run({ test }) {
  await test('027/Slice7/AC-023: диапазон и шаг числовой настройки видны в подсказке InfoTip', () => {
    for (const locale of ['ru', 'en']) {
      const { t, byKey, source } = itemsOf(locale, {}, LAYERS)
      const numbers = Object.values(byKey).filter((item) => item.control === 'number')
      assert.equal(numbers.length, 5, 'числовых ключей пять')
      for (const item of numbers) {
        // Диапазон — из снимка хоста (settingsItem); сам клиент `range` не пробрасывает в модель карточки.
        const range = source[item.key].range
        assert.ok(range !== null && typeof range === 'object', `${item.key}: нет диапазона в снимке`)
        // FR-016 (AC-029): строка диапазона — с заглавной первой буквы.
        const expected = locale === 'ru'
          ? `От ${range.min} до ${range.max}, шаг ${range.step}`
          : `From ${range.min} to ${range.max}, step ${range.step}`
        // Строка диапазона есть в списке подсказки, который рисует InfoTip.
        const row = item.tip.values.find((value) => value.value === expected)
        assert.ok(row !== undefined, `${locale}/${item.key}: в tip.values нет «${expected}»: ${JSON.stringify(item.tip.values.map((v) => v.value))}`)
        assert.equal(row.value, item.allowedText)
        assert.match(row.text, locale === 'ru' ? /^Целое число/ : /^An integer/)
        assert.match(row.text, locale === 'ru' ? /вне диапазона команда отклонит/ : /outside the range is rejected/)
        assert.match(row.text, locale === 'ru' ? /шаг/ : /step/)
        assert.equal(/[{]/.test(row.value), false, 'плейсхолдер не подставлен')
        // Диапазон — последняя строка: сначала варианты 0/1+/2/3+.
        assert.equal(item.tip.values.at(-1), row)
        assert.ok(item.tip.values.length >= 2)
      }
      // Роли — список, а не число: диапазона нет, зато формат и последствия есть.
      assert.deepEqual([...byKey.roles.tip.values.map((row) => row.value)], ['auto', 'id'])
      assert.match(byKey.roles.tip.values[1].text, /через запятую/)
      assert.match(byKey.roles.tip.values[1].text, /аналит|отклонит/)
      // Перечислимые с select: строки диапазона не добавляется.
      assert.equal(byKey.batching.tip.values.some((row) => /шаг/.test(row.value)), false)
    }
    // InfoTip рисует каждую строку значения: значение выделено `code`, пояснение — отдельной колонкой с заглавной.
    const tip = slice('function InfoTip(', 'function ToggleControl(')
    assert.match(tip, /values\.map\(\(row\) => h\('li', \{ key: row\.value, style: styles\.infoItem \},/)
    assert.match(tip, /h\('code', \{ style: styles\.infoCode \}, row\.value\),/)
    assert.match(tip, /row\.text === '' \? null : h\('span', \{ style: styles\.infoText \}, row\.text\)\)/)
    assert.equal(/— \$\{row\.text\}/.test(tip), false, 'старое тире вместо колонки пояснения')
    const card = slice('function SettingCard(', 'function SettingsPage(')
    assert.match(card, /tip: item\.tip,/)
    // Поле шага тоже подсказывает диапазон: title ввода — диапазон и правило.
    const { byKey } = itemsOf('ru', {}, LAYERS)
    assert.equal(byKey.slicesPerRun.tips.fieldNote, byKey.slicesPerRun.tip.values.at(-1).value + '; ' + byKey.slicesPerRun.tip.values.at(-1).text)
  })

  await test('027/Slice7/AC-025: подписи настроек в модели и словарях с заглавной первой буквы', () => {
    const upper = /^[A-ZА-ЯЁ]/
    // FR-016 (AC-029): CR-002 — прежняя проверка «без ведущей прописной» была ошибочной;
    // теперь заголовки настроек и подписи модели — в регистре предложения.
    // PROJECT.md — имя файла-владелец: «PROJECT.md: строк» тоже начинается с заглавной PROJECT.
    for (const entry of SETTINGS_SPEC) {
      assert.equal(upper.test(entry.title), true, `${entry.key}: title «${entry.title}» без заглавной`)
      assert.equal(entry.title !== entry.title.toLowerCase(), true, `${entry.key}: title «${entry.title}» целиком в нижнем регистре`)
      assert.equal(upper.test(entry.purpose), true, `${entry.key}: purpose без заглавной`)
      for (const [option, text] of Object.entries(entry.valueHints)) {
        assert.equal(upper.test(text), true, `${entry.key}/${option}: valueHint «${text}» без заглавной`)
      }
    }
    for (const locale of ['ru', 'en']) {
      const { byKey } = itemsOf(locale, {}, LAYERS)
      assert.equal(Object.keys(byKey).length, 12)
      for (const item of Object.values(byKey)) {
        assert.equal(upper.test(item.label), true, `${locale}/${item.key}: label «${item.label}» без заглавной`)
        // label берётся из заголовка как есть: это проверка источника, а не только отображения.
        assert.equal(item.label, SETTINGS_SPEC.find((entry) => entry.key === item.key).title)
        assert.equal(upper.test(item.tip.storage), true, `${locale}/${item.key}: storage «${item.tip.storage}»`)
        assert.equal(upper.test(item.tip.purpose), true, `${locale}/${item.key}: purpose без заглавной`)
      }
      // Список настроек из хоста с пустым title: подпись — ключ настройки (технический токен, допустимо строчным),
      // это не подпись интерфейса, а запасное имя ключа; в нормальном снимке title всегда есть.
      const bare = panel.popoverModel(panel.normalizePayload({ spec: '027', settings: [{ key: 'batching', title: '', value: 'all' }] }), (k) => panel.dictionaries[locale][k]).settings.items[0]
      assert.equal(bare.label, 'batching')
    }
    // Контроль обратной стороны: заглавная внутри строки — только у имён собственных (DSH, PROJECT.md, CLI, PASS, FAIL и т. п.);
    // слова после первого (первая буква предложения) должны быть строчными.
    const own = ['DSH', 'PROJECT', 'PROJECT.md', 'AC', 'CLI', 'PASS', 'FAIL', 'FR', 'API', 'HTTP', 'Enter']
    for (const [key, text] of Object.entries(panel.dictionaries.ru).concat(Object.entries(panel.dictionaries.en))) {
      // После « — » начинается назначение — обычный текст предложения, его первое слово с заглавной (AC-029).
      const tail = text.split(' — ')[1] ?? ''
      const words = (text.match(/[A-Za-zА-Яа-яЁё]+(?:\.(?:md|json|js|mjs|txt|yml|yaml))?/g) ?? []).slice(1)
      const firstOfPurpose = tail.split(' ')[0]
      for (const word of words) {
        if (/^[A-Za-zА-Яа-яЁё]+\.(md|json|js|mjs|txt|yml|yaml)$/.test(word)) continue
        if (own.includes(word)) continue
        if (/^[/@]/.test(text) && word === firstOfPurpose && text.includes(' — ')) {
          assert.equal(upper.test(word), true, `${key}: «${text}» — назначение после тире без заглавной`)
          continue
        }
        assert.equal(upper.test(word), false, `${key}: «${text}» — лишняя заглавная в «${word}»`)
      }
    }
  })

  await test('027/Slice7/AC-027: тултипы кнопок — точная строка, которую шлёт нажатие', () => {
    for (const locale of ['ru', 'en']) {
      const { byKey } = itemsOf(locale, {}, LAYERS)
      for (const name of ['batching', 'slicesPerRun', 'roles', 'opinions']) {
        for (const [tipName, tip] of Object.entries(byKey[name].tips)) {
          // fieldNote — подсказка поля: диапазон/формат, действует при Enter или «+/−».
          for (const value of typeof tip === 'function' ? byKey[name].allowed.map(tip) : [tip]) {
            if (tipName === 'fieldNote') {
              assert.ok(value.length > 10, `${locale}/${name}.fieldNote`)
              // FR-016 (AC-029): описание в подсказке поля — с заглавной первой буквы
              // (кроме значения ключа/команды вида «id — …» в списке ролей — это технический токен).
              if (!/^id — /.test(value)) assert.match(value, /^[A-ZА-ЯЁ]/, `${locale}/${name}.fieldNote: «${value}»`)
              continue
            }
            assert.match(value, /^\/dspec /, `${locale}/${name}.${tipName}: «${value}» без команды`)
            assert.match(value, / — /, `${locale}/${name}.${tipName}: «${value}» без назначения`)
            // Назначение после «—» — обычный текст в регистре предложения: с заглавной первой буквы.
            assert.match(value.split(' — ')[1] ?? '', /^[A-ZА-ЯЁ]/, `${locale}/${name}.${tipName}: назначение «${value}» без заглавной`)
            assert.equal(value.includes('undefined'), false, `${locale}/${name}.${tipName}: «${value}»`)
            assert.equal(/[{}]/.test(value.replace('{value}', '')), false, `${locale}/${name}.${tipName}: плейсхолдер в «${value}»`)
          }
        }
      }
      // select со своим значением у спеки: смена варианта → команда спеки; «умолчание» → сброс.
      const batching = byKey.batching
      assert.equal(batching.scope, 'spec')
      assert.ok(batching.tips.toggle.startsWith('/dspec settings spec batching=all — '))
      assert.ok(batching.tips.option('all').startsWith('/dspec settings spec batching=all — '))
      assert.ok(batching.tips.select.startsWith('/dspec settings spec batching=slice — '))
      assert.ok(batching.tips.saveCommon.startsWith('/dspec settings batching=slice — '))
      assert.ok(batching.tips.reset.startsWith('/dspec settings spec reset batching — '))
      // Общее значение у активной спеки: выбор пишет общий конфиг, select сбрасывает своё.
      const review = byKey.review
      assert.equal(review.scope, 'spec')
      // review=off: кругового переключателя нет, select показывает «сброс» → выбор «advisory/blocking» пишет команду спеки.
      assert.ok(review.tips.select.startsWith('/dspec settings spec review=off — '))
      // Число: «−/+» меняют на шаг, Enter применяет введённое значение.
      const slices = byKey.slicesPerRun
      assert.ok(slices.tips.decrease.startsWith('/dspec settings spec slicesPerRun=2 — '))
      assert.ok(slices.tips.increase.startsWith('/dspec settings spec slicesPerRun=4 — '))
      assert.ok(slices.tips.input.startsWith('/dspec settings spec slicesPerRun=3 — '))
      assert.ok(slices.tips.saveCommon.startsWith('/dspec settings slicesPerRun=3 — '))
      // Поле текста: команда записи значения поля.
      assert.ok(byKey.roles.tips.input.startsWith('/dspec settings spec roles=auto — '))
      assert.ok(byKey.roles.tips.saveCommon.startsWith('/dspec settings roles=auto — '))
    }
    // Без активной спеки запись идёт без `spec` в общий конфиг.
    const { byKey: idle } = itemsOf('ru', { spec: '' }, LAYERS)
    assert.ok(idle.slicesPerRun.tips.increase.startsWith('/dspec settings slicesPerRun=4 — '))
    assert.ok(idle.slicesPerRun.tips.input.startsWith('/dspec settings slicesPerRun=3 — '))
    assert.ok(idle.slicesPerRun.tips.saveCommon.includes('общий конфиг'))
  })

  await test('027/Slice7/AC-027: тултипы обсуждения, выбора и создания спеки, сохранения и контролов в разметке', () => {
    for (const locale of ['ru', 'en']) {
      const t = (key) => panel.dictionaries[locale][key]
      // normalizePayload знает только on/auto (как снимок хоста): off — уже нормализованный снимок.
      const on = panel.popoverModel({ ...panel.normalizePayload({ spec: '027', opinions: 'on' }), opinions: 'on' }, t).discuss
      const off = panel.popoverModel({ ...panel.normalizePayload({ spec: '027' }), opinions: 'off' }, t).discuss
      // Включён режим: клик выключит → `/dspec discuss off`; выключен/авто: клик включит → `/dspec discuss`.
      assert.equal(on.title.split(' — ')[0], '/dspec discuss off')
      assert.equal(on.command, '/dspec discuss off')
      assert.equal(off.title.split(' — ')[0], '/dspec discuss')
      assert.equal(off.command, '/dspec discuss')
      const auto = panel.popoverModel({ ...panel.normalizePayload({ spec: '027' }), opinions: 'auto' }, t).discuss
      // Режим auto включён (pressed) — клик выключает: та же строка, что и в модели on.
      assert.equal(auto.title.split(' — ')[0], '/dspec discuss off')
      assert.equal(auto.command, '/dspec discuss off')
      assert.equal(panel.discussCliLine(t, off.next), off.command)
      assert.equal(panel.discussCliLine(t, on.next), on.command)
      // Страница выбора: строка спеки называет команду с id.
      assert.match(t('tip.switchSpec'), /^\/dspec switch — /)
      // Создание спеки: команда `/dspec new` и что делает кнопка.
      assert.match(t('tip.createSpec'), /^\/dspec new — /)
      assert.match(t('tip.newSpec'), /^\/dspec new <(тема|topic)> — /)
    }
    const pop = slice('function Popover(', 'function SpecBar(')
    // Кнопка обсуждения: title и aria-label — подсказка действия клика.
    assert.match(pop, /'aria-pressed': discuss\.pressed,\n\s*title: discuss\.title,\n\s*'aria-label': discuss\.title,/)
    // Строка выбора спеки: title с командой и назначением.
    assert.match(pop, /style: styles\.pickerRow,\n\s*\/\/.*\n\s*title: `\$\{t\('tip\.switchSpec'\)\}: \$\{spec\.id\} — /)
    assert.match(pop, /'aria-label': `\$\{t\('tip\.switchSpec'\)\}: \$\{spec\.id\} — /)
    // Кнопка создания спеки: title и aria-label из словаря.
    assert.match(pop, /disabled: draft\.trim\(\) === '',\n\s*title: t\('tip\.createSpec'\),\n\s*'aria-label': t\('tip\.createSpec'\),/)
    // «Сохранить глобально» и контролы: подсказки из модели.
    const card = slice('function SettingCard(', 'function SettingsPage(')
    assert.match(card, /title: item\.tips\.saveCommon,/)
    const controls = slice('function ToggleControl(', 'function SettingCard(')
    for (const marker of ['title: item.tips.toggle,', 'title: item.tips.option(option),', 'title: item.tips.decrease,', 'title: item.tips.increase,', 'title: item.tips.fieldNote,', 'title: item.tips.select,']) {
      assert.ok(controls.includes(marker), `нет ${marker}`)
    }
    // InfoTip не получил нативного title — карточка не перекрывается.
    assert.equal(/\btitle:/.test(slice('function InfoTip(', 'function ToggleControl(')), false)
  })
}
