# dawos, нативный DSH и AWOS: как это работает и чем отличается

Разбор по коду установленного плагина `dawos@0.2.1`, промптам в его пакете и механизмам DSH 0.2.2-rc.3. Всё, что ниже, проверено чтением `lib/index.js`, `prompts/*.md`, `cordis.patch.yml` и конфигурации профиля `desktop`.

---

## 0. Коротко

1. **dawos — это не новый движок, а инжектор промптов.** 12 слэш-команд; каждая собирает длинное сообщение (преамбула с картой инструментов + текст AWOS-команды + аргументы) и отправляет его модели как обычное user-сообщение.
2. **Источник истины — `context/`**, ровно как в AWOS. `.awos/` и `.claude/` читаются, если есть, и никогда не пишутся.
3. **Верности «на глаз» недостаточно:** тела промптов остались Claude Code-овскими (`Agent(subagent_type=…)`, `.claude/agents/`, `general-purpose`, `Explore`). Преамбула даёт карту «это → то», но текст ниже не переписан, и модель разруливает это сама.
4. **Сверки «техспека ↔ функциональная спека» в dawos нет** — ни в AWOS, ни здесь. `verify` сверяет **реализацию с acceptance criteria** и **продуктовые доки с реализацией**. Это место придётся добавлять своим промптом.
5. **Нативный DSH даёт то, чего у dawos нет:** `/plan` с ревью и Approve, `todo_write`, `/goal`, библиотека субагентов с ролями, LSP, sandbox-режимы, навыки. Лучший режим — гибрид: артефакты от dawos, контроль качества от DSH.

---

## 1. Что такое dawos технически

### 1.1 Место в профиле

```text
~/.dsh/profiles/desktop/package.json
  dependencies: "dawos": "github:thedronzik/dawos#v0.2.1"
  dsh.profile.bundles: [ …, "dawos", … ]
```

`cordis.patch.yml` плагина вставляет одну строку в композицию с конфигом по умолчанию. Плагин объявляет `inject = ['commands']` — то есть живёт только на реестре команд и никаких своих инструментов модели не даёт.

### 1.2 Что происходит при вызове `/dawos-spec 002`

| Шаг | Кто | Что происходит |
|---|---|---|
| 1 | UI → commands | DSH разбирает `/dawos-spec`, аргумент `002` уходит в `invocation.rawInput` |
| 2 | плагин | `resolvePrompt()`: ищет `.awos/commands/spec.md` в **проекте**; если нет — берёт встроенный `prompts/spec.md` пакета |
| 3 | плагин | `resolveTemplatesDir()`: `.awos/templates/` проекта или встроенные `templates/` |
| 4 | плагин | `buildMessage()`: подставляет преамбулу, переписывает `.awos/templates/` → реальный путь, `.awos/scripts/create-spec-directory.sh` → `node …/create-spec-directory.mjs`, `$ARGUMENTS` → `002` |
| 5 | плагин | `agent.followup(createUserMessage(...))` — сообщение попадает в сессию как **user-сообщение** и сразу запускает ход модели (`autoRun: true`) |
| 6 | модель | Дальше работает обычный агент DSH: `read`, `write`, `edit`, `ask_user_question`, `delegate`, `todo_write`, `pwsh` |

Важно: **шага «проверить, что модель сделала» нет**. Команда вернула `{kind:'success', text}` — и всё. Никакой валидации артефактов, никакого отката, никакого gate.

### 1.3 Конфиг (можно менять в `cordis.patch.yml` профиля)

| Ключ | По умолчанию | Что реально делает |
|---|---|---|
| `specsDir` | `context/spec` | где искать и создавать спеки |
| `productDir` / `sourcesDir` | `context/product` / `context/sources` | только для документации/подсказок, в коде напрямую не используются |
| `stateFile` | `.dawos/state.json` | активная спека, в git не нужен |
| `proxyProjectFiles` | `true` | читать `.awos/commands/*.md` и `.awos/templates/*` |
| `specDirScript` | `.awos/scripts/create-spec-directory.sh` | если есть — запускается через bash (на этой машине Git Bash найден) |
| `bashPath` | `''` | авто-поиск Git for Windows |
| `autoRun` | `true` | отправлять промпт сразу; `false` — только собрать |
| `statusViaModel` | `true` | дублировать результат информационных команд в чат через модель |

