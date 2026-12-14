import { memo } from 'react'
import MarkdownView from '../../components/MarkdownView'
import { IconButton, Sheet } from '../../components/ui'
import {
  prefetchFavoriteConfirm,
  prefetchMindmap,
} from '../../lib/lazyModules'
import type { CopyState } from '../types'

export interface NotesDrawerProps {
  open: boolean
  onClose: () => void
  courseName: string
  subject: string
  result: string
  taskId: number | null
  noteSegments: string[]
  copyState: CopyState
  onFavoriteCourse: () => void
  onOpenMindmap: () => void
  onCopyResult: () => void
}

function NotesDrawer({
  open,
  onClose,
  courseName,
  subject,
  result,
  taskId,
  noteSegments,
  copyState,
  onFavoriteCourse,
  onOpenMindmap,
  onCopyResult,
}: NotesDrawerProps) {
  return (
    <Sheet open={open} onClose={onClose} side="right" ariaLabel="复习笔记抽屉">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-line-subtle px-4 py-3 lg:gap-3 lg:px-6 lg:py-4">
        <div className="min-w-0">
          <h2 className="truncate text-read font-semibold text-fg-1">
            {courseName.trim() || '复习笔记'}
          </h2>
          <p className="truncate text-meta text-fg-3">
            {subject.trim() || '通用课程'}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {result.trim() && (
            <IconButton
              icon="bookmark"
              label="收藏整门课程"
              tooltip="收藏整门课"
              onMouseEnter={prefetchFavoriteConfirm}
              onFocus={prefetchFavoriteConfirm}
              onClick={onFavoriteCourse}
            />
          )}

          {taskId !== null && (
            <IconButton
              icon="mindmap"
              label="查看思维导图"
              tooltip="思维导图"
              onMouseEnter={prefetchMindmap}
              onFocus={prefetchMindmap}
              onClick={onOpenMindmap}
            />
          )}

          <IconButton
            icon={copyState === 'copied' ? 'check' : 'copy'}
            label={copyState === 'copied' ? '已复制笔记' : '复制笔记'}
            tooltip={copyState === 'copied' ? '已复制' : '复制笔记'}
            active={copyState === 'copied'}
            onClick={onCopyResult}
          />

          {/* 预留：后续可接入 Seedance 视频生成接口，因延迟原因当前版本暂不启用（从 UI 隐藏） */}

          <IconButton
            icon="close"
            label="关闭笔记抽屉"
            tooltip="关闭 Esc"
            onClick={onClose}
          />
        </div>
      </header>

      <div className="dark-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4 lg:px-6 lg:py-5">
        {noteSegments.length > 0 ? (
          <div className="space-y-4">
            {noteSegments.map((segment, index) => (
              <div key={`note-seg-${index}`}>
                <MarkdownView content={segment} variant="dark" />
              </div>
            ))}
          </div>
        ) : (
          <p className="text-read text-fg-3">暂无笔记内容</p>
        )}
      </div>
    </Sheet>
  )
}

export default memo(NotesDrawer)
