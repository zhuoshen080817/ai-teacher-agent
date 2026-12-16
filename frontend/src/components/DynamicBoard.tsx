import {
  Component,
  memo,
  type ErrorInfo,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { validateBoardHtml } from '../lib/boardUtils'
import { COLORS, FONTS } from '../styles/tokens'

export interface BoardTrigger {
  key: number
  trigger: string
  highlightLines?: number[]
  /** 可选增量揭晓模式：按句逐步显示前 revealCount 个动画节点（边讲边写） */
  revealCount?: number
  revealTotal?: number
}

export interface DynamicBoardProps {
  htmlCode: string
  trigger: BoardTrigger | null
  defaultTrigger?: string
  segmentIndex: number
  focusLabel?: string
  isActive?: boolean
  label?: string
  pptPage?: number | null
  highlightLines?: number[]
  fallbackText?: string
  tall?: boolean
  fill?: boolean
  headless?: boolean
  onReady?: () => void
  onAnimationComplete?: (triggerKey: number) => void
  onRenderFallback?: (reason: string) => void
}

const BASE_STYLE = `
  html, body {
    margin: 0;
    width: 100%;
    min-height: 100%;
    max-width: 100%;
    overflow-x: hidden;
    word-break: break-word;
    overflow-wrap: break-word;
    background: transparent;
    color: ${COLORS.fg1};
    font-family: ${FONTS.sans};
    -webkit-font-smoothing: antialiased;
  }
  *, *::before, *::after { box-sizing: border-box; }
  body { padding: 32px 40px; overflow-y: auto; }
  @media (max-width: 640px) {
    body { padding: 14px 16px; }
  }
  img, svg, canvas, video, iframe {
    max-width: 100%;
    height: auto;
  }
  .__board_scroll_x__ {
    display: block;
    width: 100%;
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    -webkit-overflow-scrolling: touch;
  }
  pre, .katex-display, .math-display {
    max-width: 100%;
    overflow-x: auto;
    overflow-y: hidden;
    -webkit-overflow-scrolling: touch;
  }
  .katex {
    max-width: 100%;
  }
  table {
    border-collapse: collapse;
  }
  #__board_fit_outer__ {
    width: 100%;
    max-width: 100%;
    overflow-x: hidden;
  }
  #__board_fit_root__ {
    max-width: 100%;
    transform-origin: top left;
  }
  pre, code {
    font-family: ${FONTS.mono};
  }
  .board-code-line-highlight {
    background: ${COLORS.accentSoft} !important;
    border-radius: 6px;
    transition: background 150ms cubic-bezier(0.2, 0.9, 0.3, 1);
  }
  ::selection { background: ${COLORS.accentSoft}; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb {
    background: ${COLORS.lineStrong};
    border-radius: 999px;
  }
`

const GUARDRAIL_STYLE = `
  html, body {
    max-width: 100% !important;
    min-width: 0 !important;
    overflow-x: hidden !important;
    word-break: break-word;
    overflow-wrap: break-word;
  }
  #__board_fit_outer__ {
    width: 100% !important;
    max-width: 100% !important;
    overflow-x: hidden !important;
  }
  img, canvas, video {
    max-width: 100% !important;
    height: auto !important;
  }
  .__board_scroll_x__, pre, .katex-display, .math-display {
    max-width: 100% !important;
    overflow-x: auto !important;
    overflow-y: hidden !important;
    -webkit-overflow-scrolling: touch;
  }
`

function buildRuntime(boardId: string, defaultTrigger = 'reveal-1'): string {
  const escapedId = JSON.stringify(boardId)
  const escapedDefaultTrigger = JSON.stringify(defaultTrigger || 'reveal-1')
  return `
  (function () {
    var BOARD_ID = ${escapedId};
    var DEFAULT_TRIGGER = ${escapedDefaultTrigger};
    var hasPlayed = false;
    var doneTimer = 0;
    var fitRaf = 0;

    function ensureFitWrapper() {
      if (!document.body) return null;
      var outer = document.getElementById('__board_fit_outer__');
      var root = document.getElementById('__board_fit_root__');
      if (!outer || !root) {
        outer = document.createElement('div');
        outer.id = '__board_fit_outer__';
        root = document.createElement('div');
        root.id = '__board_fit_root__';
        var nodes = Array.prototype.slice.call(document.body.childNodes);
        nodes.forEach(function (node) {
          if (node.nodeType === 1 && node.tagName === 'SCRIPT') return;
          root.appendChild(node);
        });
        outer.appendChild(root);
        document.body.insertBefore(outer, document.body.firstChild);
      }
      return { outer: outer, root: root };
    }

    function wrapScrollableBlocks(root) {
      if (!root) return;
      var tables = root.querySelectorAll('table');
      for (var i = 0; i < tables.length; i += 1) {
        var table = tables[i];
        var parent = table.parentElement;
        if (parent && parent.classList && parent.classList.contains('__board_scroll_x__')) {
          continue;
        }
        var wrapper = document.createElement('div');
        wrapper.className = '__board_scroll_x__';
        if (parent) {
          parent.insertBefore(wrapper, table);
          wrapper.appendChild(table);
        }
      }
      var mathBlocks = root.querySelectorAll('.katex-display, .math-display');
      for (var j = 0; j < mathBlocks.length; j += 1) {
        mathBlocks[j].style.maxWidth = '100%';
        mathBlocks[j].style.overflowX = 'auto';
        mathBlocks[j].style.overflowY = 'hidden';
      }
    }

    function isInsideLocalScroller(el) {
      var cur = el;
      while (cur && cur.nodeType === 1) {
        if (
          cur.tagName === 'PRE' ||
          (cur.classList &&
            (cur.classList.contains('__board_scroll_x__') ||
              cur.classList.contains('katex-display') ||
              cur.classList.contains('math-display')))
        ) {
          return true;
        }
        cur = cur.parentElement;
      }
      return false;
    }

    function fitToViewport() {
      var refs = ensureFitWrapper();
      if (!refs) return;
      var outer = refs.outer;
      var root = refs.root;
      wrapScrollableBlocks(root);

      root.style.transform = '';
      root.style.width = '';
      root.style.maxWidth = '100%';
      outer.style.height = '';

      var availW = outer.clientWidth || document.documentElement.clientWidth || 0;
      if (!availW) return;

      var contentW = root.scrollWidth || availW;
      var rootRect = root.getBoundingClientRect();
      var wideEls = root.querySelectorAll('svg, canvas, [style*="width"], [style*="min-width"]');
      for (var i = 0; i < wideEls.length; i += 1) {
        var el = wideEls[i];
        if (isInsideLocalScroller(el)) continue;
        var rect = el.getBoundingClientRect();
        var rightEdge = Math.ceil(rect.right - rootRect.left);
        if (rightEdge > contentW) contentW = rightEdge;
        if (el.scrollWidth > contentW && el.tagName !== 'TABLE') {
          contentW = el.scrollWidth;
        }
      }

      if (contentW > availW + 2) {
        var scale = Math.max(0.32, Math.min(1, availW / contentW));
        root.style.maxWidth = 'none';
        root.style.width = contentW + 'px';
        root.style.transform = 'scale(' + scale.toFixed(4) + ')';
        outer.style.height = Math.ceil(root.scrollHeight * scale) + 'px';
      }
    }

    function scheduleFit() {
      if (fitRaf) window.cancelAnimationFrame(fitRaf);
      fitRaf = window.requestAnimationFrame(function () {
        fitRaf = 0;
        fitToViewport();
      });
    }

    function notify(type, extra) {
      try {
        var payload = { type: type, boardId: BOARD_ID };
        if (extra) {
          for (var key in extra) {
            if (Object.prototype.hasOwnProperty.call(extra, key)) {
              payload[key] = extra[key];
            }
          }
        }
        window.parent.postMessage(payload, '*');
      } catch (e) {}
    }

    window.onerror = function (msg) {
      notify('board:error', { reason: String(msg || '板书脚本运行异常') });
      return true;
    };
    window.addEventListener('unhandledrejection', function () {
      notify('board:error', { reason: '板书异步渲染异常' });
    });

    function reveal(node) {
      if (!node || !node.style) return;
      node.style.setProperty('opacity', '1', 'important');
      node.style.setProperty('transform', 'none', 'important');
      node.style.setProperty('filter', 'none', 'important');
      node.style.setProperty('clip-path', 'none', 'important');
      node.style.setProperty('visibility', 'visible', 'important');
      node.style.strokeDashoffset = '0';
      if (window.getComputedStyle(node).display === 'none') {
        node.style.setProperty('display', 'block', 'important');
      }
    }

    function activate(node) {
      node.classList.add('is-active');
      if (node.hasAttribute && node.hasAttribute('stroke-dasharray')) {
        node.style.strokeDashoffset = '0';
      }
    }

    function applyHighlightLines(lines) {
      Array.prototype.forEach.call(
        document.querySelectorAll('.board-code-line-highlight'),
        function (el) { el.classList.remove('board-code-line-highlight'); }
      );
      if (!Array.isArray(lines) || !lines.length) return;
      var set = {};
      lines.forEach(function (n) {
        var num = Number(n);
        if (Number.isFinite(num) && num > 0) set[num] = true;
      });
      var matched = 0;
      Array.prototype.forEach.call(
        document.querySelectorAll('[data-line]'),
        function (el) {
          var lineNo = Number(el.getAttribute('data-line'));
          if (set[lineNo]) {
            el.classList.add('board-code-line-highlight');
            matched += 1;
          }
        }
      );
      if (matched > 0) return;
      var codeLines = document.querySelectorAll('.code-line, pre code > span, pre > div');
      if (codeLines.length > 0) {
        Array.prototype.forEach.call(codeLines, function (el, idx) {
          if (set[idx + 1]) el.classList.add('board-code-line-highlight');
        });
      }
    }

    function hasVisibleContent() {
      var text = (document.body && document.body.innerText || '').trim();
      var svgs = document.querySelectorAll('svg');
      if (svgs.length > 0) {
        for (var i = 0; i < svgs.length; i += 1) {
          var rect = svgs[i].getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) return true;
        }
      }
      if (!text) return false;
      var rect = document.body.getBoundingClientRect();
      return rect.height > 0;
    }

    function revealAll() {
      document.body.classList.add('is-active');
      Array.prototype.forEach.call(
        document.querySelectorAll('body *'),
        reveal
      );
    }

    function play(raw, triggerKey, highlightLines) {
      hasPlayed = true;
      if (doneTimer) {
        window.clearTimeout(doneTimer);
        doneTimer = 0;
      }
      applyHighlightLines(highlightLines);

      var name = String(raw || 'reveal-1').replace(/[^A-Za-z0-9_-]/g, '');
      if (!name) name = 'reveal-1';
      var nodes = [];
      try {
        nodes = Array.prototype.slice.call(document.querySelectorAll('.' + name));
      } catch (error) {}
      if (!nodes.length) {
        nodes = Array.prototype.slice.call(
          document.querySelectorAll('[data-reveal]')
        );
      }
      if (!nodes.length) {
        revealAll();
        if (!hasVisibleContent()) {
          notify('board:error', { reason: '板书未渲染出可见内容' });
          return;
        }
        doneTimer = window.setTimeout(function () {
          notify('board:done', { triggerKey: triggerKey || 0 });
        }, 300);
        scheduleFit();
        return;
      }

      nodes.forEach(function (node, index) {
        window.setTimeout(function () {
          activate(node);
        }, index * 70);
      });

      var settleMs = Math.min(900, Math.max(360, nodes.length * 70 + 220));
      doneTimer = window.setTimeout(function () {
        var stuck = 0;
        nodes.forEach(function (node) {
          var style = window.getComputedStyle(node);
          if (
            style.opacity === '0' ||
            style.visibility === 'hidden' ||
            style.display === 'none'
          ) {
            stuck += 1;
            reveal(node);
          }
        });
        if (stuck === nodes.length) {
          document.body.classList.add('is-active');
        }
        if (!hasVisibleContent()) {
          notify('board:error', { reason: '板书动画执行后仍无可见内容' });
          return;
        }
        scheduleFit();
        notify('board:done', { triggerKey: triggerKey || 0 });
      }, settleMs);
      scheduleFit();
    }

    function playStep(raw, triggerKey, highlightLines, revealCount, revealTotal) {
      hasPlayed = true;
      applyHighlightLines(highlightLines);
      var name = String(raw || 'reveal-1').replace(/[^A-Za-z0-9_-]/g, '');
      if (!name) name = 'reveal-1';
      var nodes = [];
      try {
        nodes = Array.prototype.slice.call(document.querySelectorAll('.' + name));
      } catch (error) {}
      if (!nodes.length) {
        revealAll();
        scheduleFit();
        notify('board:done', { triggerKey: triggerKey || 0 });
        return;
      }
      var total = Math.max(1, Number(revealTotal) || nodes.length);
      var ratio = Math.min(1, Math.max(0, (Number(revealCount) || 1) / total));
      var targetCount = Math.min(nodes.length, Math.max(1, Math.ceil(nodes.length * ratio)));
      for (var i = 0; i < targetCount; i += 1) {
        activate(nodes[i]);
        reveal(nodes[i]);
      }
      scheduleFit();
      notify('board:done', { triggerKey: triggerKey || 0 });
    }

    window.addEventListener('message', function (event) {
      var data = event.data || {};
      if (data.type === 'board:play') {
        if (typeof data.revealCount === 'number' && data.revealCount > 0) {
          playStep(data.trigger, data.triggerKey, data.highlightLines, data.revealCount, data.revealTotal);
        } else {
          play(data.trigger, data.triggerKey, data.highlightLines);
        }
      }
    });

    window.addEventListener('resize', scheduleFit);
    window.addEventListener('load', scheduleFit);
    if (typeof ResizeObserver !== 'undefined' && document.documentElement) {
      try {
        var ro = new ResizeObserver(scheduleFit);
        ro.observe(document.documentElement);
      } catch (e) {}
    }

    function scheduleAutoReveal() {
      // 架构红线：板书渲染严禁等待 TTS Promise；若父容器未发送 trigger，180ms 内自动揭晓全部节点
      window.setTimeout(function () {
        if (!hasPlayed) {
          play(DEFAULT_TRIGGER, 0, []);
        }
      }, 180);
    }

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      scheduleFit();
      notify('board:ready');
      scheduleAutoReveal();
    } else {
      window.addEventListener('DOMContentLoaded', function () {
        scheduleFit();
        notify('board:ready');
        scheduleAutoReveal();
      });
    }
  })();
`
}

function buildSrcDoc(htmlCode: string, boardId: string, defaultTrigger = 'reveal-1') {
  const safeHtml = htmlCode
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<meta[^>]+Content-Security-Policy[^>]*>/gi, '')
  const csp =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
    "style-src 'unsafe-inline'; img-src data:; font-src data:; " +
    'script-src \'unsafe-inline\';">'
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">${csp}<style>${BASE_STYLE}</style>`
  const guardrail = `<style>${GUARDRAIL_STYLE}</style>`
  const runtime = `<script>${buildRuntime(boardId, defaultTrigger)}</script>`

  if (/<html[\s>]/i.test(safeHtml)) {
    let doc = safeHtml
    if (/<head[^>]*>/i.test(doc)) {
      doc = doc.replace(/<head([^>]*)>/i, `<head$1>${head}`)
    } else {
      doc = doc.replace(/<html([^>]*)>/i, `<html$1><head>${head}</head>`)
    }
    if (/<\/head>/i.test(doc)) {
      doc = doc.replace(/<\/head>/i, `${guardrail}</head>`)
    } else {
      doc = `${guardrail}${doc}`
    }
    if (/<\/body>/i.test(doc)) {
      doc = doc.replace(/<\/body>/i, `${runtime}</body>`)
    } else {
      doc += runtime
    }
    return doc
  }

  return `<!DOCTYPE html><html><head>${head}${guardrail}</head><body>${safeHtml}${runtime}</body></html>`
}

