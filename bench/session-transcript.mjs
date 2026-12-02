/**
 * Компактная расшифровка журнала сессии: пользовательские сообщения, ответы
 * модели (текст) и результаты инструментов. Нужна, чтобы понять, что реально
 * произошло, не читая весь NDJSON.
 *
 * Использование: node bench/session-transcript.mjs <каталог сессии | файл> [--tail N]
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

function frames(raw) {
  const starts = []
  for (let i = raw.indexOf(MAGIC); i !== -1; i = raw.indexOf(MAGIC, i + 4)) starts.push(i)
  const parts = []
  let index = 0
  while (index < starts.length) {
    const start = starts[index]
    let end = -1
    for (let next = index + 1; next < starts.length; next += 1) {
      try {
        zstdDecompressSync(raw.subarray(start, starts[next]))
        end = starts[next]
        break
      } catch {}
    }
    if (end === -1) {
      try {
        zstdDecompressSync(raw.subarray(start))
        end = raw.length
      } catch {
        break
      }
    }
    parts.push(zstdDecompressSync(raw.subarray(start, end)).toString('utf8'))
    index = starts.indexOf(end)
    if (index === -1) break
  }
  return parts.join('')
}

function transcript(path) {
  const raw = readFileSync(path)
  return path.endsWith('.zstd') ? frames(raw) : raw.toString('utf8')
}

function files(target, depth = 0) {
  const info = statSync(target)
  if (info.isFile()) return [target]
  const list = []
  for (const name of readdirSync(target)) {
    const path = join(target, name)
    if (statSync(path).isFile()) {
      if (name.endsWith('.jsonl') || name.endsWith('.jsonl.zstd')) list.push(path)
    } else if (depth < 2) list.push(...files(path, depth + 1))
  }
  return list
}

const args = process.argv.slice(2)
const tailIndex = args.indexOf('--tail')
const tail = tailIndex === -1 ? 0 : Number(args[tailIndex + 1])
const targets = args.filter((arg, index) => !arg.startsWith('--') && index !== tailIndex + 1)

for (const target of targets) {
  for (const file of files(target)) {
    const lines = []
    for (const line of transcript(file).split(/\r?\n/)) {
      if (!line.trim()) continue
      let event
      try {
        event = JSON.parse(line)
      } catch {
        continue
      }
      const time = event.time ? new Date(event.time).toISOString().slice(11, 19) : ''
      if (event.type === 'user/message') {
        const text = (event.data?.content ?? [])
          .map((part) => (part.type === 'text' ? part.text : `[${part.type}]`))
          .join(' ')
        lines.push(`${time} USER: ${text.trim().slice(0, 700)}`)
      } else if (event.type === 'assistant/message') {
        const message = event.data?.message
        const texts = (message?.content ?? [])
          .filter((part) => part.type === 'text' && part.text?.trim())
          .map((part) => part.text.trim())
        const tools = (message?.content ?? [])
          .filter((part) => part.type === 'tool-call')
          .map((part) => part.name)
        const usage = event.data?.usage
        const note = usage ? ` [in ${usage.inputTokens} out ${usage.outputTokens}]` : ''
        if (texts.length) lines.push(`${time} ASSISTANT: ${texts.join(' ').slice(0, 900)}${note}`)
        if (tools.length) lines.push(`${time}   tools: ${[...new Set(tools)].join(', ')}${note}`)
      } else if (event.type === 'tool/result' || event.type === 'tool/result/end') {
        const data = event.data ?? {}
        const text =
          typeof data.output === 'string'
            ? data.output
            : typeof data.result === 'string'
              ? data.result
              : JSON.stringify(data).slice(0, 400)
        lines.push(`${time}   ← ${String(data.name ?? '')}: ${text.replace(/\s+/g, ' ').slice(0, 500)}`)
      }
    }
    const shown = tail > 0 ? lines.slice(-tail) : lines
    console.log(`===== ${file} (${lines.length} записей)`)
    console.log(shown.join('\n'))
  }
}
