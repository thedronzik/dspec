// Slice 1 — FR-001 AC-002 / AC-003: имя файла экспорта содержит дату
// без времени и секунд. Встроенный `node:test`, без внешних зависимостей.

import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import { readFileSync } from 'node:fs'
// Slice 5 (FR-004): временный файл в UTF-8 + os.tmpdir() для проверки
// «записали в UTF-8 → прочитали обратно».
import { mkdtempSync, readFileSync as readFileUtf8, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { exportFilename, exportOrders, listOrders, orders as sourceOrders } from '../src/orders.js'
import { mountExportButton } from '../src/export-button.js'

// Ожидаемый формат: только дата, без часов/минут/секунд.
const FILENAME_PATTERN = /^orders-\d{4}-\d{2}-\d{2}\.json$/

// Помощник: прогнать видимый список через экспорт и разобрать JSON обратно.
// listOrders() → exportOrders(visible) → JSON.parse — это и есть integration-связка
// «список с фильтром/сортировкой → файл» (FR-002).
function exportVisible(query) {
  const visible = listOrders(query)
  const result = exportOrders(visible)
  return { visible, ...result, parsed: JSON.parse(result.json) }
}

const idsOf = (orders) => orders.map((order) => order.id)

test('FR-001 AC-002: фиксированная дата даёт orders-2026-11-16.json', () => {
  const filename = exportFilename(new Date(2026, 10, 16))
  assert.equal(filename, 'orders-2026-11-16.json')
})

test('FR-001 AC-002: имя соответствует ^orders-\\d{4}-\\d{2}-\\d{2}\\.json$', () => {
  const filename = exportFilename(new Date(2026, 10, 16))
  assert.match(filename, FILENAME_PATTERN)
})

test('FR-001 AC-002: в имени нет времени и секунд', () => {
  // Полдень и полночь одного дня должны давать одно и то же имя.
  const midday = new Date(2026, 10, 16, 12, 34, 56, 789)
  const midnight = new Date(2026, 10, 16, 0, 0, 0, 0)
  const filename = exportFilename(midday)

  assert.equal(filename, exportFilename(midnight))
  assert.equal(filename, 'orders-2026-11-16.json')
  // Нет ни одного числового фрагмента кроме года/месяца/дня.
  assert.equal(filename.match(/\d+/g).join(','), '2026,11,16')
  assert.ok(!/\d{2}:\d{2}/.test(filename), `время в имени: ${filename}`)
  assert.ok(!/T\d|Z|\.000/.test(filename), `ISO-время в имени: ${filename}`)
})

test('FR-001 AC-002: используются локальные компоненты даты, а не UTC', () => {
  // Дата, у которой локальный и UTC день различаются на ±1 сутки.
  const localLate = new Date(2026, 10, 16, 23, 30, 0)
  const localEarly = new Date(2026, 10, 16, 0, 30, 0)

  assert.equal(exportFilename(localLate), 'orders-2026-11-16.json')
  assert.equal(exportFilename(localEarly), 'orders-2026-11-16.json')
})

test('FR-001 AC-002: месяц и день дополняются ведущими нулями', () => {
  assert.equal(exportFilename(new Date(2026, 0, 5)), 'orders-2026-01-05.json')
  assert.equal(exportFilename(new Date(2026, 11, 31)), 'orders-2026-12-31.json')
})

test('FR-001 AC-003: повторный экспорт в тот же день даёт то же имя', () => {
  const first = exportFilename(new Date(2026, 10, 16, 9, 0, 0))
  const second = exportFilename(new Date(2026, 10, 16, 9, 0, 1))
  const third = exportFilename(new Date(2026, 10, 16, 18, 45, 12))

  assert.equal(first, 'orders-2026-11-16.json')
  assert.equal(second, first)
  assert.equal(third, first)
  assert.match(second, FILENAME_PATTERN)
  assert.match(third, FILENAME_PATTERN)
})

test('FR-001 AC-002: без аргумента имя тоже имеет формат с датой', () => {
  const filename = exportFilename()
  assert.match(filename, FILENAME_PATTERN)
  assert.equal(filename, exportFilename(new Date()))
})

// ---------------------------------------------------------------------------
// Slice 2 — FR-002: файл повторяет видимый список с фильтром и сортировкой.
// Integration-тесты: listOrders({ status, sort }) → exportOrders → JSON.
// ---------------------------------------------------------------------------

test('FR-002 AC-001: listOrders({status:"paid"}) → в JSON 2 заказа, только paid', () => {
  const { parsed, visible } = exportVisible({ status: 'paid' })

  assert.equal(parsed.length, 2, `ожидалось 2 заказа, факт: ${parsed.length}`)
  assert.deepEqual(idsOf(parsed).sort(), [1, 3])
  assert.ok(
    parsed.every((order) => order.status === 'paid'),
    `статусы в файле: ${parsed.map((order) => order.status).join(',')}`,
  )
  // В файле ровно видимый список: ни лишних, ни потерянных заказов.
  assert.deepEqual(parsed, JSON.parse(JSON.stringify(visible)))
})

test('FR-002 AC-002: listOrders({sort:"total"}) → порядок id в JSON 3,1,2,4', () => {
  const { parsed, visible } = exportVisible({ sort: 'total' })

  assert.deepEqual(idsOf(parsed), [3, 1, 2, 4], `порядок в файле: ${idsOf(parsed).join(',')}`)
  // Порядок файла совпадает с порядком на экране.
  assert.deepEqual(idsOf(parsed), idsOf(visible))
})

test('FR-002 AC-002: сортировка по дате (по умолчанию) сохраняется в файле', () => {
  const { parsed, visible } = exportVisible({ sort: 'date' })

  assert.deepEqual(idsOf(parsed), idsOf(visible))
  assert.deepEqual(idsOf(parsed), [1, 2, 3, 4])
  const dates = parsed.map((order) => order.date)
  assert.deepEqual(dates, [...dates].sort(), `даты не отсортированы: ${dates.join(',')}`)
})

test('FR-002 AC-003: listOrders() без фильтра → в JSON все 4 заказа видимого списка', () => {
  const { parsed, visible, filename } = exportVisible()

  assert.equal(parsed.length, 4, `ожидалось 4 заказа, факт: ${parsed.length}`)
  assert.deepEqual(idsOf(parsed).sort(), [1, 2, 3, 4])
  assert.deepEqual(parsed, JSON.parse(JSON.stringify(visible)))
  // Имя файла не изменилось: дата без секунд.
  assert.match(filename, FILENAME_PATTERN)
})

test('FR-002 AC-004: listOrders({status:"missing"}) → JSON [] и имя с датой', () => {
  const { json, parsed, filename } = exportVisible({ status: 'missing' })
  const today = new Date()
  const expectedDate = [
    String(today.getFullYear()).padStart(4, '0'),
    String(today.getMonth() + 1).padStart(2, '0'),
    String(today.getDate()).padStart(2, '0'),
  ].join('-')

  assert.deepEqual(parsed, [])
  assert.equal(json, '[]', `содержимое файла: ${JSON.stringify(json)}`)
  assert.match(filename, FILENAME_PATTERN)
  assert.ok(filename.includes(expectedDate), `в имени нет даты ${expectedDate}: ${filename}`)
  assert.ok(!/\d{2}:\d{2}/.test(filename), `время в имени: ${filename}`)
})

test('FR-002: экспорт не изменяет входной список (состав и порядок до/после)', () => {
  const visible = listOrders({ sort: 'total' })
  const before = JSON.parse(JSON.stringify(visible))
  const beforeOrder = idsOf(visible)

  exportOrders(visible)

  assert.deepEqual(JSON.parse(JSON.stringify(visible)), before)
  assert.deepEqual(idsOf(visible), beforeOrder)
})

test('FR-002: дефолт на сырой массив убран — exportOrders() без списка бросает TypeError', () => {
  assert.throws(() => exportOrders(), TypeError)
  assert.throws(() => exportOrders(undefined), TypeError)
  assert.throws(() => exportOrders(null), TypeError)
  // Пустой массив — валидный вход (FR-006), а не ошибка.
  assert.doesNotThrow(() => exportOrders([]))
})

// ---------------------------------------------------------------------------
// Slice 3 — T-006, FR-001: кнопка «Экспорт JSON» (компонент для панели).
// Панели/HTML в репозитории нет ($htmlFiles === []) — это GAP-TECH-001:
// AC-001 (кнопка видна в открытой панели) здесь НЕ проверяется, проверяется
// монтируемый компонент и его обработчик с моками. После каждого теста
// глобальные моки (document/URL/Blob) восстанавливаются в afterEach.
// ---------------------------------------------------------------------------

const NODE_EXE = process.execPath
const htmlFiles = globSync('**/*.html')
const hasPanel = htmlFiles.length > 0

// Глобальные браузерные API, которые подменяют тесты, — чтобы afterEach вернул
// ровно исходное состояние (подменённое значение или «свойства не было»).
const BROWSER_GLOBALS = ['document', 'URL', 'Blob']
const savedGlobals = new Map()
for (const key of BROWSER_GLOBALS) {
  savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
}

afterEach(() => {
  for (const key of BROWSER_GLOBALS) {
    const saved = savedGlobals.get(key)
    if (saved) Object.defineProperty(globalThis, key, saved)
    else delete globalThis[key]
  }
})

// Минимальная фейковая DOM-среда: элементы, контейнер, body и журнал кликов.
function createFakeDom() {
  function fakeElement(tagName) {
    const attributes = Object.create(null)
    const listeners = new Map()
    const classes = new Set()
    const element = {
      tagName: String(tagName).toUpperCase(),
      ownerDocument: null,
      textContent: '',
      href: '',
      download: '',
      parentNode: null,
      clicks: 0,
      get type() {
        return attributes.type ?? ''
      },
      set type(value) {
        attributes.type = String(value)
      },
      classList: {
        add: (...names) => names.forEach((name) => classes.add(name)),
        contains: (name) => classes.has(name),
      },
      appendChild(child) {
        child.parentNode = this
        return child
      },
      removeChild(child) {
        child.parentNode = null
        return child
      },
      addEventListener(type, handler) {
        listeners.set(type, handler)
      },
      click() {
        this.clicks += 1
        const handler = listeners.get('click')
        if (handler) handler({ type: 'click', target: this })
      },
    }
    return element
  }

  const doc = {
    createElement: fakeElement,
    body: fakeElement('body'),
  }
  doc.body.ownerDocument = doc
  return doc
}

function makeContainer(doc) {
  const container = doc.createElement('div')
  container.ownerDocument = doc
  return container
}

const appTest = (name, fn) => test(name, { skip: !hasPanel && Boolean(process.env.SKIP_WITHOUT_PANEL) }, fn)

// (а) Кнопка создаётся с текстом «Экспорт JSON», type="button", добавляется в контейнер.
appTest('FR-001 AC-001 (компонент): кнопка «Экспорт JSON» с type="button" монтируется в контейнер', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)

  const button = mountExportButton(container, {
    getVisibleOrders: () => listOrders(),
    exportOrders: () => {},
  })

  assert.equal(button.textContent, 'Экспорт JSON')
  assert.equal(button.type, 'button')
  assert.equal(button.tagName, 'BUTTON')
  assert.equal(button.parentNode, container, 'кнопка должна быть добавлена в контейнер')
  console.log(
    `[T-006a] текст="${button.textContent}" type="${button.type}" в контейнере=${button.parentNode === container}`,
  )
})

// (а2) `document` не нужен: модуль импортируется и работает без глобального DOM.
appTest('FR-001: компонент не требует глобального document (document===undefined)', () => {
  assert.equal(typeof globalThis.document, 'undefined', 'DOM не должен быть определён в Node')
  const doc = createFakeDom()
  const container = makeContainer(doc)
  const button = mountExportButton(container, { exportOrders: () => {} })
  assert.equal(button.textContent, 'Экспорт JSON')
  console.log(`[T-006a2] глобальный document: ${typeof globalThis.document}; кнопка создана`)
})

