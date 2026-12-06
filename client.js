/**
 * Клиентская половина dspec: строка статуса спеки над композером и попап.
 *
 * Данные считает host (маршрут `/dspec/api`): клиент не читает файлы и не
 * складывает события сессии. Действия панели не отправляют команды напрямую —
 * они кладут строку в композер через `inputActions` и запускают обычную
 * отправку, поэтому работает тот же разбор `/dspec`, что и при ручном вводе.
 */
window.__ModuleLoader__.load({
  id: '@thedronzik/dspec',
  factory(require) {
    const React = require('react')
    const { createPortal } = require('react-dom')
    const h = React.createElement

    /** Пространство локали и путь маршрута статуса. */
    const NS = 'dspec'
    const API_PATH = '/dspec/api'
    /** Как часто панель перезапрашивает статус, пока открыта сессия. */
    const POLL_MS = 4000
    /** Пороги сжатия чипа: full → short → mini (остаётся только кольцо с точкой). */
    const WIDTH_THRESHOLDS = { full: 720, short: 480 }
    /** Основная кнопка по стадии: единственное действие, подсвеченное заливкой. */
    const PRIMARY_BY_STAGE = {
      ready: 'build',
      working: 'build',
      review: 'accept',
    }

    const ru = {
      'collapsed.none': '—',
      'collapsed.noData': 'нет данных',
      'collapsed.hint': 'dspec: показать панель',
      'label.topic': 'тема',
      'label.progress': 'прогресс',
      'label.gates': 'Гейты',
      'label.gate1': 'Г1',
      'label.gate2': 'Г2',
      'label.checks': 'проверки',
      'label.project': 'PROJECT.md',
      'label.session': 'сессия',
      'label.empty': 'нет',
      'gate.approved': 'одобрен',
      'gate.notApproved': 'не одобрен',
      'gate.reportReady': 'отчёт готов',
      'gate.reportMissing': 'отчёт не открыт',
      'dot.hint.draft': 'стадия: черновик',
      'dot.hint.wait': 'стадия: ждёт запуска',
      'dot.hint.gate2': 'стадия: ждёт приёмки',
      'dot.hint.active': 'стадия: идут работы',
      'dot.hint.done': 'стадия: закрыто',
      'dot.hint.error': 'нет данных',
      'warnings': 'Предупреждения',
      'warnings.more': 'ещё',
      'action.session': 'сессия',
      'action.switch': 'switch',
      'action.newSpec': 'new',
      'action.back': 'назад',
      'action.build': 'build',
      'action.accept': 'accept',
      'action.status': 'status',
      'action.report': 'отчёт',
      'action.refreshShort': '↻',
      'action.refreshTitle': 'обновить PROJECT.md',
      'prompt.newSpec': 'какую спеку начинаем?',
      'action.close': 'закрыть',
      'tone.ok': 'всё в порядке',
      'tone.warn': 'есть предупреждения',
      'tone.error': 'нет данных',
      // Режим обсуждения (FR-004): строка, состояния и подсказка для CLI/TUI.
      'label.discuss': 'обсуждение',
      'discuss.on': 'вкл',
      'discuss.off': 'выкл',
      'discuss.auto': 'авто',
      'discuss.hint': 'в CLI — /dspec discuss',
      'discuss.roles': 'роли',
      // Настройки в попапе (спека 018, FR-001): действующее значение и область.
      'label.settings': 'Настройки',
      'settings.empty': 'нет данных',
      'settings.spec': 'спека',
      'settings.common': 'общее',
      'settings.default': 'умолчание',
      'settings.toggle': 'переключить',
      'settings.reset': 'сброс',
      'settings.resetTitle': 'убрать значение спеки: действует общее или умолчание',
      'settings.saveCommon': 'как общее',
      'settings.saveCommonTitle': 'сохранить значение в .dspec/config.json',
      'settings.apply': 'ок',
      'settings.applyTitle': 'записать значение в активную спеку',
      'settings.hint': 'в CLI — /dspec settings',
    }

    const en = {
      'collapsed.none': '—',
      'collapsed.noData': 'no data',
      'collapsed.hint': 'dspec: show the panel',
      'label.topic': 'topic',
      'label.progress': 'progress',
      'label.gates': 'Gates',
      'label.gate1': 'G1',
      'label.gate2': 'G2',
      'label.checks': 'checks',
      'label.project': 'PROJECT.md',
      'label.session': 'session',
      'label.empty': 'none',
      'gate.approved': 'approved',
      'gate.notApproved': 'not approved',
      'gate.reportReady': 'report ready',
      'gate.reportMissing': 'report not open',
      'dot.hint.draft': 'stage: draft',
      'dot.hint.wait': 'stage: waiting to start',
      'dot.hint.gate2': 'stage: waiting for acceptance',
      'dot.hint.active': 'stage: in progress',
      'dot.hint.done': 'stage: closed',
      'dot.hint.error': 'no data',
      'warnings': 'Warnings',
      'warnings.more': 'more',
      'action.session': 'session',
      'action.switch': 'switch',
      'action.newSpec': 'new',
      'action.back': 'back',
      'action.build': 'build',
      'action.accept': 'accept',
      'action.status': 'status',
      'action.report': 'report',
      'action.refreshShort': '↻',
      'action.refreshTitle': 'refresh PROJECT.md',
      'prompt.newSpec': 'which spec do we start?',
      'action.close': 'close',
      'tone.ok': 'all good',
      'tone.warn': 'has warnings',
      'tone.error': 'no data',
      'label.discuss': 'discussion',
      'discuss.on': 'on',
      'discuss.off': 'off',
      'discuss.auto': 'auto',
      'discuss.hint': 'in CLI — /dspec discuss',
      'discuss.roles': 'roles',
      'label.settings': 'Settings',
      'settings.empty': 'no data',
      'settings.spec': 'spec',
      'settings.common': 'common',
      'settings.default': 'default',
      'settings.toggle': 'toggle',
      'settings.reset': 'reset',
      'settings.resetTitle': 'drop the spec value: the common one or the default applies',
      'settings.saveCommon': 'as common',
      'settings.saveCommonTitle': 'save the value to .dspec/config.json',
      'settings.apply': 'ok',
      'settings.applyTitle': 'write the value to the active spec',
      'settings.hint': 'in CLI — /dspec settings',
    }

    /** Запрос статуса: ошибка и отсутствие payload — не исключение для панели. */
    async function fetchStatus(sessionId, signal) {
      const query = sessionId === '' ? '' : `?sessionId=${encodeURIComponent(sessionId)}`
      const response = await fetch(`${API_PATH}${query}`, { cache: 'no-store', signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = await response.json()
      if (body === null || typeof body !== 'object' || body.ok !== true) {
        throw new Error(typeof body?.error === 'string' ? body.error : 'status-unavailable')
      }
      return body.payload ?? null
    }

    /** Подсказка про CLI: без панели тот же режим ставит `/dspec discuss [off]`. */
    function discussCliLine(t, on) {
      return `/dspec discuss${on === true ? '' : ' off'}`
    }

    /**
     * Объяснение сбоя переключателя (FR-005): где ещё включить режим и что
     * панель ничего не отправила в чат.
     *
     * @param {string} error — HTTP-код или код ошибки маршрута.
     * @param {string} cli — готовая строка команды CLI.
     * @param {string} hint — подсказка про CLI из словаря клиента.
     */
    function discussFailure(error, cli, hint) {
      return `режим не записан: ${textOf(error)} — ${hint} (${cli})`
    }

    /**
     * Переключатель режима обсуждения (AC-016). POST повторяет `GET`: id сессии
     * уходит на сервер, в панели его по-прежнему нет — поля `sessionId` в данных нет.
     *
     * @param {string} sessionId — id сессии DSH: адресат состояния (FR-006).
     * @param {boolean} on — включить или выключить режим.
     * @returns {Promise<object>} новый снимок панели.
     */
    async function postOpinions(sessionId, on) {
      const body = { sessionId, opinions: on === true }
      const response = await fetch(API_PATH, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const answer = await response.json()
      if (answer === null || typeof answer !== 'object' || answer.ok !== true) {
        throw new Error(typeof answer?.error === 'string' ? answer.error : 'opinions-unavailable')
      }
      return answer.payload ?? null
    }

    /**
     * Снимок применяется, только если он не старше показанного.
     * Запросы нумеруются по запуску: опоздавший старый ответ с меньшим номером
     * не перезаписывает более свежий снимок.
     */
    function pickLatest(current, seq, next) {
      const previous = current !== null && typeof current === 'object' ? current : {}
      const shown = Number.isFinite(previous.seq) ? previous.seq : 0
      const number = Number.isFinite(seq) ? seq : shown
      if (number < shown) return previous
      return { ...next, seq: number }
    }

    /** Короткий номер спеки: `007-praki-…` → `007`, `demo` → `demo`. */
    function specShort(spec) {
      const text = String(spec ?? '')
      if (text === '') return ''
      const head = text.split('-')[0]
      return head === '' ? text : head
    }

    /** Строковое поле снимка: числа и прочие значения не ломают панель. */
    function textOf(value) {
      if (typeof value === 'string') return value
      if (value === null || value === undefined) return ''
      return String(value)
    }

    /** Элемент управления ключа: переключатель, поле с шагом или поле списка. */
    function pickControl(item) {
      if (item.control === 'number' || item.control === 'text') return item.control
      // Незнакомый тип: перечислимый ключ (есть варианты) — переключатель.
      return Array.isArray(item.allowed) && item.allowed.length > 0 ? 'toggle' : 'number'
    }

    /** Снимок всегда полный: панель не падает на пропавшем поле. */
    function normalizePayload(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const progress = source.progress !== null && typeof source.progress === 'object' ? source.progress : {}
      const gates = source.gates !== null && typeof source.gates === 'object' ? source.gates : {}
      const specs = Array.isArray(source.specs)
        ? source.specs
          .filter((item) => item !== null && typeof item === 'object')
          .map((item) => ({
            id: textOf(item.id),
            topic: textOf(item.topic),
            // Стадия — единственное, что показывает список: её считает host.
            stage: textOf(item.stage),
            done: item.done === true,
          }))
          .filter((item) => item.id.trim() !== '')
        : []
      return {
        spec: typeof source.spec === 'string' ? source.spec : '',
        topic: typeof source.topic === 'string' ? source.topic : '',
        stage: typeof source.stage === 'string' && source.stage !== '' ? source.stage : 'draft',
        next: typeof source.next === 'string' ? source.next : '',
        checks: typeof source.checks === 'string' ? source.checks : '',
        progress: {
          slicesDone: Number(progress.slicesDone ?? 0),
          slicesTotal: Number(progress.slicesTotal ?? 0),
          tasksDone: Number(progress.tasksDone ?? 0),
          tasksTotal: Number(progress.tasksTotal ?? 0),
          currentTask: typeof progress.currentTask === 'string' ? progress.currentTask : '',
        },
        gates: {
          gate1: gates.gate1 === 'approved' ? 'approved' : 'pending',
          gate1At: typeof gates.gate1At === 'string' ? gates.gate1At : '',
          gate2: gates.gate2 === 'ready' ? 'ready' : 'pending',
        },
        project: typeof source.project === 'string' ? source.project : '',
        sessionName: typeof source.sessionName === 'string' ? source.sessionName : '',
        lastCommand: typeof source.lastCommand === 'string' ? source.lastCommand : '',
        report: typeof source.report === 'string' ? source.report : '',
        // Режим обсуждения: действующий режим спеки и роли списком id (FR-004).
        opinions: source.opinions === 'on' || source.opinions === 'auto' ? source.opinions : 'off',
        roles: Array.isArray(source.roles) ? source.roles.filter((role) => typeof role === 'string') : [],
        // Действующие настройки (спека 018). Старый host поля не шлёт — пусто.
        settings: Array.isArray(source.settings)
          ? source.settings
            .filter((item) => item !== null && typeof item === 'object')
            .map((item) => ({
              key: textOf(item.key),
              title: textOf(item.title),
              value: textOf(item.value),
              // Варианты есть только у перечислимых ключей: мусор от host — пусто.
              allowed: Array.isArray(item.allowed) ? item.allowed.filter((option) => typeof option === 'string') : [],
              // Область значения: своё у спеки, общее из конфига или умолчание.
              scope: item.scope === 'spec' || item.scope === 'common' ? item.scope : 'default',
              // Элемент управления: переключатель, поле с шагом или поле списка.
              control: pickControl(item),
              step: Number.isFinite(Number(item.step)) && Number(item.step) > 0 ? Number(item.step) : 1,
            }))
            .filter((item) => item.key.trim() !== '')
          : [],
        warnings: Array.isArray(source.warnings) ? source.warnings.filter((item) => typeof item === 'string') : [],
        specs,
      }
    }

    /**
     * Строка «обсуждение» попапа (AC-016): текущее состояние — вкл, выкл или
     * авто — и подсказка, что в CLI/TUI то же самое делает `/dspec discuss`.
     * Клик по переключателю включит режим или выключит его: без спеки — ничего.
     */
    function discussModel(data, t) {
      const mode = data.opinions
      const label = mode === 'on' ? t('discuss.on') : mode === 'auto' ? t('discuss.auto') : t('discuss.off')
      const roles = mode === 'off' ? '' : data.roles.join(', ')
      return {
        key: 'discuss',
        label: t('label.discuss'),
        mode,
        text: roles === '' ? label : `${label} · ${t('discuss.roles')}: ${roles}`,
        title: t('discuss.hint'),
        hint: t('discuss.hint'),
        // Переключение: выключенный режим (в том числе авто) включает, включённый — выключает.
        next: mode === 'off',
        pressed: mode !== 'off',
        disabled: data.spec === '',
      }
    }

    /**
     * Раздел настроек попапа (FR-001): каждый ключ с действующим значением,
     * областью и элементом управления — переключатель для перечислимых,
     * поле с шагом для числовых, поле для списка ролей (FR-002).
     *
     * Модель только описывает, что видно; действия — строки команд `/dspec
     * settings …` (`line`), их выполняет композер. Своего парсера валидации нет:
     * неизвестное значение отклонит команда (AC-007).
     */
    function settingsModel(data, t) {
      const hasSpec = data.spec !== ''
      const scopeText = {
        spec: t('settings.spec'),
        common: t('settings.common'),
        default: t('settings.default'),
      }
      return data.settings.map((item) => {
        // Незнакомый тип элемента: перечислимый ключ — переключатель, остальное — поле.
        const control = pickControl(item)
        const allowed = item.allowed
        const current = allowed.indexOf(item.value)
        return {
          key: item.key,
          label: item.title === '' ? item.key : item.title,
          title: item.key,
          value: item.value,
          allowed,
          scope: item.scope,
          scopeLabel: scopeText[item.scope] ?? scopeText.default,
          // Переключатель или поле с шагом: у списка ролей — текст через запятую.
          control,
          step: item.step,
          // Переключатель листает допустимые варианты: следующее значение по кругу.
          next: control === 'toggle' && allowed.length > 0
            ? allowed[(current + 1) % allowed.length]
            : undefined,
          // Запись значения — команда: та же валидация, что у `key=value`.
          line: (value) => (hasSpec
            ? `/dspec settings spec ${item.key}=${value}`
            : `/dspec settings ${item.key}=${value}`),
          commonLine: (value) => `/dspec settings ${item.key}=${value}`,
          resetLine: `/dspec settings spec reset ${item.key}`,
          // Сброс есть только у своего значения спеки (AC-008); общее — у всех.
          resettable: hasSpec && item.scope === 'spec',
          disabled: !hasSpec,
          hint: t('settings.hint'),
        }
      })
    }

    /** Уровень чипа по ширине окна: полный, короткий или только значок. */
    function barLevel(width) {
      const value = Number.isFinite(width) ? width : WIDTH_THRESHOLDS.full
      if (value >= WIDTH_THRESHOLDS.full) return 'full'
      if (value >= WIDTH_THRESHOLDS.short) return 'short'
      return 'mini'
    }

    /**
     * Свёрнутая строка: `007 · working` на полном уровне, `007` на коротком,
     * на мини-уровне текста нет — остаётся кольцо с цветной точкой.
     * Стадия берётся из снимка как есть: клиент её не пересчитывает.
     */
    function summaryText(payload, t, stale = false, level = 'full') {
      if (level === 'mini') return ''
      const hasSpec = payload !== null && payload !== undefined && payload.spec !== ''
      if (!hasSpec) return stale ? t('collapsed.noData') : t('collapsed.none')
      const parts = [specShort(payload.spec)]
      if (level === 'full' && typeof payload.stage === 'string' && payload.stage !== '') {
        parts.push(payload.stage)
      }
      if (stale) parts.push(t('collapsed.noData'))
      return parts.join(' · ')
    }

    /** Геометрия кольца прогресса: радиус 6.5 и длина окружности (2πr). */
    const RING_RADIUS = 6.5
    const RING_LENGTH = Math.round(2 * Math.PI * RING_RADIUS * 100) / 100

    /**
     * Кольцо прогресса для чипа: видимость, доля, штрихи и подпись.
     * Без прогресса (`null`, `total` = 0, нечисловая доля) кольцо не рисуется:
     * остаётся только точка. Доля зажата в [0, 1], смещение — остаток дуги.
     */
    function ringModel(progress, t) {
      const word = typeof t === 'function' ? t('label.progress') : 'прогресс'
      const source = progress !== null && typeof progress === 'object' ? progress : null
      const total = source === null ? 0 : Number(source.total)
      const rawRatio = source === null ? Number.NaN : Number(source.ratio)
      const visible = Number.isFinite(total) && total > 0 && Number.isFinite(rawRatio)
      if (!visible) return { visible: false, ratio: 0, dasharray: 0, dashoffset: 0, label: '' }
      const ratio = Math.max(0, Math.min(1, rawRatio))
      const done = Number.isFinite(Number(source.done)) ? Number(source.done) : 0
      return {
        visible: true,
        ratio,
        dasharray: RING_LENGTH,
        dashoffset: Math.round(RING_LENGTH * (1 - ratio) * 100) / 100,
        label: `${word} ${done}/${Math.round(total)}`,
      }
    }

    /** Значения гейтов словами и значками: и в панели, и в тестах. */
    /** Гейты: текст, тон и подпись для подсказки; отдельных отметок нет. */
    function gateText(gates, t) {
      const source = gates ?? {}
      const approved = source.gate1 === 'approved'
      const ready = source.gate2 === 'ready'
      const gate1 = approved ? `${t('gate.approved')} ${source.gate1At}`.trim() : t('gate.notApproved')
      const gate2 = ready ? t('gate.reportReady') : t('gate.reportMissing')
      return {
        gate1: {
          text: gate1,
          title: `${t('label.gate1')}: ${gate1}`,
          tone: approved ? 'ok' : 'neutral',
        },
        gate2: {
          text: gate2,
          title: `${t('label.gate2')}: ${gate2}`,
          tone: ready ? 'ok' : 'neutral',
        },
      }
    }

    /** Данные попапа: то, что видно, без React и без файлов. */
    function popoverModel(payload, t, stale = false, options) {
      const data = normalizePayload(payload)
      const hasSpec = data.spec !== ''
      const discuss = discussModel(data, t)
      const gates = gateText(data.gates, t)
      const warnings = data.warnings.slice(0, 2)
      // Предупреждение про PROJECT.md не прячем за «ещё»: рядом с ним иконка.
      if (!warnings.some((warning) => warning.includes('PROJECT.md'))) {
        const projectWarning = data.warnings.find((warning) => warning.includes('PROJECT.md'))
        if (projectWarning !== undefined) warnings.push(projectWarning)
      }
      // Строка проверок — тоже предупреждение, но не вытесняет первые два.
      if (data.checks !== '') warnings.push(`${t('label.checks')}: ${data.checks}`)
      const shownWarnings = warnings.filter((warning) => data.warnings.includes(warning)).length
      const tone = stageTone(data.stage, stale === true)
      const shape = stageShape(data.stage)
      // Устаревшее одобрение и сбой опроса красят подписи гейтов в ошибку (FR-003).
      const approvalStale = data.warnings.some((warning) => warning.startsWith('одобрение устарело'))
      // Без активной спеки строка действий — только выбор: переключиться на
      // существующую спеку или создать новую. Командам стадии (build/accept/
      // status) без спеки нечего адресовать.
      const primary = hasSpec ? (PRIMARY_BY_STAGE[data.stage] ?? 'status') : 'newSpec'
      const actions = hasSpec
        ? [
          { key: 'session', label: t('action.session'), kind: 'session', disabled: options?.canStartSession !== true },
          { key: 'switch', label: t('action.switch'), kind: 'picker' },
          { key: 'newSpec', label: t('action.newSpec'), kind: 'input' },
          { key: 'build', label: t('action.build'), line: '/dspec build', kind: 'command' },
          { key: 'accept', label: t('action.accept'), line: '/dspec accept', kind: 'command' },
          { key: 'status', label: t('action.status'), line: '/dspec', kind: 'command' },
        ]
        : [
          { key: 'switch', label: t('action.switch'), kind: 'picker' },
          { key: 'newSpec', label: t('action.newSpec'), kind: 'input' },
        ]
      if (hasSpec && data.report !== '') {
        actions.push({ key: 'report', label: t('action.report'), line: `@${data.report}`, kind: 'command' })
      }
      return {
        header: {
          name: 'dspec',
          id: hasSpec ? specShort(data.spec) : '',
          // Стадия — ровно значение снимка; отдельного статуса в шапке нет.
          stage: hasSpec ? data.stage : '',
          tone,
          shape,
          hint: dotHint(tone, shape, t),
          stale,
        },
        hasSpec,
        warnings: { items: warnings, more: Math.max(0, data.warnings.length - shownWarnings) },
        topic: data.topic,
        checks: data.checks,
        progress: data.progress.tasksTotal > 0
          ? {
            done: data.progress.tasksDone,
            total: data.progress.tasksTotal,
            text: `${data.progress.tasksDone}/${data.progress.tasksTotal}`,
            current: data.progress.currentTask,
            ratio: Math.max(0, Math.min(1, data.progress.tasksDone / data.progress.tasksTotal)),
          }
          : null,
        gates: [
          { key: 'gate1', label: t('label.gate1'), text: gates.gate1.text, title: gates.gate1.title, tone: stale === true || approvalStale ? 'error' : gates.gate1.tone },
          { key: 'gate2', label: t('label.gate2'), text: gates.gate2.text, title: gates.gate2.title, tone: stale === true ? 'error' : gates.gate2.tone },
        ],
        session: {
          label: t('label.session'),
          value: data.sessionName === '' ? t('label.empty') : data.sessionName,
        },
        picker: { specs: data.specs, empty: data.specs.length === 0 },
        // Переключатель «обсуждение»: текущее состояние снимка и подсказка про CLI.
        discuss,
        // Раздел настроек (FR-001): ключ, значение, область, элемент управления.
        settings: {
          label: t('label.settings'),
          empty: data.settings.length === 0,
          items: settingsModel(data, t),
        },
        actions: actions.map((action) => ({ ...action, primary: action.key === primary })),
      }
    }

    /**
     * Позиция попапа від rect чипа: раскрытие влево, правый край по правому краю
     * чипа, низ — над чипом с зазором 6 px. Ширина не больше 320 и не больше
     * окна минус 24 px, left зажат в [12, innerWidth - width - 12].
     * Неконечные числа заменяются защитными значениями: панель не падает.
     */
    function popoverPlacement({ trigger, viewport, preferredWidth } = {}) {
      const source = trigger !== null && typeof trigger === 'object' ? trigger : {}
      const screen = viewport !== null && typeof viewport === 'object' ? viewport : {}
      const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback)
      const viewportWidth = finite(screen.width, 320)
      const viewportHeight = finite(screen.height, 640)
      const triggerTop = finite(source.top, viewportHeight)
      const triggerRight = finite(source.right, viewportWidth)
      const wanted = finite(preferredWidth, 320)
      const width = Math.max(0, Math.min(wanted, Math.max(0, viewportWidth - 24)))
      const maxLeft = Math.max(12, viewportWidth - width - 12)
      const left = Math.min(Math.max(triggerRight - width, 12), maxLeft)
      const bottom = viewportHeight - triggerTop + 6
      const maxHeight = Math.max(0, Math.round(viewportHeight * 0.6))
      return { left, bottom, width, maxHeight }
    }

    /**
     * Стили чипа, которые не выразить инлайн-объектом: hover, focus-visible,
     * active и открытое состояние. Живут одним тегом в document.head.
     */
    const panelCss = [
      '.dspec-chip{border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);transition:background .12s}',
      '@media (hover:hover){.dspec-chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}}',
      '.dspec-chip:active{background:var(--dsw-alias-interactive-bg-active)}',
      '.dspec-chip:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      ".dspec-chip[aria-expanded='true']{background:var(--dsw-alias-interactive-bg-hover)}",
      // Светофор стадии: формы точки и пульсация во время работ (FR-004).
      '.dspec-dot-pulse{animation:dspec-dot-pulse 1.2s ease-in-out infinite}',
      '.dspec-dot-ring-gap{outline:1.5px solid currentColor;outline-offset:1px}',
      '.dspec-dot-ring-solid{box-shadow:0 0 0 1.5px currentColor}',
      '@keyframes dspec-dot-pulse{0%,100%{opacity:1}50%{opacity:.4}}',
      '@media (prefers-reduced-motion: reduce){.dspec-dot-pulse{animation:none}}',
    ].join('\n')

    const styles = {
      wrapper: { position: 'relative', display: 'flex', justifyContent: 'flex-end' },
      bar: {
        alignItems: 'center',
        background: 'transparent',
        borderRadius: 'var(--dsw-radius-sm)',
        border: 'none',
        color: 'var(--dsw-alias-label-secondary)',
        display: 'inline-flex',
        font: '12px/18px ui-sans-serif, system-ui, sans-serif',
        gap: '4px',
        marginLeft: 'auto',
        minHeight: '28px',
        padding: '3px 8px',
      },
      head: {
        alignItems: 'center',
        background: 'transparent',
        border: 'none',
        borderRadius: 'inherit',
        color: 'inherit',
        cursor: 'pointer',
        display: 'flex',
        font: 'inherit',
        gap: '6px',
        justifyContent: 'center',
        minHeight: '28px',
        minWidth: '28px',
        overflow: 'hidden',
        padding: 0,
        textAlign: 'left',
        whiteSpace: 'nowrap',
      },
      name: { color: 'var(--dsw-alias-label-primary)', fontWeight: 600 },
      summary: { overflow: 'hidden', textOverflow: 'ellipsis' },
      dot: { borderRadius: '50%', display: 'inline-block', height: '7px', width: '7px' },
      // Кольцо прогресса — квадрат 16×16, внутри которого абсолютно стоит точка.
      ring: {
        alignItems: 'center',
        display: 'inline-flex',
        flex: 'none',
        height: '16px',
        justifyContent: 'center',
        position: 'relative',
        width: '16px',
      },
      ringDot: {
        borderRadius: '50%',
        display: 'inline-block',
        height: '7px',
        left: '50%',
        position: 'absolute',
        top: '50%',
        transform: 'translate(-50%, -50%)',
        width: '7px',
      },
      popover: {
        // Попап живёт в document.body: fixed не зависит от containing block
        // композера, координаты приходят из popoverPlacement.
        position: 'fixed',
        zIndex: 30,
        width: '320px',
        maxHeight: '60vh',
        overflowY: 'auto',
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '0.5px solid var(--dsw-alias-border-l3)',
        borderRadius: 'var(--dsw-radius-xl)',
        boxShadow: 'var(--dsw-elevation-prominent)',
        font: '11px/1.45 ui-sans-serif, system-ui, sans-serif',
        padding: '6px 8px',
        whiteSpace: 'normal',
      },
      popoverHead: { alignItems: 'center', display: 'flex', gap: '6px', marginBottom: '4px' },
      // Левая часть шапки усекается первой, подписи гейтов остаются целиком.
      headerText: {
        alignItems: 'center',
        display: 'flex',
        flex: '1 1 auto',
        gap: '6px',
        minWidth: 0,
        overflow: 'hidden',
        whiteSpace: 'nowrap',
      },
      headerGates: { display: 'inline-flex', flex: '0 0 auto', gap: '6px' },
      gateLabel: { fontWeight: 600, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
      close: {
        background: 'transparent',
        border: 'none',
        color: 'inherit',
        cursor: 'pointer',
        font: 'inherit',
        marginLeft: 'auto',
        padding: '0 2px',
      },
      group: { marginTop: '4px' },
      groupTitle: {
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: '11px',
        fontWeight: 500,
        marginBottom: '2px',
      },
      divider: {
        borderTop: '0.5px solid var(--dsw-alias-border-l1)',
        marginTop: '4px',
        paddingTop: '4px',
      },
      row: {
        alignItems: 'center',
        display: 'grid',
        gap: '8px',
        gridTemplateColumns: 'minmax(92px, 38%) 1fr',
        minHeight: '20px',
      },
      key: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px' },
      value: {
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '11px',
        fontVariantNumeric: 'tabular-nums',
        minWidth: 0,
        overflow: 'hidden',
        textAlign: 'right',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      barOuter: {
        background: 'var(--dsw-alias-bg-layer-2)',
        borderRadius: '2px',
        display: 'inline-block',
        height: '4px',
        overflow: 'hidden',
        verticalAlign: 'middle',
        width: '64px',
      },
      barInner: { background: 'var(--dsw-alias-brand-primary)', height: '100%' },
      chip: {
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '999px',
        display: 'inline-flex',
        fontSize: '11px',
        gap: '4px',
        marginRight: '6px',
        padding: '0 6px',
      },
      actions: { display: 'flex', marginTop: '8px', overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'none' },
      // marginLeft:auto прижимает ряд вправо, когда кнопки влезают; при переполнении
      // автоотступ становится нулём, и прокрутка начинается с первой кнопки.
      actionsRow: { display: 'flex', flex: '0 0 auto', gap: '4px', marginLeft: 'auto' },
      picker: { display: 'flex', flexDirection: 'column', gap: '2px', marginTop: '8px' },
      pickerHead: { display: 'flex', alignItems: 'center', gap: '4px', marginBottom: '2px' },
      pickerList: { display: 'flex', flexDirection: 'column', maxHeight: '132px', overflowY: 'auto' },
      pickerRow: {
        background: 'transparent',
        border: 'none',
        borderRadius: '4px',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        font: 'inherit',
        minHeight: '20px',
        padding: '1px 2px',
        textAlign: 'left',
        width: '100%',
      },
      pickerId: { color: 'var(--dsw-alias-label-tertiary)', flex: '0 0 auto', fontVariantNumeric: 'tabular-nums' },
      pickerTopic: {
        flex: '1 1 auto',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      pickerStage: { color: 'var(--dsw-alias-label-tertiary)', flex: '0 0 auto' },
      inputLabel: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px', marginBottom: '2px' },
      input: {
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '6px',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        padding: '3px 6px',
        width: '100%',
        boxSizing: 'border-box',
      },
      button: {
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '6px',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
        flex: '0 0 auto',
        font: 'inherit',
        padding: '2px 6px',
        whiteSpace: 'nowrap',
      },
      buttonPrimary: {
        background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
        color: 'var(--dsw-alias-bg-layer-1)',
        borderRadius: '6px',
        cursor: 'pointer',
        flex: '0 0 auto',
        font: 'inherit',
        padding: '2px 6px',
        whiteSpace: 'nowrap',
      },
      warn: { color: 'var(--dsw-alias-state-warn-primary)', marginTop: '6px' },      error: { color: 'var(--dsw-alias-state-error-primary)', marginTop: '6px' },
      checks: { color: 'var(--dsw-alias-state-warn-primary)' },
      // Строка настройки: подпись, значение, область и элемент управления.
      settingsRow: {
        alignItems: 'center',
        display: 'grid',
        gap: '4px',
        gridTemplateColumns: 'minmax(84px, 34%) minmax(0, 1fr) auto',
        minHeight: '20px',
      },
      settingsValue: {
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '11px',
        fontVariantNumeric: 'tabular-nums',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      scope: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '10px', whiteSpace: 'nowrap' },
      settingsControl: {
        alignItems: 'center',
        display: 'flex',
        flex: '0 0 auto',
        gap: '2px',
        gridColumn: '1 / -1',
        justifyContent: 'flex-end',
      },
    }

    const TONE_COLOR = {
      neutral: 'var(--dsw-alias-label-tertiary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      active: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))',
      ok: 'var(--dsw-alias-state-success-primary, #2f9e44)',
      error: 'var(--dsw-alias-state-error-primary)',
    }

    /** Стадия → тон светофора: решение принимает стадия, а не предупреждения. */
    const STAGE_TONE = {
      draft: 'neutral',
      ready: 'warn',
      working: 'active',
      review: 'warn',
      done: 'ok',
    }

    function stageTone(stage, failed = false) {
      if (failed === true) return 'error'
      return STAGE_TONE[stage] ?? 'neutral'
    }

    /** Стадия → форма точки: пульсация в работах, контуры у приёмки и закрытой. */
    const STAGE_SHAPE = {
      working: 'pulse',
      review: 'ring-gap',
      done: 'ring-solid',
    }

    function stageShape(stage) {
      return STAGE_SHAPE[stage] ?? 'dot'
    }

    /** Подпись точки для подсказки: различает ожидание запуска и приёмки. */
    function dotHint(tone, shape, t) {
      if (tone === 'error') return t('dot.hint.error')
      if (shape === 'ring-gap') return t('dot.hint.gate2')
      if (tone === 'active') return t('dot.hint.active')
      if (tone === 'ok') return t('dot.hint.done')
      if (tone === 'warn') return t('dot.hint.wait')
      return t('dot.hint.draft')
    }

    /**
     * Кольцо прогресса вокруг цветной точки чипа: SVG 16×16
     * (`viewBox="0 0 16 16"`), фоновая окружность и дуга выполненного.
     * Без прогресса SVG не рисуется — остаётся одна точка в контейнере 16×16.
     */
    function Ring({ model, children }) {
      if (model.visible !== true) return h('span', { style: styles.ring }, children)
      return h('span', { style: styles.ring },
        h('svg', {
          width: 16,
          height: 16,
          viewBox: '0 0 16 16',
          role: 'img',
          'aria-label': model.label,
        },
        h('circle', {
          cx: 8,
          cy: 8,
          r: 6.5,
          fill: 'none',
          stroke: 'var(--dsw-alias-border-l1)',
          strokeWidth: 2,
        }),
        h('circle', {
          cx: 8,
          cy: 8,
          r: 6.5,
          fill: 'none',
          stroke: 'var(--dsw-alias-brand-primary)',
          strokeWidth: 2,
          strokeDasharray: model.dasharray,
          strokeDashoffset: model.dashoffset,
          strokeLinecap: 'round',
          transform: 'rotate(-90 8 8)',
        })),
        children)
    }

    /** Строка группы: подпись слева, значение справа в табличной колонке. */
    function Row({ name, value, title }) {
      return h('div', { style: styles.row },
        h('span', { style: styles.key }, name),
        h('span', { style: styles.value, title: title ?? undefined }, value))
    }

    /**
     * Раздел настроек попапа (FR-001, FR-002, FR-004): строка на ключ — подпись,
     * значение с областью и элемент управления. Переключатель листает варианты,
     * поле с шагом применяет число, «сброс» снимает значение спеки. Каждое
     * действие кладёт команду `/dspec settings …` в композер и перезапрашивает
     * снимок: панель показывает то, что сохранил host (AC-002, AC-008).
     */
    function SettingsSection({ model, t, run }) {
      const [draft, setDraft] = React.useState({})
      const items = model.items
      return h('div', { key: 'settings', style: { ...styles.group, ...styles.divider } },
        h('div', { style: styles.groupTitle }, model.label),
        model.empty
          ? h('div', { style: styles.groupTitle }, t('settings.empty'))
          : items.map((item) => {
            const typed = typeof draft[item.key] === 'string' ? draft[item.key] : item.value
            const apply = (value) => {
              const text = String(value ?? '').trim()
              if (text === '') return
              run(item.line(text))
            }
            // Элемент управления: переключатель, поле с шагом или список.
            const control = item.control === 'toggle'
              ? h('button', {
                type: 'button',
                style: styles.button,
                disabled: item.disabled,
                title: `${item.title}: ${item.next}`,
                'aria-label': `${t('settings.toggle')}: ${item.title}`,
                onClick: () => run(item.line(item.next)),
              }, item.value)
              : h('span', { style: { display: 'flex', gap: '2px', flex: '0 0 auto' } },
                h('input', {
                  type: item.control === 'number' ? 'number' : 'text',
                  step: item.control === 'number' ? item.step : undefined,
                  value: typed,
                  disabled: item.disabled,
                  style: { ...styles.input, width: '52px', padding: '1px 4px' },
                  'aria-label': item.title,
                  onChange: (event) => setDraft({ ...draft, [item.key]: event.target.value }),
                  onKeyDown: (event) => {
                    if (event.key !== 'Enter') return
                    event.preventDefault?.()
                    apply(event.target.value)
                  },
                }),
                h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled: item.disabled,
                  title: t('settings.applyTitle'),
                  'aria-label': `${t('settings.apply')}: ${item.title}`,
                  onClick: () => apply(typed),
                }, t('settings.apply')))
            return h('div', { key: item.key, style: styles.settingsRow },
              h('span', { style: styles.key, title: item.title }, item.label),
              h('span', { style: styles.settingsValue, title: `${item.key}: ${item.value}` }, item.value),
              // Область действия — подпись у значения: спека, общее, умолчание.
              h('span', { style: styles.scope, title: item.hint }, item.scopeLabel),
              h('span', { style: styles.settingsControl },
                control,
                // Сброс своего значения спеки: действует общее или умолчание.
                item.resettable
                  ? h('button', {
                    type: 'button',
                    style: styles.button,
                    title: t('settings.resetTitle'),
                    'aria-label': `${t('settings.reset')}: ${item.title}`,
                    onClick: () => run(item.resetLine),
                  }, t('settings.reset'))
                  : null,
                // Значение для всех спек: пишется в `.dspec/config.json`.
                h('button', {
                  type: 'button',
                  style: styles.button,
                  title: t('settings.saveCommonTitle'),
                  'aria-label': `${t('settings.saveCommon')}: ${item.title}`,
                  onClick: () => run(item.commonLine(typed)),
                }, t('settings.saveCommon'))))
          }))
    }

    /** Попап: шапка, строка сессии, сводка, настройки, предупреждения и кнопки. */
    function Popover({ model, view, t, act, run, close, placement, popoverRef, refresh, toggleDiscuss, discussError }) {
      // Ряд кнопок заменяется списком спек или полем ввода темы.
      const [mode, setMode] = React.useState('actions')
      const [draft, setDraft] = React.useState('')
      const sections = []
      // Данные спеки — выше предупреждений (FR-002).
      if (model.hasSpec) {
        const facts = [
          h(Row, {
            key: 'topic',
            name: t('label.topic'),
            value: model.topic === '' ? t('label.empty') : model.topic,
            title: model.topic,
          }),
        ]
        if (model.progress !== null) {
          const current = model.progress.current === '' ? '' : ` · ${model.progress.current}`
          const fullText = `${model.progress.text}${current}`
          facts.push(h(Row, {
            key: 'progress',
            name: t('label.progress'),
            value: h('span', null,
              h('span', { style: styles.barOuter },
                h('span', { style: { ...styles.barInner, display: 'block', width: `${Math.round(model.progress.ratio * 100)}%` } })),
              h('span', null, ` ${fullText}`)),
            title: fullText,
          }))
        }
        // Обсуждение — переключатель: текущее состояние и смена кликом (AC-016).
        const discuss = model.discuss
        facts.push(h('div', { key: 'discuss', style: styles.row },
          h('span', { style: styles.key, title: discuss.title }, discuss.label),
          h('span', { style: { ...styles.value, display: 'flex', alignItems: 'center', gap: '4px' } },
            h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, discuss.text),
            h('button', {
              type: 'button',
              style: discuss.pressed ? styles.buttonPrimary : styles.button,
              disabled: discuss.disabled,
              'aria-pressed': discuss.pressed,
              title: discuss.hint,
              'aria-label': discuss.hint,
              onClick: () => toggleDiscuss(),
            }, discuss.label))))
        sections.push(h('div', { key: 'facts', style: styles.group }, ...facts))
      }
      // Настройки — после данных спеки, выше предупреждений: видно всё (AC-001).
      sections.push(h(SettingsSection, { key: 'settings-section', model: model.settings, t, run }))
      // Предупреждения — отдельный блок под разделителем, перед действиями.
      if (model.warnings.items.length > 0) {
        sections.push(h('div', { key: 'warn', style: { ...styles.warn, ...styles.divider } },
          h('div', { style: styles.groupTitle }, t('warnings')),
          ...model.warnings.items.map((warning, index) => h('div', {
            key: `w${index}`,
            style: { display: 'flex', alignItems: 'flex-start', gap: '4px' },
          },
          h('span', { style: { flex: '1 1 auto', minWidth: 0 } }, warning),
          // Иконка обновления только рядом с предупреждением про PROJECT.md.
          warning.includes('PROJECT.md')
            ? h('button', {
              type: 'button',
              style: { ...styles.button, flex: '0 0 auto', padding: '0 4px' },
              title: t('action.refreshTitle'),
              'aria-label': t('action.refreshTitle'),
              onClick: () => act({ kind: 'command', line: '/dspec project refresh' }),
            }, t('action.refreshShort'))
            : null)),
          model.warnings.more > 0
            ? h('div', null, `${t('warnings.more')} ${model.warnings.more}`)
            : null))
      }
      if (typeof discussError === 'string' && discussError !== '') {
        // FR-005: сбой переключателя виден в панели рядом с режимом, а не в чате.
        sections.push(h('div', { key: 'discuss-error', role: 'status', style: styles.error }, discussError))
      }
      if (view.error !== '' && !model.hasSpec) {
        sections.push(h('div', { key: 'error', style: styles.error }, view.error))
      }
      // Действие ряда: список спек и ввод темы раскрываются внутри попапа.
      const chooseAction = (action) => {
        if (action.kind === 'picker') {
          // Список спек мог устареть за цикл опроса: обновляем перед показом.
          refresh?.()
          setMode('picker')
          return
        }
        if (action.kind === 'input') {
          refresh?.()
          setMode('input')
          return
        }
        act(action)
      }
      const chooseSpec = (spec) => {
        run(`/dspec switch ${spec.id}`)
        close()
      }
      const submitNewSpec = () => {
        const topic = draft.trim()
        if (topic === '') return
        run(`/dspec new ${topic}`)
        close()
      }
      const back = h('button', {
        type: 'button',
        style: styles.button,
        onClick: () => setMode('actions'),
      }, t('action.back'))
      const actionArea = mode === 'picker'
        ? h('div', { style: styles.picker },
          h('div', { style: styles.pickerHead }, back),
          model.picker.empty
            ? h('div', { style: styles.groupTitle }, t('label.empty'))
            : h('div', { style: styles.pickerList }, ...model.picker.specs.map((spec) => h('button', {
              key: spec.id,
              type: 'button',
              style: styles.pickerRow,
              onClick: () => chooseSpec(spec),
            },
            h('span', { style: styles.pickerId }, spec.id),
            h('span', { style: styles.pickerTopic, title: spec.topic }, ` · ${spec.topic === '' ? t('label.empty') : spec.topic}`),
            h('span', { style: styles.pickerStage }, ` · ${spec.stage === '' ? t('label.empty') : spec.stage}`)))))
        : mode === 'input'
          ? h('div', { style: styles.picker },
            h('div', { style: styles.pickerHead }, back),
            h('label', { style: styles.inputLabel, htmlFor: 'dspec-new-spec' }, t('prompt.newSpec')),
            h('input', {
              id: 'dspec-new-spec',
              type: 'text',
              autoFocus: true,
              value: draft,
              style: styles.input,
              'aria-label': t('prompt.newSpec'),
              onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter') return
                event.preventDefault?.()
                submitNewSpec()
              },
            }))
          : h('div', { style: styles.actions },
            h('div', { style: styles.actionsRow },
              ...model.actions.map((action) => h('button', {
                key: action.key,
                type: 'button',
                style: action.primary ? styles.buttonPrimary : styles.button,
                disabled: action.disabled === true,
                onClick: () => chooseAction(action),
              }, action.label))))
      const element = h('div', {
        ref: popoverRef,
        role: 'dialog',
        'aria-label': 'dspec',
        style: placement === null || placement === undefined
          ? styles.popover
          : { ...styles.popover, ...placement },
      },
      h('div', { style: styles.popoverHead },
        // Цветная точка — первая, как в свёрнутой строке чипа; форма — по стадии.
        h('span', {
          className: `dspec-dot dspec-dot-${model.header.shape}`,
          style: { ...styles.dot, color: TONE_COLOR[model.header.tone], background: 'currentColor' },
          role: 'img',
          'aria-label': model.header.hint,
          title: model.header.hint,
        }),
        h('span', { style: styles.headerText },
          h('span', { style: styles.name }, 'dspec'),
          h('span', null, model.header.id === '' ? t('collapsed.none') : `· ${model.header.id}`),
          model.header.stage !== '' ? h('span', null, `· ${model.header.stage}`) : null),
        // Гейты — жирные подписи с цветом по состоянию, без кружков и галочек.
        h('div', { style: styles.headerGates },
          ...model.gates.map((gate) => h('span', {
            key: gate.key,
            style: { ...styles.gateLabel, color: TONE_COLOR[gate.tone] },
            title: gate.title,
            'aria-label': gate.title,
          }, gate.label))),
        h('button', { type: 'button', style: styles.close, 'aria-label': t('action.close'), onClick: close }, '×')),
      // AC-020: строка сессии — сразу под заголовком, выше всех разделов.
      h('div', { key: 'session-row', style: styles.group },
        h(Row, {
          name: model.session.label,
          value: model.session.value,
          title: model.session.value,
        })),
      ...sections,
      actionArea)
      // Композер — containing block для fixed-потомков, поэтому вне document.body
      // fixed-попап позиционируется от композера и может вылезти за окно.
      if (typeof document === 'undefined' || document.body === null || document.body === undefined) return element
      return createPortal(element, document.body)
    }

    /** Панель: свёрнутая строка, попап над композером. */
    function SpecBar({ sessionId, inputActions, t, uiWorkspace }) {
      const [open, setOpen] = React.useState(false)
      const [view, setView] = React.useState({ payload: null, stale: false, error: '', seq: 0 })
      const rootRef = React.useRef(null)
      const headRef = React.useRef(null)
      const popoverRef = React.useRef(null)
      // Номер запущенного запроса и внеочередной перезапрос после действия.
      const requestSeq = React.useRef(0)
      // Адресат переключателя обсуждения: id сессии берётся из props и из ref.
      const sessionIdRef = React.useRef(sessionId)
      sessionIdRef.current = sessionId
      const reloadRef = React.useRef(null)
      const [placement, setPlacement] = React.useState(null)
      // Сбой переключения режима обсуждения: живёт в панели, в чат не уходит.
      const [discussError, setDiscussError] = React.useState('')
      const [width, setWidth] = React.useState(
        () => (typeof window === 'undefined' ? WIDTH_THRESHOLDS.full : window.innerWidth),
      )

      // Координаты попапа считаются от rect чипа в координатах окна: попап
      // в портале, поэтому containing block композера на него не влияет.
      const measure = () => {
        const rect = headRef.current?.getBoundingClientRect?.()
        if (rect === null || rect === undefined) return
        const windowWidth = typeof window === 'undefined' ? 320 : window.innerWidth
        const windowHeight = typeof window === 'undefined' ? 640 : window.innerHeight
        setPlacement(popoverPlacement({
          trigger: { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left },
          viewport: { width: windowWidth, height: windowHeight },
          preferredWidth: 320,
        }))
      }

      React.useEffect(() => {
        const controller = new AbortController()
        let alive = true
        const load = async () => {
          requestSeq.current += 1
          const seq = requestSeq.current
          try {
            const payload = await fetchStatus(sessionId ?? '', controller.signal)
            // Ответ применяется, только если это по-прежнему последний запуск.
            if (alive && seq === requestSeq.current) {
              setView((current) => pickLatest(current, seq, { payload, stale: false, error: '' }))
            }
          } catch (error) {
            if (!alive || controller.signal.aborted || seq !== requestSeq.current) return
            setView((current) => pickLatest(current, seq, {
              payload: current.payload,
              stale: true,
              error: String(error?.message ?? error),
            }))
          }
        }
        // AC-019: после действия из попапа снимок запрашивается сразу,
        // не дожидаясь очередного цикла POLL_MS.
        reloadRef.current = () => {
          void load()
        }
        void load()
        const timer = setInterval(load, POLL_MS)
        return () => {
          alive = false
          reloadRef.current = null
          clearInterval(timer)
          controller.abort()
        }
      }, [sessionId])

      // Ширина окна задаёт уровень чипа: full → short → mini.
      React.useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const onResize = () => setWidth(window.innerWidth)
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [])

      React.useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') {
            setOpen(false)
            headRef.current?.focus()
          }
        }
        const onPointer = (event) => {
          const target = event?.target
          const insideRoot = rootRef.current !== null && rootRef.current.contains(target)
          const insidePopover = popoverRef.current !== null && popoverRef.current.contains(target)
          if (!insideRoot && !insidePopover) setOpen(false)
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('pointerdown', onPointer)
        return () => {
          document.removeEventListener('keydown', onKey)
          document.removeEventListener('pointerdown', onPointer)
        }
      }, [open])

      React.useEffect(() => {
        if (!open) return undefined
        let frame = 0
        const schedule = () => {
          if (typeof requestAnimationFrame !== 'function') {
            measure()
            return
          }
          if (frame !== 0) cancelAnimationFrame(frame)
          frame = requestAnimationFrame(() => {
            frame = 0
            measure()
          })
        }
        measure()
        window.addEventListener('resize', schedule)
        // capture: ловит прокрутку любого контейнера вокруг чипа.
        window.addEventListener('scroll', schedule, true)
        return () => {
          if (frame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
          window.removeEventListener('resize', schedule)
          window.removeEventListener('scroll', schedule, true)
        }
      }, [open])

      const model = popoverModel(view.payload, t, view.stale, {
        canStartSession: typeof uiWorkspace?.startSession === 'function',
      })
      const level = barLevel(width)
      const line = summaryText(view.payload, t, view.stale, level)

      // Действие кладёт строку в композер и отправляет её обычным путём:
      // разбор команды остаётся целиком на стороне DSH.
      const scheduleReload = () => {
        // Сразу — чтобы не ждать опроса; повторно — когда хост успел разобрать
        // команду, иначе ответ приходит со снимком прежней спеки (AC-019).
        reloadRef.current?.()
        if (typeof setTimeout === 'function') setTimeout(() => reloadRef.current?.(), 900)
      }
      const run = (value) => {
        if (inputActions === undefined) return
        inputActions.setDraft(value)
        inputActions.submit()
        scheduleReload()
      }
      const close = () => {
        setOpen(false)
        headRef.current?.focus()
      }
      // «Сессия» открывает новую пустую сессию DSH и закрывает попап;
      // остальные действия по-прежнему кладут команду в композер.
      const act = (action) => {
        if (action.kind === 'session') {
          uiWorkspace?.startSession?.(undefined)
          reloadRef.current?.()
          close()
          return
        }
        run(action.line)
      }
      // Переключатель обсуждения пишет режим в состояние активной спеки и берёт
      // новый снимок: панель показывает то, что сохранил host (AC-011, AC-016).
      // Сбой записи остаётся в панели (FR-005): прежний снимок, подсказка про
      // `/dspec discuss` и ни одного сообщения в чат — ход модели не стартует.
      const toggleDiscuss = async () => {
        const next = model.discuss.next
        const cli = discussCliLine(t, next)
        try {
          const payload = await postOpinions(sessionIdRef.current ?? '', next)
          if (payload === null) {
            setDiscussError(discussFailure('пустой ответ', cli, t('discuss.hint')))
            return
          }
          requestSeq.current += 1
          const seq = requestSeq.current
          setView((current) => pickLatest(current, seq, { payload, stale: false, error: '' }))
          setDiscussError('')
        } catch (error) {
          // `run` здесь не зовём: черновик ввода и переписка остаются как были.
          setDiscussError(discussFailure(error?.message ?? error, cli, t('discuss.hint')))
        }
      }

      return h('div', { ref: rootRef, style: styles.wrapper },
        h('div', { style: styles.bar },
          h('button', {
            ref: headRef,
            type: 'button',
            className: 'dspec-chip',
            style: styles.head,
            'aria-label': t('collapsed.hint'),
            'aria-expanded': open,
            'aria-haspopup': 'dialog',
            title: t('collapsed.hint'),
            onClick: () => {
              // Первый замер — до открытия: попап сразу рисуется на месте,
              // без кадра в левом верхнем углу.
              if (!open) measure()
              setOpen(!open)
            },
          },
          h(Ring, { model: ringModel(model.progress, t) },
            h('span', {
              className: `dspec-dot dspec-dot-${model.header.shape}`,
              style: { ...styles.ringDot, color: TONE_COLOR[model.header.tone], background: 'currentColor' },
              role: 'img',
              'aria-label': model.header.hint,
              title: model.header.hint,
            })),
          line === '' ? null : h('span', { style: styles.summary }, line))),
        open ? h(Popover, { model, view, t, act, run, close, placement, popoverRef, refresh: scheduleReload, toggleDiscuss, discussError }) : null)
    }

    return {
      inject: ['slots', 'locale', 'uiWorkspace'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { ru, en }), 'dspec-panel: dictionaries')
        // Стили чипа (hover/focus/active) живут одним общим тегом: повторный
        // apply находит уже вставленный и второй не добавляет.
        ctx.effect(() => {
          if (typeof document === 'undefined') return () => {}
          const selector = 'style[data-plugin-css="@thedronzik/dspec/panel.css"]'
          let style = document.querySelector(selector)
          const owned = style === null || style === undefined
          if (owned) {
            style = document.createElement('style')
            style.dataset.plugin = '@thedronzik/dspec'
            style.dataset.pluginCss = '@thedronzik/dspec/panel.css'
            style.textContent = panelCss
            document.head.append(style)
          }
          return () => {
            if (owned) style.remove()
          }
        }, 'dspec-panel: styles')
        const t = ctx.locale.bind(NS)
        // uiWorkspace: кнопка «сессия» открывает новую пустую сессию DSH.
        const workspace = ctx.get('uiWorkspace')
        // Замыкание: t доступен компоненту без лишних props слота.
        const Panel = (props) => h(SpecBar, { ...props, t, uiWorkspace: workspace })
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dspec-status',
          order: 6,
        }, Panel))
      },
      // Чистые функции для тестов: без React, без DSH и без сети.
      __panel: {
        specShort,
        normalizePayload,
        summaryText,
        barLevel,
        ringModel,
        gateText,
        stageTone,
        stageShape,
        dotHint,
        popoverModel,
        discussModel,
        settingsModel,
        popoverPlacement,
        pickLatest,
        postOpinions,
        discussCliLine,
        discussFailure,
        WIDTH_THRESHOLDS,
        styles,
        panelCss,
        dictionaries: { ru, en },
      },
    }
  },
})
