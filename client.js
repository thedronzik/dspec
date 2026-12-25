/**
 * Клиентская половина dspec: компактный чип в строке инструментов композера и попап.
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
    /** Ширина попапа: одна на все страницы, включая настройки (FR-020/AC-033). */
    const POPOVER_WIDTH = 320
    const SETTINGS_POPOVER_WIDTH = POPOVER_WIDTH
    /** Ширина подсказки настройки: не меньше 280px и в пределах окна (FR-019/AC-032). */
    const TIP_WIDTH = 320
    /** Высота строки данных попапа: одна для всех строк (FR-017/AC-030). */
    const ROW_HEIGHT = '32px'
    /** Подкоманды /dspec без обязательных аргументов для нативного попапа (FR-005). */
    const SUBCOMMANDS = ['plan', 'build', 'accept', 'status', 'opinion', 'handoff', 'debt', 'project', 'settings', 'discuss']
    /** Основная кнопка по стадии: единственное действие, подсвеченное заливкой.
     *  `draft` закрывается командой `/dspec plan` (FR-003 спеки 024): у каждой
     *  из пяти стадий — ровно один рычаг, и кнопка называет именно его. */
    const PRIMARY_BY_STAGE = {
      draft: 'plan',
      ready: 'build',
      working: 'build',
      review: 'accept',
    }

    const ru = {
      'collapsed.none': '—',
      'collapsed.noData': 'Нет данных',
      'collapsed.hint': 'dspec: показать панель',
      'label.topic': 'Тема',
      'label.progress': 'Прогресс',
      'label.gates': 'Гейты',
      'label.gate1': 'Г1',
      'label.gate2': 'Г2',
      'label.checks': 'Проверки',
      'label.project': 'PROJECT.md',
      'label.session': 'Сессия',
      'label.task': 'Задача',
      'label.empty': 'Нет',
      'gate.approved': 'Одобрен',
      'gate.notApproved': 'Не одобрен',
      'gate.reportReady': 'Отчёт готов',
      'gate.reportMissing': 'Отчёт не открыт',
      'dot.hint.draft': 'Стадия: черновик',
      'dot.hint.wait': 'Стадия: ждёт запуска',
      'dot.hint.gate2': 'Стадия: ждёт приёмки',
      'dot.hint.active': 'Стадия: идут работы',
      'dot.hint.done': 'Стадия: закрыто',
      'dot.hint.error': 'Нет данных',
      'dot.hint.fail': 'Стадия: FAIL',
      'dot.hint.openAcs': 'Стадия: есть незакрытые AC',
      'warnings': 'Предупреждения',
      'warnings.more': 'Ещё',
      'action.session': 'Сессия',
      'action.switch': 'Переключить',
      'action.newSpec': 'Новая',
      'action.back': 'Назад',
      'action.plan': 'План',
      'action.build': 'Build',
      'action.accept': 'Принять',
      'action.status': 'Статус',
      'action.report': 'Отчёт',
      'action.detach': 'Detach',
      'actions.movement': 'Движение спеки',
      'actions.more': 'Дополнительно',
      'tip.session': 'Открыть новую пустую сессию DSH',
      'tip.switch': '/dspec switch <id> — Выбрать спеку из списка',
      'tip.newSpec': '/dspec new <тема> — Начать новую спеку',
      'tip.switchSpec': '/dspec switch — Сделать спеку активной',
      'tip.createSpec': '/dspec new — Создать спеку по теме',
      'tip.plan': '/dspec plan — Собрать план активной спеки',
      'tip.build': '/dspec build — Реализовать план с проверками',
      'tip.accept': '/dspec accept — Закрыть спеку по готовому отчёту',
      'tip.status': '/dspec status — Показать стадию, гейты и следующий шаг',
      'tip.report': '@{report} — Приложить отчёт о проверке в композер',
      'tip.detach': '/dspec detach — Отвязать сессию от спеки, спека останется',
      'tip.refresh': '/dspec project refresh — Обновить карту проекта',
      'tip.back': 'Вернуться к списку действий',
      'tip.gear': '/dspec settings — Открыть настройки',
      'tip.close': 'Закрыть попап',
      'action.refreshShort': '↻',
      'action.refreshTitle': '/dspec project refresh — Обновить PROJECT.md',
      'prompt.newSpec': 'Какую спеку начинаем?',
      'action.close': 'Закрыть',
      'tone.ok': 'Всё в порядке',
      'tone.warn': 'Есть предупреждения',
      'tone.error': 'Нет данных',
      // Режим обсуждения (FR-004): строка, состояния и подсказка для CLI/TUI.
      'label.discuss': 'Обсуждение',
      'discuss.on': 'Вкл',
      'discuss.off': 'Выкл',
      'discuss.auto': 'Авто',
      'discuss.hint': 'В CLI — /dspec discuss',
      'discuss.roles': 'Роли',
      // Настройки в попапе (спека 018, FR-001): действующее значение и область.
      // Спека 025: настройки — отдельная страница за шестерёнкой в шапке (FR-001).
      'label.settings': 'Настройки',
      'settings.empty': 'Нет данных',
      'settings.spec': 'Персональное',
      'settings.common': 'Глобальное',
      'settings.default': 'По умолчанию',
      'settings.defaultOption': 'По умолчанию',
      'settings.toggle': 'Переключить',
      'settings.reset': 'Сброс',
      'settings.resetTitle': 'Убрать персональное значение спеки: действует общее или умолчание',
      'settings.saveCommon': 'Сохранить глобально',
      'settings.saveCommonTitle': 'Сохранить значение в .dspec/config.json для всех спек',
      'settings.hint': 'В CLI — /dspec settings',
      // Страницы попапа и карточки настроек (спека 025, FR-001…FR-004).
      'action.settings': 'Настройки',
      'settings.back': 'Назад',
      'settings.remove': 'Убрать своё значение',
      'settings.makeCommon': 'Сохранить глобально',
      'settings.decrease': 'Уменьшить',
      'settings.increase': 'Увеличить',
      // Тултипы контролов настроек (FR-014): команда, которую отправит нажатие.
      'settings.soon': 'Сразу запишет значение через /dspec settings',
      'tip.discussOn': '/dspec discuss — Включить режим обсуждения активной спеки',
      'tip.discussOff': '/dspec discuss off — Выключить режим обсуждения активной спеки',
      'settings.tip.spec': 'Записать значение {value} в настройки этой спеки',
      'settings.tip.global': 'Записать значение {value} для всех спек',
      'settings.tip.step': 'Шаг ±: следующее значение {value}, затем запись',
      'settings.tip.reset': 'Убрать значение спеки и вернуться к общему или умолчанию',
      'settings.tip.common': 'Сохранить это значение для всех спек в общем конфиге',
      'settings.tip.already': 'Записать это значение в общий конфиг',
      'settings.tip.roles': 'Список ролей: id через запятую или auto — выбор модели',
      'settings.tip.option': 'Записать значение в настройки',
      'settings.rangeNote': 'Целое число в пределах диапазона, шаг — на сколько меняется значение за одно нажатие «−/+»; вне диапазона команда отклонит ввод',
      'settings.info': 'Что это за параметр',
      'settings.infoTitle': 'Описание, допустимые значения и место хранения',
      'settings.allowed': 'Допустимо',
      'settings.storage': 'Хранится',
      'settings.range': 'От {min} до {max}, шаг {step}',
      'settings.tip.input': 'Применить значение поля по Enter',
      'settings.group.run': 'Прогон',
      'settings.group.checks': 'Проверки и приёмка',
      'settings.group.discuss': 'Обсуждение',
      'settings.group.project': 'PROJECT.md',
      'settings.noSpec': 'Нет активной спеки: значение сохранится общим',
      'picker.title': 'Выбор спеки',
      'input.title': 'Новая спека',
      'command.plan.label': 'План',
      'command.plan.detail': 'Собрать план активной спеки (этап plan)',
      'command.build.label': 'Build',
      'command.build.detail': 'Реализация по плану с проверками',
      'command.accept.label': 'Принять',
      'command.accept.detail': 'Закрыть спеку по готовому отчёту',
      'command.status.label': 'Статус',
      'command.status.detail': 'Показать стадию, гейты и следующий шаг',
      'command.opinion.label': 'Мнение',
      'command.opinion.detail': 'Мнение по активной спеке без изменений',
      'command.handoff.label': 'Handoff',
      'command.handoff.detail': 'Передать контекст в новый чат',
      'command.debt.label': 'Долги',
      'command.debt.detail': 'Список отложенных компромиссов',
      'command.project.label': 'PROJECT.md',
      'command.project.detail': 'Показать или обновить карту проекта',
      'command.settings.label': 'Настройки',
      'command.settings.detail': 'Таблица настроек и мастер изменения',
      'command.discuss.label': 'Обсуждение',
      'command.discuss.detail': 'Включить режим обсуждения активной спеки',
    }

    const en = {
      'collapsed.none': '—',
      'collapsed.noData': 'No data',
      'collapsed.hint': 'dspec: show the panel',
      'label.topic': 'Topic',
      'label.progress': 'Progress',
      'label.gates': 'Gates',
      'label.gate1': 'G1',
      'label.gate2': 'G2',
      'label.checks': 'Checks',
      'label.project': 'PROJECT.md',
      'label.session': 'Session',
      'label.task': 'Task',
      'label.empty': 'None',
      'gate.approved': 'Approved',
      'gate.notApproved': 'Not approved',
      'gate.reportReady': 'Report ready',
      'gate.reportMissing': 'Report not open',
      'dot.hint.draft': 'Stage: draft',
      'dot.hint.wait': 'Stage: waiting to start',
      'dot.hint.gate2': 'Stage: waiting for acceptance',
      'dot.hint.active': 'Stage: in progress',
      'dot.hint.done': 'Stage: closed',
      'dot.hint.error': 'No data',
      'dot.hint.fail': 'Stage: FAIL',
      'dot.hint.openAcs': 'Stage: open acceptance criteria',
      'warnings': 'Warnings',
      'warnings.more': 'More',
      'action.session': 'Session',
      'action.switch': 'Switch',
      'action.newSpec': 'New',
      'action.back': 'Back',
      'action.plan': 'Plan',
      'action.build': 'Build',
      'action.accept': 'Accept',
      'action.status': 'Status',
      'action.report': 'Report',
      'action.detach': 'Detach',
      'actions.movement': 'Spec movement',
      'actions.more': 'More',
      'tip.session': 'Open a new empty DSH session',
      'tip.switch': '/dspec switch <id> — Pick a spec from the list',
      'tip.newSpec': '/dspec new <topic> — Start a new spec',
      'tip.switchSpec': '/dspec switch — Make this spec active',
      'tip.createSpec': '/dspec new — Create a spec from the topic',
      'tip.plan': '/dspec plan — Build a plan for the active spec',
      'tip.build': '/dspec build — Implement the plan with checks',
      'tip.accept': '/dspec accept — Close the spec using the ready report',
      'tip.status': '/dspec status — Show stage, gates and the next step',
      'tip.report': '@{report} — Attach the verification report to the composer',
      'tip.detach': '/dspec detach — Unbind the session from the spec; the spec stays',
      'tip.refresh': '/dspec project refresh — Refresh the project map',
      'tip.back': 'Return to the action list',
      'tip.gear': '/dspec settings — Open settings',
      'tip.close': 'Close the popover',
      'action.refreshShort': '↻',
      'action.refreshTitle': '/dspec project refresh — Refresh PROJECT.md',
      'prompt.newSpec': 'Which spec do we start?',
      'action.close': 'Close',
      'tone.ok': 'All good',
      'tone.warn': 'Has warnings',
      'tone.error': 'No data',
      'label.discuss': 'Discussion',
      'discuss.on': 'On',
      'discuss.off': 'Off',
      'discuss.auto': 'Auto',
      'discuss.hint': 'In CLI — /dspec discuss',
      'discuss.roles': 'Roles',
      'label.settings': 'Settings',
      'settings.empty': 'No data',
      'settings.spec': 'Personal',
      'settings.common': 'Global',
      'settings.default': 'Default',
      'settings.defaultOption': 'Default',
      'settings.toggle': 'Toggle',
      'settings.reset': 'Reset',
      'settings.resetTitle': 'Drop the personal spec value: the global value or default applies',
      'settings.saveCommon': 'Save globally',
      'settings.saveCommonTitle': 'Save the value to .dspec/config.json for all specs',
      'settings.hint': 'In CLI — /dspec settings',
      // Страницы попапа и карточки настроек (спека 025, FR-001…FR-004).
      'action.settings': 'Settings',
      'settings.back': 'Back',
      'settings.remove': 'Drop the spec value',
      'settings.makeCommon': 'Save globally',
      'settings.decrease': 'Decrease',
      'settings.increase': 'Increase',
      'settings.soon': 'Applies the value via /dspec settings',
      'tip.discussOn': '/dspec discuss — Turn on discussion mode for the active spec',
      'tip.discussOff': '/dspec discuss off — Turn off discussion mode for the active spec',
      'settings.tip.spec': 'Write {value} to this spec settings',
      'settings.tip.global': 'Write {value} for all specs',
      'settings.tip.step': 'Step ±: next value {value}, then write;',
      'settings.tip.reset': 'Drop the spec value and fall back to the global value or default',
      'settings.tip.common': 'Save this value for all specs in the common config',
      'settings.tip.already': 'Write this value to the common config',
      'settings.tip.roles': 'Role list: ids separated by commas, or auto to let the model pick',
      'settings.tip.option': 'Write the value to settings',
      'settings.rangeNote': 'An integer within the range, the step is how much one −/+ click changes; a value outside the range is rejected',
      'settings.info': 'What is this setting',
      'settings.infoTitle': 'Description, allowed values and where it is stored',
      'settings.allowed': 'Allowed',
      'settings.storage': 'Stored in',
      'settings.range': 'From {min} to {max}, step {step}',
      'settings.tip.input': 'Apply the field value by Enter;',
      'settings.group.run': 'Run',
      'settings.group.checks': 'Checks and acceptance',
      'settings.group.discuss': 'Discussion',
      'settings.group.project': 'PROJECT.md',
      'settings.noSpec': 'No active spec: the value is saved as common',
      'picker.title': 'Choose a spec',
      'input.title': 'New spec',
      'command.plan.label': 'Plan',
      'command.plan.detail': 'Build a plan for the active spec (plan stage)',
      'command.build.label': 'Build',
      'command.build.detail': 'Implement the plan with checks',
      'command.accept.label': 'Accept',
      'command.accept.detail': 'Close the spec using the ready report',
      'command.status.label': 'Status',
      'command.status.detail': 'Show stage, gates and the next step',
      'command.opinion.label': 'Opinion',
      'command.opinion.detail': 'Give an opinion on the active spec without changes',
      'command.handoff.label': 'Handoff',
      'command.handoff.detail': 'Hand over context to a new chat',
      'command.debt.label': 'Debt',
      'command.debt.detail': 'List deferred shortcuts',
      'command.project.label': 'PROJECT.md',
      'command.project.detail': 'Show or refresh the project map',
      'command.settings.label': 'Settings',
      'command.settings.detail': 'Settings table and edit wizard',
      'command.discuss.label': 'Discussion',
      'command.discuss.detail': 'Enable discussion mode for the active spec',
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

    /** Варианты нативного попапа /dspec: только подкоманды без обязательных аргументов. */
    function subcommandOptions(t) {
      return SUBCOMMANDS.map((id) => ({
        id,
        label: t(`command.${id}.label`),
        detail: t(`command.${id}.detail`),
      }))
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

    /** Безопасная http(s)-ссылка для попапа. */
    function safeHttpUrl(value) {
      const text = textOf(value).trim()
      return /^https?:\/\/[^\s]+$/i.test(text) ? text : ''
    }

    /** Страницы попапа (спека 025, FR-001): список действий и три страницы. */
    const PAGES = ['actions', 'picker', 'input', 'settings']

    /** Заголовок страницы попапа по её имени; у списка действий заголовка нет. */
    function pageTitle(page, t) {
      if (page === 'picker') return t('picker.title')
      if (page === 'input') return t('input.title')
      if (page === 'settings') return t('label.settings')
      return ''
    }

    /** Элемент управления ключа: выпадающий список, поле с шагом или поле списка. */
    function pickControl(item) {
      if (item.control === 'number' || item.control === 'text') return item.control
      return Array.isArray(item.allowed) && item.allowed.length > 0 ? 'select' : 'number'
    }

    /**
     * Группы формы настроек (AC-007): ключи сгруппированы по назначению, порядок
     * групп — порядок первого появления ключа в `SETTINGS_SPEC`.
     * @param {Array<object>} items — результат settingsModel.
     * @returns {Array<{ key: string, label: string, items: Array<object> }>}
     */
    function settingsGroups(items) {
      const groups = []
      const byKey = new Map()
      for (const item of Array.isArray(items) ? items : []) {
        if (!byKey.has(item.groupKey)) {
          const group = { key: item.groupKey, label: item.group, items: [] }
          byKey.set(item.groupKey, group)
          groups.push(group)
        }
        byKey.get(item.groupKey).items.push(item)
      }
      return groups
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
        source: safeHttpUrl(source.source),
        lastCommand: typeof source.lastCommand === 'string' ? source.lastCommand : '',
        report: typeof source.report === 'string' ? source.report : '',
        reportStatuses: {
          fail: Array.isArray(source.reportStatuses?.fail)
            ? source.reportStatuses.fail.filter((item) => typeof item === 'string' && item.trim() !== '')
            : [],
          notTested: Array.isArray(source.reportStatuses?.notTested)
            ? source.reportStatuses.notTested.filter((item) => typeof item === 'string' && item.trim() !== '')
            : [],
        },
        // Режим обсуждения: действующий режим спеки и роли списком id (FR-004).
        opinions: source.opinions === 'on' || source.opinions === 'auto' ? source.opinions : 'off',
        roles: Array.isArray(source.roles) ? source.roles.filter((role) => typeof role === 'string') : [],
        // Действующие настройки (спека 018). Старый host поля не шлёт — пусто.
        // Спека 025: у пункта есть группа формы, описание, допустимые значения
        // и место хранения — из них собирается карточка и подсказка «ⓘ».
        settings: Array.isArray(source.settings)
          ? source.settings
            .filter((item) => item !== null && typeof item === 'object')
            .map((item) => ({
              key: textOf(item.key),
              title: textOf(item.title),
              value: textOf(item.value),
              // Варианты есть только у перечислимых ключей: мусор от host — пусто.
              allowed: Array.isArray(item.allowed) ? item.allowed.filter((option) => typeof option === 'string') : [],
              // Группа формы (AC-007): без неё ключ идёт в первую группу.
              group: item.group,
              // Что меняет параметр — для карточки подсказки (AC-011).
              description: textOf(item.description),
              purpose: textOf(item.purpose),
              valueHints: item.valueHints !== null && typeof item.valueHints === 'object'
                ? Object.fromEntries(Object.entries(item.valueHints).filter(([, v]) => typeof v === 'string'))
                : {},
              defaultValue: textOf(item.defaultValue),
              fallbackValue: textOf(item.fallbackValue),
              fallbackScope: item.fallbackScope === 'common' ? 'common' : 'default',
              // Диапазон числовой настройки: «от min до max, шаг step».
              range: item.range !== null && typeof item.range === 'object' ? item.range : null,
              // Область значения: своё у спеки, общее из конфига или умолчание.
              scope: item.scope === 'spec' || item.scope === 'common' ? item.scope : 'default',
              // Где сейчас лежит значение: спека, `.dspec/config.json` или умолчание.
              storage: item.storage === 'spec' || item.storage === 'common' ? item.storage : 'default',
              // Элемент управления: переключатель, сегменты, поле с шагом или поле списка.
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
      // Переключение: выключенный режим (в том числе авто) включает, включённый — выключает.
      const next = mode === 'off'
      const command = next ? '/dspec discuss' : '/dspec discuss off'
      return {
        key: 'discuss',
        label: t('label.discuss'),
        mode,
        text: roles === '' ? label : `${label} · ${t('discuss.roles')}: ${roles}`,
        // Тултип кнопки (FR-014): команда по действию клика — включить или выключить.
        title: next ? t('tip.discussOn') : t('tip.discussOff'),
        hint: t('discuss.hint'),
        command,
        // Переключение: выключенный режим (в том числе авто) включает, включённый — выключает.
        next,
        pressed: mode !== 'off',
        disabled: data.spec === '',
      }
    }

    /**
     * Раздел настроек попапа (FR-001): каждый ключ с действующим значением,
     * областью и элементом управления — переключатель, сегменты для 2–4
     * вариантов, поле с шагом для числовых, поле для списка ролей (FR-002).
     *
     * Модель только описывает, что видно; действия — строки команд `/dspec
     * settings …` (`line`), их выполняет композер. Своего парсера валидации нет:
     * неизвестное значение отклонит команда (AC-007).
     *
     * Спека 025, FR-003/FR-004: у карточки есть группа формы, вторая строка с
     * областью и вторичными действиями и текст подсказки «ⓘ» (описание, что
     * допустимо, где хранится). Группы идут в порядке первого появления ключа.
     */
    function settingsModel(data, t) {
      const hasSpec = data.spec !== ''
      const scopeText = {
        spec: t('settings.spec'),
        common: t('settings.common'),
        default: t('settings.default'),
      }
      // Имя группы формы (AC-007): host шлёт идентификатор, словарь — название.
      const groupText = {
        run: t('settings.group.run'),
        checks: t('settings.group.checks'),
        discuss: t('settings.group.discuss'),
        project: t('settings.group.project'),
      }
      return data.settings.map((item) => {
        // Элемент управления по типу: тумблер, сегменты, поле с шагом, поле списка.
        const control = pickControl(item)
        const allowed = item.allowed
        const current = allowed.indexOf(item.value)
        // «Допустимо» для подсказки: варианты списком или диапазон с шагом.
        const range = item.range
        // Подстановка в шаблон словаря: `{name}` → значение, без `String.replace` с `$` в значении.
        const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (all, name) => (values[name] === undefined ? all : String(values[name])))
        const allowedText = allowed.length > 0
          ? allowed.join(' · ')
          : range === null || typeof range !== 'object'
            ? t('settings.hint')
            : t('settings.range')
              .replace('{min}', textOf(range.min))
              .replace('{max}', textOf(range.max))
              .replace('{step}', textOf(range.step))
        const hints = item.valueHints !== null && typeof item.valueHints === 'object' ? item.valueHints : {}
        const purpose = item.purpose !== '' ? item.purpose : (item.description !== '' ? item.description : t('settings.hint'))
        const tipValues = allowed.length > 0
          ? allowed.map((option) => ({ value: option, text: hints[option] ?? '' }))
          : Object.entries(hints).map(([value, text]) => ({ value, text }))
        // Числовой параметр (FR-011): строка с диапазоном и шагом из снимка хоста,
        // затем пояснение формата и последствий ввода за пределами диапазона.
        const numeric = control === 'number' && range !== null && typeof range === 'object'
        if (numeric) {
          tipValues.push({
            value: fill(t('settings.range'), { min: textOf(range.min), max: textOf(range.max), step: textOf(range.step) }),
            text: t('settings.rangeNote'),
          })
        }
        const storageLabel = scopeText[item.storage] ?? scopeText.default
        const inheritValue = item.scope === 'spec' ? (item.fallbackValue || item.value) : item.value
        const inheritScope = item.scope === 'spec' ? item.fallbackScope : item.scope
        const inheritLabel = inheritScope === 'common'
          ? `${t('settings.common')} (${inheritValue})`
          : `${t('settings.defaultOption')} (${inheritValue})`
        // Запись значения — команда: та же валидация, что у `key=value`.
        const line = (value) => (hasSpec
          ? `/dspec settings spec ${item.key}=${value}`
          : `/dspec settings ${item.key}=${value}`)
        // Пишущая линия: без спеки — в общий конфиг, с ней — по области значения.
        const writeLine = (value) => (item.scope === 'common' || !hasSpec ? `/dspec settings ${item.key}=${value}` : line(value))
        const scoped = hasSpec && item.scope === 'spec'
        const numericBase = Number(item.value)
        // Тултип контролов (FR-014): полная команда записи и её назначение;
        // подсказка зависит от вида контрола — каждый называет только свою команду.
        const soon = t('settings.soon')
        const commandTip = (command, what) => `${command} — ${what}`
        const nextValue = allowed.length > 0 ? String(allowed[(current + 1) % allowed.length]) : item.value
        const recordTip = (value, what = '') => commandTip(writeLine(value), what === '' ? `${t('settings.tip.option')} ${soon}` : what)
        // Число — для команд шага; значение контрола может быть пустым (умолчание не задано).
        const num = (value) => (String(value).trim() === '' || !Number.isFinite(Number(value)) ? '…' : String(value))
        const valueText = (value) => (String(value ?? '').trim() === '' ? '…' : String(value))
        const stepValue = (delta) => num(Number.isFinite(numericBase) ? numericBase + delta * item.step : item.value)
        const stepNote = (value) => `${t('settings.tip.step', { value })} ${soon}`
        // Подсказки только для того контрола, который рисуется: select, number или text.
        const controlTips = control === 'select'
          ? {
            toggle: recordTip(nextValue),
            option: (option) => recordTip(option, soon),
            // Своё значение: выбор сохраняет команда; общее/умолчание — сбрасывает своё.
            select: scoped ? recordTip(item.value) : commandTip(`/dspec settings spec reset ${item.key}`, t('settings.tip.reset')),
          }
          : {
            // Поле шага: «−/+» меняют на шаг, Enter применяет введённое значение.
            input: recordTip(valueText(item.value), `${t('settings.tip.input')} ${soon}`),
            decrease: recordTip(stepValue(-1), stepNote(stepValue(-1))),
            increase: recordTip(stepValue(1), stepNote(stepValue(1))),
            // Подсказка поля: принятый диапазон и шаг (для списка — правило формата).
            fieldNote: numeric
              ? `${fill(t('settings.range'), { min: textOf(range.min), max: textOf(range.max), step: textOf(range.step) })}; ${t('settings.rangeNote')}`
              : hints.id !== undefined ? hints.id : t('settings.tip.roles'),
          }
        // Значение для «сохранить глобально»: без спеки оно уже записано общим, иначе — своё значение спеки или унаследованное.
        const commonTip = (value) => commandTip(`/dspec settings ${item.key}=${valueText(value)}`, t(hasSpec ? 'settings.tip.common' : 'settings.tip.already'))
        return {
          key: item.key,
          label: item.title === '' ? item.key : item.title,
          title: item.key,
          value: item.value,
          allowed,
          scope: item.scope,
          scopeLabel: scopeText[item.scope] ?? scopeText.default,
          // Группа формы (AC-007): «Прогон», «Проверки и приёмка», …
          group: groupText[item.group] ?? groupText.run,
          groupKey: groupText[item.group] === undefined ? 'run' : item.group,
          // Выпадающий список, поле с шагом или поле списка.
          control,
          step: item.step,
          // Допустимые значения и место хранения для подсказки.
          allowedText,
          storageLabel,
          inheritLabel,
          inheritValue: inheritValue === '' ? item.value : inheritValue,
          // Переключатель листает допустимые варианты: следующее значение по кругу.
          next: control === 'toggle' && allowed.length > 0
            ? allowed[(current + 1) % allowed.length]
            : undefined,
          line,
          commonLine: (value) => `/dspec settings ${item.key}=${value}`,
          resetLine: `/dspec settings spec reset ${item.key}`,
          // Подсказки основных контролов: полная команда и что она делает.
          tips: {
            ...controlTips,
            // «Сохранить глобально» шлёт `commonLine(item.value)`: без спеки значение общее.
            saveCommon: commonTip(item.value),
            // Сброс значения спеки.
            reset: commandTip(`/dspec settings spec reset ${item.key}`, t('settings.tip.reset')),
          },
          // Сброс есть только у своего значения спеки (AC-008); общее — у всех.
          resettable: hasSpec && item.scope === 'spec',
          disabled: !hasSpec,
          hint: t('settings.hint'),
          // Типовая подсказка: назначение, затем список значений с пояснениями,
          // внизу — где хранится действующее значение.
          tip: {
            purpose,
            values: tipValues,
            storage: `${t('settings.storage')}: ${storageLabel}`,
          },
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
      const word = typeof t === 'function' ? t('label.progress') : 'Прогресс'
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
      const reportStatuses = data.stage === 'done' ? { fail: [], notTested: [] } : data.reportStatuses
      const failAcs = reportStatuses.fail
      const openAcs = failAcs.length > 0 || reportStatuses.notTested.length > 0
      const warnings = data.warnings.slice(0, 2)
      // Предупреждение про PROJECT.md не прячем за «ещё»: рядом с ним иконка.
      if (!warnings.some((warning) => warning.includes('PROJECT.md'))) {
        const projectWarning = data.warnings.find((warning) => warning.includes('PROJECT.md'))
        if (projectWarning !== undefined) warnings.push(projectWarning)
      }
      // Строка проверок — тоже предупреждение, но не вытесняет первые два.
      if (data.checks !== '') warnings.push(`${t('label.checks')}: ${data.checks}`)
      const shownWarnings = warnings.filter((warning) => data.warnings.includes(warning)).length
      const tone = stageTone(data.stage, stale === true || failAcs.length > 0)
      const shape = stageShape(data.stage)
      // Устаревшее одобрение и сбой опроса красят подписи гейтов в ошибку (FR-003).
      const approvalStale = data.warnings.some((warning) => warning.startsWith('одобрение устарело'))
      // Без активной спеки строка действий — только выбор: переключиться на
      // существующую спеку или создать новую. Командам стадии (build/accept/
      // status) без спеки нечего адресовать.
      const primary = hasSpec
        ? (data.stage === 'review' && openAcs ? (data.report !== '' ? 'report' : 'status') : (PRIMARY_BY_STAGE[data.stage] ?? 'status'))
        : 'newSpec'
      const actions = hasSpec
        ? [
          { key: 'session', label: t('action.session'), title: t('tip.session'), kind: 'session', disabled: options?.canStartSession !== true },
          { key: 'switch', label: t('action.switch'), title: t('tip.switch'), kind: 'picker' },
          { key: 'newSpec', label: t('action.newSpec'), title: t('tip.newSpec'), kind: 'input' },
          // Рычаг стадии draft — `plan` (FR-001 спеки 024), затем остальные команды.
          { key: 'plan', label: t('action.plan'), title: t('tip.plan'), line: '/dspec plan', kind: 'command' },
          { key: 'build', label: t('action.build'), title: t('tip.build'), line: '/dspec build', kind: 'command' },
          { key: 'accept', label: t('action.accept'), title: t('tip.accept'), line: '/dspec accept', kind: 'command' },
          { key: 'status', label: t('action.status'), title: t('tip.status'), line: '/dspec status', kind: 'command' },
          // Отвязать сессию от спеки, не удаляя спеку (FR-014); без спеки нечего отвязывать.
          { key: 'detach', label: t('action.detach'), title: t('tip.detach'), line: '/dspec detach', kind: 'command' },
        ]
        : [
          { key: 'switch', label: t('action.switch'), title: t('tip.switch'), kind: 'picker' },
          { key: 'newSpec', label: t('action.newSpec'), title: t('tip.newSpec'), kind: 'input' },
        ]
      if (hasSpec && data.report !== '') {
        // Кнопка кладёт в композер `@<файл>`, а не команду: подсказка называет именно эту строку.
        actions.push({ key: 'report', label: t('action.report'), title: t('tip.report').replace('@{report}', `@${data.report}`), line: `@${data.report}`, kind: 'command' })
      }
      if (hasSpec && data.stage === 'review' && openAcs) {
        const accept = actions.find((action) => action.key === 'accept')
        if (accept !== undefined) accept.disabled = true
      }
      return {
        header: {
          name: 'dspec',
          id: hasSpec ? specShort(data.spec) : '',
          // Стадия — ровно значение снимка; отдельного статуса в шапке нет.
          stage: hasSpec ? data.stage : '',
          tone,
          shape,
          hint: failAcs.length > 0
            ? `${t('dot.hint.fail')}: ${failAcs.join(', ')}`
            : (data.stage === 'review' && openAcs ? t('dot.hint.openAcs') : dotHint(tone, shape, t)),
          stale,
        },
        hasSpec,
        warnings: { items: warnings, more: Math.max(0, data.warnings.length - shownWarnings) },
        topic: data.topic,
        source: hasSpec ? data.source : '',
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
        picker: { specs: data.specs, empty: data.specs.length === 0, title: pageTitle('picker', t) },
        // Переключатель «обсуждение»: текущее состояние снимка и подсказка про CLI.
        discuss,
        // Раздел настроек (FR-001): ключ, значение, область, элемент управления.
        // Спека 025: параметры сгруппированы по назначению, у каждой — подсказка «ⓘ».
        settings: {
          label: t('label.settings'),
          title: pageTitle('settings', t),
          empty: data.settings.length === 0,
          items: settingsModel(data, t),
          // Группы формы в порядке первого ключа (AC-007): [{ key, label, items }].
          groups: settingsGroups(settingsModel(data, t)),
          // Без активной спеки запись идёт только в общий конфиг (AC-009).
          hasSpec,
          noSpec: hasSpec ? '' : t('settings.noSpec'),
        },
        pages: {
          names: PAGES,
          // Заголовки страниц: «Выбор спеки», «Новая спека», «Настройки».
          titles: { picker: pageTitle('picker', t), input: pageTitle('input', t), settings: pageTitle('settings', t) },
        },
        actions: actions.map((action) => ({ ...action, primary: action.key === primary })),
      }
    }

    /**
     * Позиция попапа от rect чипа: левый край по левому краю кнопки (FR-021),
     * low — над чипом с зазором 6 px. Ширина не больше preferredWidth (и не
     * больше окна минус 24 px), left зажат в [12, viewportWidth - width - 12].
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
      // Без left — к правому краю кнопки (минус ширина), а не к 0 окна.
      const triggerLeft = finite(source.left, triggerRight - width)
      // Левый край попапа по левому краю кнопки-триггера (FR-021/AC-035): не раскрытие влево.
      const left = Math.min(Math.max(triggerLeft, 12), maxLeft)
      const bottom = viewportHeight - triggerTop + 6
      const maxHeight = Math.max(0, Math.round(viewportHeight * 0.6))
      return { left, bottom, width, maxHeight }
    }

    /**
     * Координаты подсказки «ⓘ» от кнопки: карточка целиком в окне, с зазором
     * от кнопки, чтобы не перекрыть её; при нехватке места выбирается сторона
     * с большим запасом. Высота остаётся содержимому: maxHeight ограничен окном.
     */
    function tipPlacement({ button, viewport, width = TIP_WIDTH, height = 0 } = {}) {
      const gap = 6
      const margin = 8
      const b = button !== null && typeof button === 'object' ? button : {}
      const v = viewport !== null && typeof viewport === 'object' ? viewport : {}
      const num = (value, fallback) => (Number.isFinite(value) ? value : fallback)
      const vw = Math.max(0, num(v.width, 320))
      const vh = Math.max(0, num(v.height, 640))
      const w = Math.max(0, Math.min(num(width, TIP_WIDTH), vw - margin * 2))
      const h = Math.max(0, num(height, 0))
      const maxHeight = Math.max(0, vh - margin * 2)
      const left = Math.min(Math.max(num(b.left, vw / 2) + num(b.width, 0) / 2 - w / 2, margin), Math.max(margin, vw - w - margin))
      const topEdge = num(b.top, 0)
      const bottomEdge = num(b.bottom, topEdge)
      // Сначала под кнопкой; если не влезает — над ней, где места больше.
      const below = { top: bottomEdge + gap, room: vh - margin - (bottomEdge + gap) }
      const above = { top: topEdge - gap - h, room: topEdge - gap - margin }
      const fit = [below, above].find((side) => side.room >= h)
      const chosen = fit ?? (below.room >= above.room ? below : above)
      // Высота карточки ограничена запасом выбранной стороны, а не всем окном:
      // иначе на низком окне она перекрыла бы кнопку (AC-032).
      const budget = Math.max(0, Math.floor(Math.min(maxHeight, chosen.room)))
      const shownHeight = Math.min(h, budget)
      const rawTop = chosen === below ? bottomEdge + gap : topEdge - gap - shownHeight
      const top = Math.min(Math.max(rawTop, margin), Math.max(margin, vh - shownHeight - margin))
      return { position: 'fixed', left: Math.round(left), top: Math.round(top), width: Math.round(w), maxHeight: budget }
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
      // Настройки (FR-020/AC-034): один трек на всю внутреннюю ширину попапа.
      '.dspec-settings{display:grid;grid-template-columns:minmax(0,1fr);justify-content:start;align-items:start;box-sizing:border-box;min-width:0;max-width:100%}',
      '.dspec-popover-scroll{scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}',
      // Обводка тени — как у нативного меню в тёмной теме (gradient-shadow-text.css:25-27).
      '.dspec-popover{--dsw-elevation-stroke-color:var(--dsw-alias-border-l1)}',
      '.dspec-actions-row{display:flex;flex-wrap:wrap;gap:6px;width:100%}',
      // Линия под шапкой идёт от края до края попапа, без отступов popoverScroll.
      '.dspec-popover-head{margin:0 -18px;padding:0 18px 8px;border-bottom:1px solid var(--dsw-alias-border-l2)}',
      '.dspec-setting .dspec-info{border-radius:50%}',
      '.dspec-setting .dspec-info:hover,.dspec-setting .dspec-info:focus-visible{color:var(--dsw-alias-label-primary)}',
      '.dspec-setting .dspec-info:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      // Единые состояния всех элементов управления (FR-003).
      '.dspec-ctl{font-family:inherit;transition:background-color .12s,border-color .12s,color .12s}',
      '.dspec-ctl:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '@media (hover:hover){.dspec-ctl:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2)}}',
      '.dspec-ctl:not(:disabled):active{background:var(--dsw-alias-interactive-bg-active)}',
      '.dspec-ctl:disabled{opacity:.5;cursor:not-allowed}',
      '@media (hover:hover){.dspec-on:not(:disabled):hover{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);opacity:.9}}',
      '.dspec-link:not(:disabled):hover{color:var(--dsw-alias-label-primary)}',
      '.dspec-info:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.dspec-info:disabled{opacity:.5;cursor:not-allowed}',
    ].join('\n')

    const styles = {
      wrapper: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
      bar: {
        alignItems: 'center',
        background: 'transparent',
        borderRadius: 'var(--dsw-radius-sm)',
        border: 'none',
        color: 'var(--dsw-alias-label-secondary)',
        display: 'inline-flex',
        font: '12px/18px var(--dsw-font-family, ui-sans-serif, system-ui, sans-serif)',
        gap: '4px',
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
        // Одна и та же ширина на всех страницах: содержимое её не меняет (FR-015).
        width: `${POPOVER_WIDTH}px`,
        maxHeight: '64vh',
        boxSizing: 'border-box',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        // FR-021/AC-036: материал нативного меню выбора уровня доступа (MenuSurface,
        // app.asar → dsh-client-ui-primitives/src/client/MenuSurface.module.css:23-31).
        // Токены темы DSH (dsh-client-ui-theme/src/styles): design-platform.css:321/475 —
        // заливка меню rgba(252,253,254,.7) в светлой и rgba(48,49,54,.64) в тёмной;
        // gradient-shadow-text.css:22 — размытие меню; :25-27 — обводка тени в тёмной теме.
        background: 'var(--dsw-menu-surface-fill, var(--dsw-specific-menu))',
        backdropFilter: 'var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%))',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-xl)',
        boxShadow: 'var(--dsw-elevation-prominent)',
        color: 'var(--dsw-alias-label-primary)',
        font: '12px/1.5 var(--dsw-font-family, ui-sans-serif, system-ui, sans-serif)',
        padding: '6px',
        whiteSpace: 'normal',
      },
      // Внутренняя прокрутка с отступом на величину скругления: полоса не выходит за углы.
      popoverScroll: {
        overflowX: 'hidden',
        overflowY: 'auto',
        padding: '10px 12px',
        borderRadius: 'var(--dsw-radius-lg)',
        flex: '1 1 auto',
        minHeight: 0,
        boxSizing: 'border-box',
      },
      popoverHead: { alignItems: 'center', display: 'flex', gap: '8px', paddingBottom: '8px' },
      // Левая часть шапки усекается первой, подписи гейтов остаются целиком.
      headerText: {
        alignItems: 'center',
        display: 'flex',
        flex: '1 1 0',
        gap: '6px',
        minWidth: 0,
        overflow: 'hidden',
        whiteSpace: 'nowrap',
      },
      headerId: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' },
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
      // Строка данных (FR-017/AC-030): одна высота 32px, общий ритм и выравнивание по центру;
      // полоса прогресса и кнопка обсуждения вложены в value и строку не растягивают.
      row: {
        alignItems: 'center',
        boxSizing: 'border-box',
        display: 'grid',
        gap: '8px',
        gridTemplateColumns: 'minmax(92px, 38%) minmax(0, 1fr)',
        height: ROW_HEIGHT,
        lineHeight: '18px',
        minHeight: ROW_HEIGHT,
        padding: '0',
      },
      key: { alignItems: 'center', color: 'var(--dsw-alias-label-tertiary)', display: 'flex', fontSize: '11px', lineHeight: '18px', minWidth: 0 },
      value: {
        alignItems: 'center',
        color: 'var(--dsw-alias-label-primary)',
        display: 'flex',
        fontSize: '11px',
        fontVariantNumeric: 'tabular-nums',
        justifyContent: 'flex-end',
        lineHeight: '18px',
        minWidth: 0,
        overflow: 'hidden',
        textAlign: 'right',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      // Кнопка/текст в строке обсуждения не выше строки: 24px плюс поля внутри 32px.
      rowButton: { maxHeight: '28px', minHeight: '0' },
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
      actions: { display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '10px' },
      actionsRow: { display: 'flex', flexWrap: 'wrap', gap: '6px', width: '100%' },
      actionsSecondary: { display: 'flex', flexWrap: 'wrap', gap: '6px', width: '100%', paddingTop: '2px' },
      actionButton: { flex: '1 1 auto', minWidth: 0, justifyContent: 'center', textAlign: 'center' },
      // Заголовок блока кнопок: нижний регистр, приглушённый, отделяет группы (FR-012).
      actionLabel: {
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: '11px',
        fontWeight: 500,
        letterSpacing: '0.02em',
        marginBottom: '4px',
      },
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
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        maxWidth: '100%',
        minHeight: '24px',
        padding: '2px 6px',
        width: '100%',
        boxSizing: 'border-box',
      },
      button: {
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
        flex: '0 0 auto',
        font: 'inherit',
        minHeight: '28px',
        padding: '4px 10px',
        whiteSpace: 'nowrap',
      },
      buttonPrimary: {
        background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
        color: 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-1))',
        borderRadius: 'var(--dsw-radius-md)',
        cursor: 'pointer',
        flex: '0 0 auto',
        font: 'inherit',
        minHeight: '28px',
        padding: '4px 10px',
        whiteSpace: 'nowrap',
      },
      warn: { color: 'var(--dsw-alias-state-warn-primary)', marginTop: '6px' },      error: { color: 'var(--dsw-alias-state-error-primary)', marginTop: '6px' },
      checks: { color: 'var(--dsw-alias-state-warn-primary)' },
      // Область действия на карточке: «спека», «общее» или «умолчание».
      scope: { color: 'var(--dsw-alias-label-tertiary)', fontSize: '11px', whiteSpace: 'nowrap' },
      // Шапка страницы попапа (FR-018/AC-031): под линией popoverHead и над контентом
      // одинаковый зазор 10px; кнопка «Назад» не касается линии и не перекрывает её.
      pageHead: { alignItems: 'center', display: 'flex', gap: '6px', marginBottom: '10px', marginTop: '10px', padding: '0 2px' },
      pageTitle: {
        color: 'var(--dsw-alias-label-primary)',
        flex: '1 1 auto',
        fontWeight: 600,
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      // Шестерёнка в шапке попапа: та же кнопка закрытия, но без автоотступа.
      gear: {
        background: 'transparent',
        border: 'none',
        color: 'inherit',
        cursor: 'pointer',
        font: 'inherit',
        lineHeight: 1,
        padding: '0 2px',
      },
      page: { display: 'flex', flexDirection: 'column', gap: '6px' },
      // Внутренняя колонка настроек: ширина ограничена шириной попапа.
      settingsPage: { boxSizing: 'border-box', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px', justifyContent: 'start', alignItems: 'start', minWidth: 0, maxWidth: '100%', width: '100%' },
      settingsColumn: { boxSizing: 'border-box', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '4px', minWidth: 0, width: '100%' },
      // Длинные слова не выходят за колонку и не расширяют попап.
      // FR-022: название с «ⓘ» и выбранное значение — в одной строке; второй столбец по ширине контрола.
      settingsRow: {
        alignItems: 'center',
        boxSizing: 'border-box',
        display: 'grid',
        fontSize: '12px',
        gap: '4px 8px',
        gridTemplateColumns: 'minmax(0, 1fr) auto',
        minWidth: 0,
        overflowWrap: 'anywhere',
        padding: '5px 0',
        width: '100%',
      },
      settingsGroup: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 },
      settingsGroupSeparator: {
        borderTop: '1px solid var(--dsw-alias-separator-primary, var(--dsw-alias-border-l2))',
        marginTop: '4px',
        paddingTop: '10px',
      },
      settingsGroupTitle: {
        alignItems: 'baseline',
        color: 'var(--dsw-alias-label-secondary)',
        display: 'flex',
        fontSize: '11px',
        fontWeight: 600,
        gap: '5px',
        padding: '0 0 4px',
      },
      settingsCount: { fontWeight: 400, opacity: 0.8 },
      cardHead: { alignItems: 'center', display: 'flex', gap: '4px', minWidth: 0 },
      cardTitle: {
        color: 'var(--dsw-alias-label-primary)',
        flex: '0 1 auto',
        fontWeight: 500,
        minWidth: 0,
        overflowWrap: 'anywhere',
        whiteSpace: 'normal',
      },
      // Контрол не шире своей ячейки: длинный select не выходит за пределы попапа.
      controlCell: { alignItems: 'center', display: 'flex', justifyContent: 'flex-end', minWidth: 0, maxWidth: '100%', width: 'auto' },
      cardFoot: {
        alignItems: 'center',
        color: 'var(--dsw-alias-label-tertiary)',
        display: 'flex',
        flexWrap: 'wrap',
        fontSize: '11px',
        gap: '4px 8px',
        gridColumn: '1 / -1',
        minWidth: 0,
      },
      // Вторичное действие — приглушённый текст-кнопка, не мешает чтению.
      linkButton: {
        alignItems: 'center',
        background: 'transparent',
        border: 'none',
        borderRadius: 'var(--dsw-radius-sm)',
        color: 'var(--dsw-alias-label-secondary)',
        cursor: 'pointer',
        display: 'inline-flex',
        font: 'inherit',
        minHeight: '24px',
        padding: '0 2px',
      },
      // «ⓘ»: кнопка-иконка 14×14 в поле 24×24, открывает карточку по наведению и по фокусу.
      infoButton: {
        flexShrink: 0,
        alignItems: 'center',
        background: 'transparent',
        border: 'none',
        borderRadius: '50%',
        color: 'var(--dsw-alias-label-tertiary)',
        cursor: 'help',
        display: 'inline-flex',
        flex: '0 0 auto',
        fontSize: '12px',
        height: '24px',
        justifyContent: 'center',
        lineHeight: '24px',
        minHeight: '24px',
        padding: 0,
        textAlign: 'center',
        width: '24px',
      },
      // Карточка подсказки: портал в document.body, fixed от кнопки, поверх попапа.
      infoCard: {
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-lg)',
        boxSizing: 'border-box',
        boxShadow: 'var(--dsw-elevation-prominent)',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: '12px',
        lineHeight: '1.5',
        // Ширина приходит из tipPlacement (TIP_WIDTH = 320, в узком окне — до 280): обычный перенос
        // по словам; anywhere — только для слов длиннее строки (AC-032, FR-019).
        overflowWrap: 'anywhere',
        overflowY: 'auto',
        padding: '12px 14px',
        position: 'fixed',
        whiteSpace: 'normal',
        zIndex: 40,
      },
      // Описание параметра — обычный абзац: заливка/рамка не нужны, line-height 1.5.
      infoPurpose: { color: 'var(--dsw-alias-label-primary)', margin: '0', overflowWrap: 'break-word', wordBreak: 'normal' },
      // Список опций: значение — выделенная колонка (code), пояснение — справа от него.
      infoList: { display: 'flex', flexDirection: 'column', gap: '6px', listStyle: 'none', margin: '10px 0 0', padding: '0' },
      infoItem: { alignItems: 'baseline', columnGap: '8px', display: 'grid', gridTemplateColumns: 'max-content minmax(0, 1fr)', rowGap: '2px' },
      infoCode: {
        background: 'var(--dsw-alias-bg-layer-2)',
        borderRadius: 'var(--dsw-radius-sm)',
        color: 'var(--dsw-alias-label-primary)',
        fontFamily: 'var(--dsw-font-family-mono, ui-monospace, monospace)',
        fontSize: '11px',
        fontWeight: 600,
        justifySelf: 'start',
        padding: '1px 5px',
        whiteSpace: 'nowrap',
      },
      infoText: { lineHeight: '1.45', minWidth: 0, overflowWrap: 'break-word' },
      // «Хранится: …» — отдельная строка после списка, с отступом и разделителем.
      infoStorage: {
        borderTop: '1px solid var(--dsw-alias-border-l1)',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: '11px',
        marginTop: '10px',
        paddingTop: '8px',
      },
      select: {
        background: 'var(--dsw-alias-bg-layer-2)',
        boxSizing: 'border-box',
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md)',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
        font: 'inherit',
        minHeight: '28px',
        // 120px: длинное значение не выдавливает название в 296px; короткое список занимает по содержимому.
        maxWidth: 'min(120px, 100%)',
        padding: '3px 8px',
        width: '100%',
      },
      // Сегменты: кнопки-варианты, активный подсвечен заливкой.
      segments: { display: 'flex', gap: '2px', flexWrap: 'wrap' },
      segment: {
        alignItems: 'center',
        background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-md)',
        color: 'var(--dsw-alias-label-secondary)',
        cursor: 'pointer',
        display: 'inline-flex',
        flex: '0 0 auto',
        font: 'inherit',
        justifyContent: 'center',
        minHeight: '24px',
        padding: '0 8px',
      },
      segmentActive: {
        alignItems: 'center',
        background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
        borderRadius: 'var(--dsw-radius-md)',
        color: 'var(--dsw-alias-label-primary-foreground, var(--dsw-alias-bg-layer-1))',
        cursor: 'pointer',
        display: 'inline-flex',
        flex: '0 0 auto',
        font: 'inherit',
        justifyContent: 'center',
        minHeight: '24px',
        padding: '0 8px',
      },
      // Поле с шагом: «−» [значение] «+», без кнопки «ок».
      stepper: { alignItems: 'center', display: 'flex', gap: '2px', maxWidth: '100%' },
      stepButton: {
        background: 'var(--dsw-alias-bg-layer-1)',
        boxSizing: 'border-box',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-md)',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
        flex: '0 0 auto',
        font: 'inherit',
        lineHeight: '22px',
        minHeight: '24px',
        minWidth: '24px',
        padding: '0 4px',
        textAlign: 'center',
      },
      stepInput: {
        background: 'var(--dsw-alias-bg-layer-1)',
        boxSizing: 'border-box',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: 'var(--dsw-radius-md)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        minHeight: '24px',
        padding: '0 4px',
        textAlign: 'center',
        width: '44px',
      },
    }

    const TONE_COLOR = {
      neutral: 'var(--dsw-alias-label-tertiary)',
      warn: 'var(--dsw-alias-state-warn-primary)',
      active: 'var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary))',
      ok: 'var(--dsw-alias-state-success-primary, var(--dsw-alias-brand-primary))',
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
     * Подсказка информации: кнопка-иконка с `aria-describedby`, карточка в
     * портале по наведению/фокусу. Без нативного `title` — он перекрывал бы
     * карточку. Текст типовой: назначение, список значений с пояснениями, хранение.
     */
    function InfoTip({ id, tip, label, t }) {
      const [open, setOpen] = React.useState(false)
      const [hovered, setHovered] = React.useState(false)
      const [focused, setFocused] = React.useState(false)
      const [place, setPlace] = React.useState(null)
      const buttonRef = React.useRef(null)
      const cardRef = React.useRef(null)
      const leaveTimer = React.useRef(null)
      const tipId = `${id}-tip`
      // Карточка видна, пока курсор на «ⓘ» или на самой карточке, либо пока
      // фокус с клавиатуры на «ⓘ»: уход курсора и блюр закрывают её.
      const shown = hovered || focused
      const hide = () => { setHovered(false); setFocused(false); setOpen(false); setPlace(null) }
      const cancelLeave = () => {
        if (leaveTimer.current !== null) {
          clearTimeout(leaveTimer.current)
          leaveTimer.current = null
        }
      }
      // Зазор между «ⓘ» и карточкой: уход с кнопки закрывает подсказку не сразу,
      // чтобы курсор успел перейти на карточку в портале.
      const scheduleLeave = () => {
        cancelLeave()
        leaveTimer.current = setTimeout(() => {
          leaveTimer.current = null
          setHovered(false)
          if (!focused) setOpen(false)
        }, 160)
      }
      // Карточка в портале: координаты от кнопки в координатах окна. Высота
      // берётся у самой карточки, чтобы влезть целиком, а не прокручиваться.
      const measure = () => {
        const button = buttonRef.current?.getBoundingClientRect?.()
        if (button === null || button === undefined) return
        const viewport = { width: window.innerWidth, height: window.innerHeight }
        // Ширина подсказки: 320px, но не шире окна минус поля 8px с каждой стороны (AC-032).
        const width = Math.max(0, Math.min(TIP_WIDTH, viewport.width - 16))
        const card = cardRef.current
        if (card !== null && card !== undefined) card.style.width = `${width}px`
        const height = card?.getBoundingClientRect?.().height ?? 0
        setPlace(tipPlacement({ button, viewport, width, height }))
      }
      React.useEffect(() => {
        if (!shown) return undefined
        measure()
        if (typeof window === 'undefined') return undefined
        // Прокрутка любого контейнера и смена размера окна: карточка прячется,
        // чтобы не остаться над чужим местом. Escape — раньше страницы.
        const onScroll = () => hide()
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault?.()
          event.stopPropagation?.()
          hide()
        }
        window.addEventListener('resize', onScroll)
        window.addEventListener('scroll', onScroll, true)
        document.addEventListener('keydown', onKey, true)
        return () => {
          cancelLeave()
          window.removeEventListener('resize', onScroll)
          window.removeEventListener('scroll', onScroll, true)
          document.removeEventListener('keydown', onKey, true)
        }
      }, [shown])
      const values = Array.isArray(tip?.values) ? tip.values : []
      const card = shown
        ? h('div', {
          ref: cardRef,
          id: tipId,
          role: 'tooltip',
          // Пока координат нет, карточка не видна: без кадра в левом верхнем углу.
          style: place === null ? { ...styles.infoCard, visibility: 'hidden' } : { ...styles.infoCard, ...place },
          onMouseEnter: () => { cancelLeave(); setHovered(true); setOpen(true) },
          onMouseLeave: () => { scheduleLeave() },
        },
        h('p', { style: styles.infoPurpose }, tip?.purpose ?? ''),
        values.length > 0
          ? h('ul', { style: styles.infoList },
            ...values.map((row) => h('li', { key: row.value, style: styles.infoItem },
              h('code', { style: styles.infoCode }, row.value),
              row.text === '' ? null : h('span', { style: styles.infoText }, row.text))))
          : null,
        tip?.storage === undefined || tip.storage === '' ? null : h('div', { style: styles.infoStorage }, tip.storage))
        : null
      return h('span', {
        style: { position: 'relative', display: 'inline-flex', flex: '0 0 auto' },
        onMouseEnter: () => { cancelLeave(); setHovered(true); setOpen(true) },
        onMouseLeave: () => { scheduleLeave() },
      },
      h('button', {
        ref: buttonRef,
        type: 'button',
        className: 'dspec-info dspec-ctl',
        style: styles.infoButton,
        'aria-label': label,
        'aria-describedby': shown ? tipId : undefined,
        'aria-expanded': shown,
        onFocus: () => { setFocused(true); setOpen(true) },
        onBlur: () => { setFocused(false); if (!hovered) setOpen(false) },
        onKeyDown: (event) => {
          if (event.key !== 'Escape') return
          // Esc сначала закрывает подсказку, потом отдаётся странице (AC-013).
          event.stopPropagation?.()
          setHovered(false)
          setFocused(false)
          setOpen(false)
        },
        onClick: hide,
      },
      h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': true,
        style: { display: 'block' },
      },
      h('circle', { cx: 8, cy: 8, r: 6.25, stroke: 'currentColor', strokeWidth: 1.25 }),
      h('path', { d: 'M8 7.2v3.3M8 5.1v.1', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))),
      shown || open
        ? (typeof document === 'undefined' || document.body === null || document.body === undefined
          ? card
          : createPortal(card, document.body))
        : null)
    }

    /** Кнопка-тумблер карточки: два значения, активное помечено `aria-pressed`. */
    function ToggleControl({ item, t, run }) {
      const on = item.value === item.next
      return h('button', {
        type: 'button',
        role: 'switch',
        className: on ? 'dspec-ctl dspec-toggle dspec-on' : 'dspec-ctl dspec-toggle',
        style: on ? styles.buttonPrimary : styles.button,
        disabled: item.disabled,
        'aria-checked': on,
        title: item.tips.toggle,
        'aria-label': `${item.label}: ${t('settings.toggle')}`,
        onClick: () => run(item.line(item.next)),
      }, item.value)
    }

    /** Сегменты: 2–4 варианта кнопками, активный подсвечен (AC-008). */
    function SegmentsControl({ item, run }) {
      return h('span', { style: styles.segments, role: 'group', 'aria-label': item.title },
        ...item.allowed.map((option) => h('button', {
          key: option,
          type: 'button',
          className: option === item.value ? 'dspec-ctl dspec-seg dspec-on' : 'dspec-ctl dspec-seg',
          style: option === item.value ? styles.segmentActive : styles.segment,
          disabled: item.disabled,
          'aria-pressed': option === item.value,
          'aria-label': `${item.label}: ${option}`,
          title: item.tips.option(option),
          onClick: () => {
            if (option === item.value) return
            run(item.line(option))
          },
        }, option)))
    }

    /**
     * Поле с шагом (AC-008): «−» [значение] «+», применение по «+/−» и по
     * `Enter`; отдельной кнопки «ок» больше нет (FR-003). Значение
     * пересчитывается в уме: `${number}` — команда, хост проверит диапазон.
     */
    function StepperControl({ item, t, run }) {
      const [typed, setTyped] = React.useState(null)
      const shown = typed === null ? item.value : typed
      const apply = (value) => {
        const text = String(value ?? '').trim()
        if (text === '') return
        run(item.line(text))
        setTyped(null)
      }
      const shift = (delta) => {
        const base = Number(typed ?? item.value)
        if (!Number.isFinite(base)) return
        apply(String(base + delta * item.step))
      }
      return h('span', { style: styles.stepper },
        h('button', {
          type: 'button',
          className: 'dspec-ctl dspec-step',
          style: styles.stepButton,
          disabled: item.disabled,
          'aria-label': `${item.label}: ${t('settings.decrease')}`,
          title: item.tips.decrease,
          onClick: () => shift(-1),
        }, '−'),
        h('input', {
          type: 'number',
          step: item.step,
          value: shown,
          disabled: item.disabled,
          className: 'dspec-ctl dspec-input dspec-step-input',
          style: styles.stepInput,
          'aria-label': item.label,
          title: item.tips.fieldNote,
          onChange: (event) => setTyped(event.target.value),
          onKeyDown: (event) => {
            if (event.key !== 'Enter') return
            event.preventDefault?.()
            apply(event.target.value)
          },
        }),
        h('button', {
          type: 'button',
          className: 'dspec-ctl dspec-step',
          style: styles.stepButton,
          disabled: item.disabled,
          'aria-label': `${item.label}: ${t('settings.increase')}`,
          title: item.tips.increase,
          onClick: () => shift(1),
        }, '+'))
    }

    /** Поле списка (`roles`): текст через запятую, применение по `Enter`. */
    function TextControl({ item, t, run }) {
      const [typed, setTyped] = React.useState(null)
      const apply = (value) => {
        const text = String(value ?? '').trim()
        if (text === '') return
        run(item.line(text))
      }
      return h('input', {
        type: 'text',
          value: typed === null ? item.value : typed,
          disabled: item.disabled,
        title: item.tips.fieldNote,
          className: 'dspec-ctl dspec-input',
          style: { ...styles.input, boxSizing: 'border-box', maxWidth: '100%', padding: '1px 4px' },
          'aria-label': item.label,
        onChange: (event) => setTyped(event.target.value),
        onKeyDown: (event) => {
          if (event.key !== 'Enter') return
          event.preventDefault?.()
          apply(event.target.value)
        },
      })
    }

    /** Выпадающий список значения: первым идёт «По умолчанию (…)» / «Глобальное (…)». */
    function SelectControl({ item, t, run }) {
      const selected = item.scope === 'spec' ? item.value : '__inherit__'
      const onChange = (event) => {
        const next = event.target.value
        if (next === '__inherit__') {
          if (item.scope === 'spec' && item.resettable) run(item.resetLine)
          return
        }
        if (item.scope === 'spec' && next === item.value) return
        run(item.line(next))
      }
      return h('select', {
        className: 'dspec-ctl dspec-select',
        style: styles.select,
        value: selected,
        disabled: item.disabled,
        title: item.tips.select,
        'aria-label': item.label,
        onChange,
      },
      h('option', { value: '__inherit__' }, item.inheritLabel),
      ...item.allowed.map((option) => h('option', { key: option, value: option }, option)))
    }

    /**
     * Строка настройки: название с иконкой-подсказкой, контрол и вторичное
     * действие «Сохранить глобально». Значение уходит командой `/dspec settings …`.
     */
    function SettingCard({ item, t, run }) {
      const control = item.control === 'select'
        ? h(SelectControl, { item, t, run })
        : item.control === 'number'
          ? h(StepperControl, { item, t, run })
          : h(TextControl, { item, t, run })
      return h('div', { key: item.key, className: 'dspec-setting', style: styles.settingsRow },
        h('div', { style: styles.cardHead },
          // Название — по ширине текста и не тянется: «ⓘ» примыкает сразу за ним, лишнее место остаётся справа.
          h('span', { style: styles.cardTitle, title: item.label }, item.label),
          h(InfoTip, {
            id: `dspec-set-${item.key}`,
            tip: item.tip,
            label: `${t('settings.info')}: ${item.label}`,
            t,
          })),
        h('div', { style: styles.controlCell }, control),
        h('div', { style: styles.cardFoot },
          // Область действия — подпись второй строки: спека, общее, умолчание.
          h('span', { style: styles.scope, title: item.hint }, item.scopeLabel),
          // Значение для всех спек: пишется в `.dspec/config.json`.
          item.scope === 'common'
            ? null
            : h('button', {
              type: 'button',
              className: 'dspec-link dspec-ctl',
              style: styles.linkButton,
              title: item.tips.saveCommon,
              'aria-label': `${t('settings.makeCommon')}: ${item.title}`,
              onClick: () => run(item.commonLine(item.value)),
            }, t('settings.makeCommon'))))
    }

    /**
     * Страница настроек (спека 025, FR-001, FR-003): параметры карточками в
     * группах по назначению. Шапку «назад · Настройки» рисует страница попапа,
     * блока данных спеки, сессии и предупреждений здесь нет (AC-002).
     */

    function SettingsPage({ model, t, run }) {
      const groups = Array.isArray(model.groups) ? model.groups : []
      // Спека 027 (FR-002): заголовок группы с числом настроек — только когда
      // групп больше одной; заголовок групп и есть навигация.
      const many = groups.length > 1
      const body = model.empty
        ? h('div', { key: 'settings-empty', style: styles.groupTitle }, t('settings.empty'))
        : groups.map((group, index) => h('div', {
          key: group.key,
          className: 'dspec-settings-group',
          style: index > 0 ? { ...styles.settingsGroup, ...styles.settingsGroupSeparator } : styles.settingsGroup,
        },
          many
            ? h('div', { key: 'title', style: styles.settingsGroupTitle },
              h('span', { title: group.label }, group.label),
              h('span', { style: styles.settingsCount }, String(group.items.length)))
            : null,
          ...group.items.map((item) => h(SettingCard, { key: item.key, item, t, run }))))
      const content = h('div', { key: 'settings-cards', style: styles.settingsColumn }, ...body)
      const column = h('div', { className: 'dspec-settings', style: styles.settingsPage }, content,
        model.hasSpec ? null : h('div', { style: { ...styles.cardFoot, padding: '0', width: '100%' } }, model.noSpec))
      return h('div', { key: 'settings-page', style: styles.page }, column)
    }

    /**
     * Попап: шапка с шестерёнкой, страница и её содержимое.
     *
     * Спека 025 (FR-001, FR-002): у попапа четыре страницы — `actions` (список
     * действий с данными спеки), `picker` (выбор спеки), `input` (новая спека)
     * и `settings` (настройки). На страницах рисуется только их содержимое и
     * общая шапка «назад · заголовок»; блоки спеки, сессии, предупреждений и
     * обсуждения остаются в списке действий.
     */
    function Popover({ model, view, t, act, run, close, placement, popoverRef, refresh, toggleDiscuss, discussError, page = 'actions', setPage = () => {} }) {
      // Страница попапа приходит сверху: Escape в SpecBar закрывает её первой.
      const [draft, setDraft] = React.useState('')
      const backRef = React.useRef(null)
      // Открытие страницы ставит фокус на «назад»: выход всегда под рукой.
      React.useEffect(() => {
        if (page === 'actions') return
        backRef.current?.focus?.()
      }, [page])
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
        if (model.source !== '') {
          facts.push(h(Row, {
            key: 'task',
            name: t('label.task'),
            value: h('a', {
              href: model.source,
              target: '_blank',
              rel: 'noopener noreferrer',
              title: model.source,
              style: { color: 'inherit', textDecoration: 'underline', display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'bottom' },
            }, model.source),
            title: model.source,
          }))
        }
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
          h('span', { style: styles.value },
            h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' } }, discuss.text),
            h('button', {
              type: 'button',
              className: discuss.pressed ? 'dspec-ctl dspec-on dspec-discuss' : 'dspec-ctl dspec-discuss',
              style: { ...(discuss.pressed ? styles.buttonPrimary : styles.button), ...styles.rowButton },
              disabled: discuss.disabled,
              'aria-pressed': discuss.pressed,
              title: discuss.title,
              'aria-label': discuss.title,
              onClick: () => toggleDiscuss(),
            }, discuss.label))))
        sections.push(h('div', { key: 'facts', style: styles.group }, ...facts))
      }
      // Настройки больше не живут в списке действий: их страница — за
      // шестерёнкой в шапке (спека 025, AC-001, AC-002).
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
      // Действие ряда: страницы попапа раскрываются внутри него (FR-002).
      const chooseAction = (action) => {
        if (action.kind === 'picker') {
          // Список спек мог устареть за цикл опроса: обновляем перед показом.
          refresh?.()
          setPage('picker')
          return
        }
        if (action.kind === 'input') {
          refresh?.()
          setPage('input')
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
      // «Назад» — первая кнопка шапки страницы; фокус при открытии страницы
      // ставится на неё, чтобы клавиатура не искала выход по попапу (FR-001).
      const back = h('button', {
        ref: backRef,
        type: 'button',
        style: styles.button,
        'aria-label': t('settings.back'),
        title: t('tip.back'),
        onClick: () => setPage('actions'),
      }, `← ${t('settings.back')}`)
      // Шапка страницы: «назад · заголовок». Список действий — без заголовка.
      const pageHead = h('div', { key: 'page-head', style: styles.pageHead },
        back,
        h('span', { style: styles.pageTitle }, pageTitle(page, t)))
      // Содержимое страницы: только своё (AC-002, AC-004, AC-005).
      const pageBody = page === 'picker'
        ? h('div', { style: styles.page },
          model.picker.empty
            ? h('div', { style: styles.groupTitle }, t('label.empty'))
            : h('div', { style: styles.pickerList }, ...model.picker.specs.map((spec) => h('button', {
              key: spec.id,
              type: 'button',
              style: styles.pickerRow,
              // Правая часть показывает id, topic и stage: для незрячих номер всегда назван.
              title: `${t('tip.switchSpec')}: ${spec.id} — ${spec.topic === '' ? t('label.empty') : spec.topic} (${spec.stage === '' ? t('label.empty') : spec.stage})`,
              'aria-label': `${t('tip.switchSpec')}: ${spec.id} — ${spec.topic === '' ? t('label.empty') : spec.topic} (${spec.stage === '' ? t('label.empty') : spec.stage})`,
              onClick: () => chooseSpec(spec),
            },
            h('span', { style: styles.pickerId }, spec.id),
            h('span', { style: styles.pickerTopic, title: spec.topic }, ` · ${spec.topic === '' ? t('label.empty') : spec.topic}`),
            h('span', { style: styles.pickerStage }, ` · ${spec.stage === '' ? t('label.empty') : spec.stage}`)))))
        : page === 'input'
          ? h('div', { style: styles.page },
            h('label', { style: styles.inputLabel, htmlFor: 'dspec-new-spec' }, t('prompt.newSpec')),
              h('input', {
                id: 'dspec-new-spec',
                type: 'text',
                autoFocus: true,
                value: draft,
                style: styles.input,
                'aria-label': t('prompt.newSpec'),
                title: t('tip.createSpec'),
                onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter') return
                event.preventDefault?.()
                submitNewSpec()
              },
            }),
            h('div', { style: styles.actionsRow },
              h('button', {
                type: 'button',
                style: styles.buttonPrimary,
                disabled: draft.trim() === '',
                title: t('tip.createSpec'),
                'aria-label': t('tip.createSpec'),
                onClick: () => submitNewSpec(),
              }, t('action.newSpec'))))
          : page === 'settings'
            ? h(SettingsPage, { model: model.settings, t, run })
            : null
      // Ряд действий: только у списка действий, на страницах его нет (AC-004).
      // Два ряда: движение спеки (plan → build → accept) и дополнительные действия.
      const movementKeys = ['plan', 'build', 'accept']
      const movementActions = model.actions.filter((action) => movementKeys.includes(action.key))
      const extraActions = model.actions.filter((action) => !movementKeys.includes(action.key))
      // Простой нативный тултип (FR-014): полная команда и краткое назначение.
      const actionButton = (action) => {
        const tip = action.title ?? (action.line === undefined ? action.label : `${action.line} — ${action.label}`)
        return h('button', {
          key: action.key,
          type: 'button',
          className: action.primary ? 'dspec-ctl dspec-on dspec-action' : 'dspec-ctl dspec-action',
          style: {
            ...(action.primary ? styles.buttonPrimary : styles.button),
            ...styles.actionButton,
          },
          disabled: action.disabled === true,
          title: tip,
          'aria-label': tip,
          onClick: () => chooseAction(action),
        }, action.label)
      }
      const actionArea = page === 'actions'
        ? h('div', { key: 'actions', style: styles.actions },
          movementActions.length > 0
            ? h('div', { key: 'movement', className: 'dspec-actions-block' },
              h('div', { key: 'label', style: styles.actionLabel }, t('actions.movement')),
              h('div', { key: 'row', className: 'dspec-actions-row', style: styles.actionsRow },
                ...movementActions.map(actionButton)))
            : null,
          extraActions.length > 0
            ? h('div', { key: 'extra', className: 'dspec-actions-block' },
              h('div', { key: 'label', style: styles.actionLabel }, t('actions.more')),
              h('div', { key: 'row', className: 'dspec-actions-row dspec-actions-secondary', style: styles.actionsSecondary },
                ...extraActions.map(actionButton)))
            : null)
        : null
      // Список действий: строка сессии, сводка, предупреждения и ряд кнопок.
      // На страницах этих блоков нет вовсе — страница выбирается до их
      // отрисовки, а не прячется стилями (FR-002, AC-002, AC-004).
      // AC-020: строка сессии — сразу под заголовком, выше всех разделов.
      const sessionRow = h('div', { key: 'session-row', style: styles.group },
        h(Row, {
          name: model.session.label,
          value: model.session.value,
          title: model.session.value,
        }))
      const actionsBody = h('div', { key: 'actions-body', style: { display: 'contents' } },
        sessionRow,
        ...sections)
      const element = h('div', {
        ref: popoverRef,
        className: 'dspec-popover',
        'data-menu-material': 'translucent',
        role: 'dialog',
        'aria-label': 'dspec',
        style: placement === null || placement === undefined
          ? styles.popover
          : { ...styles.popover, ...placement },
      },
      h('div', { ref: popoverRef, className: 'dspec-popover-scroll', style: styles.popoverScroll },
      h('div', { className: 'dspec-popover-head', style: styles.popoverHead },
        // Шестерёнка — первая в шапке попапа: единственный вход в настройки
        // (AC-001). На странице настроек она показывает, что страница открыта.
        h('button', {
          type: 'button',
          className: 'dspec-gear',
          style: styles.gear,
          'aria-label': t('action.settings'),
          'aria-pressed': page === 'settings',
          title: t('tip.gear'),
          onClick: () => setPage(page === 'settings' ? 'actions' : 'settings'),
        }, '⚙'),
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
          h('span', { style: styles.headerId }, model.header.id === '' ? t('collapsed.none') : `· ${model.header.id}`),
          model.header.stage !== '' ? h('span', null, `· ${model.header.stage}`) : null),
        // Гейты — жирные подписи с цветом по состоянию, без кружков и галочек.
        h('div', { style: styles.headerGates },
          ...model.gates.map((gate) => h('span', {
            key: gate.key,
            style: { ...styles.gateLabel, color: TONE_COLOR[gate.tone] },
            title: gate.title,
            'aria-label': gate.title,
          }, gate.label))),
        h('button', { type: 'button', style: styles.close, 'aria-label': t('action.close'), title: t('tip.close'), onClick: close }, '×')),
      // Список действий — его тело и ряд кнопок; страница — шапка и только
      // своё содержимое: выбранный вариант рисуется целиком, без смеси (FR-002).
      page === 'actions' ? actionsBody : pageHead,
      page === 'actions' ? actionArea : pageBody))
      // Композер — containing block для fixed-потомков, поэтому вне document.body
      // fixed-попап позиционируется от композера и может вылезти за окно.
      if (typeof document === 'undefined' || document.body === null || document.body === undefined) return element
      return createPortal(element, document.body)
    }

    /** Панель: свёрнутая строка, попап над композером. */
    function SpecBar({ sessionId, inputActions, t, uiWorkspace }) {
      const [open, setOpen] = React.useState(false)
      // Страница попапа живёт здесь, а не в Popover: Escape в SpecBar должен
      // сначала закрыть страницу, потом попап (спека 025, FR-001).
      const [page, setPage] = React.useState('actions')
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
          preferredWidth: POPOVER_WIDTH,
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
          if (event.key !== 'Escape') return
          // Сначала страница, потом попап (спека 025, FR-001): на странице
          // Escape возвращает к списку действий и не закрывает попап, иначе
          // пользователь теряет контекст. Карточка подсказки «ⓘ» гасит свой
          // Escape сама (stopPropagation) и до попапа не доходит.
          if (page !== 'actions') {
            event.preventDefault?.()
            setPage('actions')
            return
          }
          setOpen(false)
          headRef.current?.focus()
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
      }, [open, page])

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
      }, [open, page])

      const model = popoverModel(view.payload, t, view.stale, {
        canStartSession: typeof uiWorkspace?.startSession === 'function',
      })
      const level = barLevel(width)
      const line = summaryText(view.payload, t, view.stale, level)
      // FR-006/AC-016: в компактном чипе только номер, а полная тема и прогресс
      // остаются в title/aria-label.
      const hintParts = [
        line,
        model.topic,
        model.progress === null ? '' : `${t('label.progress')} ${model.progress.text}`,
      ].filter((part) => part !== '')
      const chipHint = hintParts.length === 0 ? t('collapsed.hint') : `${t('collapsed.hint')}: ${hintParts.join(' · ')}`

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
            'aria-label': chipHint,
            'aria-expanded': open,
            'aria-haspopup': 'dialog',
            title: chipHint,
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
          h('span', { style: styles.summary }, model.header.id === '' ? 'dspec' : model.header.id))),
        open ? h(Popover, { model, view, t, act, run, close, placement, popoverRef, refresh: scheduleReload, toggleDiscuss, discussError, page, setPage }) : null)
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
        // FR-005: нативный список подкоманд при голом /dspec, как у ponytail.
        // Без сервиса подсказок или выполнения команд регистрация пропускается.
        ctx.inject(['commandUi', 'remote', 'remote.commands'], (services) => {
          const commandUi = services.commandUi
          const remote = services.remote
          const commands = remote?.commands
          if (commandUi === null || typeof commandUi?.decorate !== 'function' || commands === null || typeof commands?.execute !== 'function') return
          ctx.effect(() => {
            const dispose = commandUi.decorate({
              name: 'dspec',
              available: () => true,
              ui: {
                kind: 'popupSelect',
                options: async () => subcommandOptions(t),
                onSelect: async (option, session) => {
                  if (!SUBCOMMANDS.includes(option?.id)) throw new Error('Unknown dspec subcommand')
                  const result = await commands.execute(session.sessionId, `/dspec ${option.id}`, [])
                  if (result && result.ok === false) {
                    throw new Error(typeof result.error === 'string' && result.error !== '' ? result.error : 'dspec command failed')
                  }
                },
              },
            })
            return () => {
              if (typeof dispose === 'function') dispose()
            }
          }, 'dspec-command-hints')
        })
        // uiWorkspace: кнопка «сессия» открывает новую пустую сессию DSH.
        const workspace = ctx.get('uiWorkspace')
        // Замыкание: t доступен компоненту без лишних props слота.
        const Panel = (props) => h(SpecBar, { ...props, t, uiWorkspace: workspace })
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left',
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
        settingsGroups,
        popoverPlacement,
        tipPlacement,
        pickLatest,
        postOpinions,
        discussCliLine,
        discussFailure,
        safeHttpUrl,
        WIDTH_THRESHOLDS,
        POPOVER_WIDTH,
        SETTINGS_POPOVER_WIDTH,
        TIP_WIDTH,
        ROW_HEIGHT,
        SUBCOMMANDS,
        subcommandOptions,
        styles,
        panelCss,
        SettingCard,
        dictionaries: { ru, en },
      },
    }
  },
})