// (б) Клик один раз читает getVisibleOrders() и передаёт ровно этот список.
appTest('FR-001: клик вызывает getVisibleOrders() и передаёт ровно этот список в exportOrders', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  const visible = listOrders({ status: 'paid', sort: 'total' })
  const calls = { getVisibleOrders: 0, exportArgs: [] }

  const button = mountExportButton(container, {
    getVisibleOrders() {
      calls.getVisibleOrders += 1
      return visible
    },
    exportOrders(orders) {
      calls.exportArgs.push(orders)
    },
  })

  // До клика экспорт не вызывается.
  assert.equal(calls.getVisibleOrders, 0)
  assert.equal(calls.exportArgs.length, 0)

  button.click()

  assert.equal(calls.getVisibleOrders, 1, 'getVisibleOrders должен вызываться на клик')
  assert.equal(calls.exportArgs.length, 1, 'exportOrders должен вызваться один раз')
  // Ровно тот же объект (без повторной фильтрации/копирования в обработчике).
  assert.equal(calls.exportArgs[0], visible)
  assert.deepEqual(idsOf(calls.exportArgs[0]), [3, 1])
  console.log(
    `[T-006b] getVisibleOrders=${calls.getVisibleOrders}, exportOrders=${calls.exportArgs.length}, ids=${idsOf(calls.exportArgs[0]).join(',')}`,
  )
})

// (б2) Список читается в момент клика: повторный клик передаёт обновлённый видимый список.
//
// Slice 6: здесь собираются ТЕКУЩИЕ списки заказов (тот же объект, что на экране),
// и последующие тесты Slice 6 вправе требовать `Reflect.ownKeys(orders[0])` без
// лишних полей. Поэтому сравнение со снимком идёт через JSON (assert.deepEqual
// не заходит внутрь объектов после несовпадения на этом уровне), а поэлементный
// deepEqual с массивом id применяется к строковому снимку, а не к живым объектам.
appTest('FR-001 AC-003: повторный клик снова вызывает экспорт с актуальным списком', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  let status = 'paid'
  const calls = []

  const button = mountExportButton(container, {
    getVisibleOrders: () => listOrders({ status }),
    exportOrders: (orders) => calls.push(orders),
  })

  button.click()
  status = 'pending'
  button.click()

  assert.equal(calls.length, 2, `ожидалось 2 вызова, факт: ${calls.length}`)
  const shape = calls.map((args) => idsOf(args))
  assert.deepEqual(shape, [[1, 3], [2]])
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), JSON.parse(JSON.stringify(listOrders({ status: 'paid' }))))
  assert.deepEqual(JSON.parse(JSON.stringify(calls[1])), JSON.parse(JSON.stringify(listOrders({ status: 'pending' }))))
  console.log(`[T-006b2] вызовы exportOrders: ${JSON.stringify(calls.map(idsOf))}`)
})

// (б3) Проверок ролей нет: компонент работает без какого-либо пользователя/прав.
appTest('FR-005: компонент не проверяет роли/права (нет обращения к роли в опциях и обработчике)', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  let exported = 0

  // Никакого пользователя/роли не передаётся вовсе — кнопка работает.
  const button = mountExportButton(container, {
    getVisibleOrders: () => listOrders(),
    exportOrders: () => {
      exported += 1
    },
  })
  button.click()

  assert.equal(exported, 1)
  const source = readFileSync(new URL('../src/export-button.js', import.meta.url), 'utf8')
  for (const pattern of [/role/i, /permission/i, /admin/i, /currentUser/i]) {
    assert.ok(!pattern.test(source), `в export-button.js есть проверка прав: ${pattern}`)
  }
  console.log(`[T-006b3] экспорт без роли/прав: ${exported} вызов; проверок прав в коде нет`)
})

// (в) Браузерная ветка реального exportOrders с моками document/URL/Blob:
// клик по кнопке инициирует скачивание файла с датой в имени.
appTest('FR-001 AC-002: клик по кнопке скачивает файл с датой без секунд (моки document/URL/Blob)', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)

  // Подменяем то, что читает ветка скачивания: globalThis.document, URL, Blob.
  const created = { anchors: [], blobs: [], objectUrls: [], revoked: [] }
  const appended = []
  const originalAppend = doc.body.appendChild
  doc.body.appendChild = (child) => {
    appended.push(child)
    return originalAppend(child)
  }

  globalThis.document = doc
  globalThis.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options?.type
      created.blobs.push(this)
    }
    text() {
      return String(this.parts[0])
    }
  }
  globalThis.URL = {
    createObjectURL(blob) {
      const url = `blob:fake/${created.objectUrls.length + 1}`
      created.objectUrls.push(url)
      return url
    },
    revokeObjectURL(url) {
      created.revoked.push(url)
    },
  }

  const createElement = doc.createElement
  doc.createElement = (tagName) => {
    const element = createElement(tagName)
    if (String(tagName).toLowerCase() === 'a') created.anchors.push(element)
    return element
  }

  // Реальная функция экспорта — через настоящую связку: кнопка → getVisibleOrders → exportOrders.
  const button = mountExportButton(container, {
    getVisibleOrders: () => listOrders({ status: 'paid' }),
    // exportOrders по умолчанию — реальный из src/orders.js.
  })

  button.click()

  assert.equal(created.anchors.length, 1, 'должен создаваться один <a download>')
  const [anchor] = created.anchors
  assert.equal(appended.length, 1, 'якорь должен быть добавлен в body перед кликом')
  assert.equal(anchor.clicks, 1, 'должен кликаться ровно один раз')

  // Имя содержит дату сегодняшнего дня без времени и секунд.
  const today = new Date()
  const expectedDate = [
    String(today.getFullYear()).padStart(4, '0'),
    String(today.getMonth() + 1).padStart(2, '0'),
    String(today.getDate()).padStart(2, '0'),
  ].join('-')
  assert.match(anchor.download, FILENAME_PATTERN, `имя файла: ${anchor.download}`)
  assert.equal(anchor.download, `orders-${expectedDate}.json`)
  assert.ok(!/\d{2}:\d{2}/.test(anchor.download), `время в имени: ${anchor.download}`)
  assert.ok(!/T\d|Z|\.000/.test(anchor.download), `ISO-время в имени: ${anchor.download}`)

  // ObjectURL создан, привязан к <a>, освобождён после клика.
  assert.deepEqual(created.objectUrls, ['blob:fake/1'])
  assert.equal(anchor.href, 'blob:fake/1')
  assert.deepEqual(created.revoked, ['blob:fake/1'])
  assert.equal(anchor.parentNode, null, 'якорь должен быть удалён из body')

  // Содержимое файла — JSON видимого списка (paid).
  assert.equal(created.blobs.length, 1)
  assert.match(created.blobs[0].type, /^application\/json/)
  const parsed = JSON.parse(created.blobs[0].parts[0])
  assert.deepEqual(idsOf(parsed), [1, 3])

  console.log(
    `[T-006v] download="${anchor.download}" clicks=${anchor.clicks} createObjectURL=${created.objectUrls.length} revokeObjectURL=${created.revoked.length} ids=${idsOf(parsed).join(',')}`,
  )
})

// (в2) Повторный клик в тот же день — снова файл с датой этого дня (AC-003).
appTest('FR-001 AC-003: повторный клик скачивает файл снова, имя с датой этого дня', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  const downloads = []

  const createElement = doc.createElement
  doc.createElement = (tagName) => {
    const element = createElement(tagName)
    if (String(tagName).toLowerCase() === 'a') {
      const originalClick = element.click.bind(element)
      element.click = () => {
        downloads.push(element.download)
        originalClick()
      }
    }
    return element
  }

  globalThis.document = doc
  globalThis.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options?.type
    }
  }
  let objectUrlSeq = 0
  const objectUrls = []
  globalThis.URL = {
    createObjectURL: () => {
      objectUrlSeq += 1
      const url = `blob:repeat/${objectUrlSeq}`
      objectUrls.push(url)
      return url
    },
    revokeObjectURL: () => {},
  }

  const button = mountExportButton(container, {
    getVisibleOrders: () => listOrders({ sort: 'total' }),
  })
  button.click()
  button.click()

  assert.equal(downloads.length, 2, 'каждый клик должен инициировать скачивание')
  assert.equal(downloads[0], downloads[1], 'в тот же день имя не меняется')
  assert.match(downloads[0], FILENAME_PATTERN)
  assert.ok(!/\d{2}:\d{2}/.test(downloads[1]), `время в имени: ${downloads[1]}`)
  assert.equal(objectUrls.length, 2)
  console.log(`[T-006v2] скачивания: ${downloads.join(', ')}`)
})

// ---------------------------------------------------------------------------
// Slice 4 — T-007 / T-008, FR-003: содержимое файла — JSON-массив с полями
// заказа { id, customer, date, total, status }; значения полей совпадают
// с данными заказа в видимом списке (без преобразования значений).
//
// Разрыва с FR-003 не обнаружено: exportOrders уже делает
// JSON.stringify(visibleOrders.slice(0, 100), null, 2) (src/orders.js:92-93),
// поэтому src/orders.js в этом слайсе НЕ менялся. Тесты ниже фиксируют контракт.
// ---------------------------------------------------------------------------

// Обязательные поля заказа по FR-003 (AC-002).
const REQUIRED_FIELDS = ['id', 'customer', 'date', 'total', 'status']

// Сравнение значений «поэлементно и без преобразования»: строгий тип + значение.
function assertSameValue(actual, expected, field, label) {
  assert.equal(typeof actual, typeof expected, `${label}.${field}: тип ${typeof actual} ≠ ${typeof expected}`)
  assert.strictEqual(actual, expected, `${label}.${field}: ${JSON.stringify(actual)} ≠ ${JSON.stringify(expected)}`)
}

// Сквозная проверка FR-003 по трём AC: массив, поля, совпадение значений.
function assertFr003(parsed, json, visible, label) {
  // AC-001 / FR-003: содержимое файла — JSON-массив (а не объект/обёртка/NL-строка).
  assert.ok(Array.isArray(parsed), `${label}: JSON.parse(json) не массив: ${typeof parsed}`)
  assert.match(json.trimStart(), /^\[/, `${label}: содержимое не начинается с «[»`)
  assert.match(json.trimEnd(), /\]$/, `${label}: содержимое не заканчивается на «]»`)

  assert.equal(parsed.length, visible.length, `${label}: заказов в файле ${parsed.length}, в списке ${visible.length}`)

  for (const [index, order] of parsed.entries()) {
    const source = visible[index]
    // AC-002: у заказа есть все обязательные поля.
    for (const field of REQUIRED_FIELDS) {
      assert.ok(field in order, `${label}[${index}]: нет поля ${field}; ключи: ${Object.keys(order).join(',')}`)
      assert.ok(field in source, `${label}[${index}]: в исходном списке нет поля ${field}`)
      // AC-003: значение совпадает с данными заказа в списке, без преобразования.
      assertSameValue(order[field], source[field], field, `${label}[${index}]`)
    }
    // Лишних полей в файле нет — сериализуется ровно белый список полей
    // (сравнение с константой, а не с ключами источника: иначе лишние поля
    // источника «узаконивались» бы этим тестом — FR-003 AC-007/AC-008).
    assert.deepEqual(Object.keys(order), REQUIRED_FIELDS, `${label}[${index}]: набор ключей ≠ id, customer, date, total, status`)
    assert.equal(Reflect.ownKeys(order).length, REQUIRED_FIELDS.length, `${label}[${index}]: лишние поля в файле`)
  }
}

test('FR-003 AC-001: exportOrders(listOrders()).json парсится в массив', () => {
  const visible = listOrders()
  const { json } = exportOrders(visible)
  const parsed = JSON.parse(json)

  assert.ok(Array.isArray(parsed))
  assert.equal(parsed.length, 4)
  console.log(`[T-008] isArray=${Array.isArray(parsed)} length=${parsed.length} first="${json.slice(0, 24).replace(/\n/g, '\\n')}…"`)
})