interface BoardBoundaryProps {
  plainLines: string[]
  children: ReactNode
}

interface BoardBoundaryState {
  hasError: boolean
}

class BoardErrorBoundary extends Component<
  BoardBoundaryProps,
  BoardBoundaryState
> {
  state: BoardBoundaryState = { hasError: false }

  static getDerivedStateFromError(): BoardBoundaryState {
    return { hasError: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[DynamicBoard] 渲染异常，已自动降级为纯文本板书', error, info)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-110 space-y-2.5 bg-stage p-6 text-body text-fg-2 lg:min-h-125">
          <div className="mb-3 inline-flex items-center gap-2 rounded-sm border border-accent/30 bg-accent-soft px-3 py-1.5 text-meta text-accent">
            板书组件出现渲染异常，已自动切换为纯文本展示
          </div>
          {this.props.plainLines.map((line, index) => (
            <p key={`err-line-${index}`} className="whitespace-pre-wrap">
              {line}
            </p>
          ))}
        </div>
      )
    }
    return this.props.children
  }
}

function DynamicBoard({
  htmlCode,
  trigger,
  defaultTrigger = 'reveal-1',
  segmentIndex,
  focusLabel,
  isActive = false,
  label,
  pptPage,
  highlightLines,
  fallbackText,
  tall = false,
  fill = false,
  headless = false,
  onReady,
  onAnimationComplete,
  onRenderFallback,
}: DynamicBoardProps) {
  const boardId = useId()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [readyKey, setReadyKey] = useState('')
  const [fallbackState, setFallbackState] = useState<{
    key: string
    reason: string
  } | null>(null)
  const [retrySeed, setRetrySeed] = useState(0)

  const validation = useMemo(
    () => validateBoardHtml(htmlCode, fallbackText),
    [htmlCode, fallbackText],
  )
  const srcDoc = useMemo(
    () => (validation.valid ? buildSrcDoc(htmlCode, boardId, defaultTrigger) : ''),
    [htmlCode, boardId, defaultTrigger, validation.valid],
  )

  const instanceKey = `${srcDoc}::${retrySeed}`
  const ready = readyKey === instanceKey
  const runtimeFallbackReason =
    fallbackState?.key === instanceKey ? fallbackState.reason : ''

  const effectiveFallbackReason = !validation.valid
    ? validation.reason
    : runtimeFallbackReason

  const isBoardReady = ready || Boolean(effectiveFallbackReason)
  useEffect(() => {
    if (isBoardReady) {
      onReady?.()
    }
  }, [isBoardReady, onReady])

  const activeHighlightLines = useMemo(() => {
    const source =
      trigger?.highlightLines && trigger.highlightLines.length > 0
        ? trigger.highlightLines
        : highlightLines ?? []
    return source.filter((line) => Number.isFinite(line) && line > 0)
  }, [trigger, highlightLines])

  useEffect(() => {
    if (!validation.valid) {
      onRenderFallback?.(validation.reason)
      if (trigger) {
        onAnimationComplete?.(trigger.key)
      }
    }
  }, [validation.valid, validation.reason, trigger, onRenderFallback, onAnimationComplete])

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      const frameWindow = iframeRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) return
      const data = event.data as
        | {
            type?: string
            boardId?: string
            triggerKey?: number
            reason?: string
          }
        | undefined
      if (!data || data.boardId !== boardId) return

      if (data.type === 'board:ready') {
        setReadyKey(instanceKey)
      } else if (data.type === 'board:done') {
        if (typeof data.triggerKey === 'number' && data.triggerKey > 0) {
          onAnimationComplete?.(data.triggerKey)
        }
      } else if (data.type === 'board:error') {
        const reason = data.reason || '板书渲染异常'
        setFallbackState({ key: instanceKey, reason })
        onRenderFallback?.(reason)
        if (trigger) {
          onAnimationComplete?.(trigger.key)
        }
      }
    }

    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [boardId, instanceKey, trigger, onAnimationComplete, onRenderFallback])

  useEffect(() => {
    if (effectiveFallbackReason) {
      if (trigger) {
        onAnimationComplete?.(trigger.key)
      }
      return
    }
    if (!ready) return
    const frame = iframeRef.current
    if (!frame?.contentWindow) return

    // 架构红线：板书渲染严禁等待 TTS Promise；即使 trigger 为空也在 iframe 就绪后立即渲染
    frame.contentWindow.postMessage(
      {
        type: 'board:play',
        trigger: trigger?.trigger || defaultTrigger || 'reveal-1',
        triggerKey: trigger?.key ?? 0,
        highlightLines: activeHighlightLines,
        revealCount: trigger?.revealCount,
        revealTotal: trigger?.revealTotal,
      },
      '*',
    )
  }, [
    ready,
    trigger,
    defaultTrigger,
    effectiveFallbackReason,
    activeHighlightLines,
    onAnimationComplete,
  ])

  const heightClass = fill
    ? 'h-full w-full'
    : tall
      ? 'h-[clamp(340px,60vh,560px)]'
      : 'h-[clamp(260px,40vh,450px)]'

  return (
    <div
      className={
        headless
          ? `lecture-board ${fill ? 'h-full w-full' : ''}`
          : `lecture-board overflow-hidden rounded-md border transition-colors duration-300 ${
              isActive ? 'border-line-strong' : 'border-line-subtle'
            } ${fill ? 'h-full w-full' : ''}`
      }
    >
      {!headless && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-subtle bg-surface-2 px-4 py-2">
          <div className="flex items-center gap-2 text-meta text-fg-3">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isActive ? 'bg-accent' : 'bg-fg-3'
              }`}
            />
            动态板书
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {typeof pptPage === 'number' && pptPage > 0 && (
              <span className="rounded-xs bg-accent-soft px-2 py-0.5 text-meta text-accent">
                PPT p.{pptPage}
              </span>
            )}
            {activeHighlightLines.length > 0 && (
              <span className="rounded-xs bg-surface-3 px-2 py-0.5 text-meta text-fg-2">
                高亮第 {activeHighlightLines.join(', ')} 行
              </span>
            )}
            {focusLabel && (
              <span className="max-w-55 truncate rounded-xs bg-surface-3 px-2 py-0.5 text-meta text-fg-2">
                {focusLabel}
              </span>
            )}
            <span className="text-meta text-fg-3">
              {label ?? `第 ${segmentIndex + 1} 段`}
            </span>
          </div>
        </div>
      )}

      <BoardErrorBoundary plainLines={validation.plainLines}>
        {effectiveFallbackReason ? (
          <div className={`dark-scroll overflow-y-auto bg-transparent p-4 lg:p-8 ${heightClass}`}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-sm bg-surface-2 px-4 py-2 text-meta text-fg-2">
              <span>
                板书 HTML 渲染容错触发（{effectiveFallbackReason}
                ），已自动降级为纯文本板书
              </span>
              {validation.valid && (
                <button
                  type="button"
                  onClick={() => {
                    setFallbackState(null)
                    setRetrySeed((prev) => prev + 1)
                  }}
                  className="inline-flex min-h-touch min-w-touch cursor-pointer items-center justify-center rounded-xs bg-surface-3 px-3 py-1 text-meta text-accent transition hover:text-fg-1 lg:min-h-0 lg:min-w-0 lg:px-2.5 lg:py-0.5"
                >
                  重试渲染
                </button>
              )}
            </div>
            <div className="space-y-3 text-read text-fg-1">
              {validation.plainLines.map((line, index) => (
                <p
                  key={`fallback-line-${index}`}
                  className={`whitespace-pre-wrap rounded-xs px-2 py-0.5 ${
                    activeHighlightLines.includes(index + 1)
                      ? 'bg-accent-soft'
                      : ''
                  }`}
                >
                  {line}
                </p>
              ))}
            </div>
          </div>
        ) : (
          <iframe
            key={`${boardId}-${retrySeed}`}
            ref={iframeRef}
            title="李老师的动态板书"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={srcDoc}
            onLoad={() => setReadyKey(instanceKey)}
            className={`w-full border-0 bg-stage ${heightClass}`}
          />
        )}
      </BoardErrorBoundary>
    </div>
  )
}

export default memo(DynamicBoard)
