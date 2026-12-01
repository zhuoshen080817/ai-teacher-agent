export type BeatKind = 'concept' | 'formula' | 'code' | 'warning' | 'step'

export interface TeachingBeat {
  speech: string
  board: string
  kind: BeatKind
}

interface ChalkBoardProps {
  beats: TeachingBeat[]
  /** 已随语音揭晓的板书条数（换页时重置为 0 实现强制擦除） */
  revealedCount: number
  /** 当前正在朗读的节拍索引 */
  activeBeatIndex: number
  segmentIndex: number
  pptPage?: number | null
  focusLabel?: string
  label?: string
  isActive?: boolean
}

const KIND_META: Record<
  BeatKind,
  { label: string; border: string; badge: string; mono: boolean }
> = {
  concept: {
    label: '核心概念',
    border: 'border-l-[#f3c969]',
    badge: 'text-[#f3c969] bg-[#f3c969]/10 border-[#f3c969]/25',
    mono: false,
  },
  formula: {
    label: '关键公式',
    border: 'border-l-amber-300',
    badge: 'text-amber-200 bg-amber-300/10 border-amber-300/25',
    mono: true,
  },
  code: {
    label: '代码要点',
    border: 'border-l-sky-300',
    badge: 'text-sky-200 bg-sky-300/10 border-sky-300/25',
    mono: true,
  },
  warning: {
    label: '易错避坑',
    border: 'border-l-rose-300',
    badge: 'text-rose-200 bg-rose-300/10 border-rose-300/25',
    mono: false,
  },
  step: {
    label: '推导步骤',
    border: 'border-l-slate-300',
    badge: 'text-slate-200 bg-white/[0.06] border-white/15',
    mono: false,
  },
}

/** 把 beats 转为可持久收藏与回放的干净静态 HTML 快照。 */
export function beatsToStaticHtml(beats: TeachingBeat[], trigger = 'reveal-beat'): string {
  const escape = (str: string) =>
    str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')

  const cards = beats
    .map((beat, idx) => {
      const meta = KIND_META[beat.kind] ?? KIND_META.concept
      const isMono = meta.mono
      const accent =
        beat.kind === 'warning'
          ? '#fda4af'
          : beat.kind === 'code'
            ? '#7dd3fc'
            : '#f3c969'
      return (
        `<div class="${trigger}" style="--i:${idx};opacity:0;border-left:3px solid ${accent};` +
        `background:rgba(255,255,255,0.03);padding:16px 20px;border-radius:12px;">` +
        `<div style="font-size:12px;color:#94a3b8;margin-bottom:6px;letter-spacing:0.08em;">${escape(meta.label)}</div>` +
        `<div style="font-size:20px;line-height:1.55;color:#f4f4f5;font-family:${
          isMono ? 'Cascadia Code,Consolas,monospace' : 'inherit'
        };">${escape(beat.board)}</div></div>`
      )
    })
    .join('')

  return (
    `<style>.${trigger}{opacity:0;transform:translateY(8px);}` +
    `.${trigger}.is-active{animation:cbIn .45s ease forwards;animation-delay:calc(var(--i) * 110ms);}` +
    `@keyframes cbIn{from{opacity:0;transform:translateY(8px);}to{opacity:1;transform:none;}}</style>` +
    `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px;padding:12px 4px;">${cards}</div>`
  )
}

/**
 * 边讲边写极简动态黑板：
 * - 换页时强制清空上一页内容；
 * - TTS 读到第 i 句时，同步以书写特效浮现第 i 个极简关键词板书，排版疏朗，便于收藏。
 */
export default function ChalkBoard({
  beats,
  revealedCount,
  activeBeatIndex,
  segmentIndex,
  pptPage,
  focusLabel,
  label,
  isActive = false,
}: ChalkBoardProps) {
  const visibleBeats = beats.slice(0, Math.max(0, Math.min(beats.length, revealedCount)))

  return (
    <div
      className={`lecture-board overflow-hidden rounded-2xl border transition-colors duration-300 ${
        isActive ? 'border-white/25' : 'border-white/10'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-white/[0.02] px-4 py-2.5">
        <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-[0.18em] text-slate-400">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              isActive ? 'animate-pulse bg-[#f3c969]' : 'bg-slate-500'
            }`}
          />
          Board · 边讲边写黑板
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {typeof pptPage === 'number' && pptPage > 0 && (
            <span className="rounded-full border border-amber-200/20 bg-amber-200/10 px-2 py-0.5 text-[11px] text-amber-100">
              PPT 第 {pptPage} 页
            </span>
          )}
          {focusLabel && (
            <span className="max-w-[220px] truncate rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-slate-300">
              {focusLabel}
            </span>
          )}
          <span className="text-[11px] text-slate-500">
            {label ?? `第 ${segmentIndex + 1} 页`}
          </span>
          <span className="rounded-full border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[11px] text-slate-300">
            板书 {visibleBeats.length}/{beats.length}
          </span>
        </div>
      </div>

      <div className="min-h-[400px] bg-[#0f1114] p-6 lg:min-h-[460px] lg:p-8">
        {visibleBeats.length === 0 ? (
          <div className="flex min-h-[340px] flex-col items-center justify-center text-center">
            <span className="h-2 w-2 animate-pulse rounded-full bg-[#f3c969]/70" />
            <p className="mt-3 text-sm text-slate-400">
              黑板已擦净，等待李老师边讲边写…
            </p>
          </div>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2">
            {visibleBeats.map((beat, index) => {
              const meta = KIND_META[beat.kind] ?? KIND_META.concept
              const isCurrent = index === activeBeatIndex && isActive

              return (
                <div
                  key={`beat-${segmentIndex}-${index}`}
                  className={`chalk-beat-in rounded-2xl border border-white/10 border-l-4 ${meta.border} p-5 transition-all duration-300 ${
                    isCurrent
                      ? 'bg-white/[0.06] shadow-[0_0_0_1px_rgba(243,201,105,0.28)]'
                      : 'bg-white/[0.025]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${meta.badge}`}
                    >
                      {isCurrent && (
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                      )}
                      {meta.label}
                    </span>
                    <span className="text-[11px] tabular-nums text-slate-500">
                      0{index + 1}
                    </span>
                  </div>

                  <p
                    className={`mt-3 break-words text-lg font-medium leading-relaxed text-slate-100 lg:text-xl ${
                      meta.mono
                        ? 'font-mono tracking-tight text-amber-50'
                        : ''
                    }`}
                  >
                    {beat.board}
                  </p>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