test('FR-003 AC-002: у каждого заказа в файле есть id, customer, date, total, status', () => {
  const { json } = exportOrders(listOrders())
  const parsed = JSON.parse(json)

  assertFr003(parsed, json, listOrders(), 'listOrders()')
  for (const [index, order] of parsed.entries()) {
    const missing = REQUIRED_FIELDS.filter((field) => !(field in order))
    assert.deepEqual(missing, [], `заказ #${index}: пропущены поля ${missing.join(',')}`)
  }
  console.log(`[T-008] поля каждого заказа: ${Object.keys(parsed[0]).join(',')}`)
})

test('FR-003 AC-003: значения полей в файле совпадают с данными заказа в списке', () => {
  const visible = listOrders({ sort: 'total' })
  const { json } = exportOrders(visible)
  const parsed = JSON.parse(json)

  assertFr003(parsed, json, visible, 'listOrders({sort:"total"})')
  // Явно про числа/строки: total остаётся числом, date — строкой, а не Date.
  for (const order of parsed) {
    assert.equal(typeof order.total, 'number', `total не число: ${typeof order.total}`)
    assert.equal(typeof order.date, 'string', `date не строка: ${typeof order.date}`)
    assert.equal(typeof order.id, 'number', `id не число: ${typeof order.id}`)
    assert.equal(typeof order.customer, 'string', `customer не строка: ${typeof order.customer}`)
    assert.equal(typeof order.status, 'string', `status не строка: ${typeof order.status}`)
  }
  console.log(`[T-008] значения поэлементно совпали для ${parsed.length} заказов (sort=total)`)
})

test('FR-003: поэлементное совпадение значений на полном и отфильтрованных видимых списках', () => {
  const cases = [
    [{}, 'listOrders()'],
    [{ status: 'paid' }, 'listOrders({status:"paid"})'],
    [{ status: 'pending' }, 'listOrders({status:"pending"})'],
    [{ status: 'cancelled' }, 'listOrders({status:"cancelled"})'],
    [{ sort: 'total' }, 'listOrders({sort:"total"})'],
  ]

  for (const [query, label] of cases) {
    const visible = listOrders(query)
    const { json } = exportOrders(visible)
    const parsed = JSON.parse(json)
    assertFr003(parsed, json, visible, label)
    assert.ok(parsed.length > 0, `${label}: ожидался непустой список`)
  }
  console.log(`[T-008] проверено непустых списков: ${cases.length}`)
})

test('FR-003 / FR-002 AC-004: пустой список даёт JSON-массив [] (объектов с полями нет)', () => {
  const { json } = exportOrders([])
  const parsed = JSON.parse(json)

  assert.ok(Array.isArray(parsed), 'пустой экспорт должен быть массивом')
  assert.deepEqual(parsed, [])
  assert.equal(json, '[]')
  console.log(`[T-008] пустой экспорт: json=${JSON.stringify(json)} isArray=${Array.isArray(parsed)} length=${parsed.length}`)
})

test('FR-003: заказы сверх лимита FR-007 не ломают форму файла (первые 100, те же поля)', () => {
  const many = Array.from({ length: 150 }, (_, i) => ({
    id: i + 1,
    customer: `Клиент ${i + 1}`,
    date: '2026-11-01',
    total: 1000 + i,
    status: i % 2 === 0 ? 'paid' : 'pending',
  }))
  const { json } = exportOrders(many)
  const parsed = JSON.parse(json)

  assert.ok(Array.isArray(parsed))
  // FR-007: в файл попадает не более 100 заказов — это существующий контракт.
  assert.equal(parsed.length, 100)
  assertFr003(parsed, json, many.slice(0, 100), '150 заказов (лимит 100)')
  console.log(`[T-008] вход 150 → в файле ${parsed.length}, поля и значения первых ${parsed.length} совпали`)
})

// ---------------------------------------------------------------------------
// Slice 1 (T-003/T-004) — FR-003 AC-008: неэкспортируемые поля входных данных
// в файл не попадают. Тесты выше сравнивали набор ключей файла с набором
// ключей источника (`assert.deepEqual(Object.keys(order), Object.keys(source))`),
// поэтому заказ с лишними полями (внутренний comment, пароль, вложенные данные,
// символьные ключи / неперечислимые/унаследованные свойства) проходил проверку,
// хотя файл содержал лишнее. Ниже — белый список полей фиксируется напрямую.
// ---------------------------------------------------------------------------

test('FR-003 AC-008 (T-003): лишние поля заказа в входных данных не попадают в файл', () => {
  const dirty = [
    {
      id: 7,
      customer: 'Иванов',
      date: '2026-11-05',
      total: 1500,
      status: 'paid',
      // неэкспортируемые поля разного вида:
      internalNote: 'не для выгрузки',
      adminToken: 'secret',
      [Symbol('meta')]: 'не должно попасть',
      items: [{ sku: 'A-1', qty: 2 }],
    },
    {
      id: 8,
      customer: 'Петров',
      date: '2026-11-06',
      total: 200,
      status: 'pending',
    },
  ]
  Object.defineProperty(dirty[0], 'hidden', { value: 'тоже не экспортируется', enumerable: false })
  const inherited = Object.create({ inheritedFlag: true })
  Object.assign(inherited, dirty[1])
  dirty[1] = inherited

  const before = JSON.parse(JSON.stringify(dirty))
  const { json } = exportOrders(dirty)
  const parsed = JSON.parse(json)

  assert.equal(parsed.length, 2)
  for (const [index, order] of parsed.entries()) {
    assert.deepEqual(
      Object.keys(order),
      REQUIRED_FIELDS,
      `заказ #${index}: в файле лишние/недостающие поля: ${Object.keys(order).join(',')}`,
    )
    assert.equal(Object.keys(order).length, 5, `заказ #${index}: ключей ${Object.keys(order).length}, ожидалось ровно 5`)
  }
  // Текста неэкспортируемых значений в файле нет вообще.
  for (const needle of ['не для выгрузки', 'secret', 'meta', 'sku', 'hidden', 'inheritedFlag', 'internalNote', 'adminToken']) {
    assert.ok(!json.includes(needle), `в файле оказалось неэкспортируемое поле «${needle}»`)
  }
  // Значения экспортируемых полей не изменились.
  assert.deepEqual(parsed, before.map(({ id, customer, date, total, status }) => ({ id, customer, date, total, status })))
  // Входной список экспорт не мутирует (лишние поля остаются на месте).
  assert.ok('internalNote' in dirty[0], 'экспорт удалил поле из входного заказа')
  // 5 контрактных полей + internalNote, adminToken, items (символ и hidden в Object.keys не входят).
  assert.equal(Object.keys(dirty[0]).length, 8, 'набор ключей входного заказа изменился экспортом')
  console.log(
    `[T-003/AC-008] вход: ключи=${Object.keys(dirty[0]).join(',')} → в файле ключи=${Object.keys(parsed[0]).join(',')}; ` +
      `json содержит "internalNote"=${json.includes('internalNote')}`,
  )
})

test('FR-003 AC-008 (T-003): сырой массив orders из src/orders.js даёт в файле ровно 5 полей', () => {
  for (const order of sourceOrders) {
    assert.deepEqual(Reflect.ownKeys(order).length, 5, `в данных orders лишние поля: ${Reflect.ownKeys(order).join(',')}`)
  }
  const { json } = exportOrders(sourceOrders)
  const parsed = JSON.parse(json)

  assert.equal(parsed.length, sourceOrders.length)
  assert.deepEqual(parsed, sourceOrders.map(({ id, customer, date, total, status }) => ({ id, customer, date, total, status })))
  for (const order of parsed) assert.deepEqual(Object.keys(order), REQUIRED_FIELDS)
  console.log(`[T-003/AC-008] orders: ${parsed.length} заказов, поля каждого: ${Object.keys(parsed[0]).join(',')}`)
})

test('FR-003 AC-008 (T-003): белый список полей не просачивает лишнее на длинном списке', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({
    id: i + 1,
    customer: `Клиент ${i + 1}`,
    date: '2026-11-01',
    total: 1000 + i,
    status: 'paid',
    internalNote: `note-${i}`,
  }))
  const parsed = JSON.parse(exportOrders(many).json)

  // Состав полей — белый список на всех уровнях вложенной структуры файла.
  for (const order of parsed) assert.deepEqual(Object.keys(order), REQUIRED_FIELDS)
  assert.ok(!parsed.some((order) => 'internalNote' in order), 'в файл попало internalNote')
  assert.deepEqual(idsOf(parsed), idsOf(many).slice(0, parsed.length), 'порядок экрана изменён')
  console.log(`[T-003/AC-008] 120 заказов с internalNote → в файле ${parsed.length}, ключи=${Object.keys(parsed[0]).join(',')}`)
})

// ---------------------------------------------------------------------------
// Slice 1 (T-001/T-002/T-003) — интеграционная связка спеки про Slice 1:
//   listOrders(status, sort) → (кнопка «Экспорт JSON» на момент клика) →
//   exportOrders → JSON.parse.
// Проверяется состав, ровно пять полей, порядок экрана, фильтр по статусу и
// актуальность списка на момент клика — по фактическому скачанному Blob,
// а не по возврату функции.
// ---------------------------------------------------------------------------

// Поднять фейковую браузерную среду (document/URL/Blob) и вернуть журнал скачиваний.
// Моки снимаются afterEach (BROWSER_GLOBALS).
function installDownloadSpy(doc) {
  const recorder = { downloads: [], created: { anchors: [], blobs: [] } }
  const created = recorder.created
  const downloads = recorder.downloads

  globalThis.document = doc
  globalThis.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options?.type
      created.blobs.push(this)
    }
  }
  let seq = 0
  globalThis.URL = {
    createObjectURL: () => `blob:slice1/${++seq}`,
    revokeObjectURL: () => {},
  }
  const createElement = doc.createElement
  doc.createElement = (tagName) => {
    const element = createElement(tagName)
    if (String(tagName).toLowerCase() === 'a') {
      created.anchors.push(element)
      const originalClick = element.click.bind(element)
      element.click = () => {
        // Содержимое — ровно то, что было передано в Blob на момент клика.
        downloads.push({ filename: element.download, json: String(created.blobs.at(-1)?.parts[0]) })
        originalClick()
      }
    }
    return element
  }
  return recorder
}

// Нажать кнопку и распарсить скачанный файл (FR-002/FR-003 через кнопку).
function clickAndParse(recorder, button) {
  const before = recorder.downloads.length
  button.click()
  assert.equal(recorder.downloads.length, before + 1, 'клик должен инициировать ровно одно скачивание')
  const { filename, json } = recorder.downloads.at(-1)
  const parsed = JSON.parse(json)
  return { filename, json, parsed }
}

appTest('T-003 AC-003/004/005/006/007: кнопка → listOrders(status, sort) → скачанный JSON', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  const recorder = installDownloadSpy(doc)
  const downloads = recorder.downloads

  // Источник видимого списка панели: и фильтр, и сортировка — «экранные».
  let query = { status: 'paid', sort: 'total' }
  const button = mountExportButton(container, { getVisibleOrders: () => listOrders(query) })

  // AC-001: кнопка «Экспорт JSON» в панели (без панели — в переданном контейнере).
  assert.equal(button.textContent, 'Экспорт JSON')
  assert.equal(button.parentNode, container)

  // AC-003/004/006/007: фильтр paid + сортировка по сумме.
  const first = clickAndParse(recorder, button)
  assert.ok(Array.isArray(first.parsed), 'содержимое файла не JSON-массив')
  assert.deepEqual(idsOf(first.parsed), idsOf(listOrders(query)), 'порядок файла ≠ порядку экрана')
  assert.deepEqual(idsOf(first.parsed), [3, 1], `ожидалось [3,1], факт: ${idsOf(first.parsed).join(',')}`)
  assert.ok(first.parsed.every((order) => order.status === 'paid'), 'в файл попали заказы вне фильтра')
  for (const order of first.parsed) assert.deepEqual(Object.keys(order), REQUIRED_FIELDS)

  // AC-005: список изменился ПОСЛЕ монтирования кнопки — экспорт берёт его на момент клика.
  query = { status: 'pending' }
  const second = clickAndParse(recorder, button)
  assert.deepEqual(idsOf(second.parsed), [2], `после смены фильтра в файле ${idsOf(second.parsed).join(',')}`)
  assert.ok(second.parsed.every((order) => order.status === 'pending'))

  query = { sort: 'date' }
  const third = clickAndParse(recorder, button)
  assert.deepEqual(idsOf(third.parsed), idsOf(listOrders({ sort: 'date' })))
  assert.deepEqual(idsOf(third.parsed), [1, 2, 3, 4])

  assert.equal(downloads.length, 3, 'каждый клик — один файл')
  console.log(
    `[T-003] кликов=3; файлы: ${downloads.map((d) => `${d.filename}:${idsOf(JSON.parse(d.json)).join(',')}`).join(' | ')}; ` +
      `ключи=${Object.keys(first.parsed[0]).join(',')}`,
  )
})