Причина `statusViaModel`: в DSH 0.2.x текст результата команды не рендерится в компактном транскрипте. Поэтому `/dawos`, `/dawos-new`, `/dawos-status` стоят **лишний ход модели** — она просто пересказывает текст.

---

## 2. Команды

| Команда | Что делает | Читает | Пишет | Модель | Идемпотентность |
|---|---|---|---|---|---|
| `/dawos` | состояние: спеки, прогресс, роли, следующий шаг | `context/spec/*`, `.dawos/state.json`, `.claude/agents` | ничего | да (announce) | безопасно |
| `/dawos-new <slug>` | создать каталог с автономером | существующие спеки | `context/spec/NNN-slug/`, state | да (announce) | нет (создаёт) |
| `/dawos-new <номер> <slug>` | каталог с явным номером (Планфикс и т.п.) | — | то же | да | нет |
| `/dawos-switch <002|slug>` | выбрать активную спеку | спеки | state | да (передаёт контекст) | да |
| `/dawos-status` | незакрытые пункты `tasks.md` | `tasks.md` | ничего | да (announce) | безопасно |
| `/dawos-product` | продуктовое определение | `context/` | `context/product/product-definition.md` | да | перезапись |
| `/dawos-architecture` | архитектура | продукт, код | `context/product/architecture.md` | да | перезапись |
| `/dawos-spec` | функциональная спека | `product-definition.md`, код | `functional-spec.md` | да | перезапись |
| `/dawos-tech` | техническая спека | `functional-spec.md`, `architecture.md`, код | `technical-considerations.md` | да | перезапись |
| `/dawos-tasks` | слайсы и задачи | `functional-spec.md`, `technical-considerations.md` | `tasks.md` | да | перезапись |
| `/dawos-implement` | исполнение по задачам | `tasks.md` + спеки | код, `[x]` в `tasks.md` | да (делегирует) | продолжает с первого `[ ]` |
| `/dawos-verify` | приёмка AC | спека + реализация | статусы `Completed`, скриншоты | да | перезапись |
| `/dawos-hire` | роли-эксперты | `.claude/agents`, спеки | `hired-agents.md` и роли | да | зависит |

---

## 3. Что физически получает модель

### 3.1 Структура сообщения

```text
<PREFACE — карта инструментов Claude Code → DSH>
---
<тело prompts/<command>.md, с переписанными путями шаблонов и скрипта>
---
Аргументы пользователя: 002
```

### 3.2 Преамбула (дословно по смыслу)

```text
Ты исполняешь команду методологии AWOS в DeepSeek Harness.
Инструменты Claude Code заменены на нативные DSH:
- AskUserQuestion → ask_user_question ...
- Task / subagent → delegate с library_id: planner | coder | reviewer | devops;
- Write → write, Edit → edit, Read → read, Glob → glob, Grep → grep;
- Bash → pwsh (Windows), TodoWrite → todo_write;
- SlashCommand /awos:x → команда /dawos-x этого же плагина.
Маркеры [Agent: name] в tasks.md — роли конкретного проекта, а не id библиотеки.
Правило делегирования: посмотри .claude/agents/<name>.md, передай его содержимое
первым блоком промпта делегата, library_id выбирай: qa/test/review → reviewer;
devops/infra/deploy → devops; остальное → coder.
```

Это разумная адаптация. Проблема в том, что **тело промпта ниже ей не подчиняется** — оно написано для Claude Code и местами требует того, чего в DSH нет.

### 3.3 Что осталось от Claude Code

