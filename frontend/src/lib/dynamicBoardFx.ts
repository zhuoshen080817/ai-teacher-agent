import { CHALKBOARD_COLORS, CHIBI_TEACHER_COLORS } from './classroomPalette'

export type FxPrimitive = 'draw' | 'flow' | 'focus' | 'underline' | 'count'

export const FX_VALID_PRIMITIVES: readonly FxPrimitive[] = [
  'draw',
  'flow',
  'focus',
  'underline',
  'count',
] as const

/** 四档缓动曲线（禁用 --ease-press 过冲回弹） */
export const FX_EASINGS = {
  /** E1 落笔：卡片/块入场 420ms */
  E1: 'cubic-bezier(0.16, 1, 0.3, 1)',
  /** E2 描线：SVG 描边与下划线 */
  E2: 'cubic-bezier(0.65, 0, 0.35, 1)',
  /** E3 聚焦：焦点切换与退让 280ms */
  E3: 'cubic-bezier(0.22, 1, 0.36, 1)',
  /** E4 退场：淡出 160ms */
  E4: 'cubic-bezier(0.4, 0, 1, 1)',
} as const

/** GPU 合成属性白名单 */
export const FX_ALLOWED_ANIM_PROPS = [
  'opacity',
  'transform',
  'stroke-dashoffset',
] as const

/** 编舞护栏与预算常量 */
export const FX_LIMITS = {
  blockEnterDurationMs: 420,
  focusDurationMs: 280,
  exitDurationMs: 160,
  staggerTotalWindowMs: 240,
  staggerMinMs: 28,
  staggerMaxMs: 60,
  lastNodeStartMaxMs: 280,
  blockSettleMaxMs: 700,
  drawCapMaxMs: 850,
  drawMinMs: 320,
  drawMaxMs: 760,
  drawStaggerMs: 40,
  drawMaxPathLength: 4000,
  drawMaxLinesPerScreen: 12,
  arrowRevealRatio: 0.85,
  arrowFadeMs: 120,
  underlineDelayOffsetMs: 120,
  underlineMinMs: 220,
  underlineMaxMs: 420,
  underlineMaxPerScreen: 4,
  underlineMaxViewportRatio: 0.6,
  flowCycleMs: 900,
  flowMaxIterations: 2,
  flowMaxPerScreen: 1,
  focusMinSwitchIntervalMs: 1200,
  focusPostRevealRelaxMs: 600,
  countDurationMs: 600,
  countMaxDigits: 8,
  desktopConcurrencyMax: 6,
  narrowConcurrencyMax: 4,
  narrowBreakpointPx: 640,
  desktopEnterOffsetPx: 8,
  narrowEnterOffsetPx: 6,
  settleCapMs: 850,
  forceSettleMs: 850,
  reducedMotionDoneMaxMs: 50,
} as const

export interface CountSpec {
  valid: true
  target: number
  decimals: number
  raw: string
}

export interface InvalidCountSpec {
  valid: false
}

export interface MotionPlan {
  staggerMs: number
  enterOffsetPx: number
  maxConcurrent: number
  allowFlow: boolean
  blockDurationMs: number
  lastStartMs: number
  settleMs: number
  doneMaxMs: number
}

export interface ProgressRevealPlan {
  revealedUnits: number
  activeUnitIndex: number
  activeUnitProgress: number
  settled: boolean
}

export interface ChibiBounds {
  width: number
  height: number
  avatarW?: number
  avatarH?: number
  tipOffsetX?: number
  tipOffsetY?: number
  pad?: number
}

/** 将语速同步的段内进度 (0..1) 映射为逐字/逐句揭示计划；静默或播完时立刻落定。 */
export function calcProgressRevealPlan(
  totalUnits: number,
  progress: number,
  speaking: boolean,
): ProgressRevealPlan {
  const safeTotal = Number.isFinite(totalUnits) ? Math.max(0, Math.floor(totalUnits)) : 0
  if (safeTotal === 0) {
    return { revealedUnits: 0, activeUnitIndex: -1, activeUnitProgress: 1, settled: true }
  }
  const safeProgress = Number.isFinite(progress) ? clamp(progress, 0, 1) : 1
  if (!speaking || safeProgress >= 0.995) {
    return {
      revealedUnits: safeTotal,
      activeUnitIndex: -1,
      activeUnitProgress: 1,
      settled: true,
    }
  }
  const scaled = Math.max(0.06, safeProgress) * safeTotal
  const activeUnitIndex = Math.min(safeTotal - 1, Math.floor(scaled))
  const activeUnitProgress = clamp(scaled - activeUnitIndex, 0.08, 1)
  return {
    revealedUnits: activeUnitIndex,
    activeUnitIndex,
    activeUnitProgress,
    settled: false,
  }
}

/** 边界保护：保证 Q 版老师小人粉笔尖精准贴合书写前沿，且永不飞出窄屏或黑板边界。 */
export function clampChibiPosition(
  rawX: number,
  rawY: number,
  bounds: ChibiBounds,
): { x: number; y: number } {
  const width = Number.isFinite(bounds.width) ? Math.max(48, bounds.width) : 360
  const height = Number.isFinite(bounds.height) ? Math.max(48, bounds.height) : 240
  const avatarW = bounds.avatarW ?? 40
  const avatarH = bounds.avatarH ?? 44
  const tipOffsetX = bounds.tipOffsetX ?? 5
  const tipOffsetY = bounds.tipOffsetY ?? 37
  const pad = bounds.pad ?? 6
  const maxX = Math.max(pad, width - avatarW - pad)
  const maxY = Math.max(pad, height - avatarH - pad)
  const safeRawX = Number.isFinite(rawX) ? rawX : maxX
  const safeRawY = Number.isFinite(rawY) ? rawY : maxY
  return {
    x: Math.round(clamp(safeRawX - tipOffsetX, pad, maxX) * 10) / 10,
    y: Math.round(clamp(safeRawY - tipOffsetY, pad, maxY) * 10) / 10,
  }
}

/** 将纯文本切分为 2–4 字自然粉笔片段（标点紧跟前词不孤立，不破坏英文整词）。 */
export function splitChalkSegments(text: string): string[] {
  if (!text) return []
  const chunks: string[] = []
  const tokenRe = /[A-Za-z0-9_.-]+|\s+|[\u4e00-\u9fff]{1,3}[，。！？；：、,.!?;:）】》」]?|[^\sA-Za-z0-9_.\-\u4e00-\u9fff]+/g
  let match: RegExpExecArray | null = tokenRe.exec(text)
  while (match !== null) {
    const part = match[0]
    if (/^\s+$/.test(part) && chunks.length > 0) {
      chunks[chunks.length - 1] += part
    } else {
      chunks.push(part)
    }
    match = tokenRe.exec(text)
  }
  return chunks.length > 0 ? chunks : [text]
}