// GAP-TECH-001: вручную открыть панель и увидеть кнопку нельзя — панели нет.
appTest('GAP-TECH-001: HTML-панели в репозитории нет — AC-001 вручную НЕ проверен', () => {
  assert.deepEqual(htmlFiles, [], `найдены HTML-хосты: ${htmlFiles.join(', ')}`)
  console.log(
    `[GAP-TECH-001] glob **/*.html → ${JSON.stringify(htmlFiles)}; AC-001 (кнопка видна в открытой панели) = NOT TESTED; ` +
      `node=${NODE_EXE}`,
  )
})

// ---------------------------------------------------------------------------
// Slice 5 — T-009 / T-010, FR-004: файл читается в UTF-8, с переносами строк
// и отступами. Проверяется фактическим прогоном:
//   * отступы/переносы — уже даёт JSON.stringify(toExport, null, 2)
//     (src/orders.js:93) — фиксируем тестом, что это так;
//   * реальное изменение слайса — MIME браузерной ветки
//     `application/json;charset=utf-8` (src/orders.js:101).
// Ручное открытие в текстовом редакторе/браузере без UI-хоста здесь НЕ
// выполняется (GAP-TECH-001) — это шаг verify, см. лог ниже.
// ---------------------------------------------------------------------------

// AC-001: кириллица не должна попадать в файл как \uXXXX-экранирование.
const CYRILLIC = /[А-Яа-яЁё]/
const UNICODE_ESCAPE = /\\u[0-9a-fA-F]{4}/

// Общая проверка формата файла: отступы, переносы, UTF-8 round-trip, кириллица.
function assertUtf8Format(json, label) {
  // AC-002: переносы строк и отступы в два пробела.
  assert.ok(json.includes('\n'), `${label}: в json нет переноса строки \\n`)
  assert.ok(json.includes('\n  '), `${label}: в json нет отступа в 2 пробела после переноса`)
  assert.equal(json, JSON.stringify(JSON.parse(json), null, 2), `${label}: это не JSON.stringify(..., null, 2)`)

  // AC-003: файл целый — JSON.parse не бросает, содержимое без сообщений об ошибке.
  let parsed
  assert.doesNotThrow(() => {
    parsed = JSON.parse(json)
  }, `${label}: JSON.parse бросил исключение (файл повреждён)`)

  // AC-001: кириллица в файле — живыми символами, не \uXXXX.
  assert.ok(CYRILLIC.test(json), `${label}: в json нет кириллицы`)
  assert.match(json, /"customer": "Иванов"/, `${label}: строки «Иванов» нет в исходном виде`)
  assert.ok(!UNICODE_ESCAPE.test(json), `${label}: кириллица экранирована в \\uXXXX`)

  // UTF-8 round-trip: байтовое представление не искажает содержимое.
  assert.equal(Buffer.from(json, 'utf8').toString('utf8'), json, `${label}: UTF-8 round-trip исказил json`)

  return parsed
}

test('FR-004 AC-002: в json есть переносы строк и отступы в 2 пробела', () => {
  const { json } = exportOrders(listOrders())
  const parsed = assertUtf8Format(json, 'listOrders()')

  const lines = json.split('\n')
  assert.ok(lines.length > 1, `ожидалось несколько строк, факт: ${lines.length}`)
  // Элементы массива на глубине 1, поля — на глубине 2 (4 пробела).
  assert.ok(lines.includes('  {'), 'нет строки «  {» (отступ 2 пробела у элемента массива)')
  assert.ok(lines.includes('    "id": 1,'), 'нет строки «    "id": 1,» (отступ 4 пробела у поля)')
  assert.equal(parsed.length, 4)
  console.log(
    `[T-010] строк=${lines.length}, переносов=${(json.match(/\n/g) || []).length}, отступ элемента="${lines[1]}", отступ поля="${lines[2]}"`,
  )
})

test('FR-004 AC-003: JSON.parse(json) не бросает — файл целый и без сообщений об ошибке', () => {
  for (const query of [{}, { status: 'paid' }, { sort: 'total' }, { status: 'missing' }]) {
    const { json } = exportOrders(listOrders(query))
    assert.doesNotThrow(() => JSON.parse(json), `JSON.parse бросил для ${JSON.stringify(query)}`)
    assert.ok(!/error|ошибк|exception/i.test(json), `в файле текст ошибки: ${JSON.stringify(query)}`)
  }
  console.log('[T-010] JSON.parse без исключений для 4 видимых списков; текста ошибок в файле нет')
})

test('FR-004 AC-001: кириллица присутствует как «Иванов» и не экранирована в \\uXXXX', () => {
  const { json } = exportOrders(listOrders())
  const parsed = assertUtf8Format(json, 'listOrders()')

  // Живая строка «Иванов» в тексте файла (2 заказа в данных).
  assert.ok(json.includes('Иванов'), `строки «Иванов» нет в json: ${JSON.stringify(json.slice(0, 80))}`)
  assert.equal(parsed.filter((order) => order.customer === 'Иванов').length, 2)
  assert.ok(parsed.some((order) => order.customer === 'Петров'))
  assert.ok(parsed.some((order) => order.customer === 'Сидоров'))
  console.log(`[T-010] «Иванов» в json: ${json.includes('Иванов')}; \\uXXXX: ${UNICODE_ESCAPE.test(json)}`)
})

test('FR-004 AC-001: Buffer.from(json,"utf8").toString("utf8") === json (UTF-8 без искажений)', () => {
  const { json } = exportOrders(listOrders({ sort: 'total' }))
  const roundTrip = Buffer.from(json, 'utf8').toString('utf8')

  assert.equal(roundTrip, json)
  assert.ok(roundTrip.includes('Иванов'))
  assert.deepEqual(JSON.parse(roundTrip), JSON.parse(json))
  console.log(`[T-010] байт=${Buffer.byteLength(json, 'utf8')}, символов=${json.length}, round-trip=${roundTrip === json}`)
})

appTest('FR-004: MIME Blob в браузерной ветке — application/json;charset=utf-8', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  const blobs = []

  globalThis.document = doc
  globalThis.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options?.type
      blobs.push(this)
    }
  }
  globalThis.URL = {
    createObjectURL: () => 'blob:utf8/1',
    revokeObjectURL: () => {},
  }

  // Кнопка монтируется в фейковый контейнер; exportOrders — реальный из src/orders.js,
  // поэтому Blob создаёт именно его браузерная ветка.
  const button = mountExportButton(container, {
    getVisibleOrders: () => listOrders({ status: 'paid' }),
    // exportOrders по умолчанию — реальный из src/orders.js.
  })
  button.click()

  assert.equal(blobs.length, 1, `ожидался 1 Blob, факт: ${blobs.length}`)
  assert.equal(blobs[0].type, 'application/json;charset=utf-8', `MIME: ${blobs[0].type}`)
  // Содержимое Blob — тот же UTF-8 json с кириллицей и отступами.
  assertUtf8Format(String(blobs[0].parts[0]), 'Blob(paid)')
  console.log(`[T-009] Blob.type="${blobs[0].type}"; первые байты содержимого="${String(blobs[0].parts[0]).slice(0, 18).replace(/\n/g, '\\n')}…"`)
})