| Файл:строка | Текст | Почему проблема в DSH | Что делает модель фактически |
|---|---|---|---|
| `implement.md:58` | «Verify the named agent exists by checking the `Agent` tool's description block in your own system prompt» | В DSH нет блока `Agent` с `subagent_type`; есть библиотека `coder/reviewer/devops/planner` | Игнорирует, берёт `delegate` + маппинг из преамбулы |
| `implement.md:59` | fallback `general-purpose` | Такой library_id не существует | Возьмёт `coder` |
| `tasks.md:72` | «Enumerate the universe of available specialist subagents… plugin-provided agents carry `plugin-name:` prefix» | В DSH субагенты — записи библиотеки, а не `plugin-name:` | Подставит ближайшую роль |
| `tech.md:53` | «delegate read-only exploration to the built-in `Explore` agent» | Нет `Explore`; ближайший аналог `planner` (он не пишет файлы) | Скорее всего сделает чтение сам |
| `verify.md:31` | «Use the `AskUserQuestion` tool» | Инструмент называется `ask_user_question` | Сработает по карте из преамбулы |
| `verify.md:84` | «Run: `/awos:product …`» | Префикс другой | Скажет `/dawos-product` (или ошибётся) |
| `spec.md:23,30,32` | пути `.awos/templates/…`, `.awos/scripts/…` | Переписаны `buildMessage`, кроме прозы | Прочитает встроенные шаблоны из плагина |
| `tasks.md`, `implement.md` | `<!-- not-user-reviewed -->`, `<!-- skip-tests: true -->` | Это единственный «gate» вместо ревью | Работает, если модель честно проверит маркер |

Вывод: dawos **не портирует тексты, а перекладывает адаптацию на модель**. В 90% случаев она справится, но поведение недетерминировано, и промпт стал длиннее, чем нужно: часть инструкций — шум, который модель тратит на согласование сама с собой.

### 3.4 Как выглядит вызов глазами пользователя

```text
> /dawos-new 002 export-xlsx
Создано: context/spec/002-export-xlsx (активная спека)
Дальше: /dawos-spec 002

> /dawos-spec 002
[в транскрипт падает большое user-сообщение: преамбула + весь prompts/spec.md + «Аргументы пользователя: 002»]
[модель задаёт вопросы через ask_user_question, затем пишет functional-spec.md]
```

То есть в истории остаются гигантские user-сообщения. Плюс: их видно, можно править и повторять. Минус: они занимают контекст и после `/compact` схлопываются — поэтому артефакты на диске критичны (и dawos это делает правильно).

---

## 4. Пайплайн dawos: пошаговый сценарий

| Шаг | Команда | Что появляется | Где ждёт человека | Что может сломаться |
|---|---|---|---|---|
| 0 | *(вручную)* | репозиторий открыт в DSH | — | рабочая папка должна быть корнем проекта |
| 1 | `/dawos-product` | `context/product/product-definition.md` | интервью | перезапишет файл без бэкапа |
| 2 | `/dawos-architecture` | `context/product/architecture.md` | интервью | читает `.claude/agents` — если их нет, отметит пробелы |
| 3 | `/dawos-new export-xlsx` | `context/spec/002-export-xlsx/`, `.dawos/state.json` | — | проектный bash-скрипт, если есть `.awos/` |
| 4 | `/dawos-spec 002` | `functional-spec.md` | `ask_user_question` по `[NEEDS CLARIFICATION]` | если вопрос отклонён — маркеры остаются |
| 5 | `/dawos-tech 002` | `technical-considerations.md` | подтверждение допущений | **без Approve-гейта**: сразу пишет файл |
| 6 | `/dawos-tasks 002` | `tasks.md` + `<!-- not-user-reviewed -->` | «Looks good / хочу изменений» | маркер снимается только после ответа |
| 7 | `/dawos-implement` | код, `[x]` в `tasks.md` | пауза при провале задачи | делегирует по одной задаче; `general-purpose` → `coder` |
| 8 | `/dawos-verify` | `Status: Completed`, скриншоты | подтверждение UI-критериев | **browser в этом профиле выключен** → визуальные AC уйдут в `ask_user_question` |
| 9 | *(нет)* | — | — | сверки tech ↔ functional **не существует** |

---

## 5. DAWOS vs AWOS

