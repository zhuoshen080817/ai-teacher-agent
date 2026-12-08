/**
 * 全局设计令牌 TS 镜像。
 * 仅供 iframe 内联样式（DynamicBoard）、Mermaid 主题及导图 Canvas 等无法使用 Tailwind 类的区域引用。
 */

export const COLORS = {
  canvas: '#0B0C0E',
  surface1: '#111215',
  surface2: '#1B1D23',
  surface3: '#252831',
  stage: '#0F1114',
  lineSubtle: 'rgba(255, 255, 255, 0.12)',
  line: 'rgba(255, 255, 255, 0.20)',
  lineStrong: 'rgba(255, 255, 255, 0.30)',
  fg1: '#F5F6F8',
  fg2: '#C8CBD4',
  fg3: '#9EA3B0',
  fgDisabled: '#6B707D',
  accent: '#F5CE6E',
  accentHover: '#F9DA88',
  accentPress: '#E5B94C',
  accentSoft: 'rgba(245, 206, 110, 0.16)',
  onAccent: '#140F05',
  success: '#63D997',
  successSoft: 'rgba(99, 217, 151, 0.14)',
  danger: '#FF7B7B',
  dangerSoft: 'rgba(255, 123, 123, 0.14)',
} as const

export const FONTS = {
  sans: '"Segoe UI Variable Text", -apple-system, "SF Pro Text", "PingFang SC", "Microsoft YaHei UI", sans-serif',
  mono: '"Cascadia Code", "JetBrains Mono", ui-monospace, monospace',
} as const

export const RADII = {
  xs: '6px',
  sm: '10px',
  md: '14px',
  lg: '20px',
  full: '9999px',
} as const

export const SHADOWS = {
  e0: 'none',
  e1: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 1px 2px rgba(0, 0, 0, 0.45)',
  e2: '0 0 0 1px rgba(255, 255, 255, 0.06), 0 24px 48px -12px rgba(0, 0, 0, 0.6), 0 8px 16px -8px rgba(0, 0, 0, 0.5)',
  e3: '0 0 0 1px rgba(255, 255, 255, 0.08), 0 32px 64px -16px rgba(0, 0, 0, 0.7)',
} as const

/** Motion 弹簧物理令牌（stiffness / damping / mass 唯一真相） */
export const SPRINGS = {
  snappy: { type: 'spring' as const, stiffness: 700, damping: 40, mass: 1 },
  press: { type: 'spring' as const, stiffness: 600, damping: 26, mass: 1 },
  ui: { type: 'spring' as const, stiffness: 400, damping: 34, mass: 1 },
  chalk: { type: 'spring' as const, stiffness: 260, damping: 24, mass: 1 },
  sheet: { type: 'spring' as const, stiffness: 300, damping: 32, mass: 1 },
  stage: { type: 'spring' as const, stiffness: 220, damping: 30, mass: 1 },
  pop: { type: 'spring' as const, stiffness: 500, damping: 18, mass: 1 },
} as const

export const EXIT_TRANSITION = {
  duration: 0.16,
  ease: [0.4, 0, 1, 1] as const,
}

export const STAGE_EXIT_TRANSITION = {
  duration: 0.252,
  ease: [0.4, 0, 1, 1] as const,
}

export const MERMAID_THEME_VARS = {
  primaryColor: COLORS.surface3,
  primaryTextColor: COLORS.fg1,
  primaryBorderColor: COLORS.fgDisabled,
  lineColor: COLORS.fg3,
  secondaryColor: COLORS.surface2,
  tertiaryColor: COLORS.surface1,
  mainBkg: COLORS.surface3,
  nodeBorder: COLORS.fgDisabled,
  clusterBkg: COLORS.surface2,
  clusterBorder: COLORS.surface3,
  edgeLabelBackground: COLORS.surface2,
  titleColor: COLORS.fg1,
} as const

export interface MindmapBranchPalette {
  stroke: string
  border: string
  bg: string
  badgeBg: string
  text: string
  dot: string
}

/** 导图分支色板（统一收口在 tokens.ts，基于石墨深色令牌与低饱和高亮色） */
export const MINDMAP_PALETTES: MindmapBranchPalette[] = [
  {
    stroke: COLORS.accent,
    border: 'rgba(243, 201, 105, 0.42)',
    bg: 'rgba(243, 201, 105, 0.10)',
    badgeBg: 'rgba(243, 201, 105, 0.20)',
    text: COLORS.fg1,
    dot: COLORS.accent,
  },
  {
    stroke: COLORS.success,
    border: 'rgba(91, 200, 138, 0.40)',
    bg: 'rgba(91, 200, 138, 0.10)',
    badgeBg: 'rgba(91, 200, 138, 0.20)',
    text: COLORS.fg1,
    dot: COLORS.success,
  },
  {
    stroke: COLORS.fg2,
    border: COLORS.lineStrong,
    bg: COLORS.surface2,
    badgeBg: COLORS.surface3,
    text: COLORS.fg1,
    dot: COLORS.fg2,
  },
  {
    stroke: COLORS.accentHover,
    border: 'rgba(246, 211, 127, 0.35)',
    bg: 'rgba(246, 211, 127, 0.08)',
    badgeBg: 'rgba(246, 211, 127, 0.18)',
    text: COLORS.fg1,
    dot: COLORS.accentHover,
  },
  {
    stroke: COLORS.danger,
    border: 'rgba(242, 109, 109, 0.38)',
    bg: 'rgba(242, 109, 109, 0.10)',
    badgeBg: 'rgba(242, 109, 109, 0.18)',
    text: COLORS.fg1,
    dot: COLORS.danger,
  },
  {
    stroke: COLORS.fg3,
    border: COLORS.line,
    bg: COLORS.surface2,
    badgeBg: COLORS.surface3,
    text: COLORS.fg1,
    dot: COLORS.fg3,
  },
]

export const MINDMAP_CANVAS_COLORS = {
  background: COLORS.stage,
  rootText: COLORS.fg1,
  rootFill: COLORS.accentSoft,
  rootStroke: COLORS.accent,
  activeStroke: COLORS.accentHover,
  matchStroke: COLORS.accent,
  nodeFill: COLORS.surface2,
  badgeText: COLORS.fg1,
} as const
