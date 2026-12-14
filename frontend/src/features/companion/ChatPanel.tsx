import { useEffect, useRef, useState, type RefObject } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import MarkdownView from '../../components/MarkdownView'
import { Icon, IconButton } from '../../components/ui'
import { useVisualViewportInset } from '../../lib/useVisualViewportInset'
import { EXIT_TRANSITION, SPRINGS } from '../../styles/tokens'
import type { ChatMessage } from '../types'

export interface ChatPanelProps {
  collapsed: boolean
  onCollapse: () => void
  onExpand?: () => void
  chatScrollRef: RefObject<HTMLDivElement | null>
  messages: ChatMessage[]
  speakingMessageId: string | null
  copiedMessageId: string | null
  onCopyMessage: (id: string, content: string) => void
  onSpeakMessage: (content: string, id: string) => void
  onStopSpeaking: () => void
  chatLoading: boolean
  isEscalating: boolean
  hasResult: boolean
  chatInput: string
  onChatInputChange: (val: string) => void
  onSendChat: () => void
  onRunQuickAction: (action: 'summary' | 'explain' | 'quiz') => void
  isLiveActive?: boolean
  isFocusDimmed?: boolean
}

export default function ChatPanel({
  collapsed,
  onCollapse,
  onExpand,
  messages,
  speakingMessageId,
  copiedMessageId,
  onCopyMessage,
  onSpeakMessage,
  onStopSpeaking,
  chatLoading,
  isEscalating,
  hasResult,
  chatInput,
  onChatInputChange,
  onSendChat,
  onRunQuickAction,
  isLiveActive = false,
  isFocusDimmed = false,
}: ChatPanelProps) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [seenCount, setSeenCount] = useState(messages.length)
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  )
  const [showNewMsgPill, setShowNewMsgPill] = useState(false)

  const listRef = useRef<HTMLDivElement>(null)
  const nearBottomRef = useRef(true)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const prevMsgCountRef = useRef(messages.length)
  const { keyboardOffset, viewportHeight } = useVisualViewportInset(
    !isDesktop && mobileOpen,
  )
  const hasUnreadMobile = !isDesktop && !mobileOpen && messages.length > seenCount

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const sync = () => setIsDesktop(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  // 粘底滚动：仅距底 <80px 自动跟随，否则浮出「↓ 新消息」胶囊
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const msgCountChanged = messages.length !== prevMsgCountRef.current
    prevMsgCountRef.current = messages.length

    if (nearBottomRef.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    } else if (msgCountChanged) {
      const raf = window.requestAnimationFrame(() => setShowNewMsgPill(true))
      return () => window.cancelAnimationFrame(raf)
    }
  }, [messages.length, chatLoading])

  // 自适应文本域高度（1–6 行）
  useEffect(() => {
    const el = textareaRef.current
    if (!el) return
    el.style.height = 'auto'
    const maxH = 22 * 6 + 16
    el.style.height = `${Math.min(el.scrollHeight, maxH)}px`
  }, [chatInput])

  // 全局 / 聚焦输入框，Esc 失焦
  useEffect(() => {
    function handleShortcut(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      const inEditable = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.isContentEditable),
      )

      if (event.key === '/' && !inEditable && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        if (isDesktop) {
          if (collapsed) onExpand?.()
          window.setTimeout(() => textareaRef.current?.focus(), 60)
        } else {
          setMobileOpen(true)
          window.setTimeout(() => textareaRef.current?.focus(), 60)
        }
        return
      }

      if (
        event.key === 'Escape' &&
        document.activeElement === textareaRef.current
      ) {
        ;(document.activeElement as HTMLElement).blur()
      }
      if (event.key === 'Escape' && !isDesktop && mobileOpen) {
        setSeenCount(messages.length)
        setMobileOpen(false)
      }
    }

    window.addEventListener('keydown', handleShortcut)
    return () => window.removeEventListener('keydown', handleShortcut)
  }, [collapsed, isDesktop, mobileOpen, messages.length, onExpand])

  const handleListScroll = () => {
    const el = listRef.current
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    const near = dist < 80
    nearBottomRef.current = near
    if (near && showNewMsgPill) {
      setShowNewMsgPill(false)
    }
  }

  const scrollToBottom = () => {
    const el = listRef.current
    if (!el) return
    nearBottomRef.current = true
    setShowNewMsgPill(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  const hasText = Boolean(chatInput.trim())
  const placeholder = isLiveActive
    ? '有疑问直接打，老师会停下来听'
    : '问伴读：刚才那句什么意思？'

  const panelBody = (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col border-b border-line-subtle">
        {!isDesktop && (
          <div className="flex justify-center pt-2">
            <span
              aria-hidden="true"
              className="h-1 w-10 rounded-full bg-line-strong"
            />
          </div>
        )}
        <div className="flex h-12 items-center justify-between px-4">
          <span className="text-ui font-semibold text-fg-1">伴读小助手</span>
          {isDesktop ? (
            <IconButton
              size="sm"
              icon="chevron-left"
              label="收起伴读侧栏"
              tooltip="收起 ["
              onClick={onCollapse}
            />
          ) : (
            <IconButton
              size="sm"
              icon="close"
              label="收起伴读抽屉"
              onClick={() => {
                setSeenCount(messages.length)
                setMobileOpen(false)
              }}
            />
          )}
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={listRef}
          onScroll={handleListScroll}
          className="dark-scroll h-full overflow-y-auto px-4 py-4"
        >
          {messages.map((message, idx) => {
            const isUser = message.role === 'user'
            const agent = message.agent ?? 'companion'

            if (!isUser && agent === 'system') {
              return (
                <div
                  key={message.id}
                  className={`${idx === 0 ? '' : 'mt-4'} flex items-center gap-2 py-1`}
                >
                  <span className="h-px flex-1 bg-line-subtle" />
                  <span className="text-meta text-fg-3">{message.content}</span>
                  <span className="h-px flex-1 bg-line-subtle" />
                </div>
              )
            }

            const prev = idx > 0 ? messages[idx - 1] : null
            const sameSpeaker =
              prev !== null &&
              prev.role === message.role &&
              (prev.agent ?? 'companion') === agent
            const spacingClass = idx === 0 ? '' : sameSpeaker ? 'mt-1' : 'mt-4'

            const isTeacher = agent === 'teacher'
            const isSpeakingThis = speakingMessageId === message.id

            if (isUser) {
              return (
                <motion.div
                  key={message.id}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={SPRINGS.ui}
                  className={`${spacingClass} flex justify-end`}
                >
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-md bg-surface-3 px-3 py-2 text-body text-fg-1">
                    {message.content}
                  </div>
                </motion.div>
              )
            }

            return (
              <div
                key={message.id}
                className={`${spacingClass} group flex items-start gap-2.5`}
              >
                <div className="w-5 shrink-0 pt-0.5">
                  {(!sameSpeaker || isSpeakingThis) && (
                    <div
                      className={`flex h-5 w-5 items-center justify-center rounded-full text-meta ${
                        isSpeakingThis
                          ? 'bg-transparent'
                          : isTeacher
                            ? 'bg-accent-soft text-accent'
                            : 'bg-surface-3 text-fg-2'
                      }`}
                    >
                      {isSpeakingThis ? (
                        <span
                          className="inline-flex items-end gap-0.5"
                          aria-label="正在朗读"
                        >
                          <span className="voice-wave-bar bg-accent [animation-delay:0ms]" />
                          <span className="voice-wave-bar bg-accent [animation-delay:180ms]" />
                          <span className="voice-wave-bar bg-accent [animation-delay:340ms]" />
                        </span>
                      ) : isTeacher ? (
                        '李'
                      ) : (
                        '伴'
                      )}
                    </div>
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  {!sameSpeaker && (
                    <div className="mb-1 text-meta font-medium text-fg-2">
                      {isTeacher ? '李老师' : '伴读'}
                    </div>
                  )}

                  <div className="chat-markdown w-full text-body text-fg-2">
                    <MarkdownView
                      content={message.content}
                      variant="dark"
                      compact
                    />
                  </div>

                  <div className="mt-1 flex items-center gap-1 opacity-100 transition-opacity duration-150 lg:opacity-0 lg:group-hover:opacity-100">
                    <IconButton
                      size="sm"
                      icon={copiedMessageId === message.id ? 'check' : 'copy'}
                      label={copiedMessageId === message.id ? '已复制' : '复制'}
                      tooltip={copiedMessageId === message.id ? '已复制' : '复制'}
                      active={copiedMessageId === message.id}
                      onClick={() => onCopyMessage(message.id, message.content)}
                    />
                    <IconButton
                      size="sm"
                      icon={isSpeakingThis ? 'stop' : 'volume'}
                      label={isSpeakingThis ? '停止朗读' : '朗读'}
                      tooltip={isSpeakingThis ? '停止' : '朗读'}
                      active={isSpeakingThis}
                      onClick={() => {
                        if (isSpeakingThis) {
                          onStopSpeaking()
                        } else {
                          onSpeakMessage(message.content, message.id)
                        }
                      }}
                    />
                  </div>
                </div>
              </div>
            )
          })}

          {chatLoading && (
            <div className="mt-4 flex items-center gap-2.5 text-body text-fg-3">
              <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-meta text-fg-2">
                伴
              </div>
              <span className="shimmer-text">正在想…</span>
            </div>
          )}
        </div>

        <AnimatePresence>
          {showNewMsgPill && (
            <motion.button
              type="button"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4, transition: EXIT_TRANSITION }}
              transition={SPRINGS.ui}
              onClick={scrollToBottom}
              className="absolute bottom-3 left-1/2 z-dock inline-flex min-h-[44px] min-w-[44px] -translate-x-1/2 cursor-pointer items-center justify-center gap-1 rounded-full bg-surface-3 px-3.5 py-2 text-meta text-fg-1 shadow-e3 lg:min-h-0 lg:min-w-0 lg:px-3 lg:py-1"
            >
              <Icon name="arrow-down" className="h-3.5 w-3.5 text-accent" />
              新消息
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      <div className="shrink-0 p-3">
        <AnimatePresence>
          {(isDesktop || mobileOpen) && !hasText && !chatLoading && (
            <motion.div
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 4, transition: EXIT_TRANSITION }}
              transition={SPRINGS.snappy}
              className="mb-2 flex flex-wrap gap-2 px-1 lg:gap-3"
            >
              <button
                type="button"
                onClick={() => onRunQuickAction('summary')}
                disabled={!hasResult || chatLoading || isEscalating}
                className="min-h-[44px] cursor-pointer rounded-sm bg-surface-2 px-3 text-ui text-fg-2 transition-colors hover:text-fg-1 active:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40 lg:min-h-0 lg:bg-transparent lg:px-0 lg:text-fg-3"
              >
                总结复习重点
              </button>
              <button
                type="button"
                onClick={() => onRunQuickAction('explain')}
                disabled={!hasResult || chatLoading || isEscalating}
                className="min-h-[44px] cursor-pointer rounded-sm bg-surface-2 px-3 text-ui text-fg-2 transition-colors hover:text-fg-1 active:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40 lg:min-h-0 lg:bg-transparent lg:px-0 lg:text-fg-3"
              >
                大白话讲概念
              </button>
              <button
                type="button"
                onClick={() => onRunQuickAction('quiz')}
                disabled={!hasResult || chatLoading || isEscalating}
                className="min-h-[44px] cursor-pointer rounded-sm bg-surface-2 px-3 text-ui text-fg-2 transition-colors hover:text-fg-1 active:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-40 lg:min-h-0 lg:bg-transparent lg:px-0 lg:text-fg-3"
              >
                出 1 道自测题
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <div className="relative flex items-end rounded-md border border-line bg-surface-2 shadow-e1 focus-within:border-accent/60">
          <textarea
            ref={textareaRef}
            rows={1}
            value={chatInput}
            onFocus={() => {
              if (!isDesktop) {
                setMobileOpen(true)
                window.requestAnimationFrame(() => {
                  textareaRef.current?.scrollIntoView({ block: 'nearest' })
                  if (nearBottomRef.current && listRef.current) {
                    listRef.current.scrollTop = listRef.current.scrollHeight
                  }
                })
              }
            }}
            onChange={(event) => onChatInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                if (hasText && !chatLoading && !isEscalating) {
                  onSendChat()
                }
              }
            }}
            placeholder={placeholder}
            disabled={chatLoading || isEscalating}
            className="dark-scroll max-h-[148px] min-h-[48px] w-full resize-none bg-transparent py-3 pl-3.5 pr-14 text-body text-fg-1 placeholder:text-fg-3 focus:outline-none disabled:opacity-60 lg:min-h-[44px] lg:py-2.5 lg:pr-12"
          />

          <motion.button
            type="button"
            aria-label="发送消息"
            disabled={chatLoading || isEscalating || !hasText}
            onClick={onSendChat}
            animate={{
              scale: hasText && !chatLoading && !isEscalating ? 1 : 0.94,
            }}
            transition={SPRINGS.ui}
            className={`absolute bottom-1 right-1 flex h-11 w-11 cursor-pointer items-center justify-center rounded-full transition-colors duration-150 active:scale-95 disabled:cursor-not-allowed lg:bottom-1.5 lg:right-1.5 lg:h-8 lg:w-8 ${
              hasText && !chatLoading && !isEscalating
                ? 'bg-accent text-on-accent hover:bg-accent-hover active:bg-accent-press'
                : 'bg-transparent text-fg-disabled'
            }`}
          >
            <Icon name="send" />
          </motion.button>
        </div>
      </div>
    </div>
  )

  if (!isDesktop) {
    return (
      <>
        {!mobileOpen && (
          <motion.button
            type="button"
            aria-label="打开伴读对话"
            initial={{ scale: 0.9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={SPRINGS.ui}
            onClick={() => {
              setSeenCount(messages.length)
              setMobileOpen(true)
            }}
            className="fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-dock flex h-12 w-12 cursor-pointer items-center justify-center rounded-full bg-accent text-on-accent shadow-e3 transition-transform active:scale-95"
          >
            <Icon name="chat" className="h-5 w-5" />
            {hasUnreadMobile && (
              <span
                aria-hidden="true"
                className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-danger"
              />
            )}
          </motion.button>
        )}

        <AnimatePresence>
          {mobileOpen && (
            <div
              className="fixed inset-0 z-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="伴读小助手对话抽屉"
            >
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={EXIT_TRANSITION}
                onClick={() => {
                  setSeenCount(messages.length)
                  setMobileOpen(false)
                }}
                className="modal-scrim fixed inset-0"
                aria-hidden="true"
              />

              <motion.aside
                initial={{ y: '100%' }}
                animate={{ y: 0 }}
                exit={{ y: '100%', transition: EXIT_TRANSITION }}
                transition={SPRINGS.sheet}
                style={{
                  bottom: keyboardOffset,
                  maxHeight:
                    viewportHeight > 0
                      ? Math.min(Math.round(viewportHeight * 0.86), viewportHeight - 16)
                      : undefined,
                }}
                className="fixed inset-x-0 z-drawer flex max-h-[82dvh] flex-col rounded-t-lg bg-surface-1 pb-[env(safe-area-inset-bottom)] shadow-e3"
              >
                {panelBody}
              </motion.aside>
            </div>
          )}
        </AnimatePresence>
      </>
    )
  }

  return (
    <motion.aside
      aria-hidden={collapsed}
      initial={false}
      animate={{
        width: collapsed ? 0 : 'clamp(320px, 25vw, 400px)',
        opacity: collapsed ? 0 : isFocusDimmed ? 0.6 : 1,
      }}
      transition={SPRINGS.stage}
      whileHover={collapsed ? undefined : { opacity: 1 }}
      className={`order-1 flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-r border-line-subtle bg-surface-1 focus-within:opacity-100 ${
        collapsed ? 'pointer-events-none border-r-0' : ''
      }`}
    >
      <div className="flex h-full min-h-0 w-[clamp(320px,25vw,400px)] flex-col">
        {panelBody}
      </div>
    </motion.aside>
  )
}
