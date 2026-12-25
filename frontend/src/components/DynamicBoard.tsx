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
import { audioBus } from '../lib/audioBus'
import { validateBoardHtml } from '../lib/boardUtils'
import { buildFxRuntimeSnippet, buildFxStyle, FX_LIMITS } from '../lib/dynamicBoardFx'
import { CHALKBOARD_COLORS } from '../lib/classroomPalette'
import { FONTS } from '../styles/tokens'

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
    color: ${CHALKBOARD_COLORS.chalkWhite};
    font-family: ${FONTS.sans};
    -webkit-font-smoothing: antialiased;
  }
  *, *::before, *::after { box-sizing: border-box; }
  body { padding: 28px 36px 56px; overflow-y: auto; }
  @media (max-width: 640px) {
    body { padding: 14px 16px 40px; }
  }
  h1, h2, h3 {
    color: ${CHALKBOARD_COLORS.chalkGold};
    letter-spacing: -0.01em;
  }
  strong, b {
    color: ${CHALKBOARD_COLORS.chalkGold};
  }
  mark {
    background: ${CHALKBOARD_COLORS.chalkGoldSoft};
    color: ${CHALKBOARD_COLORS.chalkGold};
    padding: 1px 6px;
    border-radius: 5px;
  }
  .warning, [data-kind="warning"], [class*="warn"], [class*="pitfall"], [class*="danger"] {
    color: ${CHALKBOARD_COLORS.chalkCoral};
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
  .katex, .katex-display, .math-display {
    color: ${CHALKBOARD_COLORS.chalkMint};
    max-width: 100%;
  }
  .katex-display, .math-display {
    padding: 8px 12px;
    border-left: 2px solid ${CHALKBOARD_COLORS.chalkMint};
    background: rgba(9, 20, 17, 0.42);
    border-radius: 6px;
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
    color: ${CHALKBOARD_COLORS.chalkMint};
  }
  pre {
    background: rgba(9, 20, 17, 0.56);
    border: 1px solid rgba(124, 229, 197, 0.22);
    border-radius: 8px;
    padding: 12px 14px;
  }
  :not(pre) > code {
    background: rgba(9, 20, 17, 0.52);
    border: 1px solid rgba(124, 229, 197, 0.22);
    padding: 1px 6px;
    border-radius: 5px;
    font-size: 0.92em;
  }
  .board-code-line-highlight {
    background: ${CHALKBOARD_COLORS.chalkGoldSoft} !important;
    border-radius: 6px;
    transition: background 150ms cubic-bezier(0.2, 0.9, 0.3, 1);
  }
  ::selection { background: ${CHALKBOARD_COLORS.chalkGoldSoft}; }
  ::-webkit-scrollbar { width: 8px; height: 8px; }
  ::-webkit-scrollbar-thumb {
    background: rgba(243, 245, 238, 0.24);
    border-radius: 999px;
  }
${buildFxStyle()}
`

const GUARDRAIL_STYLE = `
  html, body {
    max-width: 100% !important;
    min-width: 0 !important;
    background: transparent !important;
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
      if (node.getAttribute && node.getAttribute('data-fx-chibi') === '1') return;
      if (node.closest && node.closest('[data-fx-chibi="1"]')) return;
      var tag = (node.tagName || '').toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'DEFS' || tag === 'MARKER' || tag === 'TITLE') {
        return;
      }
      if (node.classList) {
        node.classList.remove('fx-pre', 'fx-will-change');
      }
      node.style.willChange = '';
      node.style.setProperty('opacity', '1', 'important');
      if (node.id !== '__board_fit_root__' && node.id !== '__board_fit_outer__') {
        var isSvgChild = typeof SVGElement !== 'undefined' && node instanceof SVGElement && tag !== 'SVG';
        if (!isSvgChild) {
          node.style.setProperty('transform', 'none', 'important');
        }
      }
      node.style.setProperty('filter', 'none', 'important');
      node.style.setProperty('clip-path', 'none', 'important');
      node.style.setProperty('visibility', 'visible', 'important');
      node.style.strokeDashoffset = '0';
      if (tag !== 'SVG' && !(typeof SVGElement !== 'undefined' && node instanceof SVGElement)) {
        if (window.getComputedStyle(node).display === 'none') {
          node.style.setProperty('display', 'block', 'important');
        }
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
${buildFxRuntimeSnippet()}
    function resolvePlayNodes(raw) {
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
      if (!nodes.length && fxState.blockNodes.length) {
        nodes = fxState.blockNodes.slice();
      }
      return nodes;
    }

    function play(raw, triggerKey, highlightLines) {
      hasPlayed = true;
      fxState.isStepMode = false;
      fxState.doneEmitted = false;
      fxState.lastTriggerKey = triggerKey || 0;
      if (doneTimer) {
        window.clearTimeout(doneTimer);
        doneTimer = 0;
      }
      fxClearTimers();

      var refs = ensureFitWrapper();
      if (refs && refs.root && !fxState.initialized) {
        autoFx(refs.root);
      }
      applyHighlightLines(highlightLines);

      var reduced = fxIsReducedMotion();
      if (refs && refs.root && !fxState.underlinesMeasured) {
        fxCollectUnderlines(refs.root, reduced);
      }
      var viewportW = fxViewportWidth() || 1024;
      var isNarrow = viewportW < ${FX_LIMITS.narrowBreakpointPx};
      var maxConcurrent = isNarrow ? ${FX_LIMITS.narrowConcurrencyMax} : ${FX_LIMITS.desktopConcurrencyMax};
      var nodes = resolvePlayNodes(raw);

      if (!nodes.length) {
        revealAll();
        fxSettleAllAccents();
        if (!hasVisibleContent()) {
          notify('board:error', { reason: '板书未渲染出可见内容' });
          return;
        }
        scheduleFit();
        if (reduced) {
          fxState.doneEmitted = true;
          notify('board:done', { triggerKey: triggerKey || 0 });
        } else {
          doneTimer = window.setTimeout(function () {
            fxState.doneEmitted = true;
            notify('board:done', { triggerKey: triggerKey || 0 });
          }, 300);
        }
        return;
      }

      if (reduced) {
        for (var r = 0; r < nodes.length; r += 1) {
          activate(nodes[r]);
          nodes[r].classList.remove('fx-pre', 'fx-will-change');
          nodes[r].style.willChange = '';
          nodes[r].style.transition = 'none';
          nodes[r].style.opacity = '1';
          nodes[r].style.transform = 'none';
          nodes[r].classList.add('fx-settled');
        }
        fxSettleAllAccents();
        if (fxState.explicitFocusEl) {
          fxApplySpotlight(fxState.explicitFocusEl, nodes, true);
          fxRelaxSpotlight(nodes, true);
        }
        if (!hasVisibleContent()) {
          notify('board:error', { reason: '板书动画执行后仍无可见内容' });
          return;
        }
        scheduleFit();
        fxState.doneEmitted = true;
        notify('board:done', { triggerKey: triggerKey || 0 });
        return;
      }

      // 一次样式提交，避免循环内触发布局抖动
      if (refs && refs.root) {
        void refs.root.offsetWidth;
      }

      // 并发槽位分配：为显式 data-fx 与自动描边预留槽位，保证并发运动元素 <= 6（窄屏 <= 4）
      var accentReserve = 0;
      if (fxState.drawItems.length > 0) accentReserve += 1;
      if (fxState.countItems.length > 0) accentReserve += 1;
      if (fxState.underlineItems.length > 0) accentReserve += 1;
      var blockAnimCap = Math.max(1, maxConcurrent - Math.min(maxConcurrent - 1, accentReserve));

      var blockDelays = [];
      var lastBlockStart = 0;
      for (var i = 0; i < nodes.length; i += 1) {
        var delay = fxCalcBlockDelay(i, nodes.length);
        blockDelays.push(delay);
        if (delay > lastBlockStart) lastBlockStart = delay;
        (function (node, nodeDelay, shouldAnimate) {
          var runEnter = function () {
            activate(node);
            if (shouldAnimate) {
              node.classList.add('fx-will-change');
              node.classList.remove('fx-pre');
              node.classList.add('fx-in');
              fxScheduleTimer(function () {
                node.classList.remove('fx-will-change');
                node.style.willChange = '';
                node.classList.add('fx-settled');
              }, ${FX_LIMITS.blockEnterDurationMs} + 24);
            } else {
              node.classList.remove('fx-pre', 'fx-will-change');
              node.style.willChange = '';
              node.classList.add('fx-static-in', 'fx-settled');
            }
          };
          if (nodeDelay === 0) {
            var rId = window.requestAnimationFrame(runEnter);
            fxState.rafs.push(rId);
          } else {
            fxScheduleTimer(runEnter, nodeDelay);
          }
        })(nodes[i], delay, i < blockAnimCap);
      }

      function getOwnerDelay(ownerBlock) {
        if (!ownerBlock) return 0;
        var idx = nodes.indexOf(ownerBlock);
        return idx >= 0 ? blockDelays[idx] : 0;
      }

      var maxDrawEnd = 0;
      for (var d = 0; d < fxState.drawItems.length; d += 1) {
        (function (item) {
          var endAt = item.delay + item.dur;
          if (endAt > maxDrawEnd) maxDrawEnd = endAt;
          if (item.delay === 0) {
            var dRaf = window.requestAnimationFrame(function () { fxStartDraw(item, false); });
            fxState.rafs.push(dRaf);
          } else {
            fxScheduleTimer(function () { fxStartDraw(item, false); }, item.delay);
          }
        })(fxState.drawItems[d]);
      }

      for (var a = 0; a < fxState.arrowItems.length; a += 1) {
        (function (arrow) {
          fxScheduleTimer(function () {
            arrow.el.classList.remove('fx-arrow-pre');
            arrow.el.classList.add('fx-arrow-in');
          }, Math.min(${FX_LIMITS.drawCapMaxMs} - 40, arrow.delay));
        })(fxState.arrowItems[a]);
      }

      for (var u = 0; u < fxState.underlineItems.length; u += 1) {
        (function (ulItem) {
          var ownerDelay = getOwnerDelay(ulItem.ownerBlock);
          var ulDelay = Math.min(
            ownerDelay + ${FX_LIMITS.underlineDelayOffsetMs},
            Math.max(0, ${FX_LIMITS.settleCapMs} - ulItem.dur)
          );
          fxScheduleTimer(function () {
            ulItem.el.classList.add('fx-ul-in');
          }, ulDelay);
        })(fxState.underlineItems[u]);
      }

      for (var c = 0; c < fxState.countItems.length; c += 1) {
        (function (cItem) {
          var cDelay = Math.min(getOwnerDelay(cItem.ownerBlock), 200);
          if (cDelay === 0) {
            fxStartCount(cItem, false);
          } else {
            fxScheduleTimer(function () { fxStartCount(cItem, false); }, cDelay);
          }
        })(fxState.countItems[c]);
      }

      if (fxState.flowEl && !isNarrow && !fxState.isReadingState) {
        fxScheduleTimer(function () {
          fxStartFlow(isNarrow, false);
        }, Math.min(260, lastBlockStart + 120));
      }

      if (fxState.explicitFocusEl) {
        var focusOwner = fxFindOwnerBlock(fxState.explicitFocusEl, nodes);
        var focusDelay = Math.min(220, getOwnerDelay(focusOwner) + 60);
        fxScheduleTimer(function () {
          fxApplySpotlight(fxState.explicitFocusEl, nodes, false);
        }, focusDelay);
      }

      var blockSettle = fxCalcSettleMs(lastBlockStart, ${FX_LIMITS.blockEnterDurationMs});
      var drawSettle = maxDrawEnd > 0 ? Math.min(${FX_LIMITS.settleCapMs}, maxDrawEnd + 40) : 0;
      var settleMs = Math.min(${FX_LIMITS.settleCapMs}, Math.max(blockSettle, drawSettle));

      doneTimer = window.setTimeout(function () {
        var stuck = 0;
        nodes.forEach(function (node) {
          node.classList.remove('fx-will-change');
          node.style.willChange = '';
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
        fxClearAllWillChange();
        if (fxState.explicitFocusEl) {
          fxRelaxSpotlight(nodes, false);
        }
        if (!hasVisibleContent()) {
          notify('board:error', { reason: '板书动画执行后仍无可见内容' });
          return;
        }
        scheduleFit();
        if (!fxState.doneEmitted) {
          fxState.doneEmitted = true;
          notify('board:done', { triggerKey: triggerKey || 0 });
        }
      }, settleMs);
      scheduleFit();
    }

    function playStep(raw, triggerKey, highlightLines, revealCount, revealTotal) {
      hasPlayed = true;
      fxState.isStepMode = true;
      fxState.lastTriggerKey = triggerKey || 0;
      var refs = ensureFitWrapper();
      if (refs && refs.root && !fxState.initialized) {
        autoFx(refs.root);
      }
      applyHighlightLines(highlightLines);
      var reduced = fxIsReducedMotion();
      if (refs && refs.root && !fxState.underlinesMeasured) {
        fxCollectUnderlines(refs.root, reduced);
      }
      var nodes = resolvePlayNodes(raw);
      if (!nodes.length) {
        revealAll();
        fxSettleAllAccents();
        scheduleFit();
        fxState.doneEmitted = true;
        notify('board:done', { triggerKey: triggerKey || 0 });
        return;
      }

      fxState.stepNodes = nodes;
      var total = Math.max(1, Number(revealTotal) || nodes.length);
      var ratio = Math.min(1, Math.max(0, (Number(revealCount) || 1) / total));
      var targetCount = Math.min(nodes.length, Math.max(1, Math.ceil(nodes.length * ratio)));
      var prevCount = fxState.stepRevealedCount;
      fxState.stepRevealedCount = Math.max(prevCount, targetCount);

      var revealedSlice = [];
      for (var i = 0; i < targetCount; i += 1) {
        var node = nodes[i];
        activate(node);
        node.classList.remove('fx-pre');
        if (node.style) {
          node.style.removeProperty('opacity');
          node.style.removeProperty('transform');
          node.style.removeProperty('transition');
        }
        if (i >= prevCount && !reduced) {
          node.classList.add('fx-will-change', 'fx-in');
          (function (n) {
            fxScheduleTimer(function () {
              n.classList.remove('fx-will-change');
              n.style.willChange = '';
              n.classList.add('fx-settled');
            }, ${FX_LIMITS.blockEnterDurationMs} + 24);
          })(node);
        } else {
          node.classList.remove('fx-will-change');
          node.style.willChange = '';
          node.classList.add('fx-settled');
        }
        revealedSlice.push(node);
      }

      // 触发已揭晓节点内部的描边/下划线/数字滚动
      for (var d = 0; d < fxState.drawItems.length; d += 1) {
        var dItem = fxState.drawItems[d];
        if (!dItem.ownerBlock || revealedSlice.indexOf(dItem.ownerBlock) !== -1) {
          fxStartDraw(dItem, reduced);
        }
      }
      for (var a = 0; a < fxState.arrowItems.length; a += 1) {
        fxState.arrowItems[a].el.classList.remove('fx-arrow-pre');
        fxState.arrowItems[a].el.classList.add('fx-arrow-in');
      }
      for (var u = 0; u < fxState.underlineItems.length; u += 1) {
        var uItem = fxState.underlineItems[u];
        if (!uItem.ownerBlock || revealedSlice.indexOf(uItem.ownerBlock) !== -1) {
          uItem.el.classList.add(reduced ? 'fx-ul-static' : 'fx-ul-in');
        }
      }
      for (var c = 0; c < fxState.countItems.length; c += 1) {
        var cItem = fxState.countItems[c];
        if (!cItem.ownerBlock || revealedSlice.indexOf(cItem.ownerBlock) !== -1) {
          fxStartCount(cItem, reduced);
        }
      }

      var focusTarget = revealedSlice[revealedSlice.length - 1];
      for (var f = revealedSlice.length - 1; f >= Math.max(0, prevCount); f -= 1) {
        if (fxHasToken(revealedSlice[f], 'focus')) {
          focusTarget = revealedSlice[f];
          break;
        }
      }
      fxApplySpotlight(focusTarget, revealedSlice, reduced);

      if (targetCount >= nodes.length) {
        fxState.stepAllRevealed = true;
        fxRelaxSpotlight(revealedSlice, reduced);
      }

      scheduleFit();
      fxState.doneEmitted = true;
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
      } else if (data.type === 'board:progress') {
        fxApplyLiveProgress(data.progress, data.speaking, data.speed);
      } else if (data.type === 'board:settle-all') {
        fxSettleAllByUser();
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
      // FX 层独立 850ms 兜底：无论父页面是否发送 board:play 或 TTS 是否挂起，900ms 前必全显并清理过渡
      window.setTimeout(forceSettle, ${FX_LIMITS.forceSettleMs});
    }

    function bootstrapBoard() {
      fitToViewport();
      var refs = ensureFitWrapper();
      if (refs && refs.root) {
        autoFx(refs.root);
        if (!fxState.underlinesMeasured) {
          window.requestAnimationFrame(function () {
            if (!fxState.underlinesMeasured && refs && refs.root) {
              fxCollectUnderlines(refs.root, fxIsReducedMotion());
            }
          });
        }
      }
      scheduleFit();
      notify('board:ready');
      scheduleAutoReveal();
    }

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
      bootstrapBoard();
    } else {
      window.addEventListener('DOMContentLoaded', bootstrapBoard);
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
  const [writingKey, setWritingKey] = useState('')
  const lastPostedProgressAtRef = useRef(0)
  const lastPostedSpeakingRef = useRef(false)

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
      } else if (data.type === 'board:writing-state') {
        setWritingKey((data as { writing?: boolean }).writing ? instanceKey : '')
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

  // 订阅 audioBus 高频进度（ref + 节流直发 iframe，零 React 重渲染）
  useEffect(() => {
    if (!ready || effectiveFallbackReason || !isActive) return
    const frame = iframeRef.current
    if (!frame?.contentWindow) return
    lastPostedProgressAtRef.current = 0
    lastPostedSpeakingRef.current = false

    const unsubscribe = audioBus.subscribeProgress((payload) => {
      const targetWindow = iframeRef.current?.contentWindow
      if (!targetWindow) return
      const isTeacher = payload.channel === 'teacher' && payload.speaking
      const now = Date.now()
      if (
        isTeacher === lastPostedSpeakingRef.current &&
        isTeacher &&
        now - lastPostedProgressAtRef.current < 32 &&
        payload.segmentProgress < 0.995
      ) {
        return
      }
      if (!isTeacher && !lastPostedSpeakingRef.current) {
        return
      }
      lastPostedProgressAtRef.current = now
      lastPostedSpeakingRef.current = isTeacher
      targetWindow.postMessage(
        {
          type: 'board:progress',
          progress: isTeacher ? payload.segmentProgress : 1,
          speaking: isTeacher,
          speed: payload.speed,
        },
        '*',
      )
    })

    return () => {
      unsubscribe()
    }
  }, [ready, effectiveFallbackReason, isActive, instanceKey])

  const isLiveWriting = writingKey === instanceKey && isActive

  const handleSettleAll = () => {
    setWritingKey('')
    iframeRef.current?.contentWindow?.postMessage({ type: 'board:settle-all' }, '*')
  }

  const heightClass = fill
    ? 'h-full w-full'
    : tall
      ? 'h-[clamp(340px,60vh,560px)]'
      : 'h-[clamp(260px,40vh,450px)]'

  return (
    <div
      className={
        headless
          ? `lecture-board relative ${fill ? 'h-full w-full' : ''}`
          : `classroom-wood-frame lecture-board relative overflow-hidden rounded-md transition-colors duration-300 ${
              fill ? 'flex h-full w-full flex-col' : ''
            }`
      }
    >
      {!headless && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-chalk-line bg-chalkboard-well/80 px-4 py-2">
          <div className="flex items-center gap-2 text-meta text-chalk-muted">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isActive ? 'bg-chalk-gold' : 'bg-chalk-muted'
              }`}
            />
            黑板板书
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {typeof pptPage === 'number' && pptPage > 0 && (
              <span className="rounded-xs bg-chalk-gold-soft px-2 py-0.5 text-meta text-chalk-gold">
                PPT p.{pptPage}
              </span>
            )}
            {activeHighlightLines.length > 0 && (
              <span className="rounded-xs bg-chalkboard-base px-2 py-0.5 text-meta text-chalk-mint">
                高亮第 {activeHighlightLines.join(', ')} 行
              </span>
            )}
            {focusLabel && (
              <span className="max-w-55 truncate rounded-xs bg-chalkboard-base px-2 py-0.5 text-meta text-chalk-white">
                {focusLabel}
              </span>
            )}
            <span className="text-meta text-chalk-muted">
              {label ?? `第 ${segmentIndex + 1} 段`}
            </span>
          </div>
        </div>
      )}

      {isLiveWriting && (
        <button
          type="button"
          onClick={handleSettleAll}
          className="absolute top-2.5 right-3 z-dock inline-flex min-h-touch cursor-pointer items-center gap-1.5 rounded-full border border-chalk-gold/45 bg-chalkboard-well/90 px-3 py-1 text-meta font-medium text-chalk-gold shadow-e1 transition-colors duration-150 hover:border-chalk-gold hover:text-chalk-white lg:min-h-0 lg:py-1"
        >
          立即显示全部板书
        </button>
      )}

      <BoardErrorBoundary plainLines={validation.plainLines}>
        {effectiveFallbackReason ? (
          <div className={`classroom-slate-surface dark-scroll overflow-y-auto p-4 lg:p-8 ${heightClass}`}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-sm border border-chalk-line bg-chalkboard-well/80 px-4 py-2 text-meta text-chalk-muted">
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
                  className="inline-flex min-h-touch min-w-touch cursor-pointer items-center justify-center rounded-xs bg-chalkboard-base px-3 py-1 text-meta text-chalk-gold transition hover:text-chalk-white lg:min-h-0 lg:min-w-0 lg:px-2.5 lg:py-0.5"
                >
                  重试渲染
                </button>
              )}
            </div>
            <div className="space-y-3 text-read text-chalk-white">
              {validation.plainLines.map((line, index) => (
                <p
                  key={`fallback-line-${index}`}
                  className={`whitespace-pre-wrap rounded-xs px-2 py-0.5 ${
                    activeHighlightLines.includes(index + 1)
                      ? 'bg-chalk-gold-soft text-chalk-gold'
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
            className={`w-full border-0 ${
              headless ? 'bg-transparent' : 'classroom-slate-surface'
            } ${heightClass}`}
          />
        )}
      </BoardErrorBoundary>

      {!headless && <div className="classroom-chalk-tray" aria-hidden="true" />}
    </div>
  )
}

export default memo(DynamicBoard)