| Аспект | AWOS (Claude Code) | dawos (DSH) | Комментарий |
|---|---|---|---|
| Носитель команд | `.claude/commands/awos/*.md` + `.awos/commands/*.md` | `ctx.commands` + встроенные `prompts/*.md` | у dawos команды — настоящие слэш-команды DSH |
| Тексты | 8 команд, ~34 KB spec | те же 8, усечённые (spec 20 KB) | из `spec.md` выпали шаги 4-9 |
| Blind-ревью спеки (`spec-verifier`, только Read) | есть | **нет** | в dawos промпт короче, второго агента нет |
| HTML-страница ревью `functional-spec.html` | есть (`render-spec.mjs`) | **нет** | в пакете нет `render-spec.mjs` |
| Прокси `.awos/` | это и есть его дом | читает, не пишет | миграции из AWOS-проекта не нужны |
| Роли агентов | `.claude/agents/*.md` (Claude-формат) | те же файлы + маппинг на `library_id` | роли в DSH — записи суб-агентной библиотеки |
| Создание каталога | `create-spec-directory.sh` | проектный `.sh` (через bash) или Node-эквивалент | node нужен только если скрипта нет |
| Нумерация | 001–999 | любые числа, ширина по существующим (`189793-…`) | шаг вперёд: поддержка трекерных номеров |
| Состояние | только файлы | + `.dawos/state.json` | активная спека переживает сессию |
| Визуальная проверка | browser MCP Claude | зависит от DSH-профиля | в этом профиле `browser` выключен |
| Установка | `npx @provectus/awos` | `dsh plugin add github:…` | обновление — версия бандла |

Что dawos добавил сверх AWOS: нативные команды, состояние активной спеки, `/dawos`-обзор, поддержку произвольных номеров, маппинг ролей на библиотеку DSH.

Что потерял: blind-верификатор спеки, HTML-страницу, часть шагов `spec.md` (в т.ч. приоритет «сначала артефакт, потом вопросы» проявился слабее).

---

## 6. DAWOS vs родной DSH

### 6.1 Что dawos даёт, чего в DSH «из коробки» нет

| Возможность | В DSH нативно | В dawos |
|---|---|---|
| Методология spec-driven | нет (свободный чат) | да, 8 шагов с артефактами |
| Каталог артефактов на фичу | нет | `context/spec/NNN-slug/` |
| Чек-лист задач на диске | нет (`todo_write` — только в сессии) | `tasks.md` с `[ ]`/`[x]` |
| Роли задач в плане | нет | `**[Agent: name]**` → `delegate` |
| Продуктовый контекст | нет | `context/product/*` |
| Совместимость с AWOS-проектом | нет | да (прокси `.awos/`) |

### 6.2 Что DSH умеет, а dawos не использует

| Механизм DSH | Что даёт | Использует ли dawos | Чем заменить в его пайплайне |
|---|---|---|---|
| `/plan` + `exit_plan_mode` | принудительное исследование, Approve/Keep planning | **нет** | руками: просить `/plan` перед `/dawos-tech` |
| `todo_write` | живой чек-лист в UI, переживает сессию | только упоминанием в преамбуле | синхронизировать из `tasks.md` отдельным промптом |
| `/goal` | одна долгая цель на много ходов | нет | `/goal Довести спеку 002 до Completed` |
| Библиотека субагентов `coder/reviewer/devops/planner` | роли с разными моделями | через `delegate` (маппинг имён) | работает, но без явного правила выбора |
| `subagent_fork` | анализ с наследованием контекста | нет | ревью diff |
| `workflow` | веер проверок | нет | матрица тестов |
| `ralph` | итерации свежими агентами | нет | длинные задачи |
| `lsp` / `lsp_extra` | навигация и диагностика | нет | правки «на глаз» |
| Sandbox-режимы + approvals | реальные границы доступа | нет | нет enforcement |
| Навыки (skills) | переиспользуемые протоколы | нет | `.awos/commands` как кустарный аналог |
| `/compact`, resume | длинные сессии | артефакты переживают, контекст — нет | — |

### 6.3 Где они конфликтуют

| Конфликт | Суть | Как избежать |
|---|---|---|
| Plan mode vs шаги dawos | В `/plan` нельзя писать файлы, а `/dawos-spec`/`/dawos-tech` пишут | не входить в plan mode и вызывать `/dawos-*`; либо `/plan` → Approve → писать |
| `todo_write` vs `tasks.md` | два чек-листа, расходятся | правило: `tasks.md` — истина, `todo_write` — проекция |
| Субагенты библиотеки vs `.claude/agents` | разные форматы ролей | маппинг по смыслу, содержимое роли — в промпт делегата |
| `announce` vs транскрипт | лишние ходы модели | `statusViaModel: false`, если раздражает |
| Прокси `.awos/` vs правки | плагин читает, но не пишет | кастомизация — правкой `.awos/commands/*.md` в проекте |

---

