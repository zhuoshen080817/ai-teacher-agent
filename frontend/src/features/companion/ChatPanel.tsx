import { useEffect, useState, type RefObject } from 'react'
import { motion } from 'motion/react'
import MarkdownView from '../../components/MarkdownView'
import { SPRINGS } from '../../styles/tokens'
import type { ChatMessage } from '../types'

export interface ChatPanelProps {
  collapsed: boolean
  onCollapse: () => void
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
  chatScrollRef,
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
  isFocusDimmed = false,
}: ChatPanelProps) {
  const [mobileOpen, setMobileOpen] = useState(false)
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  )

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)')
    const sync = () => setIsDesktop(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  const panelBody = (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-line-subtle px-4">
        <span className="text-ui font-semibold text-fg-1">伴读</span>
        {isDesktop ? (
          <button
            type="button"
            onClick={onCollapse}
            className="text-meta text-fg-3 transition-colors hover:text-fg-1"
          >
            收起
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setMobileOpen((prev) => !prev)}
            className="text-meta text-fg-3 transition-colors hover:text-fg-1"
          >
            {mobileOpen ? '收起' : '展开记录'}
          </button>
        )}
      </header>

      <div
        ref={chatScrollRef}
        className={`dark-scroll min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-3.5 ${
          !isDesktop && !mobileOpen ? 'hidden' : 'block'
        }`}
      >
        {messages.map((message) => {
          const isUser = message.role === 'user'
          const agent = message.agent ?? 'companion'

          if (!isUser && agent === 'system') {
            return (
              <div key={message.id} className="flex items-center gap-2 py-1">
                <span className="h-px flex-1 bg-line-subtle" />
                <span className="text-meta text-fg-3">{message.content}</span>
                <span className="h-px flex-1 bg-line-subtle" />
              </div>
            )
          }

          const isTeacher = agent === 'teacher'
          const isSpeakingThis = speakingMessageId === message.id

          return (
            <div
              key={message.id}
              className={`flex items-start gap-2.5 ${
                isUser ? 'justify-end' : 'justify-start'
              }`}
            >
              {!isUser && (
                <div
                  className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-meta ${
                    isTeacher
                      ? 'bg-accent-soft text-accent'
                      : 'bg-surface-3 text-fg-2'
                  }`}
                >
                  {isTeacher ? '李' : '伴'}
                </div>
              )}

              <div className={isUser ? 'max-w-[85%]' : 'min-w-0 flex-1'}>
                {!isUser && (
                  <div className="mb-1 flex items-center gap-2">
                    <span className="text-meta font-medium text-fg-2">
                      {isTeacher ? '主讲李老师' : '伴读'}
                    </span>
                    {isSpeakingThis && (
                      <span className="inline-flex items-end gap-0.5" aria-hidden="true">
                        <span className="voice-wave-bar bg-accent [animation-delay:0ms]" />
                        <span className="voice-wave-bar bg-accent [animation-delay:180ms]" />
                        <span className="voice-wave-bar bg-accent [animation-delay:340ms]" />
                      </span>
                    )}
                  </div>
                )}

                {isUser ? (
                  <div className="whitespace-pre-wrap rounded-md bg-surface-3 px-3 py-2 text-body text-fg-1">
                    {message.content}
                  </div>
                ) : (
                  <div className="group chat-markdown text-body text-fg-2">
                    <MarkdownView content={message.content} variant="dark" compact />
                    <div className="mt-1 flex items-center gap-3 text-meta text-fg-3 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => onCopyMessage(message.id, message.content)}
                        className="hover:text-fg-1"
                      >
                        {copiedMessageId === message.id ? '已复制' : '复制'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (isSpeakingThis) {
                            onStopSpeaking()
                          } else {
                            onSpeakMessage(message.content, message.id)
                          }
                        }}
                        className="hover:text-fg-1"
                      >
                        {isSpeakingThis ? '停止' : '朗读'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )
        })}

        {chatLoading && (
          <div className="flex items-center gap-2.5 text-body text-fg-3">
            <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-meta text-fg-2">
              伴
            </div>
            <span className="shimmer-text">正在想…</span>
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-line-subtle p-3">
        {(isDesktop || mobileOpen) && (
          <div className="mb-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onRunQuickAction('summary')}
              disabled={!hasResult || chatLoading || isEscalating}
              className="text-meta text-fg-3 transition-colors hover:text-fg-1 disabled:cursor-not-allowed disabled:opacity-40"
            >
              总结复习重点
            </button>
            <button
              type="button"
              onClick={() => onRunQuickAction('explain')}
              disabled={!hasResult || chatLoading || isEscalating}
              className="text-meta text-fg-3 transition-colors hover:text-fg-1 disabled:cursor-not-allowed disabled:opacity-40"
            >
              大白话讲概念
            </button>
            <button
              type="button"
              onClick={() => onRunQuickAction('quiz')}
              disabled={!hasResult || chatLoading || isEscalating}
              className="text-meta text-fg-3 transition-colors hover:text-fg-1 disabled:cursor-not-allowed disabled:opacity-40"
            >
              出 1 道自测题
            </button>
          </div>
        )}

        <div className="flex gap-2">
          <input
            type="text"
            value={chatInput}
            onFocus={() => {
              if (!isDesktop) setMobileOpen(true)
            }}
            onChange={(event) => onChatInputChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                onSendChat()
              }
            }}
            placeholder="问伴读：刚才那句什么意思？"
            disabled={chatLoading || isEscalating}
            className="min-w-0 flex-1 rounded-md bg-surface-2 px-3 py-2 text-body text-fg-1 shadow-e1 placeholder:text-fg-3 focus:outline-none focus:ring-1 focus:ring-line-strong disabled:opacity-60"
          />
          <button
            type="button"
            onClick={onSendChat}
            disabled={chatLoading || isEscalating || !chatInput.trim()}
            className="shrink-0 rounded-md bg-accent px-3 py-2 text-ui font-medium text-on-accent transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-disabled"
          >
            发送
          </button>
        </div>
      </div>
    </div>
  )

  if (!isDesktop) {
    return (
      <aside
        className={`order-2 shrink-0 border-t border-line-subtle bg-surface-1 transition-all duration-300 ${
          mobileOpen ? 'h-[45vh]' : 'h-16'
        }`}
      >
        {mobileOpen ? (
          panelBody
        ) : (
          <div className="flex h-16 items-center gap-2 px-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="shrink-0 rounded-sm px-2 py-1 text-meta text-fg-3 hover:bg-surface-3 hover:text-fg-1"
            >
              伴读
            </button>
            <input
              type="text"
              value={chatInput}
              onFocus={() => setMobileOpen(true)}
              onChange={(event) => onChatInputChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  onSendChat()
                }
              }}
              placeholder="问伴读：刚才那句什么意思？"
              disabled={chatLoading || isEscalating}
              className="min-w-0 flex-1 rounded-sm bg-surface-2 px-3 py-1.5 text-body text-fg-1 shadow-e1 placeholder:text-fg-3 focus:outline-none"
            />
            <button
              type="button"
              onClick={onSendChat}
              disabled={chatLoading || isEscalating || !chatInput.trim()}
              className="shrink-0 rounded-sm bg-accent px-3 py-1.5 text-ui font-medium text-on-accent disabled:bg-surface-2 disabled:text-fg-disabled"
            >
              发送
            </button>
          </div>
        )}
      </aside>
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
