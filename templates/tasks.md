# Tasks: {{TOPIC}}

<!--
Формат жёсткий: его парсит плагин.
- FR-* ставится на слайсе, задачи наследуют.
- [Agent: {{AGENT_ROLE}}] → library_id: qa/test/review → reviewer, devops/infra → devops, иначе coder.
- Тест-задача входит в каждый слайс: слайс закрыт ⇒ срез проверен.
- Слайс закрыт, когда закрыты все его задачи; заголовок переписывает плагин.
-->

- [ ] **Slice 1: {{SLICE_RESULT}} [FR-001]**
  > Готово когда: {{SLICE_DONE}}
  > Проверка: {{SLICE_CHECK}}
  - [ ] T-001 — {{TASK_ACTION}} [Agent: coder]
  - [ ] T-002 — {{SLICE_TEST}} [Agent: reviewer]

- [ ] **Slice 2: {{SLICE_RESULT}} [FR-002]**
  > Готово когда: {{SLICE_DONE}}
  > Проверка: {{SLICE_CHECK}}
  - [ ] T-003 — {{TASK_ACTION}} [Agent: coder]
  - [ ] T-004 — {{SLICE_TEST}} [Agent: reviewer]
