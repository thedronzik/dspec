/**
 * Сводка usage по журналу сессии DSH.
 *
 * Поддерживает оба формата событий:
 *   - живая сессия: `assistant/message` с `data.usage`;
 *   - headless `--json`: `status`/`step_end` с `usage`.
 *
 * Журнал `.jsonl.zstd` — поток независимых zstd-кадров, поэтому файл режется по
 * magic-байтам кадра и каждый кадр распаковывается отдельно.
 *
 * Использование:
 *   node bench/session-usage.mjs <каталог сессий | каталог сессии | файл> [...]
 *   node bench/session-usage.mjs --json ...   # сырые числа
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function frameBoundaries(raw) {
  const starts = []
  for (let i = raw.indexOf(MAGIC); i !== -1; i = raw.indexOf(MAGIC, i + 4)) starts.push(i)
  const bounds = []
  let index = 0
  while (index < starts.length) {
    const start = starts[index]
    let end = -1
    for (let next = index + 1; next < starts.length; next += 1) {
      try {
        zstdDecompressSync(raw.subarray(start, starts[next]))
        end = starts[next]
        break
      } catch {
        // Магия встретилась внутри сжатых данных — берём следующий кандидат.
      }
    }
    if (end === -1) {
      try {
        zstdDecompressSync(raw.subarray(start))
        end = raw.length
      } catch {
        break
      }
    }
    bounds.push([start, end])
    index = starts.indexOf(end)
    if (index === -1) break
  }
  return bounds
}

function readTranscript(path) {
  const raw = readFileSync(path)
  if (!path.endsWith('.zstd')) return raw.toString('utf8')
  const parts = []
  for (const [start, end] of frameBoundaries(raw)) {
    parts.push(zstdDecompressSync(raw.subarray(start, end)).toString('utf8'))
  }
  return parts.join('')
}

/** Все файлы журналов: сам файл, каталог сессии или каталог сессий с подкаталогами. */
function sessionFiles(target, depth = 0) {
  const stat = statSync(target)
  if (stat.isFile()) return [target]
  const files = []
  for (const name of readdirSync(target)) {
    const path = join(target, name)
    const info = statSync(path)
    if (info.isFile()) {
      if (name.endsWith('.jsonl') || name.endsWith('.jsonl.zstd')) files.push(path)
      continue
    }
    if (depth < 2) files.push(...sessionFiles(path, depth + 1))
  }
  return files
}

const asJson = process.argv.includes('--json')
const targets = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const summary = []
const total = { steps: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

for (const target of targets) {
  for (const file of sessionFiles(target)) {
    const stat = {
      file,
      id: '',
      cwd: '',
      steps: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      first: 0,
      last: 0,
    }
    for (const line of readTranscript(file).split(/\r?\n/)) {
      if (line.trim() === '') continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      if (event.type === 'session') {
        stat.id = event.id ?? ''
        stat.cwd = event.cwd ?? ''
        if (typeof event.createdAt === 'number') stat.first = event.createdAt
        continue
      }
      if (typeof event.time === 'number') {
        if (stat.first === 0 || event.time < stat.first) stat.first = event.time
        if (event.time > stat.last) stat.last = event.time
      }
      const usage =
        event.type === 'assistant/message'
          ? event.data?.usage
          : event.type === 'status' && event.phase === 'step_end'
            ? event.usage
            : undefined
      if (!usage) continue
      stat.steps += 1
      stat.input += usage.inputTokens ?? 0
      stat.output += usage.outputTokens ?? 0
      stat.cacheRead += usage.cacheReadTokens ?? 0
      stat.cacheWrite += usage.cacheWriteTokens ?? 0
    }
    stat.billed = stat.input + stat.output
    stat.processed = stat.billed + stat.cacheRead + stat.cacheWrite
    summary.push(stat)
    for (const key of ['steps', 'input', 'output', 'cacheRead', 'cacheWrite']) total[key] += stat[key]

    if (!asJson) {
      const share = stat.processed === 0 ? 0 : Math.round((stat.cacheRead / stat.processed) * 100)
      const minutes = stat.last > stat.first ? ((stat.last - stat.first) / 60000).toFixed(1) : '—'
      console.log(
        `${stat.id || file}\n  cwd ${stat.cwd || '—'}\n  шагов ${stat.steps}, billed ${stat.billed} ` +
          `(in ${stat.input} / out ${stat.output}), cache ${stat.cacheRead}+${stat.cacheWrite}, ` +
          `processed ${stat.processed}, кэш ${share}%, время ${minutes} мин`,
      )
    }
  }
}

total.billed = total.input + total.output
total.processed = total.billed + total.cacheRead + total.cacheWrite

if (asJson) {
  console.log(JSON.stringify({ sessions: summary, total }, null, 2))
} else if (summary.length > 1) {
  console.log(
    `ИТОГО: шагов ${total.steps}, billed ${total.billed} (in ${total.input} / out ${total.output}), ` +
      `cache ${total.cacheRead}+${total.cacheWrite}, processed ${total.processed}`,
  )
}