/** 纯矢量 Q 版白衬衫眼镜长发老师小人 SVG（约 40×44px，粉笔尖锚点位于 (5, 37)）。 */
export function buildChibiTeacherSvg(): string {
  const c = CHIBI_TEACHER_COLORS
  return (
    `<svg viewBox="0 0 44 44" width="40" height="44" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">` +
    `<g class="fx-chibi-dust">` +
    `<circle cx="4.5" cy="37.5" r="3.4" fill="${c.chalkTipGlow}" fill-opacity="0.32"/>` +
    `<circle cx="2.5" cy="35" r="1" fill="${c.chalkStick}" fill-opacity="0.72"/>` +
    `<circle cx="7" cy="40.5" r="0.9" fill="${c.chalkTipGlow}" fill-opacity="0.65"/>` +
    `</g>` +
    `<path d="M15 12 C11 16 10 27 12.5 34.5 C15 36.2 18.5 36.5 21 35.5 L31 35.5 C34 36.2 36.8 34.8 37.5 31.5 C39 24.5 37.2 14.5 32.5 11 C28.5 7.5 19 8 15 12 Z" fill="${c.hairDark}"/>` +
    `<path d="M16.5 30.5 C17 26.8 20.5 25.5 24.5 25.5 C28.5 25.5 32 26.8 32.8 30.8 L34 40.5 C30 42 19 42 15.5 40.5 Z" fill="${c.shirtWhite}" stroke="${c.collarLine}" stroke-width="0.9"/>` +
    `<path d="M21 26 L24.5 31 L28 26" stroke="${c.collarLine}" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round" fill="${c.shirtShadow}" fill-opacity="0.45"/>` +
    `<line x1="24.5" y1="31" x2="24.5" y2="40" stroke="${c.collarLine}" stroke-width="0.8"/>` +
    `<circle cx="24.5" cy="34.2" r="0.75" fill="${c.glassesGold}"/>` +
    `<circle cx="24.5" cy="37.2" r="0.75" fill="${c.glassesGold}"/>` +
    `<ellipse cx="24.5" cy="18.2" rx="8.6" ry="8.2" fill="${c.skinBase}"/>` +
    `<path d="M15.8 17 C16 11.2 20 8.8 24.8 8.8 C29.8 8.8 33.4 11.5 33.3 17.2 C31.4 13.8 29.2 12.5 26.5 12.2 C23.5 12 20.2 13.4 15.8 17 Z" fill="${c.hairDark}"/>` +
    `<path d="M19.2 10.6 C21.8 9.6 25.4 9.6 28.4 10.8" stroke="${c.hairHighlight}" stroke-width="1.1" stroke-linecap="round" opacity="0.65"/>` +
    `<circle cx="20.6" cy="18.8" r="1.15" fill="${c.eyeInk}"/>` +
    `<circle cx="28.2" cy="18.8" r="1.15" fill="${c.eyeInk}"/>` +
    `<circle cx="21" cy="18.3" r="0.4" fill="${c.shirtWhite}"/>` +
    `<circle cx="28.6" cy="18.3" r="0.4" fill="${c.shirtWhite}"/>` +
    `<ellipse cx="18.5" cy="21.1" rx="1.6" ry="0.9" fill="${c.blush}" fill-opacity="0.45"/>` +
    `<ellipse cx="30.2" cy="21.1" rx="1.6" ry="0.9" fill="${c.blush}" fill-opacity="0.45"/>` +
    `<path d="M22.7 22.4 Q24.5 23.8 26.3 22.4" stroke="${c.lipWarm}" stroke-width="1.15" stroke-linecap="round" fill="none"/>` +
    `<circle cx="20.6" cy="18.9" r="3.1" fill="${c.glassesTint}" stroke="${c.glassesGold}" stroke-width="1.05"/>` +
    `<circle cx="28.2" cy="18.9" r="3.1" fill="${c.glassesTint}" stroke="${c.glassesGold}" stroke-width="1.05"/>` +
    `<line x1="23.7" y1="18.9" x2="25.1" y2="18.9" stroke="${c.glassesGold}" stroke-width="1.05"/>` +
    `<path d="M16.8 31.2 C13.5 31.8 11 33.4 9.5 35.2" stroke="${c.shirtWhite}" stroke-width="3.6" stroke-linecap="round"/>` +
    `<circle cx="9.6" cy="35.3" r="1.9" fill="${c.skinBase}"/>` +
    `<path d="M9.8 34.7 L4.6 37.6" stroke="${c.chalkStick}" stroke-width="2.3" stroke-linecap="round"/>` +
    `<circle cx="4.6" cy="37.6" r="1.25" fill="${c.chalkTipGlow}"/>` +
    `</svg>`
  )
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** 错峰间隔：stagger = clamp(240 / (n - 1), 28, 60)，n <= 1 时为 0 */
export function calcStaggerMs(nodeCount: number): number {
  if (!Number.isFinite(nodeCount) || nodeCount <= 1) return 0
  return clamp(
    FX_LIMITS.staggerTotalWindowMs / (nodeCount - 1),
    FX_LIMITS.staggerMinMs,
    FX_LIMITS.staggerMaxMs,
  )
}

/** 单块起始延迟：严格受限于末节点起始 <= 280ms */
export function calcBlockDelayMs(index: number, nodeCount: number): number {
  if (!Number.isFinite(index) || index <= 0 || nodeCount <= 1) return 0
  const stagger = calcStaggerMs(nodeCount)
  return Math.min(FX_LIMITS.lastNodeStartMaxMs, Math.round(index * stagger))
}

/** 整页块级落定时间（保证 <= 700ms） */
export function calcBlockSettleMs(nodeCount: number): number {
  if (!Number.isFinite(nodeCount) || nodeCount <= 0) return 0
  const lastStart = calcBlockDelayMs(nodeCount - 1, nodeCount)
  return Math.min(
    FX_LIMITS.blockSettleMaxMs,
    lastStart + FX_LIMITS.blockEnterDurationMs,
  )
}

/** 粉笔描边时长：T = clamp(260 + L * 0.6, 320, 760) ms */
export function calcDrawDurationMs(pathLength: number): number {
  if (!Number.isFinite(pathLength) || pathLength <= 0) {
    return FX_LIMITS.drawMinMs
  }
  return clamp(
    Math.round(260 + pathLength * 0.6),
    FX_LIMITS.drawMinMs,
    FX_LIMITS.drawMaxMs,
  )
}

/** 同 SVG 多线错峰 40ms，且总描线时长封顶 <= 850ms */
export function calcDrawLineDelayMs(
  lineIndex: number,
  drawDurationMs: number,
): number {
  if (!Number.isFinite(lineIndex) || lineIndex <= 0) return 0
  const maxDelay = Math.max(0, FX_LIMITS.drawCapMaxMs - drawDurationMs)
  return Math.min(lineIndex * FX_LIMITS.drawStaggerMs, maxDelay)
}

/** 箭头在描线达 85% 时 120ms 淡入 */
export function calcArrowDelayMs(
  lineDelayMs: number,
  drawDurationMs: number,
): number {
  return lineDelayMs + Math.round(drawDurationMs * FX_LIMITS.arrowRevealRatio)
}

/** 手绘下划线时长：clamp(180 + len * 12, 220, 420) ms */
export function calcUnderlineDurationMs(textLength: number): number {
  const safeLen = Number.isFinite(textLength) && textLength > 0 ? textLength : 0
  return clamp(
    Math.round(180 + safeLen * 12),
    FX_LIMITS.underlineMinMs,
    FX_LIMITS.underlineMaxMs,
  )
}

/** 落定超时预算：settleMs = Math.min(850, lastStart + dur + 80) */
export function calcSettleMs(lastStartMs: number, durationMs: number): number {
  const safeStart = Number.isFinite(lastStartMs) ? Math.max(0, lastStartMs) : 0
  const safeDur = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0
  return Math.min(FX_LIMITS.settleCapMs, Math.round(safeStart + safeDur + 80))
}

/** 同屏并发运动上限：桌面 <= 6，窄屏(<640px) <= 4 */
export function getConcurrencyLimit(viewportWidth: number): number {
  return viewportWidth < FX_LIMITS.narrowBreakpointPx
    ? FX_LIMITS.narrowConcurrencyMax
    : FX_LIMITS.desktopConcurrencyMax
}

/** 微位移入场偏移：桌面 8px，窄屏(<640px) 6px */
export function getEnterOffsetPx(viewportWidth: number): number {
  return viewportWidth < FX_LIMITS.narrowBreakpointPx
    ? FX_LIMITS.narrowEnterOffsetPx
    : FX_LIMITS.desktopEnterOffsetPx
}

/** draw 放行校验：线长 <= 4000 且单屏 <= 12 条 */
export function canDrawPath(pathLength: number, drawnCount: number): boolean {
  return (
    Number.isFinite(pathLength) &&
    pathLength > 0 &&
    pathLength <= FX_LIMITS.drawMaxPathLength &&
    drawnCount < FX_LIMITS.drawMaxLinesPerScreen
  )
}

/** flow 放行校验：页内最多 1 处，窄屏(<640px)/减弱动态/阅读态禁用 */
export function canRunFlow(
  viewportWidth: number,
  reducedMotion: boolean,
  isReadingState: boolean,
  activeFlowCount: number,
): boolean {
  if (reducedMotion || isReadingState) return false
  if (viewportWidth < FX_LIMITS.narrowBreakpointPx) return false
  return activeFlowCount < FX_LIMITS.flowMaxPerScreen
}

/** 手绘下划线放行校验：单行未折行、宽度 <= 60% 视口、单屏最多 4 条 */
export function canAnimateUnderline(
  clientRectsCount: number,
  elementWidth: number,
  viewportWidth: number,
  animatedCount: number,
): boolean {
  if (clientRectsCount !== 1) return false
  if (!Number.isFinite(elementWidth) || elementWidth <= 0) return false
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return false
  if (elementWidth > viewportWidth * FX_LIMITS.underlineMaxViewportRatio) {
    return false
  }
  return animatedCount < FX_LIMITS.underlineMaxPerScreen
}

/** count 纯数字校验：仅处理纯数字（<= 8 位，支持符号与小数），拒绝带单位/文本 */
export function parseCountSpec(rawText: string): CountSpec | InvalidCountSpec {
  const trimmed = String(rawText ?? '').trim()
  if (!trimmed) return { valid: false }
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return { valid: false }
  const digitsOnly = trimmed.replace(/[^0-9]/g, '')
  if (digitsOnly.length === 0 || digitsOnly.length > FX_LIMITS.countMaxDigits) {
    return { valid: false }
  }
  const target = Number(trimmed)
  if (!Number.isFinite(target)) return { valid: false }
  const dotIdx = trimmed.indexOf('.')
  const decimals = dotIdx >= 0 ? trimmed.length - dotIdx - 1 : 0
  return { valid: true, target, decimals, raw: trimmed }
}

/** 解析 data-fx 属性为去重合法原语列表 */
export function parseFxTokens(rawAttr: string | null | undefined): FxPrimitive[] {
  if (!rawAttr) return []
  const seen = new Set<FxPrimitive>()
  const parts = String(rawAttr)
    .toLowerCase()
    .split(/[\s,|]+/)
  for (const part of parts) {
    if (
      (FX_VALID_PRIMITIVES as readonly string[]).includes(part) &&
      !seen.has(part as FxPrimitive)
    ) {
      seen.add(part as FxPrimitive)
    }
  }
  return Array.from(seen)
}

/** 精确求值 E1 = cubic-bezier(0.16, 1, 0.3, 1) */
export function easeE1(progress: number): number {
  const x = clamp(progress, 0, 1)
  if (x === 0 || x === 1) return x
  const x1 = 0.16
  const y1 = 1
  const x2 = 0.3
  const y2 = 1
  let lo = 0
  let hi = 1
  let t = x
  for (let i = 0; i < 12; i += 1) {
    t = (lo + hi) * 0.5
    const mt = 1 - t
    const bx = 3 * mt * mt * t * x1 + 3 * mt * t * t * x2 + t * t * t
    if (bx < x) lo = t
    else hi = t
  }
  const mt = 1 - t
  return 3 * mt * mt * t * y1 + 3 * mt * t * t * y2 + t * t * t
}

/** 按视口与无障碍偏好解析编舞执行计划 */
export function resolveMotionPlan(opts: {
  nodeCount: number
  viewportWidth: number
  reducedMotion: boolean
}): MotionPlan {
  const { nodeCount, viewportWidth, reducedMotion } = opts
  const maxConcurrent = getConcurrencyLimit(viewportWidth)
  if (reducedMotion) {
    return {
      staggerMs: 0,
      enterOffsetPx: 0,
      maxConcurrent,
      allowFlow: false,
      blockDurationMs: 0,
      lastStartMs: 0,
      settleMs: 0,
      doneMaxMs: FX_LIMITS.reducedMotionDoneMaxMs,
    }
  }
  const staggerMs = calcStaggerMs(nodeCount)
  const lastStartMs = calcBlockDelayMs(Math.max(0, nodeCount - 1), nodeCount)
  return {
    staggerMs,
    enterOffsetPx: getEnterOffsetPx(viewportWidth),
    maxConcurrent,
    allowFlow: viewportWidth >= FX_LIMITS.narrowBreakpointPx,
    blockDurationMs: FX_LIMITS.blockEnterDurationMs,
    lastStartMs,
    settleMs: calcSettleMs(lastStartMs, FX_LIMITS.blockEnterDurationMs),
    doneMaxMs: FX_LIMITS.settleCapMs,
  }
}

/**
 * 构建注入 iframe BASE_STYLE 的独立 FX 编舞样式层。
 * 严格约束：
 * - 零 infinite、零过冲、零 scale > 1.02、零非白名单动画属性；
 * - .fx-pre 严禁使用 !important，确保 reveal() 无条件覆盖；
 * - 严禁对 #__board_fit_root__ 施加任何动画或 transform 规则；
 * - 零硬编码六位 hex（使用 tokens.ts 令牌）。
 */
export function buildFxStyle(): string {
  return `
  :root {
    --fx-e1: ${FX_EASINGS.E1};
    --fx-e2: ${FX_EASINGS.E2};
    --fx-e3: ${FX_EASINGS.E3};
    --fx-e4: ${FX_EASINGS.E4};
    --fx-dy: ${FX_LIMITS.desktopEnterOffsetPx}px;
  }
  @media (max-width: 639.98px) {
    :root {
      --fx-dy: ${FX_LIMITS.narrowEnterOffsetPx}px;
    }
  }
  .fx-pre {
    opacity: 0;
    transform: translateY(var(--fx-dy, ${FX_LIMITS.desktopEnterOffsetPx}px));
  }
  .fx-will-change {
    will-change: transform, opacity;
  }
  .fx-focusable {
    position: relative;
  }
  .fx-focusable::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
    box-shadow: 0 0 24px rgba(245, 206, 110, 0.18);
    opacity: 0;
    transition: opacity ${FX_LIMITS.focusDurationMs}ms var(--fx-e3);
  }
  #__board_fit_root__ .fx-in {
    animation: none;
    opacity: 1;
    transform: none;
    transition: opacity ${FX_LIMITS.blockEnterDurationMs}ms var(--fx-e1), transform ${FX_LIMITS.blockEnterDurationMs}ms var(--fx-e1);
  }
  #__board_fit_root__ .fx-static-in {
    animation: none;
    opacity: 1;
    transform: none;
    transition: none;
  }
  #__board_fit_root__ .fx-settled {
    animation: none;
    opacity: 1;
    transform: none;
  }
  .fx-exit {
    opacity: 0;
    transition: opacity ${FX_LIMITS.exitDurationMs}ms var(--fx-e4);
  }
  .fx-draw-pre {
    transition: none;
  }
  .fx-draw-in {
    transition: stroke-dashoffset var(--fx-draw-dur, 480ms) var(--fx-e2);
  }
  .fx-arrow-pre {
    opacity: 0;
  }
  .fx-arrow-in {
    opacity: 1;
    transition: opacity ${FX_LIMITS.arrowFadeMs}ms var(--fx-e2);
  }
  @keyframes fxFlowDash {
    from { stroke-dashoffset: 16; }
    to { stroke-dashoffset: 0; }
  }
  .fx-flow-active {
    stroke-dasharray: 6 10;
    animation: fxFlowDash ${FX_LIMITS.flowCycleMs}ms linear ${FX_LIMITS.flowMaxIterations} forwards;
  }
  #__board_fit_root__ .fx-dim {
    opacity: 0.62;
    transform: none;
    transition: opacity ${FX_LIMITS.focusDurationMs}ms var(--fx-e3), transform ${FX_LIMITS.focusDurationMs}ms var(--fx-e3);
  }
  #__board_fit_root__ .fx-dim-heading {
    opacity: 0.75;
    transform: none;
    transition: opacity ${FX_LIMITS.focusDurationMs}ms var(--fx-e3), transform ${FX_LIMITS.focusDurationMs}ms var(--fx-e3);
  }
  #__board_fit_root__ .fx-focus {
    opacity: 1;
    transform: translateY(-2px);
    outline: 1px solid rgba(245, 206, 110, 0.45);
    outline-offset: 2px;
    transition: opacity ${FX_LIMITS.focusDurationMs}ms var(--fx-e3), transform ${FX_LIMITS.focusDurationMs}ms var(--fx-e3);
  }
  #__board_fit_root__ .fx-focus::after {
    opacity: 1;
  }
  #__board_fit_root__ .fx-focus-rest {
    opacity: 1;
    transform: none;
    outline: 1px solid rgba(245, 206, 110, 0.45);
    outline-offset: 2px;
    transition: opacity ${FX_LIMITS.focusDurationMs}ms var(--fx-e3), transform ${FX_LIMITS.focusDurationMs}ms var(--fx-e3);
  }
  #__board_fit_root__ .fx-focus-rest::after {
    opacity: 0.4;
  }
  #__board_fit_root__ .fx-relax {
    opacity: 1;
    transform: none;
    transition: opacity ${FX_LIMITS.focusDurationMs}ms var(--fx-e3), transform ${FX_LIMITS.focusDurationMs}ms var(--fx-e3);
  }
  .fx-ul {
    position: relative;
  }
  .fx-ul::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    bottom: -2px;
    height: 2.5px;
    background: ${CHALKBOARD_COLORS.chalkGold};
    opacity: 0.92;
    border-radius: 2px;
    transform-origin: left center;
    transform: scaleX(0);
    pointer-events: none;
  }
  .fx-ul.fx-ul-in::after {
    transform: scaleX(1);
    transition: transform var(--fx-ul-dur, 280ms) var(--fx-e2);
  }
  .fx-ul.fx-ul-static::after {
    transform: scaleX(1);
    transition: none;
  }
  .fx-ul-fallback {
    text-decoration: underline;
    text-decoration-color: rgba(247, 213, 126, 0.85);
    text-decoration-thickness: 2px;
    text-underline-offset: 3px;
  }
  .fx-count {
    font-variant-numeric: tabular-nums;
  }
  @keyframes fxChalkSweep {
    0% {
      opacity: 0;
      transform: translateX(-110%);
    }
    28% {
      opacity: 0.85;
    }
    100% {
      opacity: 0;
      transform: translateX(115%);
    }
  }
  .fx-sweep-host {
    position: relative;
    overflow: hidden;
  }
  .fx-sweep-host.fx-sweep-once::before {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: linear-gradient(
      105deg,
      transparent 28%,
      rgba(247, 213, 126, 0.18) 50%,
      transparent 72%
    );
    animation: fxChalkSweep 560ms var(--fx-e2) 1 forwards;
  }
  .fx-chalk-seg {
    display: inline;
    opacity: 1;
    transition: opacity 140ms var(--fx-e3);
  }
  .fx-chalk-seg-hidden {
    opacity: 0;
  }
  .fx-chalk-seg-fresh {
    color: ${CHALKBOARD_COLORS.chalkGold};
    text-shadow: 0 0 8px rgba(247, 213, 126, 0.34);
  }
  [data-fx-chibi="1"] {
    position: fixed;
    top: 0;
    left: 0;
    width: 40px;
    height: 44px;
    pointer-events: none;
    z-index: 9999;
    opacity: 0;
    transform: translate3d(0, 0, 0);
    transition: opacity 220ms var(--fx-e3);
    will-change: transform, opacity;
  }
  [data-fx-chibi="1"].fx-chibi-writing {
    opacity: 1;
  }
  [data-fx-chibi="1"].fx-chibi-parked {
    opacity: 0.48;
  }
  [data-fx-chibi="1"] .fx-chibi-dust {
    opacity: 0;
    transition: opacity 160ms var(--fx-e3);
  }
  [data-fx-chibi="1"].fx-chibi-writing .fx-chibi-dust {
    opacity: 1;
  }
  @media (prefers-reduced-motion: reduce) {
    .fx-pre,
    .fx-will-change,
    .fx-focusable::after,
    #__board_fit_root__ .fx-in,
    #__board_fit_root__ .fx-static-in,
    #__board_fit_root__ .fx-settled,
    .fx-exit,
    .fx-draw-pre,
    .fx-draw-in,
    .fx-arrow-pre,
    .fx-arrow-in,
    .fx-flow-active,
    .fx-sweep-host.fx-sweep-once::before,
    .fx-chalk-seg,
    #__board_fit_root__ .fx-dim,
    #__board_fit_root__ .fx-dim-heading,
    #__board_fit_root__ .fx-focus,
    #__board_fit_root__ .fx-focus-rest,
    #__board_fit_root__ .fx-relax {
      animation: none !important;
      transition-duration: 0ms !important;
      transition-delay: 0ms !important;
      will-change: auto !important;
    }
    .fx-chalk-seg-hidden {
      opacity: 1 !important;
    }
    [data-fx-chibi="1"] {
      display: none !important;
      opacity: 0 !important;
    }
    .fx-pre {
      opacity: 1;
      transform: none;
    }
    .fx-draw-pre {
      stroke-dashoffset: 0;
    }
    .fx-arrow-pre {
      opacity: 1;
    }
    .fx-ul::after,
    .fx-ul.fx-ul-in::after,
    .fx-ul.fx-ul-static::after {
      transform: scaleX(1);
      transition-duration: 0ms !important;
    }
    #__board_fit_root__ .fx-focus,
    #__board_fit_root__ .fx-focus-rest {
      transform: none;
      outline: none;
    }
    .fx-focusable::after,
    #__board_fit_root__ .fx-focus::after,
    #__board_fit_root__ .fx-focus-rest::after {
      display: none;
      opacity: 0;
    }
    #__board_fit_root__ .fx-dim,
    #__board_fit_root__ .fx-dim-heading {
      opacity: 0.75;
    }
  }
`
}

/**
 * 构建嵌入 DynamicBoard iframe 运行时的独立 FX 编舞层脚本（ES5 兼容，零外部依赖）。
 * 依赖外层闭包提供的 reveal / activate / revealAll / hasVisibleContent / scheduleFit / notify / DEFAULT_TRIGGER。
 */
export function buildFxRuntimeSnippet(): string {
  return `
    var fxState = {
      initialized: false,
      underlinesMeasured: false,
      isStepMode: false,
      stepAllRevealed: false,
      stepRevealedCount: 0,
      stepNodes: [],
      isReadingState: false,
      doneEmitted: false,
      lastTriggerKey: 0,
      blockNodes: [],
      drawItems: [],
      arrowItems: [],
      underlineItems: [],
      countItems: [],
      flowEl: null,
      explicitFocusEl: null,
      currentFocusEl: null,
      lastFocusSwitchAt: 0,
      pendingFocusUntil: 0,
      timers: [],
      rafs: [],
      focusDelayTimer: 0,
      relaxTimer: 0,
      flowStopTimer: 0,
      liveProgressActive: false,
      lastProgressAt: 0,
      userSettledAll: false,
      writingUnitsPrepared: false,
      writingUnits: [],
      writingOwnerBlocks: [],
      lastActiveUnitIdx: -1,
      liveProgressStallTimer: 0,
      writingNotified: false,
      chibiEl: null,
      chibiX: 0,
      chibiY: 0,
      chibiTargetX: 0,
      chibiTargetY: 0,
      chibiHasPos: false,
      chibiWriting: false,
      chibiSpeed: 1,
      chibiRaf: 0
    };

    var FX_CHIBI_SVG = ${JSON.stringify(buildChibiTeacherSvg())};

    function fxClamp(val, min, max) {
      if (!isFinite(val)) return min;
      return Math.min(max, Math.max(min, val));
    }

    function fxIsReducedMotion() {
      try {
        return Boolean(
          window.matchMedia &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches
        );
      } catch (e) {
        return false;
      }
    }

    function fxViewportWidth() {
      return (
        window.innerWidth ||
        (document.documentElement && document.documentElement.clientWidth) ||
        0
      );
    }

    function fxCalcStagger(n) {
      if (n <= 1) return 0;
      return fxClamp(${FX_LIMITS.staggerTotalWindowMs} / (n - 1), ${FX_LIMITS.staggerMinMs}, ${FX_LIMITS.staggerMaxMs});
    }

    function fxCalcBlockDelay(idx, n) {
      if (idx <= 0 || n <= 1) return 0;
      return Math.min(${FX_LIMITS.lastNodeStartMaxMs}, Math.round(idx * fxCalcStagger(n)));
    }

    function fxCalcDrawDuration(len) {
      return fxClamp(Math.round(260 + len * 0.6), ${FX_LIMITS.drawMinMs}, ${FX_LIMITS.drawMaxMs});
    }

    function fxCalcDrawLineDelay(lineIdx, dur) {
      if (lineIdx <= 0) return 0;
      return Math.min(lineIdx * ${FX_LIMITS.drawStaggerMs}, Math.max(0, ${FX_LIMITS.drawCapMaxMs} - dur));
    }

    function fxCalcUnderlineDuration(textLen) {
      return fxClamp(Math.round(180 + Math.max(0, textLen) * 12), ${FX_LIMITS.underlineMinMs}, ${FX_LIMITS.underlineMaxMs});
    }

    function fxCalcSettleMs(lastStart, dur) {
      return Math.min(${FX_LIMITS.settleCapMs}, Math.round(lastStart + dur + 80));
    }

    function fxEaseE1(x) {
      x = fxClamp(x, 0, 1);
      if (x === 0 || x === 1) return x;
      var lo = 0, hi = 1, t = x;
      for (var i = 0; i < 12; i += 1) {
        t = (lo + hi) * 0.5;
        var mt = 1 - t;
        var bx = 3 * mt * mt * t * 0.16 + 3 * mt * t * t * 0.3 + t * t * t;
        if (bx < x) lo = t; else hi = t;
      }
      var m = 1 - t;
      return 3 * m * m * t * 1 + 3 * m * t * t * 1 + t * t * t;
    }

    function fxParseTokens(el) {
      if (!el || !el.getAttribute) return [];
      var raw = el.getAttribute('data-fx');
      if (!raw) return [];
      var parts = String(raw).toLowerCase().split(/[\\s,|]+/);
      var out = [];
      for (var i = 0; i < parts.length; i += 1) {
        var p = parts[i];
        if (
          (p === 'draw' || p === 'flow' || p === 'focus' || p === 'underline' || p === 'count') &&
          out.indexOf(p) === -1
        ) {
          out.push(p);
        }
      }
      return out;
    }

    function fxHasToken(el, token) {
      return fxParseTokens(el).indexOf(token) !== -1;
    }

    function fxParseCount(rawText) {
      var trimmed = String(rawText || '').trim();
      if (!trimmed || !/^[+-]?\\d+(?:\\.\\d+)?$/.test(trimmed)) return null;
      var digits = trimmed.replace(/[^0-9]/g, '');
      if (digits.length === 0 || digits.length > ${FX_LIMITS.countMaxDigits}) return null;
      var num = Number(trimmed);
      if (!isFinite(num)) return null;
      var dot = trimmed.indexOf('.');
      return {
        target: num,
        decimals: dot >= 0 ? trimmed.length - dot - 1 : 0,
        raw: trimmed
      };
    }

    function fxIsTransparentColor(val) {
      if (!val) return true;
      var s = String(val).replace(/\\s+/g, '').toLowerCase();
      return s === 'none' || s === 'transparent' || s === 'rgba(0,0,0,0)';
    }

    function fxIsHeading(el) {
      if (!el || el.nodeType !== 1) return false;
      if (/^H[1-6]$/.test(el.tagName)) return true;
      var cls = typeof el.className === 'string' ? el.className : '';
      if (/title|head/i.test(cls)) return true;
      if (el.children && el.children.length <= 2 && el.querySelector && el.querySelector('h1,h2,h3')) {
        return true;
      }
      return false;
    }

    function fxScheduleTimer(fn, delay) {
      var id = window.setTimeout(function () {
        var idx = fxState.timers.indexOf(id);
        if (idx !== -1) fxState.timers.splice(idx, 1);
        fn();
      }, delay);
      fxState.timers.push(id);
      return id;
    }

    function fxClearTimers() {
      for (var i = 0; i < fxState.timers.length; i += 1) {
        window.clearTimeout(fxState.timers[i]);
      }
      fxState.timers = [];
      for (var j = 0; j < fxState.rafs.length; j += 1) {
        window.cancelAnimationFrame(fxState.rafs[j]);
      }
      fxState.rafs = [];
      if (fxState.focusDelayTimer) {
        window.clearTimeout(fxState.focusDelayTimer);
        fxState.focusDelayTimer = 0;
      }
      if (fxState.relaxTimer) {
        window.clearTimeout(fxState.relaxTimer);
        fxState.relaxTimer = 0;
      }
    }

    function fxIsInsideSkippedTag(el) {
      var cur = el;
      while (cur && cur.nodeType === 1) {
        var tag = (cur.tagName || '').toUpperCase();
        if (
          tag === 'SCRIPT' ||
          tag === 'STYLE' ||
          tag === 'DEFS' ||
          tag === 'MARKER' ||
          tag === 'CLIPPATH' ||
          tag === 'MASK'
        ) {
          return true;
        }
        cur = cur.parentElement;
      }
      return false;
    }

    function fxIsAncestorOfAny(candidate, list) {
      for (var i = 0; i < list.length; i += 1) {
        if (list[i] !== candidate && candidate.contains(list[i])) return true;
      }
      return false;
    }

    function fxHasSelectedAncestor(candidate, selected) {
      for (var i = 0; i < selected.length; i += 1) {
        if (selected[i] !== candidate && selected[i].contains(candidate)) return true;
      }
      return false;
    }

    function fxSortDomOrder(list) {
      return list.slice().sort(function (a, b) {
        if (a === b) return 0;
        var pos = a.compareDocumentPosition(b);
        return pos & 4 ? -1 : 1;
      });
    }

    function fxStopFlow() {
      if (fxState.flowStopTimer) {
        window.clearTimeout(fxState.flowStopTimer);
        fxState.flowStopTimer = 0;
      }
      if (fxState.flowEl) {
        fxState.flowEl.classList.remove('fx-flow-active');
        fxState.flowEl.style.willChange = '';
        fxState.flowEl.style.strokeDashoffset = '0';
      }
    }

    function fxEnterReadingState() {
      fxState.isReadingState = true;
      fxStopFlow();
    }

    function fxFindOwnerBlock(el, blocks) {
      for (var i = 0; i < blocks.length; i += 1) {
        if (blocks[i] === el || blocks[i].contains(el)) return blocks[i];
      }
      return null;
    }

    function fxCollectDrawAndFlow(root, reduced, isNarrow) {
      var flowCandidates = root.querySelectorAll('[data-fx]');
      for (var fi = 0; fi < flowCandidates.length; fi += 1) {
        var fEl = flowCandidates[fi];
        if (!fxHasToken(fEl, 'flow')) continue;
        if (!fxState.flowEl) {
          var fTag = (fEl.tagName || '').toLowerCase();
          if (fTag === 'svg') {
            var subPath = fEl.querySelector('path, line, polyline');
            if (subPath && !fxIsInsideSkippedTag(subPath)) fxState.flowEl = subPath;
          } else if (fTag === 'path' || fTag === 'line' || fTag === 'polyline') {
            fxState.flowEl = fEl;
          }
        }
      }

      var explicitPaths = [];
      for (var di = 0; di < flowCandidates.length; di += 1) {
        var dEl = flowCandidates[di];
        if (!fxHasToken(dEl, 'draw')) continue;
        var dTag = (dEl.tagName || '').toLowerCase();
        if (dTag === 'svg') {
          var inner = dEl.querySelectorAll('path, line, polyline');
          for (var ii = 0; ii < inner.length; ii += 1) {
            if (!fxIsInsideSkippedTag(inner[ii]) && explicitPaths.indexOf(inner[ii]) === -1) {
              explicitPaths.push(inner[ii]);
            }
          }
        } else if (typeof dEl.getTotalLength === 'function') {
          if (!fxIsInsideSkippedTag(dEl) && explicitPaths.indexOf(dEl) === -1) {
            explicitPaths.push(dEl);
          }
        }
      }

      var autoPaths = [];
      var allSvgLines = root.querySelectorAll('svg path, svg line, svg polyline');
      for (var si = 0; si < allSvgLines.length; si += 1) {
        var line = allSvgLines[si];
        if (fxIsInsideSkippedTag(line)) continue;
        if (line === fxState.flowEl) continue;
        if (explicitPaths.indexOf(line) !== -1) continue;
        if (line.hasAttribute('stroke-dasharray') || (line.style && line.style.strokeDasharray)) {
          continue;
        }
        try {
          var cs = window.getComputedStyle(line);
          if (!fxIsTransparentColor(cs.fill)) continue;
          if (fxIsTransparentColor(cs.stroke)) continue;
          autoPaths.push(line);
        } catch (e) {}
      }

      var orderedPaths = explicitPaths.concat(autoPaths);
      var svgLineCounts = [];
      var svgRefs = [];
      var markerEarliest = {};
      var drawnSvgList = [];

      for (var pi = 0; pi < orderedPaths.length; pi += 1) {
        var pathEl = orderedPaths[pi];
        if (pathEl === fxState.flowEl) continue;
        if (fxState.drawItems.length >= ${FX_LIMITS.drawMaxLinesPerScreen}) break;
        var len = 0;
        try {
          len = typeof pathEl.getTotalLength === 'function' ? pathEl.getTotalLength() : 0;
        } catch (e) {
          len = 0;
        }
        if (!isFinite(len) || len <= 0 || len > ${FX_LIMITS.drawMaxPathLength}) {
          continue;
        }

        var ownerSvg = pathEl.ownerSVGElement || pathEl.closest('svg');
        var svgIdx = svgRefs.indexOf(ownerSvg);
        if (svgIdx === -1) {
          svgIdx = svgRefs.length;
          svgRefs.push(ownerSvg);
          svgLineCounts.push(0);
        }
        var lineIndexInSvg = svgLineCounts[svgIdx];
        svgLineCounts[svgIdx] = lineIndexInSvg + 1;

        var dur = fxCalcDrawDuration(len);
        var delay = fxCalcDrawLineDelay(lineIndexInSvg, dur);
        var item = {
          el: pathEl,
          len: len,
          dur: dur,
          delay: delay,
          svg: ownerSvg,
          isExplicit: pi < explicitPaths.length,
          ownerBlock: null,
          started: false
        };
        fxState.drawItems.push(item);
        if (ownerSvg && drawnSvgList.indexOf(ownerSvg) === -1) {
          drawnSvgList.push(ownerSvg);
        }

        if (!reduced) {
          pathEl.setAttribute('data-fx-own-dash', '1');
          pathEl.style.strokeDasharray = String(len);
          pathEl.style.strokeDashoffset = String(len);
          pathEl.style.setProperty('--fx-draw-dur', dur + 'ms');
          pathEl.classList.add('fx-draw-pre');
        } else {
          pathEl.style.strokeDashoffset = '0';
        }

        // 检测 marker-end 箭头并在描线达 85% 时 120ms 淡入
        var markerAttr = pathEl.getAttribute('marker-end') || '';
        if (!markerAttr) {
          try { markerAttr = window.getComputedStyle(pathEl).markerEnd || ''; } catch (e) {}
        }
        var mMatch = /url\\(\\s*['"]?#([^'")]+)['"]?\\s*\\)/.exec(markerAttr);
        if (mMatch && mMatch[1]) {
          var markerId = mMatch[1];
          var arrowAt = delay + Math.round(dur * ${FX_LIMITS.arrowRevealRatio});
          if (markerEarliest[markerId] === undefined || arrowAt < markerEarliest[markerId]) {
            markerEarliest[markerId] = arrowAt;
          }
        }
      }

      for (var mId in markerEarliest) {
        if (!Object.prototype.hasOwnProperty.call(markerEarliest, mId)) continue;
        var markerEl = document.getElementById(mId);
        if (!markerEl) continue;
        var shapes = markerEl.querySelectorAll('path, polygon, polyline, circle, rect');
        for (var ms = 0; ms < shapes.length; ms += 1) {
          var sh = shapes[ms];
          if (!reduced) sh.classList.add('fx-arrow-pre');
          fxState.arrowItems.push({ el: sh, delay: markerEarliest[mId], svg: markerEl.ownerSVGElement });
        }
      }

      // 检测末尾小 polygon 箭头并在描线达 85% 时 120ms 淡入
      for (var ds = 0; ds < drawnSvgList.length; ds += 1) {
        var svgEl = drawnSvgList[ds];
        var polys = svgEl.querySelectorAll('polygon');
        var svgDrawItems = fxState.drawItems.filter(function (it) { return it.svg === svgEl; });
        if (!svgDrawItems.length) continue;
        for (var k = 0; k < polys.length; k += 1) {
          var poly = polys[k];
          if (fxIsInsideSkippedTag(poly)) continue;
          var bbox = null;
          try { bbox = poly.getBBox(); } catch (e) {}
          if (!bbox || bbox.width <= 0 || bbox.height <= 0 || bbox.width > 28 || bbox.height > 28) {
            continue;
          }
          var paired = svgDrawItems[svgDrawItems.length - 1];
          for (var j = svgDrawItems.length - 1; j >= 0; j -= 1) {
            if (svgDrawItems[j].el.compareDocumentPosition(poly) & 4) {
              paired = svgDrawItems[j];
              break;
            }
          }
          var polyDelay = paired.delay + Math.round(paired.dur * ${FX_LIMITS.arrowRevealRatio});
          if (!reduced) poly.classList.add('fx-arrow-pre');
          fxState.arrowItems.push({ el: poly, delay: polyDelay, svg: svgEl });
        }
      }

      if (isNarrow || reduced) {
        fxStopFlow();
      }
    }

    function fxCollectBlocks(root, reduced) {
      var explicitReveal = [];
      try {
        var defNodes = root.querySelectorAll('.' + DEFAULT_TRIGGER);
        if (defNodes.length) {
          explicitReveal = Array.prototype.slice.call(defNodes);
        }
      } catch (e) {}
      if (!explicitReveal.length) {
        var dataRev = root.querySelectorAll('[data-reveal]');
        if (dataRev.length) explicitReveal = Array.prototype.slice.call(dataRev);
      }
      if (!explicitReveal.length) {
        var anyRev = root.querySelectorAll('[class*="reveal-"]');
        if (anyRev.length) explicitReveal = Array.prototype.slice.call(anyRev);
      }

      var rawCandidates = [];
      if (explicitReveal.length) {
        rawCandidates = explicitReveal;
      } else {
        var semantic = root.querySelectorAll(
          '[class*="card"], [class*="step"], [class*="box"], li, .katex-display, pre, table'
        );
        var semList = [];
        for (var i = 0; i < semantic.length; i += 1) {
          var sEl = semantic[i];
          if (fxIsInsideSkippedTag(sEl) || sEl.closest('svg')) continue;
          if (sEl.tagName === 'TABLE' && sEl.parentElement && sEl.parentElement.classList.contains('__board_scroll_x__')) {
            sEl = sEl.parentElement;
          }
          if (semList.indexOf(sEl) === -1) semList.push(sEl);
        }

        // 同时扫描 #__board_fit_root__ 1-2 层块级子节点，跳过包含多个语义块的外层布局容器
        var levelCandidates = [];
        var lvl1 = root.children || [];
        for (var a = 0; a < lvl1.length; a += 1) {
          var c1 = lvl1[a];
          if (fxIsInsideSkippedTag(c1) || c1.tagName === 'SVG') continue;
          if (c1.classList && c1.classList.contains('__board_scroll_x__')) {
            levelCandidates.push(c1);
            continue;
          }
          var containsSem = fxIsAncestorOfAny(c1, semList);
          if (!containsSem) {
            var childElems = [];
            for (var b = 0; b < c1.children.length; b += 1) {
              var ch = c1.children[b];
              if (!fxIsInsideSkippedTag(ch) && ch.tagName !== 'SVG') childElems.push(ch);
            }
            var cs1 = null;
            try { cs1 = window.getComputedStyle(c1); } catch (e) {}
            var isContainerGrid =
              cs1 &&
              (cs1.display === 'grid' || cs1.display === 'flex') &&
              childElems.length >= 2;
            if (isContainerGrid || (c1.tagName === 'UL' || c1.tagName === 'OL')) {
              for (var g = 0; g < childElems.length; g += 1) {
                levelCandidates.push(childElems[g]);
              }
            } else {
              levelCandidates.push(c1);
            }
          } else {
            for (var c = 0; c < c1.children.length; c += 1) {
              var c2 = c1.children[c];
              if (fxIsInsideSkippedTag(c2) || c2.tagName === 'SVG') continue;
              if (!fxIsAncestorOfAny(c2, semList) && semList.indexOf(c2) === -1) {
                levelCandidates.push(c2);
              }
            }
          }
        }

        rawCandidates = semList.concat(levelCandidates);
      }

      var filtered = [];
      for (var r = 0; r < rawCandidates.length; r += 1) {
        var el = rawCandidates[r];
        if (!el || el.nodeType !== 1) continue;
        if (el.id === '__board_fit_root__' || el.id === '__board_fit_outer__') continue;
        if (fxIsInsideSkippedTag(el) || el.tagName === 'SVG') continue;
        if (filtered.indexOf(el) !== -1) continue;
        filtered.push(el);
      }

      var sorted = fxSortDomOrder(filtered);
      var selected = [];
      for (var s = 0; s < sorted.length; s += 1) {
        var cand = sorted[s];
        if (fxHasSelectedAncestor(cand, selected)) continue;
        selected.push(cand);
      }

      for (var u = 0; u < selected.length; u += 1) {
        var node = selected[u];
        node.setAttribute('data-fx-block', '1');
        if (!reduced) {
          if (node.style && node.style.opacity === '0') {
            node.style.opacity = '';
          }
          node.classList.add('fx-pre');
        } else {
          if (node.style && node.style.opacity === '0') {
            node.style.opacity = '1';
          }
          node.classList.remove('fx-pre');
        }
      }
      fxState.blockNodes = selected;
    }

    function fxCollectFocusCountUnderline(root, reduced) {
      var explicitAll = root.querySelectorAll('[data-fx]');
      for (var i = 0; i < explicitAll.length; i += 1) {
        var el = explicitAll[i];
        if (el.id === '__board_fit_root__' || el.id === '__board_fit_outer__') continue;
        var tokens = fxParseTokens(el);
        if (tokens.indexOf('focus') !== -1 && !fxState.explicitFocusEl) {
          fxState.explicitFocusEl = el;
          el.classList.add('fx-focusable');
        }
        if (tokens.indexOf('count') !== -1) {
          var spec = fxParseCount(el.textContent);
          if (spec) {
            el.classList.add('fx-count');
            el.setAttribute('data-fx-count-target', spec.raw);
            fxState.countItems.push({
              el: el,
              target: spec.target,
              decimals: spec.decimals,
              raw: spec.raw,
              ownerBlock: fxFindOwnerBlock(el, fxState.blockNodes),
              started: false
            });
          }
        }
      }

      // 将 SVG 描边关联到所属块
      for (var d = 0; d < fxState.drawItems.length; d += 1) {
        fxState.drawItems[d].ownerBlock = fxFindOwnerBlock(
          fxState.drawItems[d].el,
          fxState.blockNodes
        );
      }

      fxCollectUnderlines(root, reduced);
    }

    function fxCollectUnderlines(root, reduced) {
      if (fxState.underlinesMeasured || !root) return;
      var viewportW = fxViewportWidth();
      if (!viewportW) return;

      var explicitAll = root.querySelectorAll('[data-fx]');
      var explicitUnderlines = [];
      for (var i = 0; i < explicitAll.length; i += 1) {
        var el = explicitAll[i];
        if (el.id === '__board_fit_root__' || el.id === '__board_fit_outer__') continue;
        var tokens = fxParseTokens(el);
        if (tokens.indexOf('underline') !== -1 && tokens.indexOf('focus') === -1) {
          if (!el.closest('svg') && !el.closest('.katex')) {
            explicitUnderlines.push(el);
          }
        }
      }

      var autoUnderlineEls = root.querySelectorAll(
        'strong, b, mark, em.key, .keyword, .tag'
      );
      var allUlCandidates = [];
      for (var eu = 0; eu < explicitUnderlines.length; eu += 1) {
        allUlCandidates.push({ el: explicitUnderlines[eu], isExplicit: true });
      }
      for (var au = 0; au < autoUnderlineEls.length; au += 1) {
        var aEl = autoUnderlineEls[au];
        if (explicitUnderlines.indexOf(aEl) !== -1) continue;
        if (aEl.closest('svg') || aEl.closest('.katex') || fxIsInsideSkippedTag(aEl)) continue;
        if (fxHasToken(aEl, 'focus')) continue;
        allUlCandidates.push({ el: aEl, isExplicit: false });
      }

      var anyMeasured = false;
      var acceptedUlEls = [];
      for (var u = 0; u < allUlCandidates.length; u += 1) {
        var entry = allUlCandidates[u];
        var target = entry.el;
        if (fxHasSelectedAncestor(target, acceptedUlEls)) continue;
        var txt = (target.textContent || '').trim();
        if (!txt) continue;

        var rects = null;
        try { rects = target.getClientRects(); } catch (e) {}
        if (rects && rects.length > 0) anyMeasured = true;
        var isSingleLine =
          rects &&
          rects.length === 1 &&
          rects[0].width > 0 &&
          rects[0].width <= viewportW * ${FX_LIMITS.underlineMaxViewportRatio};

        if (!isSingleLine) {
          if (entry.isExplicit && rects && rects.length > 0) {
            target.classList.add('fx-ul-fallback');
          }
          continue;
        }

        if (fxState.underlineItems.length >= ${FX_LIMITS.underlineMaxPerScreen}) {
          if (entry.isExplicit) {
            target.classList.add('fx-ul', 'fx-ul-static');
          }
          continue;
        }

        var ulDur = fxCalcUnderlineDuration(txt.length);
        target.classList.add('fx-ul');
        target.style.setProperty('--fx-ul-dur', ulDur + 'ms');
        acceptedUlEls.push(target);

        if (reduced) {
          target.classList.add('fx-ul-static');
        } else {
          fxState.underlineItems.push({
            el: target,
            dur: ulDur,
            isExplicit: entry.isExplicit,
            ownerBlock: fxFindOwnerBlock(target, fxState.blockNodes)
          });
        }
      }

      if (anyMeasured || allUlCandidates.length === 0) {
        fxState.underlinesMeasured = true;
      }
    }

    function fxHarmonizeChalkboard(root) {
      if (!root) return;
      try {
        var rootRect = root.getBoundingClientRect();
        var rootW = rootRect.width || fxViewportWidth() || 360;
        var children = root.children || [];
        for (var i = 0; i < children.length; i += 1) {
          var el = children[i];
          if (!el || el.nodeType !== 1 || fxIsInsideSkippedTag(el)) continue;
          var tag = (el.tagName || '').toUpperCase();
          if (tag === 'PRE' || tag === 'CODE' || tag === 'TABLE' || tag === 'SVG') continue;
          var cs = window.getComputedStyle(el);
          var bg = cs.backgroundColor || '';
          var m = /^rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)$/.exec(bg);
          if (!m) continue;
          var r = Number(m[1]);
          var g = Number(m[2]);
          var b = Number(m[3]);
          var a = m[4] === undefined ? 1 : Number(m[4]);
          var rect = el.getBoundingClientRect();
          // 将历史老课整页纯黑/深灰底容器透化，直接呈现真实校园墨绿黑板
          var isFullWrap = children.length <= 2 || rect.width === 0 || rect.width >= rootW * 0.68;
          if (a >= 0.85 && r <= 34 && g <= 38 && b <= 46 && isFullWrap) {
            el.style.setProperty('background', 'transparent', 'important');
            el.style.setProperty('background-color', 'transparent', 'important');
          }
        }
      } catch (e) {}
    }

    function fxEnsureChibi() {
      if (fxIsReducedMotion()) return null;
      if (fxState.chibiEl && document.body && document.body.contains(fxState.chibiEl)) {
        return fxState.chibiEl;
      }
      if (!document.body) return null;
      var holder = document.createElement('div');
      holder.setAttribute('data-fx-chibi', '1');
      holder.setAttribute('aria-hidden', 'true');
      holder.innerHTML = FX_CHIBI_SVG;
      document.body.appendChild(holder);
      fxState.chibiEl = holder;
      var vw = fxViewportWidth() || 360;
      var vh = window.innerHeight || 280;
      var park = fxClampChibiPos(vw - 12, vh - 12);
      fxState.chibiX = park.x;
      fxState.chibiY = park.y;
      fxState.chibiTargetX = park.x;
      fxState.chibiTargetY = park.y;
      fxState.chibiHasPos = true;
      holder.style.transform = 'translate3d(' + park.x + 'px,' + park.y + 'px,0)';
      return holder;
    }

    function fxClampChibiPos(rawX, rawY) {
      var vw = fxViewportWidth() || 360;
      var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 280;
      var pad = 6;
      var maxX = Math.max(pad, vw - 40 - pad);
      var maxY = Math.max(pad, vh - 44 - pad);
      var x = fxClamp((isFinite(rawX) ? rawX : maxX) - 5, pad, maxX);
      var y = fxClamp((isFinite(rawY) ? rawY : maxY) - 37, pad, maxY);
      return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
    }

    function fxTickChibi(ts) {
      fxState.chibiRaf = 0;
      var el = fxState.chibiEl;
      if (!el) return;
      var dx = fxState.chibiTargetX - fxState.chibiX;
      var dy = fxState.chibiTargetY - fxState.chibiY;
      fxState.chibiX += dx * 0.28;
      fxState.chibiY += dy * 0.28;
      var settledPos = Math.abs(dx) < 0.45 && Math.abs(dy) < 0.45;
      if (settledPos) {
        fxState.chibiX = fxState.chibiTargetX;
        fxState.chibiY = fxState.chibiTargetY;
      }
      var tilt = fxState.chibiWriting
        ? Math.sin((ts || 0) * 0.014 * fxState.chibiSpeed) * 2.4
        : 0;
      el.style.transform =
        'translate3d(' +
        fxState.chibiX.toFixed(1) +
        'px,' +
        fxState.chibiY.toFixed(1) +
        'px,0) rotate(' +
        tilt.toFixed(2) +
        'deg)';
      if (fxState.chibiWriting || !settledPos) {
        fxState.chibiRaf = window.requestAnimationFrame(fxTickChibi);
      }
    }

    function fxMoveChibi(rawX, rawY, writing, speed) {
      if (fxIsReducedMotion()) return;
      var el = fxEnsureChibi();
      if (!el) return;
      var pos = fxClampChibiPos(rawX, rawY);
      fxState.chibiTargetX = pos.x;
      fxState.chibiTargetY = pos.y;
      fxState.chibiWriting = Boolean(writing);
      fxState.chibiSpeed = fxClamp(Number(speed) || 1, 0.5, 2.0);
      if (!fxState.chibiHasPos) {
        fxState.chibiX = pos.x;
        fxState.chibiY = pos.y;
        fxState.chibiHasPos = true;
      }
      if (writing) {
        el.classList.add('fx-chibi-writing');
        el.classList.remove('fx-chibi-parked');
      } else {
        el.classList.remove('fx-chibi-writing');
        el.classList.add('fx-chibi-parked');
      }
      el.setAttribute('data-chibi-x', String(Math.round(pos.x)));
      el.setAttribute('data-chibi-y', String(Math.round(pos.y)));
      if (!fxState.chibiRaf) {
        fxState.chibiRaf = window.requestAnimationFrame(fxTickChibi);
      }
    }

    function fxParkChibi() {
      var vw = fxViewportWidth() || 360;
      var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 280;
      fxMoveChibi(vw - 10, vh - 8, false, 1);
    }

    function fxSplitTextChunks(str) {
      var out = [];
      var re = /[A-Za-z0-9_.-]+|\\s+|[\\u4e00-\\u9fff]{1,3}[，。！？；：、,.!?;:）】》」]?|[^\\sA-Za-z0-9_.\\-\\u4e00-\\u9fff]+/g;
      var m = re.exec(str);
      while (m !== null) {
        var part = m[0];
        if (/^\\s+$/.test(part) && out.length > 0) {
          out[out.length - 1] += part;
        } else {
          out.push(part);
        }
        m = re.exec(str);
      }
      return out.length ? out : [str];
    }

    function fxIsAtomicWritingEl(el) {
      if (!el || el.nodeType !== 1) return false;
      var tag = (el.tagName || '').toUpperCase();
      if (tag === 'SVG' || tag === 'PRE' || tag === 'CODE' || tag === 'TABLE' || tag === 'IMG' || tag === 'CANVAS' || tag === 'MATH') {
        return true;
      }
      if (el.classList && (el.classList.contains('katex') || el.classList.contains('katex-display') || el.classList.contains('math-display'))) {
        return true;
      }
      return false;
    }

    function fxPrepareWritingUnits(root) {
      if (fxState.writingUnitsPrepared || !root) return;
      fxState.writingUnitsPrepared = true;
      var units = [];
      var ownerBlocks = [];
      var blocks = fxState.blockNodes && fxState.blockNodes.length ? fxState.blockNodes : [];
      if (!blocks.length) {
        blocks = Array.prototype.slice.call(root.children || []);
      }

      function walkNode(node, ownerBlock) {
        if (!node) return;
        if (node.nodeType === 3) {
          var raw = node.nodeValue || '';
          if (!raw.trim()) return;
          var parts = fxSplitTextChunks(raw);
          var frag = document.createDocumentFragment();
          for (var p = 0; p < parts.length; p += 1) {
            var sp = document.createElement('span');
            sp.className = 'fx-chalk-seg';
            sp.textContent = parts[p];
            frag.appendChild(sp);
            units.push({ kind: 'seg', el: sp, ownerBlock: ownerBlock });
          }
          if (node.parentNode) {
            node.parentNode.replaceChild(frag, node);
          }
          return;
        }
        if (node.nodeType !== 1) return;
        if (fxIsInsideSkippedTag(node) || node.getAttribute('data-fx-chibi') === '1') return;
        if (fxIsAtomicWritingEl(node)) {
          units.push({ kind: 'atomic', el: node, ownerBlock: ownerBlock });
          return;
        }
        var kids = Array.prototype.slice.call(node.childNodes || []);
        for (var k = 0; k < kids.length; k += 1) {
          walkNode(kids[k], ownerBlock);
        }
      }

      for (var b = 0; b < blocks.length; b += 1) {
        var blk = blocks[b];
        if (!blk || blk.nodeType !== 1 || fxIsInsideSkippedTag(blk)) continue;
        if (ownerBlocks.indexOf(blk) === -1) ownerBlocks.push(blk);
        var beforeLen = units.length;
        walkNode(blk, blk);
        if (units.length === beforeLen) {
          units.push({ kind: 'atomic', el: blk, ownerBlock: blk });
        }
      }

      fxState.writingUnits = units;
      fxState.writingOwnerBlocks = ownerBlocks;
    }

    function fxNotifyWritingState(writing) {
      if (fxState.writingNotified === writing) return;
      fxState.writingNotified = writing;
      notify('board:writing-state', { writing: writing });
    }

    function fxSettleLiveWriting(park) {
      if (fxState.liveProgressStallTimer) {
        window.clearTimeout(fxState.liveProgressStallTimer);
        fxState.liveProgressStallTimer = 0;
      }
      fxState.liveProgressActive = false;
      fxState.lastActiveUnitIdx = -1;
      for (var b = 0; b < fxState.writingOwnerBlocks.length; b += 1) {
        var blk = fxState.writingOwnerBlocks[b];
        blk.classList.remove('fx-pre');
        blk.style.removeProperty('opacity');
        blk.style.removeProperty('transform');
        blk.style.removeProperty('clip-path');
        blk.classList.add('fx-settled');
      }
      for (var i = 0; i < fxState.writingUnits.length; i += 1) {
        var u = fxState.writingUnits[i];
        u.el.classList.remove('fx-chalk-seg-hidden', 'fx-chalk-seg-fresh');
        u.el.style.removeProperty('opacity');
        u.el.style.removeProperty('clip-path');
      }
      fxSettleAllAccents();
      fxNotifyWritingState(false);
      if (park !== false && !fxIsReducedMotion() && fxState.chibiEl) {
        fxParkChibi();
      }
    }

    function fxSettleAllByUser() {
      fxState.userSettledAll = true;
      fxSettleLiveWriting(true);
      forceSettle();
    }

    function fxApplyLiveProgress(progress, speaking, speed) {
      var refs = ensureFitWrapper();
      if (!refs || !refs.root) return;
      if (!fxState.initialized) {
        autoFx(refs.root);
      }
      var safeProg = fxClamp(Number(progress), 0, 1);
      var isSpeaking = Boolean(speaking);

      if (fxIsReducedMotion() || fxState.userSettledAll || !isSpeaking || safeProg >= 0.995) {
        if (fxState.writingUnitsPrepared || fxState.liveProgressActive) {
          fxSettleLiveWriting(true);
        } else if (!fxIsReducedMotion() && fxState.chibiEl) {
          fxParkChibi();
        }
        return;
      }

      fxPrepareWritingUnits(refs.root);
      var units = fxState.writingUnits;
      if (!units.length) {
        fxNotifyWritingState(false);
        return;
      }

      fxState.liveProgressActive = true;
      fxState.lastProgressAt = Date.now();
      fxNotifyWritingState(true);
      if (fxState.liveProgressStallTimer) {
        window.clearTimeout(fxState.liveProgressStallTimer);
      }
      fxState.liveProgressStallTimer = window.setTimeout(function () {
        fxState.liveProgressStallTimer = 0;
        if (fxState.liveProgressActive && Date.now() - fxState.lastProgressAt >= 2200) {
          fxSettleLiveWriting(true);
        }
      }, 2400);

      var scaled = Math.max(0.06, safeProg) * units.length;
      var activeIdx = Math.min(units.length - 1, Math.floor(scaled));
      var activeSub = fxClamp(scaled - activeIdx, 0.08, 1);

      var visibleBlocks = [];
      for (var i = 0; i < units.length; i += 1) {
        var unit = units[i];
        var owner = unit.ownerBlock;
        if (i < activeIdx) {
          if (owner && visibleBlocks.indexOf(owner) === -1) visibleBlocks.push(owner);
          unit.el.classList.remove('fx-chalk-seg-hidden', 'fx-chalk-seg-fresh');
          unit.el.style.removeProperty('opacity');
          unit.el.style.removeProperty('clip-path');
        } else if (i === activeIdx) {
          if (owner && visibleBlocks.indexOf(owner) === -1) visibleBlocks.push(owner);
          unit.el.classList.remove('fx-chalk-seg-hidden');
          unit.el.style.removeProperty('opacity');
          if (unit.kind === 'seg') {
            unit.el.classList.add('fx-chalk-seg-fresh');
          } else {
            var remainPct = Math.max(0, Math.round((1 - activeSub) * 100));
            if ((unit.el.tagName || '').toUpperCase() !== 'SVG') {
              unit.el.style.clipPath = remainPct > 2 ? 'inset(0 ' + remainPct + '% 0 0)' : 'none';
            }
          }
        } else {
          unit.el.classList.remove('fx-chalk-seg-fresh');
          if (unit.kind === 'seg') {
            unit.el.classList.add('fx-chalk-seg-hidden');
          } else {
            unit.el.style.opacity = '0';
          }
        }
      }

      for (var b = 0; b < fxState.writingOwnerBlocks.length; b += 1) {
        var blk = fxState.writingOwnerBlocks[b];
        if (visibleBlocks.indexOf(blk) !== -1) {
          var wasHidden = blk.classList.contains('fx-pre') || blk.style.opacity === '0';
          activate(blk);
          blk.classList.remove('fx-pre');
          blk.style.opacity = '1';
          blk.style.transform = 'none';
          if (wasHidden && !blk.getAttribute('data-fx-swept')) {
            blk.setAttribute('data-fx-swept', '1');
            blk.classList.add('fx-sweep-host', 'fx-sweep-once');
          }
        } else {
          blk.style.opacity = '0';
        }
      }

      for (var d = 0; d < fxState.drawItems.length; d += 1) {
        var dItem = fxState.drawItems[d];
        if (!dItem.ownerBlock || visibleBlocks.indexOf(dItem.ownerBlock) !== -1) {
          fxStartDraw(dItem, false);
        }
      }
      for (var ul = 0; ul < fxState.underlineItems.length; ul += 1) {
        var ulItem = fxState.underlineItems[ul];
        if (!ulItem.ownerBlock || visibleBlocks.indexOf(ulItem.ownerBlock) !== -1) {
          ulItem.el.classList.add('fx-ul-in');
        }
      }
      for (var ct = 0; ct < fxState.countItems.length; ct += 1) {
        var cItem = fxState.countItems[ct];
        if (!cItem.ownerBlock || visibleBlocks.indexOf(cItem.ownerBlock) !== -1) {
          fxStartCount(cItem, false);
        }
      }

      var activeUnit = units[activeIdx];
      if (activeUnit && activeUnit.el) {
        try {
          var rect = activeUnit.el.getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) {
            var tipX = rect.left + rect.width * (activeUnit.kind === 'seg' ? Math.max(0.55, activeSub) : activeSub);
            var tipY = rect.top + Math.min(rect.height * 0.78, Math.max(12, rect.height - 2));
            fxMoveChibi(tipX, tipY, true, speed);
          }
        } catch (e) {}
      }
      fxState.lastActiveUnitIdx = activeIdx;
    }

    function autoFx(root) {
      if (fxState.initialized || !root) return;
      fxState.initialized = true;
      try {
        var reduced = fxIsReducedMotion();
        var viewportW = fxViewportWidth() || 1024;
        var isNarrow = viewportW < ${FX_LIMITS.narrowBreakpointPx};
        fxHarmonizeChalkboard(root);
        fxCollectDrawAndFlow(root, reduced, isNarrow);
        fxCollectBlocks(root, reduced);
        fxCollectFocusCountUnderline(root, reduced, viewportW);
        if (!reduced) {
          var chibi = fxEnsureChibi();
          if (chibi) chibi.classList.add('fx-chibi-parked');
        }
      } catch (err) {
        revealAll();
      }
    }

    function fxStartCount(item, reduced) {
      if (!item || !item.el) return;
      if (item.started && !reduced) return;
      item.started = true;
      if (reduced) {
        item.el.textContent = item.raw;
        return;
      }
      var startTs = 0;
      var duration = ${FX_LIMITS.countDurationMs};
      function step(ts) {
        if (!startTs) startTs = ts;
        var p = Math.min(1, (ts - startTs) / duration);
        var eased = fxEaseE1(p);
        var val = item.target * eased;
        if (p >= 1) {
          item.el.textContent = item.raw;
          return;
        }
        item.el.textContent = item.decimals > 0
          ? val.toFixed(item.decimals)
          : String(Math.round(val));
        var rafId = window.requestAnimationFrame(step);
        fxState.rafs.push(rafId);
      }
      var firstId = window.requestAnimationFrame(step);
      fxState.rafs.push(firstId);
    }

    function fxStartDraw(item, reduced) {
      if (!item || !item.el) return;
      if (item.started && !reduced) return;
      item.started = true;
      if (reduced) {
        item.el.classList.remove('fx-draw-pre');
        item.el.style.strokeDashoffset = '0';
        item.el.style.willChange = '';
        return;
      }
      item.el.style.willChange = 'stroke-dashoffset';
      item.el.classList.remove('fx-draw-pre');
      item.el.classList.add('fx-draw-in');
      item.el.style.strokeDashoffset = '0';
      fxScheduleTimer(function () {
        item.el.style.willChange = '';
      }, item.dur + 24);
    }

    function fxStartFlow(isNarrow, reduced) {
      if (!fxState.flowEl || isNarrow || reduced || fxState.isReadingState) return;
      var flowEl = fxState.flowEl;
      flowEl.classList.remove('fx-flow-active');
      void flowEl.getBoundingClientRect();
      flowEl.classList.add('fx-flow-active');
      var cleanup = function () {
        flowEl.removeEventListener('animationend', cleanup);
        fxStopFlow();
      };
      flowEl.addEventListener('animationend', cleanup);
      fxState.flowStopTimer = window.setTimeout(cleanup, ${FX_LIMITS.flowCycleMs * FX_LIMITS.flowMaxIterations + 80});
    }

    function fxCommitSpotlight(focusTarget, revealedNodes) {
      for (var i = 0; i < revealedNodes.length; i += 1) {
        var node = revealedNodes[i];
        node.classList.remove('fx-focus', 'fx-focus-rest', 'fx-dim', 'fx-dim-heading', 'fx-relax');
      }
      if (focusTarget) {
        focusTarget.classList.add('fx-focusable', 'fx-focus');
        fxState.currentFocusEl = focusTarget;
        fxState.lastFocusSwitchAt = Date.now();
      }
      for (var j = 0; j < revealedNodes.length; j += 1) {
        var other = revealedNodes[j];
        if (other === focusTarget) continue;
        if (other.classList && other.classList.contains('fx-pre')) continue;
        other.classList.add(fxIsHeading(other) ? 'fx-dim-heading' : 'fx-dim');
      }
    }

    function fxApplySpotlight(focusTarget, revealedNodes, reduced) {
      if (!focusTarget) return;
      if (fxState.focusDelayTimer) {
        window.clearTimeout(fxState.focusDelayTimer);
        fxState.focusDelayTimer = 0;
      }
      var elapsed = Date.now() - fxState.lastFocusSwitchAt;
      if (
        !reduced &&
        fxState.currentFocusEl &&
        fxState.currentFocusEl !== focusTarget &&
        elapsed < ${FX_LIMITS.focusMinSwitchIntervalMs}
      ) {
        var waitMs = ${FX_LIMITS.focusMinSwitchIntervalMs} - elapsed;
        fxState.pendingFocusUntil = Date.now() + waitMs;
        fxState.focusDelayTimer = window.setTimeout(function () {
          fxState.focusDelayTimer = 0;
          fxState.pendingFocusUntil = 0;
          fxCommitSpotlight(focusTarget, revealedNodes);
        }, waitMs);
        return;
      }
      fxState.pendingFocusUntil = 0;
      fxCommitSpotlight(focusTarget, revealedNodes);
    }

    function fxRelaxSpotlight(revealedNodes, reduced) {
      if (fxState.relaxTimer) {
        window.clearTimeout(fxState.relaxTimer);
        fxState.relaxTimer = 0;
      }
      var doRelax = function () {
        fxState.relaxTimer = 0;
        if (fxState.focusDelayTimer) {
          window.clearTimeout(fxState.focusDelayTimer);
          fxState.focusDelayTimer = 0;
        }
        fxState.pendingFocusUntil = 0;
        for (var i = 0; i < revealedNodes.length; i += 1) {
          var node = revealedNodes[i];
          node.classList.remove('fx-dim', 'fx-dim-heading');
          if (node.classList.contains('fx-focus')) {
            node.classList.remove('fx-focus');
            node.classList.add('fx-focus-rest');
          } else {
            node.classList.add('fx-relax');
          }
        }
        fxEnterReadingState();
      };
      if (reduced) {
        doRelax();
      } else {
        var pendingWait = Math.max(0, fxState.pendingFocusUntil - Date.now());
        fxState.relaxTimer = window.setTimeout(
          doRelax,
          pendingWait + ${FX_LIMITS.focusPostRevealRelaxMs}
        );
      }
    }

    function fxClearAllWillChange() {
      var wc = document.querySelectorAll('.fx-will-change');
      for (var i = 0; i < wc.length; i += 1) {
        wc[i].classList.remove('fx-will-change');
        wc[i].style.willChange = '';
      }
      for (var d = 0; d < fxState.drawItems.length; d += 1) {
        fxState.drawItems[d].el.style.willChange = '';
      }
      if (fxState.flowEl) fxState.flowEl.style.willChange = '';
    }

    function fxSettleAllAccents() {
      for (var d = 0; d < fxState.drawItems.length; d += 1) {
        var di = fxState.drawItems[d];
        di.el.classList.remove('fx-draw-pre', 'fx-draw-in');
        di.el.style.transition = 'none';
        di.el.style.strokeDashoffset = '0';
        di.el.style.willChange = '';
      }
      for (var a = 0; a < fxState.arrowItems.length; a += 1) {
        var ai = fxState.arrowItems[a];
        ai.el.classList.remove('fx-arrow-pre');
        ai.el.classList.add('fx-arrow-in');
        ai.el.style.opacity = '1';
      }
      for (var u = 0; u < fxState.underlineItems.length; u += 1) {
        var ui = fxState.underlineItems[u];
        ui.el.classList.remove('fx-ul-in');
        ui.el.classList.add('fx-ul-static');
      }
      for (var c = 0; c < fxState.countItems.length; c += 1) {
        var ci = fxState.countItems[c];
        ci.el.textContent = ci.raw;
      }
    }

    function forceSettle() {
      try {
        // 若正在接收实时音频口速同步，不提前粗暴打断（超时看门狗 2.4s 独立兜底）；
        // 若 TTS 挂起/504/未发 board:play，则 liveProgressActive 必为 false，850ms 准时全显！
        if (
          fxState.liveProgressActive &&
          !fxState.userSettledAll &&
          Date.now() - fxState.lastProgressAt < 2000
        ) {
          return;
        }
        if (fxState.isStepMode && !fxState.stepAllRevealed) {
          // 增量步进期间仅清理已揭晓节点的过渡与 will-change，确保已揭晓项绝不卡在 opacity:0
          fxClearAllWillChange();
          for (var s = 0; s < fxState.stepRevealedCount && s < fxState.stepNodes.length; s += 1) {
            var sNode = fxState.stepNodes[s];
            sNode.classList.remove('fx-pre', 'fx-will-change');
            sNode.style.willChange = '';
            if (window.getComputedStyle(sNode).opacity === '0') {
              reveal(sNode);
            }
          }
          return;
        }

        fxClearTimers();
        if (fxState.writingUnitsPrepared) {
          fxSettleLiveWriting(true);
        }
        fxSettleAllAccents();

        var preNodes = document.querySelectorAll('.fx-pre, [data-fx-block], [data-fx]');
        for (var i = 0; i < preNodes.length; i += 1) {
          var node = preNodes[i];
          if (
            node.id === '__board_fit_root__' ||
            node.id === '__board_fit_outer__' ||
            node.getAttribute('data-fx-chibi') === '1'
          ) continue;
          var wasFocused = node.classList.contains('fx-focus');
          node.classList.remove('fx-pre', 'fx-will-change', 'fx-dim', 'fx-dim-heading', 'fx-focus');
          if (wasFocused) {
            node.classList.add('fx-focus-rest');
          }
          node.style.transition = 'none';
          node.style.willChange = '';
          reveal(node);
          node.classList.add('fx-settled');
        }

        var root = document.getElementById('__board_fit_root__');
        if (root) {
          var allEls = root.querySelectorAll('*');
          for (var j = 0; j < allEls.length; j += 1) {
            var el = allEls[j];
            if (fxIsInsideSkippedTag(el) || el.getAttribute('data-fx-chibi') === '1') continue;
            el.classList.remove('fx-pre', 'fx-will-change', 'fx-chalk-seg-hidden', 'fx-chalk-seg-fresh');
            if (el.style && el.style.willChange) el.style.willChange = '';
            var st = window.getComputedStyle(el);
            if (st.opacity === '0' && st.display !== 'none' && st.visibility !== 'hidden') {
              reveal(el);
            }
          }
        }

        fxClearAllWillChange();
        scheduleFit();
        if (!fxState.doneEmitted) {
          fxState.doneEmitted = true;
          notify('board:done', { triggerKey: fxState.lastTriggerKey || 0 });
        }
      } catch (e) {
        revealAll();
      }
    }
`
}
