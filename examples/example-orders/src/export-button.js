// Slice 3 — FR-001: кнопка «Экспорт JSON» для панели заказов.
//
// В репозитории нет панели/HTML (GAP-TECH-001), поэтому кнопка реализована как
// монтируемый UI-компонент — интеграционная точка, которую панель заказчика
// вызывает, когда отрисовывает свою разметку. Страница/панель/`index.html` здесь
// намеренно не создаются.
//
// Модуль не обращается к `document` на уровне модуля: элемент создаётся через
// `container.ownerDocument.createElement`, поэтому модуль импортируется в Node
// без DOM и его обработчик проверяется с моками (T-006).

import { exportOrders as defaultExportOrders } from './orders.js'

/**
 * Создать и смонтировать кнопку «Экспорт JSON» в контейнер панели.
 *
 * Нажатие получает ТЕКУЩИЙ видимый список в момент клика через
 * `getVisibleOrders()` (панель знает свой фильтр/сортировку) и передаёт его
 * в `exportOrders(...)` — без повторной фильтрации и без пересортировки
 * (FR-002). Проверок ролей и прав нет: кнопка доступна любому, кто видит
 * список (FR-005); это зафиксировано статически, проверять нечего.
 *
 * @param {Element} container хост панели заказов (например, `document.body`
 *   или панель списка); элемент кнопки добавляется в него.
 * @param {object} [options]
 * @param {() => Array<object>} [options.getVisibleOrders] источник видимого
 *   списка; по умолчанию — пустой список (панель обязана передать свой).
 * @param {(visibleOrders: Array<object>) => object} [options.exportOrders]
 *   функция экспорта; по умолчанию — `exportOrders` из `./orders.js`.
 *   Параметр нужен для инъекции шпиона в тестах.
 * @returns {HTMLButtonElement} созданная кнопка (уже вставлена в контейнер).
 */
export function mountExportButton(
  container,
  { getVisibleOrders = () => [], exportOrders = defaultExportOrders } = {},
) {
  if (!container || typeof container.appendChild !== 'function') {
    throw new TypeError('mountExportButton: ожидается контейнер панели (Element)')
  }

  const doc = container.ownerDocument
  if (!doc || typeof doc.createElement !== 'function') {
    throw new TypeError('mountExportButton: у контейнера нет ownerDocument.createElement')
  }

  const button = doc.createElement('button')
  button.type = 'button'
  button.textContent = 'Экспорт JSON'
  button.classList.add('export-json-button')

  button.addEventListener('click', () => {
    // Список читается в момент клика, а не при монтировании: экспортируется
    // то, что пользователь видит сейчас.
    const visibleOrders = getVisibleOrders()
    exportOrders(visibleOrders)
  })

  container.appendChild(button)
  return button
}