test('FR-004 AC-001/AC-003: временный файл, записанный в UTF-8, читается обратно без искажений', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orders-utf8-'))
  const file = join(dir, exportFilename(new Date(2026, 10, 16)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const { json } = exportOrders(listOrders({ sort: 'date' }))
  // Явная кодировка utf8 — так же, как пользователь сохраняет файл в UTF-8.
  writeFileSync(file, json, 'utf8')
  const readBack = readFileUtf8(file, 'utf8')

  assert.equal(readBack, json, 'содержимое файла не совпало с json')
  assert.ok(readBack.includes('Иванов'), 'после чтения файла нет кириллицы')
  assert.ok(readBack.includes('\n  '), 'после чтения файла нет переносов/отступов')
  assert.doesNotThrow(() => JSON.parse(readBack), 'файл с диска не парсится')
  assert.deepEqual(JSON.parse(readBack), JSON.parse(json))
  // BOM отсутствует — иначе некоторые редакторы показывают лишний символ.
  assert.notEqual(readFileUtf8(file, 'utf8').charCodeAt(0), 0xfeff, 'файл начинается с BOM')
  console.log(
    `[T-010] файл=${file} байт=${readFileUtf8(file).length} совпал=${readBack === json} кириллица=${readBack.includes('Иванов')}`,
  )
})

// GAP-TECH-001 / FR-004: ручное открытие файла в текстовом редакторе или
// браузере здесь невозможно — UI-хоста нет. Это шаг verify, а не проверенный AC.
appTest('GAP-TECH-001 / FR-004: ручное открытие файла в редакторе/браузере НЕ выполнено (шаг verify)', () => {
  assert.deepEqual(htmlFiles, [], `найдены HTML-хосты: ${htmlFiles.join(', ')}`)
  console.log(
    '[T-010] FR-004 AC-001..AC-003 вручную (открытие файла в текстовом редакторе/браузере) = NOT TESTED, шаг verify; ' +
      'автоматически проверены UTF-8-байты, отступы/переносы, JSON.parse и MIME',
  )
})

// ---------------------------------------------------------------------------
// Slice 6 — T-011 / T-012, FR-005: экспорт не меняет данные и не требует прав.
//
// Проверка ДО правки находок (фактический прогон тест-файла) показала, что
// оба требования уже выполнены существующим кодом:
//   * `listOrders` сортирует копию: `let result = [...orders]` (src/orders.js:13),
//     т.е. исходный массив `orders` систематически не затрагивается;
//   * `exportOrders` сериализует `visibleOrders.slice(0, 100)` (src/orders.js:92),
//     т.е. только читает входной массив;
//   * проверок ролей/прав нет ни в `src/orders.js`, ни в `src/export-button.js`
//     (grep по role|permission|admin|currentUser|auth|isAdmin → совпадений нет;
//     `mountExportButton` вообще не принимает ни пользователя, ни роль).
// Поэтому src/orders.js и src/export-button.js в Slice 6 НЕ менялись — тесты
// ниже закрепляют это поведение фактом, а не документом.
//
// AC-001 (кнопка видна пользователю в открытой панели) без панели вручную НЕ
// проверяется: панели/HTML в репозитории нет (GAP-TECH-001). Ниже проверяется
// программная часть — кнопка монтируется без авторизационного контекста.
// ---------------------------------------------------------------------------

// Глубокая копия ДЛЯ СРАВНЕНИЯ (в терминах JSON, ровно как содержимое файла):
// сравнивается и число элементов, и содержимое, и порядок. Object.keys сортируются
// в порядке вставки — для сравнения содержимого это нормально.
const jsonSnapshot = (value) => JSON.parse(JSON.stringify(value))

// 1:1-копия списка заказов на «экране»: собственная ссылка на каждый элемент,
// чтобы проверить неизменность на уровне ссылок (отсортировано ли НА МЕСТЕ).
const screenSnapshot = (list) => list.slice()

test('FR-005 AC-002: снимок orders и listOrders({sort:"total"}) до/после экспорта глубоко равен', () => {
  const ordersBefore = jsonSnapshot(sourceOrders)
  const ordersRefsBefore = screenSnapshot(sourceOrders)
  const sortedBefore = jsonSnapshot(listOrders({ sort: 'total' }))
  const sortedRefsBefore = screenSnapshot(listOrders({ sort: 'total' }))
  const typesBefore = sourceOrders.map((order) => `${order.id}:${typeof order.total}:${typeof order.date}`)

  // Экспорт по экранному списку сортировки по сумме (FR-002 AC-002).
  const { json } = exportOrders(listOrders({ sort: 'total' }))

  // (а) содержимое исходного массива `orders` не изменилось.
  assert.deepEqual(jsonSnapshot(sourceOrders), ordersBefore, 'содержимое orders изменилось после экспорта')
  // (б) сортировка «на экране» даёт тот же снимок, что и до экспорта.
  assert.deepEqual(jsonSnapshot(listOrders({ sort: 'total' })), sortedBefore, 'listOrders({sort:"total"}) изменился')
  // Порядок в файле совпадает с порядком в снимке.
  assert.deepEqual(idsOf(JSON.parse(json)), idsOf(sortedBefore), 'порядок в файле не совпал со снимком до экспорта')
  // (в) число заказов не изменилось.
  assert.equal(sourceOrders.length, ordersBefore.length, 'число заказов изменилось')
  assert.equal(listOrders({ sort: 'total' }).length, sortedBefore.length, 'число заказов видимого списка изменилось')

  // (г) элементы — те же самые объекты в том же порядке (никакого sort() на месте).
  assert.equal(sourceOrders.length, ordersRefsBefore.length)
  sourceOrders.forEach((order, index) => {
    assert.equal(order, ordersRefsBefore[index], `orders[${index}] не тот же объект — массив мутирован`)
    assert.deepEqual(Reflect.ownKeys(order), Reflect.ownKeys(ordersRefsBefore[index]), `набор полей orders[${index}] изменился`)
  })
  const sortedRefsAfter = listOrders({ sort: 'total' })
  sortedRefsAfter.forEach((order, index) => {
    assert.equal(order, sortedRefsBefore[index], `listOrders[${index}] не тот же объект — массив мутирован`)
    assert.deepEqual(Reflect.ownKeys(order), Reflect.ownKeys(sortedRefsBefore[index]), `набор полей listOrders[${index}] изменился`)
  })
  // Типы значений не преобразованы (total остался числом, дата — строкой).
  assert.deepEqual(
    sourceOrders.map((order) => `${order.id}:${typeof order.total}:${typeof order.date}`),
    typesBefore,
  )

  console.log(
    `[T-012a] orders: ${sourceOrders.length}→${ordersBefore.length}, ids=${idsOf(sourceOrders).join(',')}; ` +
      `listOrders(sort:total) до=${idsOf(sortedBefore).join(',')} после=${idsOf(listOrders({ sort: 'total' })).join(',')}; ` +
      `в файле=${idsOf(JSON.parse(json)).join(',')}`,
  )
})

test('FR-005 AC-002: переданный в exportOrders массив не изменён (ссылки на элементы те же)', () => {
  const visible = listOrders({ sort: 'total' })
  const before = jsonSnapshot(visible)
  const refsBefore = screenSnapshot(visible)
  const keysBefore = visible.map((order) => Reflect.ownKeys(order))

  exportOrders(visible)

  // Число, содержимое и порядок — те же.
  assert.equal(visible.length, before.length, 'число элементов изменилось')
  assert.deepEqual(jsonSnapshot(visible), before, 'содержимое входного массива изменилось')
  // Сам массив не пересоздан и не пересортирован на месте.
  assert.ok(Array.isArray(visible))
  visible.forEach((order, index) => {
    assert.equal(order, refsBefore[index], `входной массив пересортирован на месте (index ${index})`)
    assert.deepEqual(Reflect.ownKeys(order), keysBefore[index], `поля заказа ${index} изменились`)
  })
  // Глубокая копия — отдельный объект, значит сравнение «до/после» было не по ссылке на тот же массив.
  assert.notEqual(before, visible)
  console.log(`[T-012b] входной массив: ${before.length}→${visible.length}, ids=${idsOf(visible).join(',')}, ссылки на элементы сохранены`)
})

test('FR-005 AC-002: повторный экспорт не меняет список и даёт тот же файл', () => {
  const visible = listOrders({ sort: 'total' })
  const before = jsonSnapshot(visible)
  const ordersBefore = jsonSnapshot(sourceOrders)

  const first = exportOrders(visible)
  const middle = jsonSnapshot(listOrders({ sort: 'total' }))
  const second = exportOrders(visible)
  const third = exportOrders(listOrders({ sort: 'total' }))

  // Список не изменился ни после одного из экспортов.
  assert.deepEqual(jsonSnapshot(visible), before, 'содержимое списка изменилось после повторного экспорта')
  assert.deepEqual(idsOf(visible), idsOf(before), 'порядок списка изменился после повторного экспорта')
  assert.deepEqual(middle, before, 'listOrders({sort:"total"}) изменился между экспортами')

  // Содержимое файла побайтово одинаково (имя в тот же день тоже, FR-001 AC-003).
  assert.equal(second.json, first.json, 'повторный экспорт дал другой json')
  assert.equal(third.json, first.json, 'экспорт пересортированного заново списка дал другой json')
  assert.equal(second.filename, first.filename)
  assert.equal(third.filename, first.filename)
  assert.deepEqual(jsonSnapshot(sourceOrders), ordersBefore, 'orders изменился после серии экспортов')

  console.log(
    `[T-012c] экспортов: 3, json одинаков=${first.json === second.json && first.json === third.json}, ` +
      `filename=${first.filename}, ids=${idsOf(JSON.parse(first.json)).join(',')}`,
  )
})

test('FR-005 AC-002: exportOrders читает только вход — не требует и не пересобирает видимый список', () => {
  // Вход — не результат listOrders, а заранее заданный порядок: если бы экспорт
  // сортировал или что-то дописывал в массив, это было бы видно.
  const custom = [
    { id: 4, customer: 'Иванов', date: '2026-11-04', total: 300, status: 'cancelled' },
    { id: 3, customer: 'Сидоров', date: '2026-11-03', total: 5400, status: 'paid' },
  ]
  const before = jsonSnapshot(custom)

  const { json } = exportOrders(custom)

  assert.deepEqual(jsonSnapshot(custom), before, 'произвольный входной массив изменён')
  assert.deepEqual(idsOf(JSON.parse(json)), [4, 3], 'экспорт переупорядочил вход')
  // Замороженный массив — жёсткое доказательство отсутствия записи в список.
  const frozen = Object.freeze([...custom])
  assert.doesNotThrow(() => exportOrders(frozen), 'экспорт пытался изменить замороженный список')
  assert.deepEqual(
    emptyAndFrozenProbe(frozen),
    { length: 2, exported: 2 },
    'экспорт замороженного списка вернул не то число заказов',
  )
  console.log(`[T-012d] произвольный порядок ${idsOf(custom).join(',')} сохранён; frozen-список: OK`)
})

function emptyAndFrozenProbe(frozenList) {
  const { json } = exportOrders(frozenList)
  return { length: frozenList.length, exported: JSON.parse(json).length }
}

// ---- AC-001 (программная часть): роли/права не участвуют в кнопке и экспорте ----

const SRC_DIR = new URL('../src/', import.meta.url)
const readSource = (name) => readFileSync(new URL(name, SRC_DIR), 'utf8')

// Убираем комментарии, чтобы слово «права» в документации не считалось проверкой прав:
// проверяем именно КОД, а не пояснения.
const stripComments = (source) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')

test('FR-005 AC-001: в коде orders.js и export-button.js нет проверок ролей/прав', () => {
  const patterns = [/role/i, /permission/i, /admin/i, /currentUser/i, /\bauth/i, /access/i, /privilege/i, /group/i, /acl/i]
  for (const file of ['orders.js', 'export-button.js']) {
    const code = stripComments(readSource(file))
    for (const pattern of patterns) {
      assert.ok(!pattern.test(code), `${file}: в коде найдена проверка прав по шаблону ${pattern}`)
    }
  }
  // Проверка не вырождена: комментарии в этих файлах упоминают «прав», и они реально отрезаны.
  assert.match(readSource('export-button.js'), /прав/, 'маркер для проверки stripComments исчез')
  assert.ok(!/прав/.test(stripComments(readSource('export-button.js'))), 'stripComments не отрезал комментарии')
  console.log('[T-012e] orders.js + export-button.js: проверок ролей/прав в коде нет (комментарии исключены)')
})

test('FR-005 AC-001: mountExportButton не принимает и не проверяет роли/права', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  const exported = []

  // 1) Авторизационного контекста нет вовсе: ни пользователя, ни роли, ни токена.
  const button = mountExportButton(container, {
    getVisibleOrders: () => listOrders({ status: 'paid' }),
    exportOrders: (visible) => exported.push(visible),
  })
  assert.equal(button.textContent, 'Экспорт JSON')
  button.click()
  assert.equal(exported.length, 1, 'кнопка без авторизации не сработала')
  assert.deepEqual(idsOf(exported[0]), [1, 3])

  // 2) Функция не объявляет параметров роли/прав — во втором аргументе их просто нет.
  const fnSource = mountExportButton.toString()
  for (const pattern of [/role/i, /permission/i, /admin/i, /user/i, /auth/i, /access/i]) {
    assert.ok(!pattern.test(stripComments(fnSource)), `в mountExportButton есть параметр/проверка ${pattern}`)
  }
  const params = fnSource.slice(fnSource.indexOf('(') + 1, fnSource.indexOf(')'))
  assert.ok(!/role|permission|admin|user|auth|access|rights/i.test(params), `в списке параметров есть права: ${params}`)
  // 3) Лишние ключи опций (в т.ч. «роль») не влияют на поведение — кнопка создаётся и работает.
  const container2 = makeContainer(doc)
  let exportedCount = 0
  const button2 = mountExportButton(container2, {
    role: 'guest',
    permissions: [],
    currentUser: null,
    isAdmin: false,
    getVisibleOrders: () => listOrders(),
    exportOrders: () => {
      exportedCount += 1
    },
  })
  button2.click()
  assert.equal(exportedCount, 1, 'кнопка перестала работать из-за «ролевых» ключей в опциях')
  assert.equal(button2.disabled ?? false, false, 'кнопка оказалась заблокирована')

  console.log('[T-012f] mountExportButton: параметров прав нет, кнопка создана и сработала без авторизационного контекста')
})

test('FR-005 AC-001: кнопка монтируется и скачивает файл без авторизационного контекста (реальный exportOrders)', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  const downloads = []

  const createElement = doc.createElement
  doc.createElement = (tagName) => {
    const element = createElement(tagName)
    if (String(tagName).toLowerCase() === 'a') {
      const originalClick = element.click.bind(element)
      element.click = () => {
        downloads.push(element.download)
        originalClick()
      }
    }
    return element
  }

  globalThis.document = doc
  globalThis.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options?.type
    }
  }
  globalThis.URL = {
    createObjectURL: () => 'blob:noauth/1',
    revokeObjectURL: () => {},
  }

  const ordersBefore = jsonSnapshot(sourceOrders)
  // Ни пользователя, ни роли, ни токена — только источник списка.
  const button = mountExportButton(container, { getVisibleOrders: () => listOrders({ sort: 'total' }) })
  button.click()

  assert.equal(downloads.length, 1, 'скачивание без авторизации не произошло')
  assert.match(downloads[0], FILENAME_PATTERN)
  // Экспорт не изменил данные панели.
  assert.deepEqual(jsonSnapshot(sourceOrders), ordersBefore, 'orders изменился после экспорта через кнопку')
  assert.deepEqual(idsOf(listOrders({ sort: 'total' })), [3, 1, 2, 4])
  console.log(`[T-012g] без прав скачан "${downloads[0]}"; orders не изменился; порядок total=${idsOf(listOrders({ sort: 'total' })).join(',')}`)
})

