interface ModalSuspenseFallbackProps {
  label?: string
  compact?: boolean
}

export function ModalSuspenseFallback({
  label = '正在加载窗口…',
  compact = false,
}: ModalSuspenseFallbackProps) {
  return (
    <div
      className="modal-scrim fixed inset-0 z-modal flex items-center justify-center p-4"
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <div
        className={`w-full overflow-hidden rounded-lg border border-line-subtle bg-surface-1 shadow-e3 ${
          compact ? 'max-w-md' : 'max-w-3xl'
        }`}
      >
        <div className="flex items-center justify-between border-b border-line-subtle px-5 py-4">
          <div className="chalk-skeleton-bar w-40" />
          <span className="text-meta text-fg-3">{label}</span>
        </div>

        <div className="space-y-3 bg-stage p-5">
          <div className="chalk-skeleton-bar w-[68%]" />
          <div className="chalk-skeleton-bar w-[88%]" />
          {!compact && (
            <>
              <div className="chalk-skeleton-bar w-[76%]" />
              <div className="chalk-skeleton-bar w-[52%]" />
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export function DrawerSuspenseFallback() {
  return (
    <div
      className="fixed inset-0 z-drawer flex justify-end"
      role="status"
      aria-live="polite"
      aria-label="正在加载复习笔记…"
    >
      <div className="modal-scrim fixed inset-0" aria-hidden="true" />
      <div className="relative z-drawer flex h-full w-[480px] max-w-[92vw] flex-col rounded-l-lg border-l border-line-subtle bg-surface-1 shadow-e3">
        <div className="flex items-center justify-between border-b border-line-subtle px-5 py-4">
          <div className="chalk-skeleton-bar w-36" />
          <span className="text-meta text-fg-3">正在加载笔记…</span>
        </div>
        <div className="flex-1 space-y-3.5 bg-stage p-5">
          <div className="chalk-skeleton-bar w-[60%]" />
          <div className="chalk-skeleton-bar w-[90%]" />
          <div className="chalk-skeleton-bar w-[82%]" />
          <div className="chalk-skeleton-bar w-[70%]" />
          <div className="chalk-skeleton-bar w-[48%]" />
        </div>
      </div>
    </div>
  )
}

export function BoardSuspenseFallback() {
  return (
    <div
      className="flex h-full min-h-[240px] w-full flex-col justify-center gap-4 bg-stage px-8 py-6"
      role="status"
      aria-live="polite"
      aria-label="正在加载动态板书…"
    >
      <div className="chalk-skeleton-bar w-[55%]" />
      <div className="chalk-skeleton-bar w-[80%]" />
      <div className="chalk-skeleton-bar w-[72%]" />
      <div className="chalk-skeleton-bar w-[45%]" />
    </div>
  )
}
