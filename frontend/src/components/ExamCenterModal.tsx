import { useEffect, useMemo, useState } from 'react'
import { formatDateTime } from '../lib/dateTime'

interface CourseTaskOption {
  task_id: number
  filename: string
  subject?: string
  status: string
  has_result?: boolean
  created_at: string
}

interface ExamQuestion {
  id: number
  question: string
  options: string[]
  correct_answer: string
  explanation: string
  knowledge_point?: string
  difficulty?: string
}

interface ExamRecord {
  id: number
  title: string
  exam_type: string
  subject: string
  task_ids: number[]
  status: 'ready' | 'submitted' | string
  score: number | null
  correct_count: number | null
  total_count: number
  user_answers?: Record<string, string>
  questions?: ExamQuestion[]
  created_at: string
  submitted_at?: string | null
}

interface MistakeItem {
  id: number
  task_id: number | null
  subject: string
  question: string
  options: string[]
  user_answer: string
  correct_answer: string
  error_analysis: string
  source: string
  created_at: string
}

interface ExamSubmitResponse {
  exam: ExamRecord
  new_mistakes_count: number
}

interface ExamCenterModalProps {
  open: boolean
  initialTab: 'create' | 'mistakes' | 'exams'
  apiBaseUrl: string
  tasks: CourseTaskOption[]
  currentTaskId: number | null
  onClose: () => void
  onNotify?: (message: string, tone?: 'ok' | 'warn') => void
}

type ExamTypeValue = '单元测试' | '期中考试' | '期末考试' | '考研模拟'

const EXAM_TYPE_CARDS: Array<{
  value: ExamTypeValue
  badge: string
  questionRange: string
  summary: string
}> = [
  {
    value: '单元测试',
    badge: '基础巩固',
    questionRange: '约 5 题',
    summary: '紧扣单节课核心概念、基本公式与典型入门误区，适合随堂自测。',
  },
  {
    value: '期中考试',
    badge: '阶段综合',
    questionRange: '约 7 题',
    summary: '串联多节课程重点，侧重易混知识对比与中等难度推理。',
  },
  {
    value: '期末考试',
    badge: '题量大 · 全覆盖',
    questionRange: '约 10 题',
    summary: '按期末大考规格全面覆盖全部笔记重难点与高频考点陷阱。',
  },
  {
    value: '考研模拟',
    badge: '难度深 · 压轴',
    questionRange: '约 8 题',
    summary: '模拟专业课考研真题深度，深入底层原理、边界反例与高迷惑选项。',
  },
]

const SOURCE_LABELS: Record<string, string> = {
  quiz: '随堂小测',
  exam: '模拟考试',
  mistake_practice: '错题变式',
}

