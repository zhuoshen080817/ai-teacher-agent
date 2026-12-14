/** 按句拆分与 SSE 流式文本消费工具，用于逐句字幕同步与秒级首音 TTS。 */

import { apiFetch } from './auth'

export function splitSentences(raw: string): string[] {
  const text = (raw || '').replace(/\r\n/g, '\n').trim()
  if (!text) return []

  const chunks: string[] = []
  let buffer = ''

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const next = text[i + 1] ?? ''
    buffer += ch

    const isCnEnd = ch === '。' || ch === '！' || ch === '？' || ch === '；'
    const isEnEnd =
      (ch === '!' || ch === '?' || ch === ';') ||
      (ch === '.' && (next === ' ' || next === '\n' || next === ''))
    const isBreak = ch === '\n'

    if (isCnEnd || isEnEnd || isBreak) {
      const cleaned = buffer.trim()
      if (cleaned) chunks.push(cleaned)
      buffer = ''
    }
  }

  const tail = buffer.trim()
  if (tail) chunks.push(tail)

  // 合并过短碎片（<6字）到前一句，避免 TTS 频繁请求碎片
  const merged: string[] = []
  for (const part of chunks) {
    if (
      merged.length > 0 &&
      part.length < 6 &&
      merged[merged.length - 1].length < 48
    ) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}${part}`
    } else {
      merged.push(part)
    }
  }

  // 若单句超过 55 字，按逗号二次切分，让每句字幕紧凑、TTS 首包更快
  const finalSentences: string[] = []
  for (const sentence of merged) {
    if (sentence.length <= 55) {
      finalSentences.push(sentence)
      continue
    }
    const subParts = sentence
      .split(/(?<=[，,：:])/)
      .map((s) => s.trim())
      .filter(Boolean)
    let acc = ''
    for (const sub of subParts) {
      if (acc && acc.length + sub.length > 42) {
        finalSentences.push(acc)
        acc = sub
      } else {
        acc += sub
      }
    }
    if (acc) finalSentences.push(acc)
  }

  return finalSentences.filter(Boolean)
}

export interface StreamSseCallbacks {
  signal?: AbortSignal
  onDelta?: (piece: string, fullText: string) => void
  onSentence?: (sentence: string) => void
}

/** 消费后端 SSE 流（data: {"type":"delta"|"done"|"error"}），边收流边按句回调。 */
export async function streamSseText(
  url: string,
  body: Record<string, unknown>,
  callbacks: StreamSseCallbacks = {},
): Promise<string> {
  const response = await apiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: callbacks.signal,
  })

  if (!response.ok) {
    let detail = `HTTP ${response.status}`
    try {
      const data = (await response.json()) as { detail?: string }
      if (data.detail) detail = data.detail
    } catch {
      // ignore
    }
    throw new Error(detail)
  }

  if (!response.body) {
    throw new Error('浏览器不支持流式响应读取')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let rawBuffer = ''
  let fullText = ''
  let sentenceBuffer = ''

  const flushSentences = (forceAll: boolean) => {
    if (forceAll) {
      const remain = sentenceBuffer.trim()
      if (remain) {
        callbacks.onSentence?.(remain)
      }
      sentenceBuffer = ''
      return
    }
    while (true) {
      const match = sentenceBuffer.match(/^([\s\S]*?[。！？!?；;\n])([\s\S]*)$/)
      if (!match) break
      const candidate = match[1].trim()
      sentenceBuffer = match[2]
      if (candidate.length >= 4) {
        callbacks.onSentence?.(candidate)
      } else {
        sentenceBuffer = `${candidate}${sentenceBuffer}`
        break
      }
    }
  }

  while (true) {
    const { value, done } = await reader.read()
    if (done) break

    rawBuffer += decoder.decode(value, { stream: true })
    const lines = rawBuffer.split(/\r?\n/)
    rawBuffer = lines.pop() ?? ''

    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const jsonText = line.slice(5).trim()
      if (!jsonText) continue

      let event: { type?: string; text?: string; detail?: string }
      try {
        event = JSON.parse(jsonText) as {
          type?: string
          text?: string
          detail?: string
        }
      } catch {
        continue
      }

      if (event.type === 'error') {
        throw new Error(event.detail || '流式生成失败')
      }
      if (event.type === 'delta' && typeof event.text === 'string') {
        fullText += event.text
        sentenceBuffer += event.text
        callbacks.onDelta?.(event.text, fullText)
        flushSentences(false)
      } else if (event.type === 'done') {
        if (typeof event.text === 'string' && !fullText) {
          fullText = event.text
          sentenceBuffer = event.text
        }
        flushSentences(true)
      }
    }
  }

  flushSentences(true)
  return fullText.trim()
}