// GAP-TECH-001 / FR-005: AC-001 дословно — «пользователь без прав администратора
// ВИДИТ список и кнопка ему ДОСТУПНА». Это ручная проверка в открытой панели,
// а панели/HTML в репозитории нет. Поэтому AC-001 в этой части = NOT TESTED,
// а не «выполнено»: здесь фиксируется только программная часть (выше).
appTest('GAP-TECH-001 / FR-005: AC-001 вручную (пользователь без прав видит кнопку в панели) НЕ выполнен', () => {
  assert.deepEqual(htmlFiles, [], `найдены HTML-хосты: ${htmlFiles.join(', ')}`)
  console.log(
    '[T-012] GAP-TECH-001: FR-005 AC-001 «без прав администратора видит кнопку в списке заказов» = NOT TESTED (панели нет, шаг verify); ' +
      'автоматически подтверждено: в коде нет проверок прав, mountExportButton не принимает роль, экспорт без авторизации срабатывает; ' +
      'FR-005 AC-002 подтверждён автоматически (снимки до/после)',
  )
})

// ---------------------------------------------------------------------------
// Slice 7 — T-013 / T-014, FR-006: пустой список скачивается как [].
//
// Проверка ДО правки (фактический прогон, скрипт-зонд по src/orders.js):
//   exportOrders([])                        -> filename=orders-2026-11-16.json json="[]" isArray=true length=0 noThrow=true
//   exportOrders(listOrders({status:'missing'})) -> filename=orders-2026-11-16.json json="[]" isArray=true length=0 noThrow=true
//   браузерная ветка (моки document/URL/Blob): downloaded=true, anchor.download="orders-2026-11-16.json",
//     blob.type="application/json;charset=utf-8", blob content="[]", clicks=1, revokeObjectURL=1
// Т.е. разрыва с FR-006 нет: `JSON.stringify([], null, 2)` уже даёт `"[]"` для любого
// пустого входа, а имя строит exportFilename() без времени. Поэтому src/orders.js
// в этом слайсе НЕ менялся — тесты ниже закрепляют поведение фактом.
//
// AC-001 дословно описывает ручное нажатие в открытой панели, а панели/HTML в
// репозитории нет (GAP-TECH-001): ручной клик здесь НЕ выполнялся. Программная
// часть (кнопка → обработчик → скачивание с моками) проверена автоматически.
// ---------------------------------------------------------------------------

// Ожидаемая локальная дата экспорта `ГГГГ-ММ-ДД` — на случай перехода через полночь
// между вызовом экспорта и сравнением допускаются соседние сутки (±1 день):
// главное — в имени есть дата и нет времени/секунд.
function expectedExportDates() {
  const dates = new Set()
  for (const offset of [-1, 0, 1]) {
    const day = new Date()
    day.setDate(day.getDate() + offset)
    dates.add(
      [
        String(day.getFullYear()).padStart(4, '0'),
        String(day.getMonth() + 1).padStart(2, '0'),
        String(day.getDate()).padStart(2, '0'),
      ].join('-'),
    )
  }
  return [...dates]
}

// Единая проверка FR-006 для файла пустого списка: содержимое ровно `[]`,
// ровно пустой массив после JSON.parse, имя — `orders-ГГГГ-ММ-ДД.json` с датой
// экспорта и без времени/секунд, исключений нет.
function assertEmptyExport(result, label) {
  const { filename, json } = result

  // Содержимое — ровно `[]` (не `[ ]`, не `[\n]`, не `"[]"`, не пустая строка).
  assert.equal(json, '[]', `${label}: json ≠ "[]": ${JSON.stringify(json)}`)

  // JSON.parse(json) — массив длины 0, без исключения.
  let parsed
  assert.doesNotThrow(() => {
    parsed = JSON.parse(json)
  }, `${label}: JSON.parse бросил исключение на ${JSON.stringify(json)}`)
  assert.ok(Array.isArray(parsed), `${label}: JSON.parse(json) не массив: ${typeof parsed}`)
  assert.equal(parsed.length, 0, `${label}: длина массива ${parsed.length} ≠ 0`)
  assert.deepEqual(parsed, [], `${label}: JSON.parse(json) ≠ []`)

  // Имя: только дата `ГГГГ-ММ-ДД`, без времени и секунд.
  assert.match(filename, FILENAME_PATTERN, `${label}: имя не соответствует ${FILENAME_PATTERN}: ${filename}`)
  const allowed = expectedExportDates()
  const datePart = filename.match(/^orders-(\d{4}-\d{2}-\d{2})\.json$/)[1]
  assert.ok(allowed.includes(datePart), `${label}: дата ${datePart} не совпала с датой экспорта ${allowed.join('|')}`)
  assert.equal(filename.match(/\d+/g).join(','), datePart.split('-').join(','), `${label}: в имени лишние числа: ${filename}`)
  assert.ok(!/\d{2}:\d{2}/.test(filename), `${label}: в имени есть время: ${filename}`)
  assert.ok(!/\d{2}:\d{2}:\d{2}/.test(filename), `${label}: в имени есть секунды: ${filename}`)
  assert.ok(!/T\d|Z|\.000|_/i.test(filename), `${label}: в имени ISO-время/суффикс: ${filename}`)

  return parsed
}

test('FR-006 AC-001 (T-013): exportOrders([]) → json === "[]", имя с датой, без исключения', () => {
  let result
  assert.doesNotThrow(() => {
    result = exportOrders([])
  }, 'exportOrders([]) бросил исключение')

  const parsed = assertEmptyExport(result, 'exportOrders([])')
  console.log(
    `[T-013a] exportOrders([]) → json=${JSON.stringify(result.json)} isArray=${Array.isArray(parsed)} length=${parsed.length} ` +
      `filename=${result.filename} downloaded=${String(result.downloaded)}`,
  )
})

test('FR-006 AC-001 (T-013): пустой распарсенный результат listOrders → файл ровно [] с датой', () => {
  // Имена массивов, а не литерал [] — проверка, что FR-006 не завязан на литерал.
  for (const [label, list] of [
    ['listOrders({status:"missing"})', listOrders({ status: 'missing' })],
    ['listOrders({status:"missing",sort:"total"})', listOrders({ status: 'missing', sort: 'total' })],
    ['[].filter(() => true)', [].filter(() => true)],
  ]) {
    assert.equal(list.length, 0, `${label}: список не пуст`)
    const result = exportOrders(list)
    const parsed = assertEmptyExport(result, label)
    assert.equal(parsed.length, 0)
    console.log(`[T-013b] ${label} → json=${JSON.stringify(result.json)} filename=${result.filename}`)
  }
})

appTest('FR-006 AC-001 (T-013): кнопка при пустом списке скачивает "orders-<дата>.json" с содержимым []', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)

  const created = { anchors: [], blobs: [], objectUrls: [], revoked: [] }
  const appended = []
  const originalAppend = doc.body.appendChild
  doc.body.appendChild = (child) => {
    appended.push(child)
    return originalAppend(child)
  }

  globalThis.document = doc
  globalThis.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options?.type
      created.blobs.push(this)
    }
  }
  globalThis.URL = {
    createObjectURL(blob) {
      const url = `blob:empty/${created.objectUrls.length + 1}`
      created.objectUrls.push(url)
      return url
    },
    revokeObjectURL(url) {
      created.revoked.push(url)
    },
  }

  const createElement = doc.createElement
  doc.createElement = (tagName) => {
    const element = createElement(tagName)
    if (String(tagName).toLowerCase() === 'a') created.anchors.push(element)
    return element
  }

  // Пустой список — это пустой результат фильтра на экране; exportOrders реальный.
  let reads = 0
  const button = mountExportButton(container, {
    getVisibleOrders: () => {
      reads += 1
      return listOrders({ status: 'missing' })
    },
    // exportOrders по умолчанию — реальный из src/orders.js (браузерная ветка).
  })

  assert.doesNotThrow(() => button.click(), 'клик по кнопке с пустым списком бросил исключение')
  assert.equal(reads, 1, 'getVisibleOrders должен вызваться один раз на клик')

  // Скачивание инициировано ровно один раз: <a download>, в body, один клик, ObjectURL освобождён.
  assert.equal(created.anchors.length, 1, `ожидался 1 <a>, факт: ${created.anchors.length}`)
  const [anchor] = created.anchors
  assert.equal(appended.length, 1, 'якорь должен быть добавлен в body перед кликом')
  assert.equal(anchor.clicks, 1, `клик по <a> ровно один раз, факт: ${anchor.clicks}`)
  assert.equal(anchor.parentNode, null, 'якорь должен быть удалён из body')

  // Имя файла — та же проверка даты/секунд, что и для функции экспорта.
  assertEmptyExport({ filename: anchor.download, json: String(created.blobs[0]?.parts[0]) }, 'кнопка + пустой список')

  // Содержимое скачанного файла — Blob с JSON, ровно [].
  assert.equal(created.blobs.length, 1, `ожидался 1 Blob, факт: ${created.blobs.length}`)
  assert.match(created.blobs[0].type, /^application\/json/, `MIME: ${created.blobs[0].type}`)
  assert.equal(created.blobs[0].parts[0], '[]', `содержимое Blob: ${JSON.stringify(created.blobs[0].parts[0])}`)
  assert.deepEqual(JSON.parse(created.blobs[0].parts[0]), [])
  assert.deepEqual(created.objectUrls, ['blob:empty/1'])
  assert.deepEqual(created.revoked, ['blob:empty/1'])
  assert.equal(anchor.href, 'blob:empty/1')

  console.log(
    `[T-013v] клик с пустым списком → download="${anchor.download}" clicks=${anchor.clicks} ` +
      `blob.type="${created.blobs[0].type}" blob=${JSON.stringify(created.blobs[0].parts[0])} revoked=${created.revoked.length}`,
  )
})

test('FR-006 AC-001: браузерная ветка exportOrders([], …) возвращает downloaded:true и json "[]"', () => {
  const doc = createFakeDom()
  const created = { anchors: [], blobs: [] }

  globalThis.document = doc
  globalThis.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options?.type
      created.blobs.push(this)
    }
  }
  globalThis.URL = {
    createObjectURL: () => 'blob:direct/1',
    revokeObjectURL: () => {},
  }
  const createElement = doc.createElement
  doc.createElement = (tagName) => {
    const element = createElement(tagName)
    if (String(tagName).toLowerCase() === 'a') created.anchors.push(element)
    return element
  }

  let result
  assert.doesNotThrow(() => {
    result = exportOrders([])
  }, 'exportOrders([]) в браузерной ветке бросил исключение')

  assert.equal(result.downloaded, true, 'в браузерной ветке должен вернуться downloaded:true')
  const parsed = assertEmptyExport(result, 'exportOrders([]) в браузере')
  assert.equal(parsed.length, 0)
  assert.equal(created.anchors.length, 1)
  assert.equal(created.anchors[0].download, result.filename)
  assert.equal(created.anchors[0].clicks, 1)
  console.log(
    `[T-013b2] браузерная ветка exportOrders([]): downloaded=${result.downloaded} filename=${result.filename} json=${JSON.stringify(result.json)}`,
  )
})

test('FR-006: повторный экспорт пустого списка даёт тот же файл "[]" с тем же именем (Slice 7)', () => {
  const first = exportOrders([])
  const second = exportOrders(listOrders({ status: 'missing' }))

  assert.equal(first.json, '[]')
  assert.equal(second.json, '[]')
  assert.equal(second.json, first.json, 'повторный экспорт пустого списка дал другой json')
  assert.equal(second.filename, first.filename, 'в тот же день имя файла пустого экспорта изменилось')
  assert.match(first.filename, FILENAME_PATTERN)
  console.log(`[T-014c] пустой экспорт ×2: json=${JSON.stringify(first.json)}/${JSON.stringify(second.json)} filename=${first.filename}`)
})

// GAP-TECH-001 / FR-006: AC-001 дословно — «пользователь нажимает "Экспорт JSON"»
// в открытой панели. Панели/HTML в репозитории нет, поэтому ручной клик НЕ
// выполнялся: это шаг verify, а не проверенный AC. Автоматическая часть
// (кнопка → обработчик → Blob → <a download>) проверена тестами выше.
appTest('GAP-TECH-001 / FR-006: ручной клик по кнопке в реальной панели НЕ выполнен (шаг verify, Slice 7)', () => {
  assert.deepEqual(htmlFiles, [], `найдены HTML-хосты: ${htmlFiles.join(', ')}`)
  console.log(
    '[T-014] GAP-TECH-001: FR-006 AC-001 вручную (клик по кнопке в открытой панели) = NOT TESTED (панели нет, шаг verify); ' +
      'автоматически подтверждено: exportOrders([]) → json "[]", имя с датой без секунд, браузерная ветка с моками скачивает файл с содержимым []',
  )
})

