# Кейс 08: настройки через /dspec settings

---

## Шаг 1. Посмотреть

**Пользователь:**
> /dspec settings

**Плагин:**
```text
Настройки dspec:
  evidence: required
  review: advisory
  slicesPerRun: 0
  regressionSlice: false
  autopilot.maxStages: 12

Изменение: /dspec settings review=blocking · evidence=off · slicesPerRun=1
```

---

## Шаг 2. Изменить

**Пользователь:**
> /dspec settings review=blocking

**Плагин:** пишет `.dspec/config.json`, показывает обновлённый список.

---

## Шаг 3. Ошибка

**Пользователь:**
> /dspec settings review=maybe

**Плагин:** `значение review должно быть одно из: off, advisory, blocking`.

---

## Что показывает кейс

1. Настройки видны и меняются одной командой, без правки профиля.
2. Значения валидируются: неверное — ошибка со списком допустимых.
3. Настройки живут в `.dspec/config.json` и переживают сессии.