## 7. Карта соответствий: AWOS → dawos → нативный DSH → замена

| Функция | AWOS | dawos | Нативный DSH | Если без dawos |
|---|---|---|---|---|
| Продуктовое определение | `/awos:product` | `/dawos-product` | — | промпт + `context/product/…` |
| Архитектура | `/awos:architecture` | `/dawos-architecture` | — | промпт + план |
| Функциональная спека | `/awos:spec` | `/dawos-spec` | `/plan` (только план в сообщении) | `/plan` + запись файла после Approve |
| Blind-ревью спеки | `spec-verifier` | **нет** | `subagent` с чистым контекстом | промпт «прочитай только этот файл» |
| Техспека | `/awos:tech` | `/dawos-tech` | `/plan` | `/plan` + запись файла |
| Ревью техспеки человеком | диалог | подтверждение допущений | **Approve в `/plan`** | использовать `/plan` |
| Чек-лист задач | `/awos:tasks` → `tasks.md` | `/dawos-tasks` + маркер | `todo_write` | `tasks.md` + `todo_write` |
| Исполнение | `/awos:implement` | `/dawos-implement` | прямой цикл | `delegate` по задачам |
| Приёмка по AC | `/awos:verify` | `/dawos-verify` | — | промпт с доказательствами |
| Сверка tech ↔ functional | **нет** | **нет** | — | свой `/dawos-reconcile` (ниже) |
| Сверка доков с кодом | шаг 5 verify | шаг 5 verify | — | — |
| Роли-эксперты | `/awos:hire` + `.claude/agents` | `/dawos-hire` | библиотека субагентов + bundles | `delegate` |
| Состояние | файлы | `.dawos/state.json` | сессия/цель | `/goal` |

---

## 8. Аудит dawos в этом окружении

| # | Проблема | Severity | Доказательство | Обход |
|---|---|---|---|---|
| 1 | Тела промптов — Claude Code, адаптация на модели | средняя | `implement.md:58`, `tasks.md:72`, `tech.md:53` | переписать свои `.awos/commands/*.md` (прокси) под DSH |
| 2 | Нет Approve-гейта на техспеку | высокая | `tech.md` пишет файл без ревью | перед `/dawos-tech` — `/plan`, после Approve — запись |
| 3 | Нет сверки tech ↔ functional | высокая (для вашей задачи) | `verify.md` шаги 3 и 5 | свой промпт RECONCILE |
| 4 | UI-критерии нечем проверять | средняя | в профиле `browser` disabled | `ask_user_question` + ручное подтверждение |
| 5 | `general-purpose`/`Explore` не существуют | низкая | `implement.md:59`, `tech.md:53` | маппинг преамбулы → `coder`/`planner` |
| 6 | Информационные команды стоят хода модели | низкая | `announce()` в `lib/index.js` | `statusViaModel: false` |
| 7 | `hire` почти бесполезен в DSH | низкая | `hire.md` требует `Agent`-реестр и marketplace | роли вручную в библиотеке субагентов |
| 8 | Прокси-скрипт требует bash | низкая | Git Bash найден на машине | не мешает; иначе встроенный Node-путь |
| 9 | Перезапись артефактов без бэкапа | средняя | `tech.md:88`, `spec.md` Step 5 | git-коммит перед каждым шагом |
| 10 | Гигантские user-сообщения в истории | низкая | сборка сообщения | `/compact` после каждого этапа |

---

## 9. Как должны выглядеть промпты (исправленный вариант)

Ниже — то, что стоит дописать в `.awos/commands/*.md` в проекте (прокси-слой сам подхватит) или отдельными сообщениями.

### 9.1 `/dawos-tech` — с настоящим ревью

```text
/plan Подготовь техническую спецификацию для context/spec/002-export-xlsx.

Прочитай functional-spec.md, architecture.md и затронутый код. Ничего не меняй.
План документа: подход, модели данных, API-контракты, компоненты, риски,
стратегия тестов. В каждом разделе указывай, какие FR-* закрывает.
Ни одного FR без техпокрытия; допущения — явно и с вопросом.

После Approve запиши план в technical-considerations.md, Status: In Review.
```

### 9.2 `/dawos-implement` — делегирование по-настоящему