function renderInlineCode(text: string) {
  const parts = text.split(/(`[^`]+`)/g)
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={`ec-${idx}`}
          className="code-no-ligatures mx-0.5 rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[0.9em] text-slate-900"
        >
          {part.slice(1, -1)}
        </code>
      )
    }
    return (
      <span key={`et-${idx}`} className="code-no-ligatures">
        {part}
      </span>
    )
  })
}

function ExamCenterContent({
  initialTab,
  apiBaseUrl,
  tasks,
  currentTaskId,
  onClose,
  onNotify,
}: Omit<ExamCenterModalProps, 'open'>) {
  const availableCourses = useMemo(() => {
    const completed = tasks.filter((item) => item.status === 'completed')
    const demoCourse: CourseTaskOption = {
      task_id: 0,
      filename: 'C语言 · 指针与函数（内置演示课）',
      subject: 'C语言',
      status: 'completed',
      has_result: true,
      created_at: '',
    }
    return [...completed, demoCourse]
  }, [tasks])

  const [activeTab, setActiveTab] = useState<'create' | 'mistakes' | 'exams'>(
    initialTab,
  )
  const [selectedExamType, setSelectedExamType] =
    useState<ExamTypeValue>('单元测试')
  const [selectedTaskIds, setSelectedTaskIds] = useState<number[]>(() => {
    if (currentTaskId !== null) return [currentTaskId]
    const firstCompleted = tasks.find((item) => item.status === 'completed')
    return firstCompleted ? [firstCompleted.task_id] : [0]
  })

  const [exams, setExams] = useState<ExamRecord[]>([])
  const [examsLoading, setExamsLoading] = useState(true)
  const [activeExam, setActiveExam] = useState<ExamRecord | null>(null)
  const [examDetailLoading, setExamDetailLoading] = useState(false)
  const [draftAnswers, setDraftAnswers] = useState<Record<string, string>>({})

  const [mistakes, setMistakes] = useState<MistakeItem[]>([])
  const [mistakesLoading, setMistakesLoading] = useState(true)
  const [mistakeSubjectFilter, setMistakeSubjectFilter] = useState('全部科目')
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)

  const [generatingExam, setGeneratingExam] = useState(false)
  const [practicingMistakes, setPracticingMistakes] = useState(false)
  const [submittingExam, setSubmittingExam] = useState(false)
  const [actionError, setActionError] = useState('')
  const [reloadTick, setReloadTick] = useState(0)

  const mistakeSubjects = useMemo(() => {
    const set = new Set<string>()
    for (const item of mistakes) {
      if (item.subject?.trim()) set.add(item.subject.trim())
    }
    return ['全部科目', ...Array.from(set)]
  }, [mistakes])

  const filteredMistakes = useMemo(() => {
    if (mistakeSubjectFilter === '全部科目') return mistakes
    return mistakes.filter((item) => item.subject === mistakeSubjectFilter)
  }, [mistakes, mistakeSubjectFilter])

  useEffect(() => {
    const controller = new AbortController()

    Promise.all([
      fetch(`${apiBaseUrl}/api/exams`, { signal: controller.signal }).then(
        async (res) => {
          const data = (await res.json()) as ExamRecord[] | { detail?: string }
          if (!res.ok) {
            throw new Error(
              'detail' in data ? (data.detail ?? `HTTP ${res.status}`) : `HTTP ${res.status}`,
            )
          }
          return Array.isArray(data) ? data : []
        },
      ),
      fetch(`${apiBaseUrl}/api/mistakes`, { signal: controller.signal }).then(
        async (res) => {
          const data = (await res.json()) as MistakeItem[] | { detail?: string }
          if (!res.ok) {
            throw new Error(
              'detail' in data ? (data.detail ?? `HTTP ${res.status}`) : `HTTP ${res.status}`,
            )
          }
          return Array.isArray(data) ? data : []
        },
      ),
    ])
      .then(([examList, mistakeList]) => {
        if (controller.signal.aborted) return
        setExams(examList)
        setMistakes(mistakeList)
        setActionError('')
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setActionError(
          error instanceof Error ? error.message : '题库数据加载失败',
        )
      })
      .finally(() => {
        if (controller.signal.aborted) return
        setExamsLoading(false)
        setMistakesLoading(false)
      })

    return () => controller.abort()
  }, [apiBaseUrl, reloadTick])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  function toggleCourseSelection(courseTaskId: number) {
    setSelectedTaskIds((prev) =>
      prev.includes(courseTaskId)
        ? prev.filter((id) => id !== courseTaskId)
        : [...prev, courseTaskId],
    )
  }

  async function openExamDetail(examId: number) {
    setActiveTab('exams')
    setExamDetailLoading(true)
    setActionError('')
    try {
      const response = await fetch(`${apiBaseUrl}/api/exam/${examId}`)
      const data = (await response.json()) as ExamRecord & { detail?: string }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setActiveExam(data)
      setDraftAnswers(data.user_answers ?? {})
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : '加载试卷详情失败',
      )
    } finally {
      setExamDetailLoading(false)
    }
  }

  async function handleGenerateExam() {
    if (generatingExam || practicingMistakes) return
    if (selectedTaskIds.length === 0) {
      setActionError('请至少勾选一节已完成课程再开始组卷')
      return
    }

    setGeneratingExam(true)
    setActionError('')
    try {
      const response = await fetch(`${apiBaseUrl}/api/exam/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exam_type: selectedExamType,
          task_ids: selectedTaskIds,
        }),
      })
      const data = (await response.json()) as ExamRecord & { detail?: string }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setActiveExam(data)
      setDraftAnswers({})
      setExams((prev) => [data, ...prev.filter((item) => item.id !== data.id)])
      setActiveTab('exams')
      onNotify?.(`已生成 ${data.exam_type}（共 ${data.total_count} 题）`)
    } catch (error) {
      const msg = error instanceof Error ? error.message : '组卷失败'
      setActionError(msg)
      onNotify?.(msg, 'warn')
    } finally {
      setGeneratingExam(false)
    }
  }

  async function handlePracticeMistakes() {
    if (practicingMistakes || generatingExam) return
    setPracticingMistakes(true)
    setActionError('')
    try {
      const response = await fetch(`${apiBaseUrl}/api/exam/practice_mistakes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject:
            mistakeSubjectFilter === '全部科目' ? null : mistakeSubjectFilter,
        }),
      })
      const data = (await response.json()) as ExamRecord & { detail?: string }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setActiveExam(data)
      setDraftAnswers({})
      setExams((prev) => [data, ...prev.filter((item) => item.id !== data.id)])
      setActiveTab('exams')
      onNotify?.('已根据错题生成 5 道针对性变式题')
    } catch (error) {
      const msg = error instanceof Error ? error.message : '生成错题变式卷失败'
      setActionError(msg)
      onNotify?.(msg, 'warn')
    } finally {
      setPracticingMistakes(false)
    }
  }

  async function handleSubmitExam() {
    if (!activeExam || submittingExam || activeExam.status === 'submitted') return
    setSubmittingExam(true)
    setActionError('')
    try {
      const response = await fetch(
        `${apiBaseUrl}/api/exam/${activeExam.id}/submit`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ answers: draftAnswers }),
        },
      )
      const data = (await response.json()) as ExamSubmitResponse & {
        detail?: string
      }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setActiveExam(data.exam)
      setDraftAnswers(data.exam.user_answers ?? {})
      setExams((prev) =>
        prev.map((item) => (item.id === data.exam.id ? data.exam : item)),
      )
      setReloadTick((tick) => tick + 1)
      onNotify?.(
        `批改完成：得分 ${data.exam.score ?? 0} 分${
          data.new_mistakes_count > 0
            ? `，已自动收录 ${data.new_mistakes_count} 道错题`
            : '，全部答对！'
        }`,
      )
    } catch (error) {
      const msg = error instanceof Error ? error.message : '交卷批改失败'
      setActionError(msg)
      onNotify?.(msg, 'warn')
    } finally {
      setSubmittingExam(false)
    }
  }

  async function handleDeleteMistake(mistakeId: number) {
    try {
      const response = await fetch(`${apiBaseUrl}/api/mistakes/${mistakeId}`, {
        method: 'DELETE',
      })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      setMistakes((prev) => prev.filter((item) => item.id !== mistakeId))
      setConfirmDeleteId(null)
      onNotify?.('已从错题追踪本移除该题')
    } catch (error) {
      onNotify?.(
        error instanceof Error ? error.message : '删除错题失败',
        'warn',
      )
    }
  }

  const activeQuestions = activeExam?.questions ?? []
  const answeredCount = activeQuestions.filter((q) =>
    Boolean(draftAnswers[String(q.id)]),
  ).length

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-2.5 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="题库与模拟考试中心"
    >
      <div className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-[#f7f7f5] shadow-2xl">
        {/* 顶栏导航 */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-white/90 px-5 py-3 backdrop-blur-xl">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                题库与模拟考试中心
              </h2>
              <p className="text-[11px] text-slate-400">
                按考试规格智能组卷 · MistakeRecord 错题追踪 · 针对性变式巩固
              </p>
            </div>

            <div className="inline-flex rounded-full border border-slate-200 bg-slate-100/80 p-1">
              <button
                type="button"
                onClick={() => setActiveTab('create')}
                className={`rounded-full px-3.5 py-1 text-xs font-medium transition ${
                  activeTab === 'create'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                开始新测试
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('mistakes')}
                className={`rounded-full px-3.5 py-1 text-xs font-medium transition ${
                  activeTab === 'mistakes'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                错题追踪本 ({mistakes.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('exams')}
                className={`rounded-full px-3.5 py-1 text-xs font-medium transition ${
                  activeTab === 'exams'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                模拟考场 / 试卷 ({exams.length})
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setReloadTick((tick) => tick + 1)}
              className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-slate-300 hover:text-slate-900"
            >
              刷新数据
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-slate-200 bg-white px-3.5 py-1 text-xs font-medium text-slate-700 transition hover:border-slate-300 hover:bg-slate-50"
            >
              关闭 Esc
            </button>
          </div>
        </header>

        {actionError && (
          <div className="border-b border-red-200 bg-red-50 px-5 py-2 text-xs text-red-700">
            {actionError}
          </div>
        )}

        {/* 标签页 1：开始新测试 */}
        {activeTab === 'create' && (
          <div className="flex-1 overflow-y-auto p-5">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="space-y-5 lg:col-span-8">
                <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      1. 选择考试类型
                    </h3>
                    <span className="text-xs text-slate-400">
                      不同规格自动调整题量与压轴深度
                    </span>
                  </div>

                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {EXAM_TYPE_CARDS.map((card) => {
                      const active = selectedExamType === card.value
                      return (
                        <button
                          key={card.value}
                          type="button"
                          onClick={() => setSelectedExamType(card.value)}
                          className={`rounded-2xl border p-4 text-left transition ${
                            active
                              ? 'border-amber-400 bg-amber-50/70 shadow-sm ring-1 ring-amber-300'
                              : 'border-slate-200 bg-slate-50/50 hover:border-slate-300 hover:bg-white'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-slate-900">
                              {card.value}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                active
                                  ? 'bg-[#f3c969] text-slate-900'
                                  : 'bg-slate-200/70 text-slate-600'
                              }`}
                            >
                              {card.questionRange} · {card.badge}
                            </span>
                          </div>
                          <p className="mt-2 text-xs leading-5 text-slate-500">
                            {card.summary}
                          </p>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">
                      2. 选择关联课程（可多选历史课程笔记合并出题）
                    </h3>
                    <span className="text-xs text-slate-500">
                      已选 {selectedTaskIds.length} 门课程
                    </span>
                  </div>

                  <div className="mt-3 max-h-56 space-y-2 overflow-y-auto pr-1">
                    {availableCourses.map((course) => {
                      const checked = selectedTaskIds.includes(course.task_id)
                      return (
                        <label
                          key={course.task_id}
                          className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-sm transition ${
                            checked
                              ? 'border-slate-900 bg-slate-900/5'
                              : 'border-slate-200 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleCourseSelection(course.task_id)
                              }
                              className="h-4 w-4 rounded border-slate-300 accent-slate-900"
                            />
                            <span className="truncate font-medium text-slate-800">
                              {course.filename}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-xs text-slate-400">
                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-slate-600">
                              {course.subject?.trim() || '通用课程'}
                            </span>
                            <span>
                              {course.task_id === 0
                                ? '演示课程'
                                : `#${course.task_id}`}
                            </span>
                          </div>
                        </label>
                      )
                    })}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                    <p className="text-xs text-slate-500">
                      当前配置：
                      <strong className="text-slate-800">
                        {selectedExamType}
                      </strong>
                      ，基于所选课程全部笔记生成 5–10 道题
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleGenerateExam()}
                      disabled={generatingExam || selectedTaskIds.length === 0}
                      className="rounded-full bg-slate-900 px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {generatingExam ? 'AI 正在命题组卷…' : '立即生成试卷'}
                    </button>
                  </div>
                </section>
              </div>

              {/* 右侧：错题联动快捷入口 + 最近考卷 */}
              <div className="space-y-4 lg:col-span-4">
                <section className="rounded-2xl border border-amber-200 bg-gradient-to-br from-[#0f1114] to-[#1a1f28] p-5 text-white shadow-md">
                  <span className="inline-flex rounded-full border border-[#f3c969]/40 bg-[#f3c969]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#f3c969]">
                    错题靶向强化
                  </span>
                  <h3 className="mt-2.5 text-base font-semibold text-white">
                    错题联动变式训练
                  </h3>
                  <p className="mt-1.5 text-xs leading-5 text-slate-300">
                    系统已追踪到{' '}
                    <strong className="text-[#f3c969]">{mistakes.length}</strong>{' '}
                    条历史错题记录。点击下方按钮，AI 将提取所有历史错因，生成 5
                    道全新变式题帮你彻底扫盲。
                  </p>
                  <button
                    type="button"
                    onClick={() => void handlePracticeMistakes()}
                    disabled={practicingMistakes || mistakes.length === 0}
                    className="mt-4 w-full rounded-full bg-[#f3c969] px-4 py-2.5 text-xs font-semibold text-slate-900 transition hover:bg-[#f7d47d] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {practicingMistakes
                      ? '正在针对错题出变式卷…'
                      : mistakes.length === 0
                        ? '暂无错题（先去上课或测验吧）'
                        : '生成 5 道错题变式巩固题'}
                  </button>
                </section>

                <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                      最近试卷记录
                    </h3>
                    <button
                      type="button"
                      onClick={() => setActiveTab('exams')}
                      className="text-xs font-medium text-slate-600 hover:text-slate-900"
                    >
                      查看全部
                    </button>
                  </div>
                  <div className="mt-3 space-y-2">
                    {examsLoading ? (
                      <p className="text-xs text-slate-400">正在加载试卷…</p>
                    ) : exams.length === 0 ? (
                      <p className="text-xs text-slate-400">
                        暂无历史试卷，选好课程马上生成第一份吧
                      </p>
                    ) : (
                      exams.slice(0, 5).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => void openExamDetail(item.id)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2 text-left transition hover:border-slate-300 hover:bg-white"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium text-slate-800">
                              {item.title}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              {formatDateTime(item.created_at)}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              item.status === 'submitted'
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-amber-50 text-amber-700'
                            }`}
                          >
                            {item.status === 'submitted'
                              ? `${item.score ?? 0} 分`
                              : '待作答'}
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </section>
              </div>
            </div>
          </div>
        )}

        {/* 标签页 2：错题追踪本 */}
        {activeTab === 'mistakes' && (
          <div className="flex flex-1 flex-col overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/70 bg-white/75 px-5 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {mistakeSubjects.map((subj) => (
                  <button
                    key={subj}
                    type="button"
                    onClick={() => setMistakeSubjectFilter(subj)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                      mistakeSubjectFilter === subj
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                    }`}
                  >
                    {subj}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => void handlePracticeMistakes()}
                disabled={practicingMistakes || filteredMistakes.length === 0}
                className="rounded-full bg-[#f3c969] px-4 py-1.5 text-xs font-semibold text-slate-900 transition hover:bg-[#f7d47d] disabled:cursor-not-allowed disabled:opacity-45"
              >
                {practicingMistakes
                  ? '正在生成变式题…'
                  : '针对当前错题生成 5 道变式题'}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {mistakesLoading ? (
                <div className="flex h-full items-center justify-center text-sm text-slate-400">
                  正在加载错题记录…
                </div>
              ) : filteredMistakes.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-slate-400">
                  <p className="text-sm font-medium text-slate-600">
                    当前暂无错题记录
                  </p>
                  <p className="text-xs">
                    随堂小测或模拟考试做错的题目会自动沉淀到这里，随时可一键生成 5
                    道变式题强化。
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredMistakes.map((item) => (
                    <article
                      key={item.id}
                      className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="rounded-full bg-slate-900 px-2.5 py-0.5 font-medium text-white">
                            {item.subject}
                          </span>
                          <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-amber-800">
                            {SOURCE_LABELS[item.source] ?? item.source}
                          </span>
                          <span className="text-slate-400">
                            {formatDateTime(item.created_at)}
                          </span>
                        </div>

                        {confirmDeleteId === item.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDeleteMistake(item.id)}
                              className="rounded-full bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
                            >
                              确认已掌握移除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-full border border-slate-200 px-2.5 py-1 text-[11px] text-slate-500 hover:text-slate-800"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            className="rounded-full border border-slate-200 px-3 py-1 text-[11px] font-medium text-slate-500 transition hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700"
                          >
                            已掌握移除
                          </button>
                        )}
                      </div>

                      <p className="mt-3 text-sm font-medium leading-6 text-slate-900">
                        {renderInlineCode(item.question)}
                      </p>

                      {item.options.length > 0 && (
                        <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          {item.options.map((opt, idx) => (
                            <div
                              key={`${item.id}-opt-${idx}`}
                              className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-1.5 text-xs text-slate-700"
                            >
                              {renderInlineCode(opt)}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                        <span className="rounded-md bg-red-50 px-2.5 py-1 font-medium text-red-700">
                          你的错选：{item.user_answer || '未作答'}
                        </span>
                        <span className="rounded-md bg-emerald-50 px-2.5 py-1 font-medium text-emerald-700">
                          正确答案：{item.correct_answer || '待核实'}
                        </span>
                      </div>

                      {item.error_analysis && (
                        <div className="mt-2.5 rounded-xl border border-amber-200/70 bg-amber-50/50 px-3 py-2 text-xs leading-5 text-slate-700">
                          <span className="font-semibold text-amber-900">
                            错因分析：
                          </span>
                          {renderInlineCode(item.error_analysis)}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 标签页 3：模拟考场 / 历史试卷 */}
        {activeTab === 'exams' && (
          <div className="grid flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
            {/* 左侧试卷列表 */}
            <aside className="overflow-y-auto border-b border-slate-200/70 bg-white/70 p-3 lg:col-span-4 lg:border-r lg:border-b-0">
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-xs font-semibold text-slate-600">
                  全部试卷 ({exams.length})
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('create')}
                  className="rounded-full bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-700"
                >
                  + 新组卷
                </button>
              </div>

              {examsLoading ? (
                <p className="px-2 py-4 text-xs text-slate-400">正在加载…</p>
              ) : exams.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 p-5 text-center text-xs text-slate-400">
                  还没有生成过模拟试卷，点击右上角「+ 新组卷」开始测试。
                </div>
              ) : (
                <ul className="space-y-2">
                  {exams.map((item) => {
                    const selected = activeExam?.id === item.id
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => void openExamDetail(item.id)}
                          className={`w-full rounded-2xl border p-3 text-left transition ${
                            selected
                              ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                              : 'border-slate-200/80 bg-white text-slate-800 hover:border-slate-300'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-semibold">
                              {item.title}
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                selected
                                  ? 'bg-[#f3c969] text-slate-900'
                                  : item.status === 'submitted'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-amber-50 text-amber-700'
                              }`}
                            >
                              {item.status === 'submitted'
                                ? `${item.score ?? 0} 分`
                                : '待作答'}
                            </span>
                          </div>
                          <div
                            className={`mt-1.5 flex items-center justify-between text-[11px] ${
                              selected ? 'text-slate-300' : 'text-slate-400'
                            }`}
                          >
                            <span>
                              {item.exam_type} · {item.total_count} 题
                            </span>
                            <span>{formatDateTime(item.created_at)}</span>
                          </div>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </aside>

            {/* 右侧在线作答 / 批改复盘区 */}
            <section className="flex-1 overflow-y-auto p-5 lg:col-span-8">
              {examDetailLoading ? (
                <div className="flex h-full items-center justify-center text-sm text-slate-400">
                  正在加载试卷内容…
                </div>
              ) : !activeExam ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-slate-400">
                  <p className="text-sm font-medium text-slate-600">
                    在左侧选择一份试卷开始作答，或新建模拟考试
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('create')}
                    className="rounded-full bg-slate-900 px-5 py-2 text-xs font-medium text-white hover:bg-slate-700"
                  >
                    前往智能组卷
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* 试卷头部信息 / 成绩横幅 */}
                  <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-semibold text-slate-900">
                            {activeExam.title}
                          </h3>
                          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                            {activeExam.exam_type}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-400">
                          共 {activeQuestions.length} 题 ·{' '}
                          {activeExam.status === 'submitted'
                            ? `得分 ${activeExam.score ?? 0} 分（答对 ${activeExam.correct_count ?? 0}/${activeExam.total_count} 题）`
                            : `已作答 ${answeredCount}/${activeQuestions.length} 题`}
                        </p>
                      </div>

                      {activeExam.status === 'submitted' ? (
                        <button
                          type="button"
                          onClick={() => void handlePracticeMistakes()}
                          disabled={practicingMistakes || mistakes.length === 0}
                          className="rounded-full bg-[#f3c969] px-4 py-2 text-xs font-semibold text-slate-900 transition hover:bg-[#f7d47d] disabled:opacity-50"
                        >
                          {practicingMistakes
                            ? '正在生成变式题…'
                            : '针对错题生成 5 道变式题'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleSubmitExam()}
                          disabled={submittingExam}
                          className="rounded-full bg-slate-900 px-5 py-2 text-xs font-semibold text-white transition hover:bg-slate-700 disabled:opacity-50"
                        >
                          {submittingExam ? '正在批改并收录错题…' : '交卷批改'}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 题目列表 */}
                  {activeQuestions.map((q, idx) => {
                    const qKey = String(q.id || idx + 1)
                    const chosen = draftAnswers[qKey] ?? ''
                    const submitted = activeExam.status === 'submitted'
                    const isCorrect = chosen === q.correct_answer

                    return (
                      <div
                        key={qKey}
                        className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="rounded-full bg-slate-900 px-2.5 py-0.5 font-semibold text-white">
                              第 {idx + 1} 题
                            </span>
                            {q.knowledge_point && (
                              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-600">
                                {q.knowledge_point}
                              </span>
                            )}
                            {q.difficulty && (
                              <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800">
                                {q.difficulty}
                              </span>
                            )}
                          </div>

                          {submitted && (
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                                isCorrect
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : 'bg-red-50 text-red-700'
                              }`}
                            >
                              {isCorrect ? '回答正确' : '已自动记入错题本'}
                            </span>
                          )}
                        </div>

                        <p className="mt-3 text-sm font-medium leading-6 text-slate-900">
                          {renderInlineCode(q.question)}
                        </p>

                        <div className="mt-3 space-y-2">
                          {q.options.map((opt, optIdx) => {
                            const letter = ['A', 'B', 'C', 'D'][optIdx] ?? 'A'
                            const isPicked = chosen === letter
                            const isAnswer = q.correct_answer === letter

                            let cardCls =
                              'border-slate-200 bg-slate-50/70 text-slate-700 hover:border-slate-300 hover:bg-white'
                            if (!submitted && isPicked) {
                              cardCls =
                                'border-slate-900 bg-slate-900 text-white'
                            } else if (submitted && isAnswer) {
                              cardCls =
                                'border-emerald-400 bg-emerald-50 text-emerald-900'
                            } else if (submitted && isPicked && !isAnswer) {
                              cardCls =
                                'border-red-300 bg-red-50 text-red-800'
                            }

                            return (
                              <button
                                key={`${qKey}-${letter}`}
                                type="button"
                                disabled={submitted}
                                onClick={() =>
                                  setDraftAnswers((prev) => ({
                                    ...prev,
                                    [qKey]: letter,
                                  }))
                                }
                                className={`flex w-full items-center gap-2 rounded-xl border px-3.5 py-2.5 text-left text-xs leading-5 transition ${cardCls}`}
                              >
                                <span className="flex-1">
                                  {renderInlineCode(opt)}
                                </span>
                              </button>
                            )
                          })}
                        </div>

                        {submitted && q.explanation && (
                          <div className="mt-3 rounded-xl border border-slate-200/80 bg-slate-50 px-3.5 py-2.5 text-xs leading-5 text-slate-700">
                            <span className="font-semibold text-slate-900">
                              解析（正确答案 {q.correct_answer}）：
                            </span>
                            {renderInlineCode(q.explanation)}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  )
}

export default function ExamCenterModal({
  open,
  initialTab,
  apiBaseUrl,
  tasks,
  currentTaskId,
  onClose,
  onNotify,
}: ExamCenterModalProps) {
  if (!open) return null

  return (
    <ExamCenterContent
      key={initialTab}
      initialTab={initialTab}
      apiBaseUrl={apiBaseUrl}
      tasks={tasks}
      currentTaskId={currentTaskId}
      onClose={onClose}
      onNotify={onNotify}
    />
  )
}