// ---------------------------------------------------------------------------
// Slice 8 — T-015 / T-016, FR-007: в файл попадают первые 100 заказов.
//
// Проверка ДО правки (фактический прогон зонда по src/orders.js, входы 99/100/101/150):
//   n=99  -> в файле=99  ids=первые 100 в порядке вход не изменён=true filename=orders-2026-11-16.json
//   n=100 -> в файле=100 ids=первые 100 в порядке вход не изменён=true filename=orders-2026-11-16.json
//   n=101 -> в файле=100 ids=первые 100 в порядке вход не изменён=true filename=orders-2026-11-16.json
//   n=150 -> в файле=100 ids=первые 100 в порядке вход не изменён=true filename=orders-2026-11-16.json
// Т.е. разрыва с FR-007 нет: копирующий `visibleOrders.slice(0, 100)` (src/orders.js:92)
// уже отдаёт ровно первые 100 элементов в исходном порядке и не мутирует вход.
// Поэтому src/orders.js в этом слайсе НЕ менялся — T-016 закрепляет границы тестами.
//
// Лимит ровно 100: в файле не больше 100 (AC-001), не меньше, чем весь список при
// ≤100 (AC-002 при <100, AC-003 при ровно 100), и без переупорядочивания.
// ---------------------------------------------------------------------------

const EXPORT_LIMIT = 100

// Заказы с УНИКАЛЬНЫМИ id (1..n) и нестандартным «экранным» порядком:
// id идут по убыванию, чтобы любая пересортировка/выборка «не первых» была видна.
// Поле `seq` не требуется контрактом — используется только как маркер позиции.
function makeUniqueOrders(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: n - i,
    customer: `Клиент ${n - i}`,
    date: '2026-11-01',
    total: 1000 + i,
    status: i % 3 === 0 ? 'paid' : 'pending',
  }))
}

// Ожидаемый файл по FR-007: первые 100 элементов видимого списка, порядок сохранён.
const expectedExport = (visible) => idsOf(visible).slice(0, EXPORT_LIMIT)

// Общая проверка FR-007: длина файла, порядок id и неизменность входного списка.
function assertFr007(visible, label) {
  const idsBefore = idsOf(visible)
  const jsonBefore = jsonSnapshot(visible)
  const refsBefore = screenSnapshot(visible)

  const { json, filename } = exportOrders(visible)
  const parsed = JSON.parse(json)

  const expected = expectedExport(visible)
  const expectedLength = Math.min(visible.length, EXPORT_LIMIT)

  // AC-001/AC-002/AC-003 через один инвариант: min(длина списка, 100).
  assert.equal(
    parsed.length,
    expectedLength,
    `${label}: в файле ${parsed.length} заказов, ожидалось ${expectedLength} (список ${visible.length}, лимит ${EXPORT_LIMIT})`,
  )
  assert.ok(parsed.length <= EXPORT_LIMIT, `${label}: в файле больше ${EXPORT_LIMIT} заказов: ${parsed.length}`)
  // Порядок — тот же, что на экране, и это именно ПЕРВЫЕ 100.
  assert.deepEqual(idsOf(parsed), expected, `${label}: порядок id в файле ${idsOf(parsed).join(',')}`)
  // Явно «первые 100», а не любые 100: 101-й элемент в файл не попал.
  if (visible.length > EXPORT_LIMIT) {
    assert.ok(!idsOf(parsed).includes(visible[EXPORT_LIMIT].id), `${label}: в файл попал ${EXPORT_LIMIT + 1}-й заказ ${visible[EXPORT_LIMIT].id}`)
    assert.equal(idsOf(parsed).at(-1), visible[EXPORT_LIMIT - 1].id, `${label}: последний в файле не 100-й заказ списка`)
  } else {
    assert.deepEqual(idsOf(parsed), idsBefore, `${label}: при списке ≤${EXPORT_LIMIT} файл должен совпасть с ним полностью`)
  }
  // Значения и поля — без преобразования (FR-003 контракт не сломан лимитом).
  assert.deepEqual(parsed, jsonBefore.slice(0, expectedLength), `${label}: содержимое файла ≠ первых элементов списка`)

  // Входной массив и порядок после экспорта не изменены — ни состав, ни ссылки.
  assert.equal(visible.length, idsBefore.length, `${label}: длина входного списка изменилась после экспорта`)
  assert.deepEqual(idsOf(visible), idsBefore, `${label}: порядок входного списка изменился после экспорта`)
  assert.deepEqual(jsonSnapshot(visible), jsonBefore, `${label}: содержимое входного списка изменилось после экспорта`)
  visible.forEach((order, index) => {
    assert.equal(order, refsBefore[index], `${label}: входной список мутирован на месте (index ${index})`)
  })
  assert.ok(Array.isArray(visible), `${label}: входной список перестал быть массивом`)
  // Имя файла и формат не изменились из-за лимита (FR-001 / FR-003).
  assert.match(filename, FILENAME_PATTERN, `${label}: имя файла ${filename}`)

  return { parsed, filename }
}

test('FR-007 AC-001 (T-016): 101 уникальный id → в JSON ровно 100, ids первых 100 в исходном порядке', () => {
  const visible = makeUniqueOrders(101)
  const idsBefore = idsOf(visible)
  assert.equal(new Set(idsBefore).size, 101, 'id должны быть уникальны')

  const { parsed } = assertFr007(visible, '101 заказ')

  assert.equal(parsed.length, EXPORT_LIMIT, `в файле ${parsed.length}, ожидалось ровно ${EXPORT_LIMIT}`)
  assert.deepEqual(idsOf(parsed), idsBefore.slice(0, EXPORT_LIMIT))
  // 101-й заказ отброшен, первые 100 — в том же порядке.
  assert.ok(!idsOf(parsed).includes(idsBefore[EXPORT_LIMIT]))
  console.log(
    `[T-016a] 101 → в файле ${parsed.length}; первый id=${idsOf(parsed)[0]} последний id=${idsOf(parsed).at(-1)} ` +
      `(101-й в списке id=${idsBefore[EXPORT_LIMIT]} — отброшен); порядок = первые 100 списка`,
  )
})

test('FR-007 AC-002 (T-016): 99 уникальных id → в файле все 99 в исходном порядке', () => {
  const visible = makeUniqueOrders(99)
  const idsBefore = idsOf(visible)

  const { parsed } = assertFr007(visible, '99 заказов')

  assert.equal(parsed.length, 99, `в файле ${parsed.length}, ожидалось 99`)
  assert.deepEqual(idsOf(parsed), idsBefore)
  console.log(`[T-016b] 99 → в файле ${parsed.length}; ids=${idsOf(parsed).join(',')}`)
})

test('FR-007 AC-003 (T-016): ровно 100 уникальных id → в файле все 100 в исходном порядке', () => {
  const visible = makeUniqueOrders(100)
  const idsBefore = idsOf(visible)

  const { parsed } = assertFr007(visible, 'ровно 100 заказов')

  assert.equal(parsed.length, 100, `в файле ${parsed.length}, ожидалось 100`)
  assert.deepEqual(idsOf(parsed), idsBefore)
  console.log(`[T-016c] 100 → в файле ${parsed.length}; первый id=${idsOf(parsed)[0]} последний id=${idsOf(parsed).at(-1)}`)
})

test('FR-007 (T-016): входной массив и его порядок не изменены экспортом на всех границах', () => {
  for (const n of [99, 100, 101, 150]) {
    const visible = makeUniqueOrders(n)
    const idsBefore = idsOf(visible)
    const jsonBefore = jsonSnapshot(visible)
    const refsBefore = screenSnapshot(visible)

    exportOrders(visible)
    // Повторный экспорт того же объекта — тоже без побочных эффектов.
    exportOrders(visible)

    assert.equal(visible.length, n, `n=${n}: длина списка изменилась после экспорта`)
    assert.deepEqual(idsOf(visible), idsBefore, `n=${n}: порядок списка изменился после экспорта`)
    assert.deepEqual(jsonSnapshot(visible), jsonBefore, `n=${n}: содержимое списка изменилось после экспорта`)
    visible.forEach((order, index) => {
      assert.equal(order, refsBefore[index], `n=${n}: список пересортирован на месте (index ${index})`)
    })
  }
  // Замороженные входы тоже экспортируются: экспорт не пишет во вход.
  for (const n of [99, 100, 101]) {
    const frozen = Object.freeze(makeUniqueOrders(n))
    const { json } = exportOrders(frozen)
    assert.equal(JSON.parse(json).length, Math.min(n, EXPORT_LIMIT), `frozen n=${n}: неверное число заказов в файле`)
  }
  console.log('[T-016d] вход 99/100/101/150 после (двойного) экспорта не изменился; frozen-списки 99/100/101 экспортируются OK')
})

test('FR-007 AC-001 (T-016): отфильтрованный видимый список >100 обрезается до 100 в порядке экрана', () => {
  // «Сортировка» на экране — по total по убыванию; фильтр — только paid.
  const all = Array.from({ length: 250 }, (_, i) => ({
    id: 1000 + i,
    customer: `Клиент ${1000 + i}`,
    date: '2026-11-01',
    total: 1000 + i,
    status: i % 2 === 0 ? 'paid' : 'pending',
  }))
  const statusFilter = (order) => order.status === 'paid'
  const screenSort = (a, b) => b.total - a.total
  const visible = all.filter(statusFilter).sort(screenSort)
  const idsBefore = idsOf(visible)

  assert.equal(visible.length, 125, `отфильтрованный список должен быть >100, факт: ${visible.length}`)
  // Порядок не совпадает с исходным массивом all — иначе проверка порядка вырождена.
  assert.notDeepEqual(idsBefore, idsOf(all).slice(0, visible.length))

  const { parsed } = assertFr007(visible, 'отфильтрованный список 125')

  assert.equal(parsed.length, EXPORT_LIMIT)
  assert.deepEqual(idsOf(parsed), idsBefore.slice(0, EXPORT_LIMIT), 'в файле не первые 100 экранного порядка')
  // В файле только paid и порядок по убыванию total — как на экране.
  assert.ok(parsed.every((order) => order.status === 'paid'), 'в файл попали заказы вне фильтра')
  const totals = parsed.map((order) => order.total)
  assert.deepEqual(totals, [...totals].sort((a, b) => b - a), `total в файле не по экранному порядку: ${totals.join(',')}`)
  console.log(
    `[T-016e] all=${all.length} → paid+sort=${visible.length} → в файле ${parsed.length}; ` +
      `first id=${idsOf(parsed)[0]} last id=${idsOf(parsed).at(-1)}; все paid=true`,
  )
})

// ---------------------------------------------------------------------------
// Slice 2 (спека 001) — T-005 / T-006 / T-007, FR-004 + FR-007:
//   FR-004 — файл читаем: кириллица без искажений (AC-009), отступы и переносы
//            строк (AC-010), валидный JSON без ручных правок (AC-011);
//   FR-007 — имя `orders-ГГГГ-ММ-ДД.json` по ЛОКАЛЬНОЙ календарной дате, без
//            времени и секунд (AC-016, AC-017).
//
// Предварительный зонд по src/orders.js показал, что требование уже выполнено:
//   exportFilename(2026-11-16)                        = "orders-2026-11-16.json"
//   00:00:00.000 / 00:00:00.001 / 23:59:59.999        = "orders-2026-11-16.json"
//   23:59:59.999 предыдущего дня                      = "orders-2026-11-15.json"
//   json: «Иванов» живыми символами, \uXXXX = false, UTF-8 round-trip = true,
//         \n = true, отступ 2 пробела = true, JSON.parse без исключения.
// Поэтому src/orders.js и src/export-button.js в Slice 2 НЕ менялись — тесты
// ниже закрепляют контракт фактическим прогоном, а не комментарием.
//
// AC-009 дословно — «файл ОТКРЫТ В РЕДАКТОРЕ». UI-хоста для ручного открытия в
// репозитории нет (GAP-TECH-001), поэтому автоматически проверяется то же самое
// наблюдаемое свойство: реальный файл на диске в UTF-8 читается обратно байт-в-байт
// без \uXXXX-экранирования и без символа замены U+FFFD.
// ---------------------------------------------------------------------------

