import { memo, useEffect, useRef, useState } from 'react'
import { Icon, IconButton, Kbd } from '../../components/ui'
import {
  prefetchCourseMaterials,
  prefetchExamCenter,
  prefetchFavorites,
  prefetchMindmap,
  prefetchNotesDrawer,
} from '../../lib/lazyModules'
import type { ConnectionStatus, Phase } from '../types'

export interface TopBarProps {
  phase: Phase
  companionCollapsed: boolean
  onExpandCompanion?: () => void
  onToggleCompanion?: () => void
  courseName?: string
  subject: string
  status: ConnectionStatus
  errorMessage: string
  mockLoading: boolean
  onResetFlow: () => void
  onOpenExamCenter: () => void
  onOpenFavorites: () => void
  onLoadMockTask: () => void
  onProbeHealth: () => void
  onToggleNotesDrawer?: () => void
  notesDrawerOpen?: boolean
  onOpenMindmap?: () => void
  canOpenMindmap?: boolean
  onOpenMaterials?: () => void
  canOpenMaterials?: boolean
  materialsCount?: number
  isFocusDimmed?: boolean
  authRequired?: boolean
  onLock?: () => void
  onNotify?: (text: string, tone?: 'ok' | 'warn') => void
}

const MENU_ITEM_CLS =
  'flex min-h-touch w-full cursor-pointer items-center justify-between rounded-sm px-3 py-2 text-left text-ui transition-colors hover:bg-surface-2 active:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45 lg:min-h-0'

const MODAL_DIALOG_SELECTOR =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]'

function hasVisibleModalDialog(): boolean {
  if (typeof document === 'undefined') return false
  const dialogs = document.querySelectorAll<HTMLElement>(MODAL_DIALOG_SELECTOR)
  for (const dialog of dialogs) {
    if (dialog.hidden || dialog.closest('[hidden], [aria-hidden="true"]')) {
      continue
    }
    const style = window.getComputedStyle(dialog)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    const rect = dialog.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) return true
  }
  return false
}