```text
Возьми первую незакрытую задачу из tasks.md. Делегируй её через delegate
с library_id по роли задачи:
- qa/test/review → reviewer
- devops/infra/deploy → devops
- остальное → coder
В промпт делегата включи: текст задачи, критерии проверки, содержимое
functional-spec.md и technical-considerations.md, требование «докажи выводом
команд» и запрет трогать файлы вне задачи.
Дождись отчёта, проверь вывод команд сам, и только потом ставь [x].
```

### 9.3 `/dawos-verify` — с доказательствами

```text
По functional-spec.md пройди каждый AC по одному:
- чем проверяли (команда/тест/сценарий), результат, статус PASS/FAIL/NOT TESTED;
- для FAIL — наблюдаемое расхождение.
Приложи вывод команд. Не ставь [x] без доказательства.
Затем сверь context/product/* с реализацией и предложи команды обновления.
```

### 9.4 `/dawos-reconcile` — то, чего нет ни в AWOS, ни в dawos

```text
РЕЖИМ: RECONCILE. Ничего не меняй.

A. Каждый FR-* → его AC-* → раздел техспеки → задачи → доказательство → статус.
   FR без техпокрытия — GAP-TECH; без задачи — GAP-TASK; без доказательства — GAP-PROOF.
B. Каждый существенный пункт техспеки должен ссылаться на FR-*.
   Пункты без FR — «технические решения вне требований» (SCOPE-CREEP),
   по каждому предложи: добавить FR, вынести в Out-of-Scope или убрать.
C. Сравни реализованное с In-Scope: всё лишнее — SCOPE-CREEP.
D. Незакрытые [NEEDS CLARIFICATION] — OPEN-QUESTION.

Итог: таблица FR | AC | Техспека | Задачи | Доказательство | Статус
и список правок документов (не кода).
```

### 9.5 Синхронизация чек-листа

```text
Обнови todo_write по tasks.md: один пункт = одна незакрытая задача,
первая — in_progress. tasks.md остаётся источником истины; если они
разошлись — покажи расхождение и жди решения.
```

---

## 10. Рекомендуемый режим работы

```text
/dawos                      # что есть, где стоим
/dawos-new 003 export-xlsx  # каталог
/dawos-product              # один раз, если ещё нет
/dawos-architecture         # один раз, если ещё нет
/dawos-spec 003             # functional-spec.md (диалог + [NEEDS CLARIFICATION])
[subagent: blind review]    # «прочитай только этот файл»
/plan …                     # техспека под ревью, Approve
[запись technical-considerations.md]
/dawos-tasks 003            # tasks.md + снять <!-- not-user-reviewed -->
[todo_write из tasks.md]    # живой чек-лист
/dawos-implement            # по одной задаче, delegate
/dawos-verify               # AC + доки
/dawos-reconcile            # сверка tech ↔ functional, GAP-лист
/compact                    # перед следующей спекой
```

Правило: **артефакты — от dawos, контроль — от DSH.** Тогда вы получаете и методологию AWOS, и ревью-гейты, которых у него не было.

---

## 11. Как проверить, что dawos реально работает

| Проверка | Ожидаемо |
|---|---|
| `/dawos` в пустом проекте | «Каталога context/ нет. Начни с /dawos-product» |
| `/dawos-new test` | создан `context/spec/001-test`, активная спека в `.dawos/state.json` |
| `/dawos-spec 001` | в транскрипте большое user-сообщение с преамбулой; модель задаёт вопрос через `ask_user_question` |
| `context/spec/001-test/functional-spec.md` | существует, Status: Draft, есть `[NEEDS CLARIFICATION]` или AC |
| `/dawos-status` | 0/0 или список задач |
| `/dawos-switch 001` | «Активная спека: … (0/0)» + модель читает три файла |
| `proxyProjectFiles: false` | те же команды работают на встроенных промптах |

---

*Источники: `~/.dsh/profiles/desktop/node_modules/dawos/{README.md,lib/index.js,prompts/*.md,cordis.patch.yml,package.json}`; профиль `desktop` (bundles, subagent-library, отключённый browser); DSH 0.2.2-rc.3 — `dsh-plan-mode`, `dsh-tool-todo`, `dsh-goal`, `dsh-tool-subagent`; репозиторий [provectus/awos](https://github.com/provectus/awos).*