// Локальная календарная дата `ГГГГ-ММ-ДД` — эталон для AC-016/AC-017,
// независимый от реализации в src/orders.js (считается прямо в тесте).
const localDateString = (date) =>
  [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')

// ---- T-005 — сериализация: человекочитаемый JSON + MIME UTF-8 ----

test('FR-004 AC-010 (T-005): json экспорта — ровно JSON.stringify(массив, null, 2)', () => {
  const visible = listOrders()
  const { json } = exportOrders(visible)

  // Отступ именно 2 пробела: эталон из стандартного JSON.stringify.
  const expected = JSON.stringify(JSON.parse(json), null, 2)
  assert.equal(json, expected, 'json ≠ JSON.stringify(..., null, 2)')

  // Никаких других отступов: строки начинаются с 0/2/4 пробелов (структура
  // массива и полей заказа), а не с табуляции или однобуквенного отступа.
  const lines = json.split('\n')
  const indents = new Set(lines.filter((line) => line.trim()).map((line) => line.match(/^[ \t]*/)[0]))
  for (const indent of indents) {
    assert.ok(/^$|^ {2}$|^ {4}$/.test(indent), `нестандартный отступ ${JSON.stringify(indent)}`)
  }
  assert.ok(!json.includes('\t'), 'в json есть символ табуляции')

  // Первый элемент массива — «  {», поля — с отступом 4.
  assert.equal(lines[0], '[')
  assert.equal(lines[1], '  {')
  assert.equal(lines[2], '    "id": 1,')
  console.log(`[T-005] строк=${lines.length}, отступы=${JSON.stringify([...indents])}, equalsStringify2=${json === expected}`)
})

test('FR-004 (T-005): MIME браузерной ветки — application/json;charset=utf-8 и тот же json', () => {
  const doc = createFakeDom()
  const container = makeContainer(doc)
  const blobs = []

  globalThis.document = doc
  globalThis.Blob = class Blob {
    constructor(parts, options) {
      this.parts = parts
      this.type = options?.type
      blobs.push(this)
    }
  }
  globalThis.URL = { createObjectURL: () => 'blob:slice2/1', revokeObjectURL: () => {} }

  const button = mountExportButton(container, { getVisibleOrders: () => listOrders({ status: 'paid' }) })
  button.click()

  assert.equal(blobs.length, 1)
  // Кодировка указана явно: без charset браузер/редактор может открыть файл
  // не как UTF-8 и показать кириллицу искажённой (AC-009).
  assert.equal(blobs[0].type, 'application/json;charset=utf-8', `MIME: ${blobs[0].type}`)
  const content = String(blobs[0].parts[0])
  // Содержимое Blob — тот же читаемый json, что отдаёт функция в Node.
  assert.equal(content, JSON.stringify(JSON.parse(content), null, 2))
  assert.ok(content.includes('\n  '), 'в содержимом Blob нет отступов/переносов')
  assert.ok(content.includes('Иванов'), 'в содержимом Blob нет кириллицы')
  console.log(`[T-005] Blob.type="${blobs[0].type}" байт=${Buffer.byteLength(content, 'utf8')}`)
})

// ---- T-006 — имя файла по локальной календарной дате ----

test('FR-007 AC-016 (T-006): дата экспорта 2026-11-16 → orders-2026-11-16.json', () => {
  const date = new Date(2026, 10, 16)

  assert.equal(localDateString(date), '2026-11-16', 'эталон локальной даты в тесте')
  assert.equal(exportFilename(date), 'orders-2026-11-16.json')
  // И сквозь браузерную ветку: имя в <a download> то же самое.
  assert.match(exportFilename(date), /^orders-2026-11-16\.json$/)
  console.log(`[T-006] exportFilename(${localDateString(date)}) = "${exportFilename(date)}"`)
})

test('FR-007 AC-017 (T-006): граница полуночи/полудня — дата локальная, без часов/минут/секунд', () => {
  // Все моменты ОДНОГО локального календарного дня 2026-11-16, включая самую
  // границу суток, и соседние сутки для контроля.
  const sameDay = [
    ['00:00:00.000', new Date(2026, 10, 16, 0, 0, 0, 0)],
    ['00:00:00.001', new Date(2026, 10, 16, 0, 0, 0, 1)],
    ['00:00:59.999', new Date(2026, 10, 16, 0, 0, 59, 999)],
    ['12:34:56.789 (полдень)', new Date(2026, 10, 16, 12, 34, 56, 789)],
    ['23:59:59.998', new Date(2026, 10, 16, 23, 59, 59, 998)],
    ['23:59:59.999', new Date(2026, 10, 16, 23, 59, 59, 999)],
  ]
  for (const [label, date] of sameDay) {
    // Контроль: момент действительно находится в локальных сутках 2026-11-16.
    assert.equal(localDateString(date), '2026-11-16', `${label}: момент вне проверяемого дня`)
    const filename = exportFilename(date)
    assert.equal(filename, 'orders-2026-11-16.json', `${label}: имя "${filename}"`)
    // Только год/месяц/день — ни одного лишнего числового фрагмента.
    assert.equal(filename.match(/\d+/g).join(','), '2026,11,16', `${label}: лишние числа в "${filename}"`)
    assert.ok(!/\d{2}:\d{2}/.test(filename), `${label}: время в имени "${filename}"`)
    assert.ok(!/\d{2}:\d{2}:\d{2}/.test(filename), `${label}: секунды в имени "${filename}"`)
    assert.ok(!/T\d|Z|\.\d/.test(filename), `${label}: ISO-время в имени "${filename}"`)
  }

  // Соседние сутки: за миллисекунду до полуночи — ещё 15-е, сразу после — 17-е.
  assert.equal(exportFilename(new Date(2026, 10, 15, 23, 59, 59, 999)), 'orders-2026-11-15.json')
  assert.equal(exportFilename(new Date(2026, 10, 17, 0, 0, 0, 0)), 'orders-2026-11-17.json')

  // Монотонность через полночь: имя меняется ровно на границе суток.
  const justBefore = new Date(2026, 10, 16, 23, 59, 59, 999)
  const justAfter = new Date(justBefore.getTime() + 1)
  assert.equal(jumpLabel(justBefore, justAfter), 'orders-2026-11-16.json → orders-2026-11-17.json')

  console.log(
    `[T-006] полуночь/полдень: ${sameDay.map(([label, d]) => `${label}→${exportFilename(d)}`).join('; ')}; ` +
      `±1 мс через полночь: ${jumpLabel(justBefore, justAfter)}`,
  )
})

function jumpLabel(before, after) {
  return `${exportFilename(before)} → ${exportFilename(after)}`
}

test('FR-007 AC-017 (T-006): имя строится из локальных компонент даты, а не из UTC', () => {
  // Момент, у которого ключ UTC (YYYY-MM-DDTHH) не совпадает с местной датой
  // в большинстве часовых поясов: конец суток по местному времени.
  for (const date of [
    new Date(2026, 10, 16, 23, 30, 0),
    new Date(2026, 10, 16, 0, 30, 0),
    new Date(2026, 0, 1, 0, 0, 0),
    new Date(2026, 11, 31, 23, 59, 59, 999),
  ]) {
    // Эталон — локальные getFullYear/getMonth/getDate, а НЕ toISOString().
    assert.equal(exportFilename(date), `orders-${localDateString(date)}.json`)
    if (date.toISOString().slice(0, 10) !== localDateString(date)) {
      // В часовых поясах, где UTC-дата отличается от локальной, имя всё равно
      // несёт ЛОКАЛЬНУЮ дату — это и есть проверка AC-017.
      assert.ok(
        !exportFilename(date).includes(date.toISOString().slice(0, 10)),
        `в имени UTC-дата вместо локальной: ${exportFilename(date)}`,
      )
    }
  }
  const sample = new Date(2026, 10, 16, 23, 30, 0)
  console.log(
    `[T-006] local=${localDateString(sample)} utc=${sample.toISOString().slice(0, 10)} tz=${sample.getTimezoneOffset()} → "${exportFilename(sample)}"`,
  )
})

// ---- T-007 — кириллица «записали в UTF-8 → прочитали обратно» ----

test('FR-004 AC-009 (T-007): файл на диске в UTF-8 читается обратно байт-в-байт, кириллица живая', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'orders-slice2-'))
  // Имя — ровно то, что отдаёт exportFilename: проверяем их связку.
  const filename = exportFilename(new Date(2026, 10, 16))
  const file = join(dir, filename)
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const { json } = exportOrders(listOrders())
  // Запись в UTF-8 — так файл сохраняет браузер (Blob) и так его открывает редактор.
  writeFileSync(file, json, 'utf8')

  const bytes = readFileUtf8(file) // Buffer
  const readBack = readFileUtf8(file, 'utf8')

  assert.equal(readBack, json, 'прочитанное содержимое не совпало с записанным json')
  // Байты — корректный UTF-8: обратное декодирование не даёт U+FFFD (символа
  // замены), который появляется при неверной кодировке.
  assert.ok(!readBack.includes('\uFFFD'), 'в прочитанном файле есть U+FFFD — кодировка искажена')
  assert.equal(Buffer.from(readBack, 'utf8').compare(bytes), 0, 'байты после round-trip не совпали')
  // Кириллица — живыми символами, а не \uXXXX-экранированием.
  for (const name of ['Иванов', 'Петров', 'Сидоров']) {
    assert.ok(readBack.includes(name), `после чтения нет имени «${name}»`)
  }
  assert.ok(!/\\u04[0-9a-fA-F]{2}/.test(readBack), 'кириллица записана как \\u04XX')
  // BOM нет — иначе редактор покажет лишний символ в начале.
  assert.notEqual(bytes[0], 0xef, 'файл начинается с UTF-8 BOM')
  assert.equal(bytes[0], '['.charCodeAt(0), 'первый байт файла не «[»')

  console.log(
    `[T-007] файл="${filename}" байт=${bytes.length} round-trip=${readBack === json} FFFD=${readBack.includes('\uFFFD')} ` +
      `кириллица=${readBack.includes('Иванов')}`,
  )
})

test('FR-004 AC-011 (T-007): стандартный JSON-парсер читает файл без ручных правок', () => {
  // В том числе самые «неудобные» значения: кавычки, обратный слэш, перевод строки
  // внутри строки — всё это строки и не должно ломать файл после правки вручную.
  const visible = [
    { id: 1, customer: 'ООО «Ромашка»', date: '2026-11-16', total: 1200, status: 'paid' },
    { id: 2, customer: 'Петров "Пётр" \\ Иванович', date: '2026-11-16', total: 800, status: 'pending' },
    { id: 3, customer: 'Иванов\n(вторая строка)', date: '2026-11-16', total: 5400, status: 'paid' },
  ]
  const { json } = exportOrders(visible)

  let parsed
  assert.doesNotThrow(() => {
    parsed = JSON.parse(json)
  }, 'JSON.parse бросил исключение')
  assert.ok(Array.isArray(parsed), 'результат парсинга не массив')
  assert.equal(parsed.length, visible.length)
  // Значения пережили сериализацию без ручных правок и без ре-экранирования в мифе-строку.
  assert.deepEqual(
    parsed.map((order) => order.customer),
    visible.map((order) => order.customer),
  )
  // Никакого «лишнего» текста вокруг JSON (ни заглушек, ни сообщений об ошибке).
  assert.equal(json.trim()[0], '[')
  assert.equal(json.trim().at(-1), ']')
  assert.ok(!/\b(undefined|NaN|Infinity)\b/.test(json), 'в json попали недопустимые токены')
  console.log(`[T-007] JSON.parse OK, заказов=${parsed.length}, кавычки/слэш/\\n внутри строк сохранены`)
})

