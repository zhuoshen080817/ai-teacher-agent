export interface MindmapNode {
  id: string
  text: string
  depth: number
  branchIndex: number
  children: MindmapNode[]
}

const MAX_DEPTH = 3 // 0..3 共 4 级
const FENCE_RE = /^```(?:markdown|md|markmap|text)?\s*$/i
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/
const LIST_ITEM_RE = /^([ \t]*)(?:[-*+•]|(?:\d+[.)]))\s+(.+?)\s*$/

interface RawMindmapEntry {
  depth: number
  text: string
}

function stripCodeFences(markdown: string): string[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  return lines.filter((line) => {
    const trimmed = line.trim()
    return !FENCE_RE.test(trimmed) && trimmed !== '```'
  })
}

function normalizeLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

export function parseMindmapMarkdown(
  markdown: string,
  fallbackTitle = '课堂知识导图',
): MindmapNode | null {
  if (!markdown.trim()) return null

  const lines = stripCodeFences(markdown)
  const entries: RawMindmapEntry[] = []
  let headingBaseDepth = -1
  const indentStack: number[] = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (!trimmed) continue

    const headingMatch = HEADING_RE.exec(trimmed)
    if (headingMatch) {
      const level = headingMatch[1].length
      const label = normalizeLabel(headingMatch[2])
      if (!label) continue
      const depth = Math.min(MAX_DEPTH, Math.max(0, level - 1))
      headingBaseDepth = depth
      indentStack.length = 0
      entries.push({ depth, text: label })
      continue
    }

    const listMatch = LIST_ITEM_RE.exec(rawLine)
    if (listMatch) {
      const indentLen = listMatch[1].replace(/\t/g, '  ').length
      const label = normalizeLabel(listMatch[2])
      if (!label) continue

      while (indentStack.length > 0 && indentStack[indentStack.length - 1] > indentLen) {
        indentStack.pop()
      }
      if (indentStack.length === 0 || indentLen > indentStack[indentStack.length - 1]) {
        indentStack.push(indentLen)
      }

      const listOffset = indentStack.length - 1
      const base = headingBaseDepth >= 0 ? headingBaseDepth + 1 : 0
      const depth = Math.min(MAX_DEPTH, base + listOffset)
      entries.push({ depth, text: label })
    }
  }

  if (entries.length === 0) return null

  const minDepth = entries.reduce((min, item) => Math.min(min, item.depth), MAX_DEPTH)
  const shifted =
    minDepth > 0
      ? entries.map((item) => ({
          depth: Math.max(0, item.depth - minDepth),
          text: item.text,
        }))
      : entries

  const rootCount = shifted.filter((item) => item.depth === 0).length
  const safeTitle = normalizeLabel(fallbackTitle) || '课堂知识导图'
  const normalizedEntries: RawMindmapEntry[] =
    rootCount === 1
      ? shifted
      : [
          { depth: 0, text: safeTitle },
          ...shifted.map((item) => ({
            depth: Math.min(MAX_DEPTH, item.depth + 1),
            text: item.text,
          })),
        ]

  const rootEntry = normalizedEntries[0]
  const root: MindmapNode = {
    id: 'mm-0',
    text: rootEntry.text,
    depth: 0,
    branchIndex: 0,
    children: [],
  }

  const stack: MindmapNode[] = [root]
  let topBranchCounter = 0

  for (let idx = 1; idx < normalizedEntries.length; idx += 1) {
    const entry = normalizedEntries[idx]
    const targetDepth = Math.min(MAX_DEPTH, Math.max(1, entry.depth))

    while (stack.length > 1 && stack[stack.length - 1].depth >= targetDepth) {
      stack.pop()
    }

    const parent = stack[stack.length - 1] ?? root
    const actualDepth = Math.min(MAX_DEPTH, parent.depth + 1)
    const branchIndex =
      actualDepth === 1 ? topBranchCounter++ : parent.branchIndex

    const node: MindmapNode = {
      id: `mm-${idx}`,
      text: entry.text,
      depth: actualDepth,
      branchIndex,
      children: [],
    }
    parent.children.push(node)
    stack.push(node)
  }

  return root
}

export function countMindmapNodes(root: MindmapNode | null): number {
  if (!root) return 0
  let total = 1
  for (const child of root.children) {
    total += countMindmapNodes(child)
  }
  return total
}

export function collectMindmapSubtreeCount(node: MindmapNode): number {
  let count = 0
  for (const child of node.children) {
    count += 1 + collectMindmapSubtreeCount(child)
  }
  return count
}

export function collectCollapsibleIds(
  root: MindmapNode | null,
  minDepth = 1,
): string[] {
  if (!root) return []
  const ids: string[] = []
  function walk(node: MindmapNode) {
    if (node.depth >= minDepth && node.children.length > 0) {
      ids.push(node.id)
    }
    for (const child of node.children) {
      walk(child)
    }
  }
  walk(root)
  return ids
}