function TopBar({
  phase,
  companionCollapsed,
  onExpandCompanion,
  onToggleCompanion,
  courseName = '',
  subject,
  status,
  errorMessage,
  mockLoading,
  onResetFlow,
  onOpenExamCenter,
  onOpenFavorites,
  onLoadMockTask,
  onProbeHealth,
  onToggleNotesDrawer,
  notesDrawerOpen = false,
  onOpenMindmap,
  canOpenMindmap = false,
  onOpenMaterials,
  canOpenMaterials = false,
  materialsCount = 0,
  isFocusDimmed = false,
  authRequired = false,
  onLock,
  onNotify,
}: TopBarProps) {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreRef = useRef<HTMLDivElement>(null)
  const prevStatusRef = useRef<ConnectionStatus>(status)

  useEffect(() => {
    if (prevStatusRef.current !== 'error' && status === 'error') {
      onNotify?.('后端连接已断开，可在右上角更多菜单重试', 'warn')
    }
    prevStatusRef.current = status
  }, [status, onNotify])

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (hasVisibleModalDialog()) return
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.key === '[' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        if (onToggleCompanion) {
          onToggleCompanion()
        } else if (companionCollapsed) {
          onExpandCompanion?.()
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [companionCollapsed, onExpandCompanion, onToggleCompanion])

  useEffect(() => {
    if (!moreOpen) return
    function handleOutside(e: MouseEvent) {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false)
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setMoreOpen(false)
    }
    window.addEventListener('mousedown', handleOutside)
    window.addEventListener('keydown', handleEsc)
    return () => {
      window.removeEventListener('mousedown', handleOutside)
      window.removeEventListener('keydown', handleEsc)
    }
  }, [moreOpen])

  const displayCourse =
    phase === 'completed'
      ? courseName.trim() || 'AI 互动私教'
      : 'AI 互动私教'
  const displaySubject = subject.trim() || '通用课程'

  return (
    <header className="flex h-bar-compact shrink-0 items-center justify-between gap-2 border-b border-line-subtle bg-canvas px-3 lg:h-bar lg:gap-4 lg:px-4">
      <div className="flex min-w-0 items-center gap-2 lg:gap-3">
        <div className="hidden lg:contents">
          <IconButton
            icon="sidebar"
            label={companionCollapsed ? '展开伴读侧栏' : '收起伴读侧栏'}
            tooltip={companionCollapsed ? '展开伴读 [' : '收起伴读 ['}
            active={!companionCollapsed}
            onClick={() => {
              if (onToggleCompanion) {
                onToggleCompanion()
              } else {
                onExpandCompanion?.()
              }
            }}
          />
        </div>

        <div className="flex min-w-0 items-center gap-2 pl-1 lg:pl-0">
          <span className="truncate text-ui font-semibold text-fg-1">
            {displayCourse}
          </span>
          <span className="hidden text-ui text-fg-3 sm:inline" aria-hidden="true">
            /
          </span>
          <span className="hidden shrink-0 text-ui text-fg-3 sm:inline">
            {displaySubject}
          </span>
        </div>
      </div>

      <div
        className={`flex shrink-0 items-center gap-0.5 sm:gap-1 transition-opacity duration-300 hover:opacity-100 focus-within:opacity-100 ${
          isFocusDimmed ? 'opacity-50' : 'opacity-100'
        }`}
      >
        {phase !== 'completed' ? (
          <div className="hidden lg:contents">
            <IconButton
              icon="notes"
              label="复习笔记"
              tooltip="复习笔记"
              active={notesDrawerOpen}
              disabled
              onMouseEnter={prefetchNotesDrawer}
              onFocus={prefetchNotesDrawer}
              onClick={() => onToggleNotesDrawer?.()}
            />
          </div>
        ) : (
          <>
            {canOpenMaterials && onOpenMaterials && (
              <>
                <button
                  type="button"
                  data-testid="open-course-materials-btn"
                  aria-label="补充课件/图片"
                  title="补充课件 PPT/PDF 或板书图片"
                  onMouseEnter={prefetchCourseMaterials}
                  onFocus={prefetchCourseMaterials}
                  onClick={onOpenMaterials}
                  className="hidden min-h-touch min-w-touch shrink-0 cursor-pointer items-center gap-1.5 rounded-sm border border-line-subtle bg-surface-2 px-3 text-meta font-medium text-fg-2 transition-colors hover:border-line hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3 focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2 lg:inline-flex"
                >
                  <Icon name="image" className="h-3.5 w-3.5 text-accent" />
                  <span>补充课件/图片</span>
                  {materialsCount > 0 && (
                    <span className="rounded-xs bg-accent-soft px-1.5 py-0.5 text-meta tabular-nums text-accent">
                      {materialsCount}
                    </span>
                  )}
                </button>
                <div className="lg:hidden">
                  <IconButton
                    icon="image"
                    label="补充课件/图片"
                    data-testid="open-course-materials-btn-mobile"
                    active={materialsCount > 0}
                    onMouseEnter={prefetchCourseMaterials}
                    onFocus={prefetchCourseMaterials}
                    onClick={onOpenMaterials}
                  />
                </div>
              </>
            )}
            <IconButton
              icon="notes"
              label="复习笔记"
              tooltip="复习笔记"
              active={notesDrawerOpen}
              onMouseEnter={prefetchNotesDrawer}
              onFocus={prefetchNotesDrawer}
              onClick={() => onToggleNotesDrawer?.()}
            />
          </>
        )}

        <div className="hidden lg:contents">
          <IconButton
            icon="mindmap"
            label="思维导图"
            tooltip="思维导图"
            disabled={!canOpenMindmap}
            onMouseEnter={prefetchMindmap}
            onFocus={prefetchMindmap}
            onClick={() => onOpenMindmap?.()}
          />
        </div>

        <div className="hidden lg:contents">
          <IconButton
            icon="exam"
            label="题库与考试中心"
            tooltip="题库 / 考试"
            onMouseEnter={prefetchExamCenter}
            onFocus={prefetchExamCenter}
            onClick={onOpenExamCenter}
          />
        </div>

        <div className="hidden lg:contents">
          <IconButton
            icon="bookmark"
            label="我的收藏夹"
            tooltip="收藏夹"
            onMouseEnter={prefetchFavorites}
            onFocus={prefetchFavorites}
            onClick={onOpenFavorites}
          />
        </div>

        {authRequired && onLock && (
          <button
            type="button"
            data-testid="auth-lock-button"
            aria-label="锁定并退出"
            title="锁定并退出"
            onClick={onLock}
            className="hidden min-h-touch min-w-touch shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full text-ui text-fg-2 transition-colors duration-150 hover:bg-surface-3 hover:text-fg-1 active:bg-surface-3 active:text-fg-1 focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2 lg:inline-flex lg:rounded-sm lg:border lg:border-line-subtle lg:bg-surface-2 lg:px-3"
          >
            <Icon name="lock" />
            <span className="hidden lg:inline">锁定</span>
          </button>
        )}

        <div ref={moreRef} className="relative">
          <IconButton
            icon="more"
            label="更多操作"
            tooltip="更多"
            active={moreOpen}
            badgeDot={status === 'error'}
            onClick={() => setMoreOpen((prev) => !prev)}
          />

          {moreOpen && (
            <div
              role="menu"
              className="absolute right-0 top-full z-modal mt-2 w-56 rounded-md bg-surface-3 p-1 shadow-e3"
            >
              <div className="lg:hidden">
                <button
                  type="button"
                  role="menuitem"
                  disabled={!canOpenMindmap}
                  onMouseEnter={prefetchMindmap}
                  onFocus={prefetchMindmap}
                  onClick={() => {
                    setMoreOpen(false)
                    onOpenMindmap?.()
                  }}
                  className={`${MENU_ITEM_CLS} text-fg-1`}
                >
                  <span className="flex items-center gap-2">
                    <Icon name="mindmap" className="text-fg-2" />
                    思维导图
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onMouseEnter={prefetchExamCenter}
                  onFocus={prefetchExamCenter}
                  onClick={() => {
                    setMoreOpen(false)
                    onOpenExamCenter()
                  }}
                  className={`${MENU_ITEM_CLS} text-fg-1`}
                >
                  <span className="flex items-center gap-2">
                    <Icon name="exam" className="text-fg-2" />
                    题库/考试
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onMouseEnter={prefetchFavorites}
                  onFocus={prefetchFavorites}
                  onClick={() => {
                    setMoreOpen(false)
                    onOpenFavorites()
                  }}
                  className={`${MENU_ITEM_CLS} text-fg-1`}
                >
                  <span className="flex items-center gap-2">
                    <Icon name="bookmark" className="text-fg-2" />
                    我的收藏夹
                  </span>
                </button>

                <div className="my-1 h-px bg-line-subtle" />
              </div>

              {phase === 'completed' && canOpenMaterials && onOpenMaterials && (
                <button
                  type="button"
                  role="menuitem"
                  onMouseEnter={prefetchCourseMaterials}
                  onFocus={prefetchCourseMaterials}
                  onClick={() => {
                    setMoreOpen(false)
                    onOpenMaterials()
                  }}
                  className={`${MENU_ITEM_CLS} text-fg-1`}
                >
                  <span className="flex items-center gap-2">
                    <Icon name="image" className="text-accent" />
                    补充课件/图片
                  </span>
                  {materialsCount > 0 && (
                    <span className="text-meta tabular-nums text-fg-3">
                      {materialsCount}
                    </span>
                  )}
                </button>
              )}

              {phase === 'completed' && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreOpen(false)
                    onResetFlow()
                  }}
                  className={`${MENU_ITEM_CLS} text-fg-1`}
                >
                  <span className="flex items-center gap-2">
                    <Icon name="plus" className="text-fg-2" />
                    新传课件
                  </span>
                </button>
              )}

              <button
                type="button"
                role="menuitem"
                disabled={mockLoading || phase === 'uploading'}
                onClick={() => {
                  setMoreOpen(false)
                  onLoadMockTask()
                }}
                className={`${MENU_ITEM_CLS} text-fg-1`}
              >
                <span className="flex items-center gap-2">
                  <Icon name="file" className="text-fg-2" />
                  {mockLoading ? '演示课加载中…' : '免上传演示课'}
                </span>
              </button>

              <div className="my-1 h-px bg-line-subtle" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false)
                  onProbeHealth()
                }}
                title={errorMessage || undefined}
                className={`${MENU_ITEM_CLS} text-fg-2 hover:text-fg-1`}
              >
                <span className="flex items-center gap-2">
                  <span
                    className={`h-2 w-2 rounded-full ${
                      status === 'error'
                        ? 'bg-danger'
                        : status === 'loading'
                          ? 'bg-accent'
                          : 'bg-success'
                    }`}
                  />
                  {status === 'error'
                    ? '后端断开 · 点击重连'
                    : status === 'loading'
                      ? '正在检测后端…'
                      : '后端连接正常'}
                </span>
                <Kbd>[</Kbd>
              </button>

              {authRequired && onLock && (
                <>
                  <div className="my-1 h-px bg-line-subtle" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreOpen(false)
                      onLock()
                    }}
                    className="flex min-h-touch w-full cursor-pointer items-center justify-between rounded-sm px-3 py-2 text-left text-ui text-danger transition-colors hover:bg-danger-soft active:bg-danger-soft lg:min-h-0"
                  >
                    <span className="flex items-center gap-2">
                      <Icon name="lock" />
                      锁定并退出
                    </span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  )
}

export default memo(TopBar)
