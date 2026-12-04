import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  collectCollapsibleIds,
  collectMindmapSubtreeCount,
  countMindmapNodes,
  parseMindmapMarkdown,
  type MindmapNode,
} from '../lib/mindmapParser'

interface MindmapModalProps {
  open: boolean
  taskId: number | null
  title: string
  apiBaseUrl: string
  onClose: () => void
  onNotify?: (message: string, tone?: 'ok' | 'warn') => void
}

type MindmapFetchStatus =
  | 'loading'
  | 'ready'
  | 'generating'
  | 'pending'
  | 'unavailable'
  | 'failed'
  | 'error'

interface MindmapApiPayload {
  task_id?: number
  status?: string
  mindmap_data?: string | null
  subject?: string | null
  filename?: string | null
  message?: string
  detail?: string
}

interface BranchPalette {
  stroke: string
  border: string
  bg: string
  badgeBg: string
  text: string
  dot: string
}

const BRANCH_PALETTES: BranchPalette[] = [
  {
    stroke: '#f3c969',
    border: 'rgba(243, 201, 105, 0.45)',
    bg: 'rgba(243, 201, 105, 0.10)',
    badgeBg: 'rgba(243, 201, 105, 0.22)',
    text: '#fef3c7',
    dot: '#f3c969',
  },
  {
    stroke: '#38bdf8',
    border: 'rgba(56, 189, 248, 0.42)',
    bg: 'rgba(56, 189, 248, 0.10)',
    badgeBg: 'rgba(56, 189, 248, 0.22)',
    text: '#e0f2fe',
    dot: '#38bdf8',
  },
  {
    stroke: '#34d399',
    border: 'rgba(52, 211, 153, 0.42)',
    bg: 'rgba(52, 211, 153, 0.10)',
    badgeBg: 'rgba(52, 211, 153, 0.22)',
    text: '#d1fae5',
    dot: '#34d399',
  },
  {
    stroke: '#a78bfa',
    border: 'rgba(167, 139, 250, 0.42)',
    bg: 'rgba(167, 139, 250, 0.10)',
    badgeBg: 'rgba(167, 139, 250, 0.22)',
    text: '#ede9fe',
    dot: '#a78bfa',
  },
  {
    stroke: '#fb7185',
    border: 'rgba(251, 113, 133, 0.42)',
    bg: 'rgba(251, 113, 133, 0.10)',
    badgeBg: 'rgba(251, 113, 133, 0.22)',
    text: '#ffe4e6',
    dot: '#fb7185',
  },
  {
    stroke: '#fb923c',
    border: 'rgba(251, 146, 60, 0.42)',
    bg: 'rgba(251, 146, 60, 0.10)',
    badgeBg: 'rgba(251, 146, 60, 0.22)',
    text: '#ffedd5',
    dot: '#fb923c',
  },
]

interface LayoutNode {
  node: MindmapNode
  x: number
  y: number
  width: number
  height: number
  lines: string[]
  fontSize: number
  lineHeight: number
  hasChildren: boolean
  collapsed: boolean
  hiddenCount: number
  palette: BranchPalette
}

interface LayoutEdge {
  id: string
  d: string
  stroke: string
  depth: number
}

interface MindmapLayout {
  nodes: LayoutNode[]
  edges: LayoutEdge[]
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
}

function measureUnitWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0
  if (code > 0x2e80) return 2
  if (ch === ' ') return 0.7
  if (/[A-Z]/.test(ch)) return 1.2
  return 1.05
}

