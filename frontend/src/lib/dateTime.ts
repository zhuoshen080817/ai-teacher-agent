const NAIVE_ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/

/**
 * 将后端返回的 UTC ISO 时间（兼容历史无时区前缀字符串）转换为浏览器本地时区时间显示。
 */
export function formatDateTime(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return '未知时间'

  const normalized = NAIVE_ISO_DATE_RE.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed

  const date = new Date(normalized)
  if (Number.isNaN(date.getTime())) {
    return trimmed.replace('T', ' ').slice(0, 16)
  }

  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
