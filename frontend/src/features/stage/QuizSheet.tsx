import { memo, useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Icon } from '../../components/ui'
import type { LiveState } from '../../lib/liveReducer'
import { EXIT_TRANSITION, SPRINGS } from '../../styles/tokens'
import type { QuizInlineRenderer, StoryboardQuiz } from '../types'

export interface QuizSheetProps {
  liveState: LiveState
  activeQuiz: StoryboardQuiz | null
  quizChoice: string | null
  quizVerdict: 'correct' | 'wrong' | null
  renderInlineText: QuizInlineRenderer
  onSelect: (letter: string) => void
  onPlayFeedback?: (kind: 'correct' | 'guess', chosenAnswer: string) => void
}

function QuizSheet({
  liveState,
  activeQuiz,
  quizChoice,
  quizVerdict,
  renderInlineText,
  onSelect,
}: QuizSheetProps) {
  const [pressedLetter, setPressedLetter] = useState<string | null>(null)
  const [delayedKey, setDelayedKey] = useState<string | null>(null)
  const [collapsedKey, setCollapsedKey] = useState<string | null>(null)

  const visible =
    (liveState === 'quiz' || liveState === 'quiz-feedback') &&
    Boolean(activeQuiz)

  const wrongInstanceKey =
    visible && quizVerdict === 'wrong' && activeQuiz && quizChoice
      ? `${activeQuiz.question}::${quizChoice}`
      : null

  const revealCorrectOnWrong =
    wrongInstanceKey !== null && delayedKey === wrongInstanceKey
  const isWrongSummaryCollapsed =
    wrongInstanceKey !== null && collapsedKey === wrongInstanceKey

  // 答错震动与延迟 120ms 亮正解 + 380ms 收缩为单行摘要
  useEffect(() => {
    if (!wrongInstanceKey) return
    navigator.vibrate?.([12, 40, 12])

    const revealTimer = window.setTimeout(() => {
      setDelayedKey(wrongInstanceKey)
    }, 120)
    const collapseTimer = window.setTimeout(() => {
      setCollapsedKey(wrongInstanceKey)
    }, 380)

    return () => {
      window.clearTimeout(revealTimer)
      window.clearTimeout(collapseTimer)
    }
  }, [wrongInstanceKey])

  // 键盘 A–D / 1–4 注入 90ms 按下态后再提交
  useEffect(() => {
    if (!visible || liveState !== 'quiz' || quizChoice !== null) return

    let submitTimer = 0
    function handleKeyCapture(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return

      const letterMap: Record<string, string> = {
        KeyA: 'A',
        Digit1: 'A',
        KeyB: 'B',
        Digit2: 'B',
        KeyC: 'C',
        Digit3: 'C',
        KeyD: 'D',
        Digit4: 'D',
      }
      const letter = letterMap[event.code]
      if (!letter) return

      event.preventDefault()
      event.stopImmediatePropagation()
      setPressedLetter(letter)
      navigator.vibrate?.(8)

      window.clearTimeout(submitTimer)
      submitTimer = window.setTimeout(() => {
        setPressedLetter(null)
        onSelect(letter)
      }, 90)
    }

    window.addEventListener('keydown', handleKeyCapture, { capture: true })
    return () => {
      window.clearTimeout(submitTimer)
      window.removeEventListener('keydown', handleKeyCapture, { capture: true })
    }
  }, [visible, liveState, quizChoice, onSelect])

  const handlePointerPick = (letter: string) => {
    if (quizChoice !== null) return
    navigator.vibrate?.(8)
    onSelect(letter)
  }

  return (
    <AnimatePresence>
      {visible && activeQuiz && (
        <motion.div
          key={activeQuiz.question}
          initial={{ y: '100%' }}
          animate={{ y: 0 }}
          exit={{ y: '100%', transition: EXIT_TRANSITION }}
          transition={SPRINGS.sheet}
          className="absolute inset-x-0 bottom-0 z-dock max-h-[75dvh] overflow-y-auto px-2 pb-2 lg:px-4"
        >
          <motion.div
            layout
            transition={SPRINGS.ui}
            className="mx-auto w-full overflow-x-hidden rounded-t-lg bg-surface-1 px-4 py-4 shadow-e3 lg:px-6 lg:py-5"
          >
            {isWrongSummaryCollapsed ? (
              <div className="flex items-center justify-between gap-4 rounded-md bg-surface-2 px-4 py-2 text-ui text-fg-2">
                <span className="truncate">
                  你选{' '}
                  <span className="font-mono font-semibold text-danger">
                    {quizChoice}
                  </span>{' '}
                  · 正解{' '}
                  <span className="font-mono font-semibold text-success">
                    {activeQuiz.correct_answer}
                  </span>
                </span>
                <span className="shrink-0 text-meta text-fg-3">
                  听老师拆解
                </span>
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-meta text-fg-3">随堂小测</span>
                  <span className="text-meta text-fg-3">
                    {quizVerdict === 'correct'
                      ? '答对了'
                      : quizVerdict === 'wrong'
                        ? '再看一下正解'
                        : '点击或按 A–D 作答'}
                  </span>
                </div>

                <p className="mt-2 max-w-full break-words text-read text-fg-1">
                  {renderInlineText(activeQuiz.question)}
                </p>

                <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {activeQuiz.options.map((option, index) => {
                    const letter = String.fromCharCode(65 + index)
                    const isChosen = quizChoice === letter
                    const isAnswer = letter === activeQuiz.correct_answer
                    const revealed = quizVerdict !== null

                    const showCorrect =
                      revealed &&
                      isAnswer &&
                      (quizVerdict === 'correct' || revealCorrectOnWrong)
                    const showWrong = revealed && isChosen && !isAnswer
                    const isMuted =
                      (quizChoice !== null && !revealed && !isChosen) ||
                      (revealed && !showCorrect && !showWrong)
                    const isPressed = pressedLetter === letter

                    let surfaceClass =
                      'border-line-subtle bg-surface-2 text-fg-1 shadow-e1 quiz-option-hover'
                    if (showCorrect) {
                      surfaceClass =
                        'border-success/40 bg-success-soft text-fg-1'
                    } else if (showWrong) {
                      surfaceClass =
                        'border-danger/40 bg-danger-soft text-fg-1 quiz-shake'
                    } else if (isChosen && !revealed) {
                      surfaceClass = 'border-line-strong bg-surface-3 text-fg-1'
                    }

                    let keycapClass = 'bg-line-subtle text-fg-2'
                    if (showCorrect) {
                      keycapClass = 'bg-success text-on-accent'
                    } else if (showWrong) {
                      keycapClass = 'bg-danger text-on-accent'
                    } else if (isChosen && !revealed) {
                      keycapClass = 'bg-accent text-on-accent'
                    }

                    return (
                      <motion.button
                        key={`${letter}-${index}`}
                        type="button"
                        disabled={quizChoice !== null}
                        onPointerDown={() => {
                          if (quizChoice === null) setPressedLetter(letter)
                        }}
                        onPointerUp={() => setPressedLetter(null)}
                        onPointerCancel={() => setPressedLetter(null)}
                        onPointerLeave={() => setPressedLetter(null)}
                        onClick={() => handlePointerPick(letter)}
                        animate={{
                          scale: isPressed
                            ? 0.97
                            : showCorrect && isChosen
                              ? [1, 1.02, 1]
                              : 1,
                          opacity: isMuted ? 0.45 : 1,
                        }}
                        transition={
                          isPressed
                            ? { duration: 0.06, ease: 'linear' }
                            : showCorrect && isChosen
                              ? SPRINGS.pop
                              : isMuted
                                ? SPRINGS.ui
                                : SPRINGS.press
                        }
                        className={`flex min-h-[48px] min-w-0 w-full cursor-pointer items-center justify-between gap-3 overflow-hidden rounded-sm border px-4 py-3 text-left transition-colors duration-150 active:bg-surface-3 focus-visible:outline-2 focus-visible:outline-accent/60 focus-visible:outline-offset-2 disabled:cursor-default ${surfaceClass}`}
                      >
                        <span className="flex min-w-0 items-center gap-3">
                          <span
                            className={`quiz-option-keycap flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-xs font-mono text-meta transition-colors ${keycapClass}`}
                          >
                            {showCorrect ? (
                              <motion.span
                                initial={{ scale: 0.6 }}
                                animate={{ scale: 1 }}
                                transition={SPRINGS.pop}
                                className="inline-flex"
                              >
                                <Icon name="check" className="h-3.5 w-3.5" />
                              </motion.span>
                            ) : showWrong ? (
                              <motion.span
                                initial={{ scale: 0.6 }}
                                animate={{ scale: 1 }}
                                transition={SPRINGS.pop}
                                className="inline-flex"
                              >
                                <Icon name="x-mark" className="h-3.5 w-3.5" />
                              </motion.span>
                            ) : (
                              letter
                            )}
                          </span>

                          <span className="min-w-0 break-words text-body text-fg-1">
                            {renderInlineText(option)}
                          </span>
                        </span>

                        {showCorrect && (
                          <span className="shrink-0 text-meta text-success">
                            正确
                          </span>
                        )}
                        {showWrong && (
                          <span className="shrink-0 text-meta text-danger">
                            你的选择
                          </span>
                        )}
                      </motion.button>
                    )
                  })}
                </div>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export default memo(QuizSheet)