function wrapMindmapText(text: string, maxUnits: number): {
  lines: string[]
  maxLineUnits: number
} {
  const displayText = text.replace(/`([^`]+)`/g, '$1').trim()
  const chars = Array.from(displayText)
  if (chars.length === 0) return { lines: ['未命名节点'], maxLineUnits: 10 }

  const lines: string[] = []
  let current = ''
  let currentUnits = 0
  let maxLineUnits = 0

  for (const ch of chars) {
    const unit = measureUnitWidth(ch)
    if (currentUnits + unit > maxUnits && current.length > 0) {
      if (lines.length === 2) {
        current = current.slice(0, Math.max(1, current.length - 1)) + '…'
        currentUnits = maxUnits
        break
      }
      lines.push(current)
      maxLineUnits = Math.max(maxLineUnits, currentUnits)
      current = ch
      currentUnits = unit
    } else {
      current += ch
      currentUnits += unit
    }
  }

  if (current) {
    lines.push(current)
    maxLineUnits = Math.max(maxLineUnits, currentUnits)
  }

  return { lines, maxLineUnits }
}

function layoutMindmapTree(
  root: MindmapNode,
  collapsedIds: Set<string>,
): MindmapLayout {
  interface MeasureNode {
    node: MindmapNode
    width: number
    height: number
    lines: string[]
    fontSize: number
    lineHeight: number
    hasChildren: boolean
    collapsed: boolean
    hiddenCount: number
    children: MeasureNode[]
    subtreeHeight: number
    x: number
    y: number
    palette: BranchPalette
  }

  const verticalGap = 16
  const horizontalGap = 56
  const maxWidthByDepth = new Map<number, number>()

  function measure(node: MindmapNode): MeasureNode {
    const isRoot = node.depth === 0
    const maxUnits = isRoot ? 26 : node.depth === 1 ? 28 : 34
    const fontSize = isRoot ? 15.5 : node.depth === 1 ? 13.5 : 12.5
    const lineHeight = isRoot ? 21 : 19
    const { lines, maxLineUnits } = wrapMindmapText(node.text, maxUnits)
    const unitPx = fontSize * 0.54
    const hasChildren = node.children.length > 0
    const collapsed = hasChildren && collapsedIds.has(node.id)
    const hiddenCount = collapsed ? collectMindmapSubtreeCount(node) : 0
    const extraTogglePx = hasChildren ? 24 : 0
    const padX = isRoot ? 24 : 18
    const padY = isRoot ? 13 : 9

    const width = Math.max(
      isRoot ? 136 : 98,
      Math.ceil(maxLineUnits * unitPx + padX * 2 + extraTogglePx),
    )
    const height = Math.max(36, lines.length * lineHeight + padY * 2)

    maxWidthByDepth.set(
      node.depth,
      Math.max(maxWidthByDepth.get(node.depth) ?? 0, width),
    )

    const visibleChildren = collapsed ? [] : node.children.map(measure)
    const childrenTotalHeight = visibleChildren.reduce(
      (sum, child) => sum + child.subtreeHeight,
      0,
    )
    const subtreeHeight = Math.max(
      height + verticalGap,
      childrenTotalHeight || height + verticalGap,
    )

    const palette =
      BRANCH_PALETTES[
        Math.abs(node.branchIndex) % BRANCH_PALETTES.length
      ]

    return {
      node,
      width,
      height,
      lines,
      fontSize,
      lineHeight,
      hasChildren,
      collapsed,
      hiddenCount,
      children: visibleChildren,
      subtreeHeight,
      x: 0,
      y: 0,
      palette,
    }
  }

  const measuredRoot = measure(root)

  const xByDepth = new Map<number, number>()
  xByDepth.set(0, 48)
  for (let depth = 1; depth <= 3; depth += 1) {
    const prevX = xByDepth.get(depth - 1) ?? 48
    const prevMaxW = maxWidthByDepth.get(depth - 1) ?? 180
    xByDepth.set(depth, prevX + prevMaxW + horizontalGap)
  }

  const layoutNodes: LayoutNode[] = []
  const layoutEdges: LayoutEdge[] = []

  function place(item: MeasureNode, topY: number) {
    const x = xByDepth.get(item.node.depth) ?? 48
    if (item.children.length === 0) {
      item.x = x
      item.y = topY + item.subtreeHeight / 2
    } else {
      let cursor = topY
      for (const child of item.children) {
        place(child, cursor)
        cursor += child.subtreeHeight
      }
      const firstChild = item.children[0]
      const lastChild = item.children[item.children.length - 1]
      item.x = x
      item.y = (firstChild.y + lastChild.y) / 2
    }

    layoutNodes.push({
      node: item.node,
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      lines: item.lines,
      fontSize: item.fontSize,
      lineHeight: item.lineHeight,
      hasChildren: item.hasChildren,
      collapsed: item.collapsed,
      hiddenCount: item.hiddenCount,
      palette: item.palette,
    })

    for (const child of item.children) {
      const startX = item.x + item.width
      const startY = item.y
      const endX = child.x
      const endY = child.y
      const cpx = startX + (endX - startX) * 0.52
      layoutEdges.push({
        id: `${item.node.id}->${child.node.id}`,
        d: `M ${startX} ${startY} C ${cpx} ${startY}, ${cpx} ${endY}, ${endX} ${endY}`,
        stroke: child.palette.stroke,
        depth: child.node.depth,
      })
    }
  }

  place(measuredRoot, 40)

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const item of layoutNodes) {
    minX = Math.min(minX, item.x)
    minY = Math.min(minY, item.y - item.height / 2)
    maxX = Math.max(maxX, item.x + item.width)
    maxY = Math.max(maxY, item.y + item.height / 2)
  }

  return {
    nodes: layoutNodes,
    edges: layoutEdges,
    bounds: {
      minX: Number.isFinite(minX) ? minX : 0,
      minY: Number.isFinite(minY) ? minY : 0,
      maxX: Number.isFinite(maxX) ? maxX : 400,
      maxY: Number.isFinite(maxY) ? maxY : 300,
    },
  }
}

interface InnerProps {
  taskId: number
  title: string
  apiBaseUrl: string
  onClose: () => void
  onNotify?: (message: string, tone?: 'ok' | 'warn') => void
}

function MindmapModalContent({
  taskId,
  title,
  apiBaseUrl,
  onClose,
  onNotify,
}: InnerProps) {
  const [status, setStatus] = useState<MindmapFetchStatus>('loading')
  const [statusMessage, setStatusMessage] = useState('正在读取思维导图…')
  const [markdown, setMarkdown] = useState('')
  const [resolvedTitle, setResolvedTitle] = useState(title || '课堂思维导图')
  const [fullscreen, setFullscreen] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const [regenerating, setRegenerating] = useState(false)
  const [copied, setCopied] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)

  const [view, setView] = useState({ x: 36, y: 24, scale: 1 })
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const dragStateRef = useRef<{
    active: boolean
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)
  const lastFittedKeyRef = useRef('')

  const treeRoot = useMemo(
    () => parseMindmapMarkdown(markdown, resolvedTitle),
    [markdown, resolvedTitle],
  )
  const totalNodeCount = useMemo(() => countMindmapNodes(treeRoot), [treeRoot])
  const layout = useMemo(
    () => (treeRoot ? layoutMindmapTree(treeRoot, collapsedIds) : null),
    [treeRoot, collapsedIds],
  )

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const matchCount = useMemo(() => {
    if (!normalizedQuery || !layout) return 0
    return layout.nodes.filter((item) =>
      item.node.text.toLowerCase().includes(normalizedQuery),
    ).length
  }, [layout, normalizedQuery])

  const fitToViewport = useCallback(
    (targetLayout: MindmapLayout | null) => {
      if (!targetLayout) return
      const el = viewportRef.current
      const vw = el?.clientWidth || 1000
      const vh = el?.clientHeight || 620
      const bw = Math.max(120, targetLayout.bounds.maxX - targetLayout.bounds.minX)
      const bh = Math.max(100, targetLayout.bounds.maxY - targetLayout.bounds.minY)
      const padX = 64
      const padTop = 36
      const padBottom = 72
      const usableW = Math.max(200, vw - padX)
      const usableH = Math.max(160, vh - padTop - padBottom)
      const nextScale = Math.max(
        0.3,
        Math.min(1.2, Math.min(usableW / bw, usableH / bh)),
      )
      const nextX = (vw - bw * nextScale) / 2 - targetLayout.bounds.minX * nextScale
      const nextY =
        padTop + (usableH - bh * nextScale) / 2 - targetLayout.bounds.minY * nextScale
      setView({
        x: Math.round(nextX),
        y: Math.round(nextY),
        scale: Number(nextScale.toFixed(3)),
      })
    },
    [],
  )

  useEffect(() => {
    const controller = new AbortController()

    fetch(`${apiBaseUrl}/api/task/${taskId}/mindmap`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = (await response.json()) as MindmapApiPayload
        if (controller.signal.aborted) return
        if (!response.ok) {
          throw new Error(data.detail ?? `HTTP ${response.status}`)
        }

        const nextSubject = (data.subject || '').trim()
        const nextFilename = (data.filename || '').trim()
        if (nextSubject && nextSubject !== '通用课程') {
          setResolvedTitle(`${nextSubject} 知识导图`)
        } else if (nextFilename) {
          setResolvedTitle(nextFilename)
        }

        if (data.status === 'ready' && data.mindmap_data?.trim()) {
          setMarkdown(data.mindmap_data.trim())
          setStatus('ready')
          setStatusMessage(data.message ?? '思维导图已就绪')
        } else if (data.status === 'generating') {
          setStatus('generating')
          setStatusMessage(data.message ?? '导图正在后台生成中，请稍后刷新')
        } else if (data.status === 'pending') {
          setStatus('pending')
          setStatusMessage(
            data.message ?? '课堂笔记仍在整理中，完成后将自动在后台生成思维导图',
          )
        } else if (data.status === 'failed') {
          setStatus('failed')
          setStatusMessage(data.message ?? '思维导图生成失败')
        } else {
          setStatus('unavailable')
          setStatusMessage(data.message ?? '该任务暂无可用笔记，无法生成思维导图')
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setStatus('error')
        setStatusMessage(
          error instanceof Error ? error.message : '加载思维导图失败',
        )
      })

    return () => controller.abort()
  }, [apiBaseUrl, taskId, refreshTick])

  useEffect(() => {
    if (status !== 'generating' && status !== 'pending') return
    const timer = window.setTimeout(() => {
      setRefreshTick((tick) => tick + 1)
    }, 3500)
    return () => window.clearTimeout(timer)
  }, [status, refreshTick])

  useEffect(() => {
    if (status !== 'ready' || !layout) return
    const key = `${taskId}:${markdown.length}:${fullscreen ? 'full' : 'win'}`
    if (lastFittedKeyRef.current === key) return
    lastFittedKeyRef.current = key
    const frameState = { second: 0 }
    const raf1 = window.requestAnimationFrame(() => {
      frameState.second = window.requestAnimationFrame(() => {
        fitToViewport(layout)
      })
    })
    return () => {
      window.cancelAnimationFrame(raf1)
      if (frameState.second) window.cancelAnimationFrame(frameState.second)
    }
  }, [status, layout, taskId, markdown.length, fullscreen, fitToViewport])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => {
    const el = viewportRef.current
    if (!el || status !== 'ready') return

    function handleWheel(event: WheelEvent) {
      if (!el) return
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const pointerX = event.clientX - rect.left
      const pointerY = event.clientY - rect.top
      const factor = event.deltaY < 0 ? 1.12 : 0.89

      setView((prev) => {
        const nextScale = Math.max(0.25, Math.min(2.5, prev.scale * factor))
        const ratio = nextScale / prev.scale
        return {
          x: pointerX - (pointerX - prev.x) * ratio,
          y: pointerY - (pointerY - prev.y) * ratio,
          scale: Number(nextScale.toFixed(3)),
        }
      })
    }

    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [status])

  function zoomAroundCenter(factor: number) {
    const el = viewportRef.current
    const cx = (el?.clientWidth || 960) / 2
    const cy = (el?.clientHeight || 600) / 2
    setView((prev) => {
      const nextScale = Math.max(0.25, Math.min(2.5, prev.scale * factor))
      const ratio = nextScale / prev.scale
      return {
        x: cx - (cx - prev.x) * ratio,
        y: cy - (cy - prev.y) * ratio,
        scale: Number(nextScale.toFixed(3)),
      }
    })
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('[data-mm-toggle="true"]')) return

    event.currentTarget.setPointerCapture(event.pointerId)
    dragStateRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: view.x,
      originY: view.y,
    }
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragStateRef.current
    if (!drag || !drag.active || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    setView((prev) => ({
      ...prev,
      x: drag.originX + dx,
      y: drag.originY + dy,
    }))
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragStateRef.current
    if (drag && drag.pointerId === event.pointerId) {
      dragStateRef.current = null
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId)
      }
    }
  }

  function toggleCollapse(nodeId: string) {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(nodeId)) {
        next.delete(nodeId)
      } else {
        next.add(nodeId)
      }
      return next
    })
  }

  function expandAll() {
    setCollapsedIds(new Set())
  }

  function collapseToModules() {
    if (!treeRoot) return
    setCollapsedIds(new Set(collectCollapsibleIds(treeRoot, 1)))
  }

  async function copyMarkdown() {
    if (!markdown.trim()) return
    try {
      await navigator.clipboard.writeText(markdown)
      setCopied(true)
      onNotify?.('已复制思维导图 Markdown 大纲')
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      onNotify?.('复制失败，请检查浏览器剪贴板权限', 'warn')
    }
  }

  function exportSvg() {
    if (!layout || !svgRef.current) return
    const pad = 40
    const width = Math.ceil(layout.bounds.maxX - layout.bounds.minX + pad * 2)
    const height = Math.ceil(layout.bounds.maxY - layout.bounds.minY + pad * 2)
    const vx = Math.floor(layout.bounds.minX - pad)
    const vy = Math.floor(layout.bounds.minY - pad)

    const clone = svgRef.current.cloneNode(true) as SVGSVGElement
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
    clone.setAttribute('width', String(width))
    clone.setAttribute('height', String(height))
    clone.setAttribute('viewBox', `${vx} ${vy} ${width} ${height}`)
    clone.style.background = '#0f1114'

    const g = clone.querySelector('g[data-mm-scene="true"]')
    if (g) {
      g.setAttribute('transform', 'translate(0, 0) scale(1)')
    }

    const serializer = new XMLSerializer()
    const svgText =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      serializer.serializeToString(clone)
    const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${resolvedTitle.replace(/[\\/:*?"<>|]/g, '_') || 'mindmap'}.svg`
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    URL.revokeObjectURL(url)
    onNotify?.('已导出全局思维导图 SVG 文件')
  }

  async function handleRegenerate() {
    if (taskId <= 0 || regenerating) return
    setRegenerating(true)
    try {
      const response = await fetch(
        `${apiBaseUrl}/api/task/${taskId}/mindmap/regenerate`,
        { method: 'POST' },
      )
      const data = (await response.json()) as MindmapApiPayload
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setStatus('generating')
      setStatusMessage(data.message ?? '导图正在后台生成中，请稍后刷新')
      onNotify?.('已提交后台重新生成思维导图')
    } catch (error) {
      onNotify?.(
        error instanceof Error ? error.message : '触发重新生成失败',
        'warn',
      )
    } finally {
      setRegenerating(false)
    }
  }

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm ${
        fullscreen ? 'p-0 sm:p-3' : 'p-4 sm:p-8'
      }`}
      role="dialog"
      aria-modal="true"
      aria-label="全局思维导图"
    >
      <div
        className={`flex flex-col overflow-hidden border border-white/10 bg-[#0f1114] text-[#e4e4e7] shadow-2xl ${
          fullscreen
            ? 'h-full w-full sm:rounded-2xl'
            : 'h-[82vh] w-full max-w-6xl rounded-3xl'
        }`}
      >
        {/* 顶部工具栏 */}
        <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/10 bg-[#14171c]/95 px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#f3c969]/15 text-[#f3c969]">
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="5" cy="12" r="2.5" />
                <circle cx="19" cy="6" r="2.5" />
                <circle cx="19" cy="18" r="2.5" />
                <path
                  strokeLinecap="round"
                  d="M7.5 12h4c1.5 0 2-6 5-6M7.5 12h4c1.5 0 2 6 5 6"
                />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-semibold text-white">
                  {resolvedTitle}
                </h2>
                {status === 'ready' && totalNodeCount > 0 && (
                  <span className="shrink-0 rounded-full border border-[#f3c969]/30 bg-[#f3c969]/10 px-2 py-0.5 text-[11px] font-medium text-[#f3c969]">
                    {totalNodeCount} 个知识节点
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                全局思维导图 · 支持滚轮缩放、左键拖拽与点击节点折叠展开
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {status === 'ready' && (
              <>
                <div className="relative flex items-center">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索知识点…"
                    className="w-36 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-[#f3c969]/60 focus:outline-none sm:w-44"
                  />
                  {normalizedQuery && (
                    <span className="ml-1.5 text-[11px] text-[#f3c969]">
                      {matchCount} 处
                    </span>
                  )}
                </div>

                <div className="flex items-center rounded-lg border border-white/10 bg-white/5 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => zoomAroundCenter(0.85)}
                    className="rounded px-2 py-0.5 text-slate-300 hover:bg-white/10 hover:text-white"
                    title="缩小"
                  >
                    −
                  </button>
                  <span className="min-w-[44px] text-center text-[11px] tabular-nums text-slate-300">
                    {Math.round(view.scale * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => zoomAroundCenter(1.18)}
                    className="rounded px-2 py-0.5 text-slate-300 hover:bg-white/10 hover:text-white"
                    title="放大"
                  >
                    +
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => fitToViewport(layout)}
                  className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-white/10"
                >
                  自适应居中
                </button>
                <button
                  type="button"
                  onClick={expandAll}
                  className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-white/10"
                >
                  全部展开
                </button>
                <button
                  type="button"
                  onClick={collapseToModules}
                  className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-white/10"
                >
                  仅看主干
                </button>
                <button
                  type="button"
                  onClick={() => void copyMarkdown()}
                  className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-white/10"
                >
                  {copied ? '已复制 MD' : '复制大纲'}
                </button>
                <button
                  type="button"
                  onClick={exportSvg}
                  className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-white/10"
                >
                  导出 SVG
                </button>
              </>
            )}

            {taskId > 0 && status !== 'pending' && status !== 'unavailable' && (
              <button
                type="button"
                onClick={() => void handleRegenerate()}
                disabled={regenerating || status === 'generating'}
                className="rounded-lg border border-[#f3c969]/35 bg-[#f3c969]/12 px-2.5 py-1 text-xs font-medium text-[#f3c969] transition hover:bg-[#f3c969]/20 disabled:opacity-45"
              >
                {regenerating ? '提交中…' : '重新生成'}
              </button>
            )}

            <button
              type="button"
              onClick={() => setFullscreen((prev) => !prev)}
              className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
            >
              {fullscreen ? '窗口模式' : '全屏显示'}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-white/15 bg-white/10 px-3 py-1 text-xs font-medium text-white transition hover:bg-white/20"
            >
              关闭 Esc
            </button>
          </div>
        </header>

        {/* 主体画布区 */}
        <div className="relative flex-1 overflow-hidden">
          {status === 'loading' && (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-slate-300">
              <span className="h-8 w-8 animate-spin rounded-full border-2 border-white/15 border-t-[#f3c969]" />
              <p className="text-sm">{statusMessage}</p>
            </div>
          )}

          {(status === 'generating' || status === 'pending') && (
            <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[#f3c969]/30 bg-[#f3c969]/10">
                <span className="h-6 w-6 animate-spin rounded-full border-2 border-[#f3c969]/30 border-t-[#f3c969]" />
              </div>
              <div className="max-w-md space-y-1.5">
                <p className="text-base font-semibold text-white">
                  {statusMessage}
                </p>
                <p className="text-xs leading-5 text-slate-400">
                  后台正在提炼整堂课的知识脉络，不影响你正常观看动态板书与语音讲解。系统每隔数秒会自动检测最新进度。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRefreshTick((tick) => tick + 1)}
                className="rounded-full bg-[#f3c969] px-5 py-2 text-xs font-semibold text-slate-900 transition hover:bg-[#f7d47d]"
              >
                立即刷新状态
              </button>
            </div>
          )}

          {(status === 'failed' || status === 'error' || status === 'unavailable') && (
            <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
              <div className="max-w-md space-y-2 rounded-2xl border border-white/10 bg-white/5 p-6">
                <p className="text-sm font-semibold text-amber-300">
                  {status === 'unavailable' ? '暂无法生成思维导图' : '导图暂未就绪'}
                </p>
                <p className="break-words text-xs leading-5 text-slate-300">
                  {statusMessage}
                </p>
                <div className="flex items-center justify-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setRefreshTick((tick) => tick + 1)}
                    className="rounded-full border border-white/15 px-4 py-1.5 text-xs text-slate-200 transition hover:bg-white/10"
                  >
                    刷新重试
                  </button>
                  {taskId > 0 && status !== 'unavailable' && (
                    <button
                      type="button"
                      onClick={() => void handleRegenerate()}
                      disabled={regenerating}
                      className="rounded-full bg-[#f3c969] px-4 py-1.5 text-xs font-semibold text-slate-900 transition hover:bg-[#f7d47d] disabled:opacity-50"
                    >
                      {regenerating ? '提交中…' : '后台重新生成'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {status === 'ready' && !layout && (
            <div className="flex h-full items-center justify-center text-sm text-slate-400">
              思维导图数据解析为空，请点击右上角「重新生成」。
            </div>
          )}

          {status === 'ready' && layout && (
            <div
              ref={viewportRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="h-full w-full cursor-grab select-none active:cursor-grabbing"
              style={{
                background:
                  'radial-gradient(circle at 50% 0%, rgba(243,201,105,0.06), transparent 60%), #0f1114',
              }}
            >
              <svg
                ref={svgRef}
                className="h-full w-full"
                aria-label="全局知识思维导图画布"
              >
                <defs>
                  <pattern
                    id="mm-grid-dots"
                    width="28"
                    height="28"
                    patternUnits="userSpaceOnUse"
                  >
                    <circle
                      cx="14"
                      cy="14"
                      r="1"
                      fill="rgba(255,255,255,0.06)"
                    />
                  </pattern>
                </defs>
                <rect width="100%" height="100%" fill="url(#mm-grid-dots)" />

                <g
                  data-mm-scene="true"
                  transform={`translate(${view.x}, ${view.y}) scale(${view.scale})`}
                >
                  {/* 贝塞尔曲线连接枝干 */}
                  {layout.edges.map((edge) => (
                    <path
                      key={edge.id}
                      d={edge.d}
                      fill="none"
                      stroke={edge.stroke}
                      strokeOpacity={edge.depth === 1 ? 0.72 : 0.48}
                      strokeWidth={edge.depth === 1 ? 2.4 : 1.7}
                      strokeLinecap="round"
                    />
                  ))}

                  {/* 节点卡片 */}
                  {layout.nodes.map((item) => {
                    const isRoot = item.node.depth === 0
                    const isMatched =
                      normalizedQuery.length > 0 &&
                      item.node.text.toLowerCase().includes(normalizedQuery)
                    const boxX = item.x
                    const boxY = item.y - item.height / 2
                    const textStartX = boxX + (isRoot ? 20 : 16)
                    const firstLineY =
                      item.y -
                      ((item.lines.length - 1) * item.lineHeight) / 2 +
                      item.fontSize * 0.34

                    const strokeColor = isMatched
                      ? '#fde047'
                      : isRoot
                        ? '#f3c969'
                        : item.palette.border
                    const fillColor = isMatched
                      ? 'rgba(250, 204, 21, 0.20)'
                      : isRoot
                        ? 'rgba(243, 201, 105, 0.16)'
                        : item.palette.bg

                    return (
                      <g key={item.node.id}>
                        <rect
                          x={boxX}
                          y={boxY}
                          width={item.width}
                          height={item.height}
                          rx={isRoot ? 14 : 10}
                          ry={isRoot ? 14 : 10}
                          fill={fillColor}
                          stroke={strokeColor}
                          strokeWidth={isMatched || isRoot ? 1.8 : 1.2}
                        />

                        {!isRoot && (
                          <circle
                            cx={boxX + 9}
                            cy={item.y}
                            r={2.8}
                            fill={item.palette.dot}
                          />
                        )}

                        <text
                          x={textStartX}
                          y={firstLineY}
                          fill={isRoot ? '#fef3c7' : item.palette.text}
                          fontSize={item.fontSize}
                          fontWeight={isRoot ? 600 : item.node.depth === 1 ? 600 : 400}
                          className="code-no-ligatures"
                          style={{
                            fontFamily:
                              "'Inter', 'PingFang SC', 'Microsoft YaHei', sans-serif",
                          }}
                        >
                          {item.lines.map((line, lineIdx) => (
                            <tspan
                              key={`${item.node.id}-l-${lineIdx}`}
                              x={textStartX}
                              dy={lineIdx === 0 ? 0 : item.lineHeight}
                            >
                              {line}
                            </tspan>
                          ))}
                        </text>

                        {item.hasChildren && (
                          <g
                            data-mm-toggle="true"
                            onClick={(event) => {
                              event.stopPropagation()
                              toggleCollapse(item.node.id)
                            }}
                            style={{ cursor: 'pointer' }}
                          >
                            <rect
                              x={boxX + item.width - 24}
                              y={item.y - 9}
                              width={20}
                              height={18}
                              rx={9}
                              fill={item.palette.badgeBg}
                              stroke={item.palette.border}
                              strokeWidth={1}
                            />
                            <text
                              x={boxX + item.width - 14}
                              y={item.y + 3.5}
                              textAnchor="middle"
                              fill="#ffffff"
                              fontSize={10.5}
                              fontWeight={600}
                            >
                              {item.collapsed ? `+${item.hiddenCount}` : '−'}
                            </text>
                          </g>
                        )}
                      </g>
                    )
                  })}
                </g>
              </svg>

              {/* 底部极简提示条 */}
              <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-white/10 bg-[#14171c]/85 px-3.5 py-1 text-[11px] text-slate-400 backdrop-blur">
                左键拖拽平移 · 滚轮缩放 · 点击节点右侧 − / + 折叠展开 · Esc 退出
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default function MindmapModal({
  open,
  taskId,
  title,
  apiBaseUrl,
  onClose,
  onNotify,
}: MindmapModalProps) {
  if (!open || taskId === null) return null

  return (
    <MindmapModalContent
      key={taskId}
      taskId={taskId}
      title={title}
      apiBaseUrl={apiBaseUrl}
      onClose={onClose}
      onNotify={onNotify}
    />
  )
}
