import { useEffect, useMemo, useState } from 'react'
import { motion } from 'motion/react'
import { SPRINGS } from '../styles/tokens'
import { formatDateTime } from '../lib/dateTime'
import { apiFetch } from '../lib/auth'
import MarkdownView from './MarkdownView'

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
  knowledge_points?: string[]
  difficulty?: string
  is_hard?: boolean
  is_error_prone?: boolean
  priority_tag?: string
  source_record_id?: number | null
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
  weight?: number
  wrong_count?: number
  correct_count?: number
  difficulty?: string
  is_hard?: boolean
  is_error_prone?: boolean
  knowledge_points?: string[]
  last_is_correct?: boolean
  priority_tier?: string
  created_at: string
  updated_at?: string
}

interface ExamSubmitResponse {
  exam: ExamRecord
  new_mistakes_count: number
}

interface WeakPointSample {
  id: number
  question: string
  subject: string
  user_answer: string
  correct_answer: string
}

interface WeakPointCluster {
  rank: number
  label: string
  merged_aliases: string[]
  mistake_count: number
  percentage: number
  subjects: string[]
  mistake_ids: number[]
  sample_questions: WeakPointSample[]
}

interface RescuePackRecord {
  id: number
  subject: string
  weak_points: string[]
  related_mistake_ids: number[]
  markdown: string
  created_at: string
}

interface WeakPointsAnalysisResponse {
  total_mistakes: number
  tagged_mistakes: number
  top_weak_points: WeakPointCluster[]
  summary: string
  latest_rescue_pack: RescuePackRecord | null
}

type ExamCenterTab = 'create' | 'mistakes' | 'analysis' | 'exams'

interface ExamCenterModalProps {
  open: boolean
  initialTab: ExamCenterTab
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

function getPriorityBadgeClass(tier: string | undefined): string {
  switch (tier) {
    case '极端高危题':
      return 'border border-danger/40 bg-danger-soft text-danger'
    case '难题做对巩固':
    case '高阶难题':
      return 'border border-accent/40 bg-accent-soft text-accent'
    case '累计高频错题':
      return 'border border-accent/40 bg-accent-soft text-accent'
    case '易错题':
      return 'border border-accent/40 bg-accent-soft text-accent'
    case '多知识点综合题':
      return 'border border-accent/40 bg-accent-soft text-accent'
    default:
      return 'border border-line-subtle bg-surface-2 text-fg-2'
  }
}

function splitErrorAnalysisTags(raw: string): {
  tags: string[]
  body: string
} {
  const text = raw.trim()
  const match = /^【标签：([^】]+)】\s*(.*)$/s.exec(text)
  if (!match) return { tags: [], body: text }
  const tags = match[1]
    .split(/[｜|,，、/]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 2)
  return { tags, body: match[2].trim() }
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

  const [activeTab, setActiveTab] = useState<ExamCenterTab>(initialTab)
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

  const [analysisData, setAnalysisData] =
    useState<WeakPointsAnalysisResponse | null>(null)
  const [analysisLoading, setAnalysisLoading] = useState(true)
  const [selectedWeakPoints, setSelectedWeakPoints] = useState<string[]>([])
  const [rescuePack, setRescuePack] = useState<RescuePackRecord | null>(null)
  const [generatingRescuePack, setGeneratingRescuePack] = useState(false)
  const [copiedRescuePack, setCopiedRescuePack] = useState(false)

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
      apiFetch(`${apiBaseUrl}/api/exams`, { signal: controller.signal }).then(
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
      apiFetch(`${apiBaseUrl}/api/mistakes`, { signal: controller.signal }).then(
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
      apiFetch(`${apiBaseUrl}/api/analysis/weak_points`, {
        signal: controller.signal,
      }).then(async (res) => {
        const data = (await res.json()) as WeakPointsAnalysisResponse & {
          detail?: string
        }
        if (!res.ok) {
          throw new Error(data.detail ?? `HTTP ${res.status}`)
        }
        return data
      }),
    ])
      .then(([examList, mistakeList, weakAnalysis]) => {
        if (controller.signal.aborted) return
        setExams(examList)
        setMistakes(mistakeList)
        setAnalysisData(weakAnalysis)
        if (weakAnalysis.latest_rescue_pack) {
          setRescuePack(weakAnalysis.latest_rescue_pack)
        }
        setSelectedWeakPoints((prev) => {
          if (prev.length > 0) return prev
          return weakAnalysis.top_weak_points
            .slice(0, 2)
            .map((item) => item.label)
        })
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
        setAnalysisLoading(false)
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
      const response = await apiFetch(`${apiBaseUrl}/api/exam/${examId}`)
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
      const response = await apiFetch(`${apiBaseUrl}/api/exam/generate`, {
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

  async function handlePracticeMistakes(mistakeIds?: number[]) {
    if (practicingMistakes || generatingExam) return
    setPracticingMistakes(true)
    setActionError('')
    try {
      const response = await apiFetch(`${apiBaseUrl}/api/exam/practice_mistakes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject:
            mistakeSubjectFilter === '全部科目' ? null : mistakeSubjectFilter,
          mistake_ids: mistakeIds && mistakeIds.length > 0 ? mistakeIds : null,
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
      onNotify?.('已根据薄弱错题生成 5 道针对性变式特训题')
    } catch (error) {
      const msg = error instanceof Error ? error.message : '生成错题变式卷失败'
      setActionError(msg)
      onNotify?.(msg, 'warn')
    } finally {
      setPracticingMistakes(false)
    }
  }

  function toggleWeakPointSelection(label: string) {
    setSelectedWeakPoints((prev) => {
      if (prev.includes(label)) {
        return prev.filter((item) => item !== label)
      }
      if (prev.length >= 3) {
        return [...prev.slice(1), label]
      }
      return [...prev, label]
    })
  }

  async function handleGenerateRescuePack() {
    if (generatingRescuePack) return
    setGeneratingRescuePack(true)
    setActionError('')
    try {
      const targetWeakPoints =
        selectedWeakPoints.length > 0
          ? selectedWeakPoints
          : (analysisData?.top_weak_points.slice(0, 2).map((w) => w.label) ??
            [])
      const response = await apiFetch(`${apiBaseUrl}/api/analysis/rescue_pack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          weak_points:
            targetWeakPoints.length > 0 ? targetWeakPoints : undefined,
        }),
      })
      const data = (await response.json()) as RescuePackRecord & {
        detail?: string
      }
      if (!response.ok) {
        throw new Error(data.detail ?? `HTTP ${response.status}`)
      }
      setRescuePack(data)
      setActiveTab('analysis')
      onNotify?.('薄弱点急救包已生成，包含原理精讲与 3 道极易错题')
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : '生成薄弱点急救包失败'
      setActionError(msg)
      onNotify?.(msg, 'warn')
    } finally {
      setGeneratingRescuePack(false)
    }
  }

  async function copyRescuePackMarkdown() {
    if (!rescuePack?.markdown) return
    try {
      await navigator.clipboard.writeText(rescuePack.markdown)
      setCopiedRescuePack(true)
      onNotify?.('已复制急救包 Markdown 内容')
      window.setTimeout(() => setCopiedRescuePack(false), 1800)
    } catch {
      onNotify?.('复制失败，请检查浏览器剪贴板权限', 'warn')
    }
  }

  async function handleSubmitExam() {
    if (!activeExam || submittingExam || activeExam.status === 'submitted') return
    setSubmittingExam(true)
    setActionError('')
    try {
      const response = await apiFetch(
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
      const response = await apiFetch(`${apiBaseUrl}/api/mistakes/${mistakeId}`, {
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
      className="modal-scrim fixed inset-0 z-modal flex items-center justify-center p-2.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="题库与模拟考试中心"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={SPRINGS.ui}
        className="flex h-[92dvh] w-full max-w-6xl flex-col overflow-hidden rounded-lg bg-surface-1 pb-[env(safe-area-inset-bottom)] text-fg-1 shadow-e3"
      >
        {/* 顶栏导航 */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle bg-surface-2 px-5 py-3 ">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h2 className="text-read font-semibold text-fg-1">
                题库与模拟考试中心
              </h2>
              <p className="text-meta text-fg-3">
                按考试规格智能组卷 · MistakeRecord 错题追踪 · 针对性变式巩固
              </p>
            </div>

            <div className="inline-flex flex-wrap rounded-full border border-line-subtle bg-surface-2 p-1">
              <button
                type="button"
                onClick={() => setActiveTab('create')}
                className={`min-h-[44px] rounded-full px-3 py-1 text-meta font-medium transition active:bg-surface-3 lg:min-h-0 ${
                  activeTab === 'create'
                    ? 'bg-accent text-on-accent shadow-e1'
                    : 'text-fg-2 hover:bg-surface-3 hover:text-fg-1'
                }`}
              >
                开始新测试
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('mistakes')}
                className={`min-h-[44px] rounded-full px-3 py-1 text-meta font-medium transition active:bg-surface-3 lg:min-h-0 ${
                  activeTab === 'mistakes'
                    ? 'bg-accent text-on-accent shadow-e1'
                    : 'text-fg-2 hover:bg-surface-3 hover:text-fg-1'
                }`}
              >
                错题追踪本 ({mistakes.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('analysis')}
                className={`min-h-[44px] rounded-full px-3 py-1 text-meta font-medium transition active:bg-surface-3 lg:min-h-0 ${
                  activeTab === 'analysis'
                    ? 'bg-accent text-on-accent shadow-e1'
                    : 'text-fg-2 hover:bg-surface-3 hover:text-fg-1'
                }`}
              >
                错因诊断 / 急救包
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('exams')}
                className={`min-h-[44px] rounded-full px-3 py-1 text-meta font-medium transition active:bg-surface-3 lg:min-h-0 ${
                  activeTab === 'exams'
                    ? 'bg-accent text-on-accent shadow-e1'
                    : 'text-fg-2 hover:bg-surface-3 hover:text-fg-1'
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
              className="min-h-[44px] rounded-full border border-line bg-surface-3 px-3 py-1 text-meta font-medium text-fg-1 transition hover:border-line-strong active:bg-surface-2 lg:min-h-0"
            >
              刷新数据
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-full border border-line bg-surface-3 px-3.5 py-1 text-meta font-medium text-fg-1 transition hover:border-line-strong active:bg-surface-2 lg:min-h-0"
            >
              关闭 Esc
            </button>
          </div>
        </header>

        {actionError && (
          <div className="border-b border-danger/40 bg-danger-soft px-5 py-2 text-meta text-danger">
            {actionError}
          </div>
        )}

        {/* 标签页 1：开始新测试 */}
        {activeTab === 'create' && (
          <div className="flex-1 overflow-y-auto p-5">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="space-y-5 lg:col-span-8">
                <section className="rounded-md border border-line-subtle bg-surface-2 p-5 shadow-e1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-body font-semibold text-fg-1">
                      1. 选择考试类型
                    </h3>
                    <span className="text-meta text-fg-3">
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
                          className={`rounded-md border p-4 text-left transition ${
                            active
                              ? 'border-accent/60 bg-accent-soft shadow-e1 ring-1 ring-line-strong'
                              : 'border-line bg-surface-2 hover:border-line-strong hover:bg-surface-3'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-body font-semibold text-fg-1">
                              {card.value}
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-meta font-medium ${
                                active
                                  ? 'bg-accent text-on-accent'
                                  : 'bg-surface-3 text-fg-2'
                              }`}
                            >
                              {card.questionRange} · {card.badge}
                            </span>
                          </div>
                          <p className="mt-2 text-meta leading-5 text-fg-3">
                            {card.summary}
                          </p>
                        </button>
                      )
                    })}
                  </div>
                </section>

                <section className="rounded-md border border-line-subtle bg-surface-2 p-5 shadow-e1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-body font-semibold text-fg-1">
                      2. 选择关联课程（可多选历史课程笔记合并出题）
                    </h3>
                    <span className="text-meta text-fg-3">
                      已选 {selectedTaskIds.length} 门课程
                    </span>
                  </div>

                  <div className="mt-3 max-h-56 space-y-2 overflow-y-auto pr-1">
                    {availableCourses.map((course) => {
                      const checked = selectedTaskIds.includes(course.task_id)
                      return (
                        <label
                          key={course.task_id}
                          className={`flex cursor-pointer items-center justify-between gap-3 rounded-sm border px-3.5 py-2.5 text-body transition ${
                            checked
                              ? 'border-accent/60 bg-accent-soft'
                              : 'border-line bg-surface-2 hover:border-line-strong hover:bg-surface-3'
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggleCourseSelection(course.task_id)
                              }
                              className="h-4 w-4 rounded-xs border-line accent-accent"
                            />
                            <span className="truncate font-medium text-fg-1">
                              {course.filename}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2 text-meta text-fg-3">
                            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-fg-2">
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

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line-subtle pt-4">
                    <p className="text-meta text-fg-3">
                      当前配置：
                      <strong className="text-fg-1">
                        {selectedExamType}
                      </strong>
                      ，基于所选课程全部笔记生成 5–10 道题
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleGenerateExam()}
                      disabled={generatingExam || selectedTaskIds.length === 0}
                      className="min-h-[44px] rounded-full bg-accent px-6 py-2.5 text-body font-semibold text-on-accent transition hover:bg-accent-hover active:bg-accent-press disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {generatingExam ? 'AI 正在命题组卷…' : '立即生成试卷'}
                    </button>
                  </div>
                </section>
              </div>

              {/* 右侧：错题联动快捷入口 + 最近考卷 */}
              <div className="space-y-4 lg:col-span-4">
                <section className="rounded-md border border-accent/40 bg-stage p-5 text-fg-1 shadow-e1">
                  <span className="inline-flex rounded-full border border-accent/40 bg-accent-soft px-2.5 py-0.5 text-meta font-medium text-accent">
                    错题靶向强化
                  </span>
                  <h3 className="mt-2.5 text-read font-semibold text-fg-1">
                    错题联动变式训练
                  </h3>
                  <p className="mt-1.5 text-meta leading-5 text-fg-3">
                    系统已追踪到{' '}
                    <strong className="text-accent">{mistakes.length}</strong>{' '}
                    条历史错题记录。点击下方按钮，AI 将提取所有历史错因，生成 5
                    道全新变式题帮你彻底扫盲。
                  </p>
                  <button
                    type="button"
                    onClick={() => void handlePracticeMistakes()}
                    disabled={practicingMistakes || mistakes.length === 0}
                    className="mt-4 w-full rounded-full bg-accent px-4 py-2.5 text-meta font-semibold text-on-accent transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {practicingMistakes
                      ? '正在针对错题出变式卷…'
                      : mistakes.length === 0
                        ? '暂无错题（先去上课或测验吧）'
                        : '生成 5 道错题变式巩固题'}
                  </button>
                </section>

                <section className="rounded-md border border-line-subtle bg-surface-2 p-4 shadow-e1">
                  <div className="flex items-center justify-between">
                    <h3 className="text-meta font-semibold uppercase tracking-wider text-fg-3">
                      最近试卷记录
                    </h3>
                    <button
                      type="button"
                      onClick={() => setActiveTab('exams')}
                      className="text-meta font-medium text-fg-2 hover:text-fg-1"
                    >
                      查看全部
                    </button>
                  </div>
                  <div className="mt-3 space-y-2">
                    {examsLoading ? (
                      <p className="text-meta text-fg-3">正在加载试卷…</p>
                    ) : exams.length === 0 ? (
                      <p className="text-meta text-fg-3">
                        暂无历史试卷，选好课程马上生成第一份吧
                      </p>
                    ) : (
                      exams.slice(0, 5).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => void openExamDetail(item.id)}
                          className="flex w-full items-center justify-between gap-2 rounded-sm border border-line bg-surface-2 px-3 py-2 text-left transition hover:border-line-strong hover:bg-surface-3"
                        >
                          <div className="min-w-0">
                            <p className="truncate text-meta font-medium text-fg-1">
                              {item.title}
                            </p>
                            <p className="mt-0.5 text-meta text-fg-3">
                              {formatDateTime(item.created_at)}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 text-meta font-medium ${
                              item.status === 'submitted'
                                ? 'bg-success-soft text-success'
                                : 'bg-accent-soft text-accent'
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
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle bg-surface-2 px-5 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {mistakeSubjects.map((subj) => (
                  <button
                    key={subj}
                    type="button"
                    onClick={() => setMistakeSubjectFilter(subj)}
                    className={`rounded-full px-3 py-1 text-meta font-medium transition ${
                      mistakeSubjectFilter === subj
                        ? 'bg-accent text-on-accent'
                        : 'border border-line bg-surface-3 text-fg-2 hover:border-line-strong hover:text-fg-1'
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
                className="rounded-full bg-accent px-4 py-1.5 text-meta font-semibold text-on-accent transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-45"
              >
                {practicingMistakes
                  ? '正在生成变式题…'
                  : '针对当前错题生成 5 道变式题'}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5">
              {mistakesLoading ? (
                <div className="flex h-full items-center justify-center text-body text-fg-3">
                  正在加载错题记录…
                </div>
              ) : filteredMistakes.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-fg-3">
                  <p className="text-body font-medium text-fg-2">
                    当前暂无错题记录
                  </p>
                  <p className="text-meta">
                    随堂小测或模拟考试做错的题目会自动沉淀到这里，随时可一键生成 5
                    道变式题强化。
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredMistakes.map((item) => {
                    const parsedAnalysis = splitErrorAnalysisTags(
                      item.error_analysis,
                    )
                    return (
                    <article
                      key={item.id}
                      className="rounded-md border border-line-subtle bg-surface-2 p-4 shadow-e1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 text-meta">
                          <span className="rounded-full bg-accent px-2.5 py-0.5 font-medium text-on-accent">
                            {item.subject}
                          </span>
                          <span className="rounded-full bg-accent-soft px-2.5 py-0.5 text-accent">
                            {SOURCE_LABELS[item.source] ?? item.source}
                          </span>
                          {typeof item.weight === 'number' && (
                            <span
                              className={`rounded-full px-2.5 py-0.5 font-semibold ${getPriorityBadgeClass(item.priority_tier)}`}
                            >
                              权重 {item.weight.toFixed(1)}
                              {item.priority_tier
                                ? ` · ${item.priority_tier}`
                                : ''}
                            </span>
                          )}
                          {(typeof item.wrong_count === 'number' ||
                            typeof item.correct_count === 'number') && (
                            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-meta text-fg-2">
                              错 {item.wrong_count ?? 0} 次 / 对{' '}
                              {item.correct_count ?? 0} 次
                            </span>
                          )}
                          {item.is_hard && (
                            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-meta font-medium text-accent">
                              难题
                            </span>
                          )}
                          {item.is_error_prone && (
                            <span className="rounded-full bg-danger-soft px-2 py-0.5 text-meta font-medium text-danger">
                              易错题
                            </span>
                          )}
                          {item.knowledge_points &&
                            item.knowledge_points.length >= 2 && (
                              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-meta font-medium text-accent">
                                多知识点({item.knowledge_points.length})
                              </span>
                            )}
                          <span className="text-fg-3">
                            {formatDateTime(item.created_at)}
                          </span>
                        </div>

                        {confirmDeleteId === item.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleDeleteMistake(item.id)}
                              className="rounded-full bg-success-soft px-2.5 py-1 text-meta font-medium text-fg-1 hover:bg-success-soft"
                            >
                              确认已掌握移除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-full border border-line-subtle px-2.5 py-1 text-meta text-fg-3 hover:text-fg-1"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(item.id)}
                            className="rounded-full border border-line-subtle px-3 py-1 text-meta font-medium text-fg-3 transition hover:border-success/40 hover:bg-success-soft hover:text-success"
                          >
                            已掌握移除
                          </button>
                        )}
                      </div>

                      <p className="mt-3 text-body font-medium leading-6 text-fg-1">
                        <MarkdownView content={item.question} inline />
                      </p>

                      {item.options.length > 0 && (
                        <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          {item.options.map((opt, idx) => (
                            <div
                              key={`${item.id}-opt-${idx}`}
                              className="rounded-sm border border-line-subtle bg-surface-2 px-3 py-1.5 text-meta text-fg-2"
                            >
                              <MarkdownView content={opt} inline />
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="mt-3 flex flex-wrap items-center gap-3 text-meta">
                        {item.last_is_correct &&
                        (item.wrong_count ?? 0) === 0 ? (
                          <span className="rounded-md bg-accent-soft px-2.5 py-1 font-medium text-accent">
                            高阶巩固（已做对：{item.user_answer || item.correct_answer || '正确'}）
                          </span>
                        ) : (
                          <span className="rounded-md bg-danger-soft px-2.5 py-1 font-medium text-danger">
                            你的错选：{item.user_answer || '未作答'}
                          </span>
                        )}
                        <span className="rounded-md bg-success-soft px-2.5 py-1 font-medium text-success">
                          正确答案：{item.correct_answer || '待核实'}
                        </span>
                      </div>

                      {(parsedAnalysis.tags.length > 0 || parsedAnalysis.body) && (
                        <div className="mt-2.5 rounded-sm border border-accent/40 bg-accent-soft px-3 py-2 text-meta leading-5 text-fg-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-accent">
                              错因分析：
                            </span>
                            {parsedAnalysis.tags.map((tag) => (
                              <span
                                key={`${item.id}-${tag}`}
                                className="rounded-full border border-accent/40 bg-accent-soft px-2 py-0.5 text-meta font-semibold text-accent"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                          {parsedAnalysis.body && (
                            <p className="mt-1">
                              <MarkdownView
                                content={parsedAnalysis.body}
                                inline
                              />
                            </p>
                          )}
                        </div>
                      )}
                    </article>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 标签页 3：错因聚类诊断与薄弱点急救包 */}
        {activeTab === 'analysis' && (
          <div className="flex-1 overflow-y-auto p-5">
            {analysisLoading ? (
              <div className="flex h-full items-center justify-center text-body text-fg-3">
                正在运行自研错因聚类分析…
              </div>
            ) : !analysisData || analysisData.total_mistakes === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-fg-3">
                <p className="text-body font-medium text-fg-2">
                  暂无可诊断的错题记录
                </p>
                <p className="max-w-md text-meta leading-5">
                  在课堂随堂小测或模拟考场中答错的题目会被自动打标并聚类，识别出 Top 3 高频薄弱点后即可生成专属急救包。
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab('create')}
                  className="rounded-full bg-accent px-5 py-2 text-meta font-medium text-on-accent hover:bg-accent-hover"
                >
                  前往开始测试
                </button>
              </div>
            ) : (
              <div className="space-y-5">
                {/* Top 3 错因聚类概览与控制栏 */}
                <section className="rounded-md border border-line-subtle bg-surface-2 p-5 shadow-e1">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-body font-semibold text-fg-1">
                          错因聚合 Top 3 诊断（自研聚类算法）
                        </h3>
                        <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-meta font-medium text-fg-2">
                          共追踪 {analysisData.total_mistakes} 道错题
                        </span>
                      </div>
                      <p className="mt-1 text-meta text-fg-3">
                        {analysisData.summary}（可点选最多 3 个标签聚焦生成急救包）
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleGenerateRescuePack()}
                        disabled={generatingRescuePack}
                        className="rounded-full bg-accent px-4 py-2 text-meta font-semibold text-on-accent transition hover:bg-accent-hover disabled:opacity-50"
                      >
                        {generatingRescuePack
                          ? '特级教师正在编写急救包…'
                          : rescuePack
                            ? '重新生成薄弱点急救包'
                            : '生成薄弱点急救包'}
                      </button>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                    {analysisData.top_weak_points.map((wp) => {
                      const picked = selectedWeakPoints.includes(wp.label)
                      return (
                        <button
                          key={`wp-${wp.rank}-${wp.label}`}
                          type="button"
                          onClick={() => toggleWeakPointSelection(wp.label)}
                          className={`flex flex-col justify-between rounded-md border p-4 text-left transition ${
                            picked
                              ? 'border-accent/60 bg-accent-soft ring-1 ring-line-strong'
                              : 'border-line bg-surface-2 hover:border-line-strong hover:bg-surface-3'
                          }`}
                        >
                          <div className="w-full">
                            <div className="flex items-center justify-between gap-2">
                              <span className="rounded-full bg-accent px-2 py-0.5 text-meta font-semibold text-on-accent">
                                TOP {wp.rank}
                              </span>
                              <span className="text-read font-semibold text-accent">
                                {wp.percentage}%
                              </span>
                            </div>
                            <h4 className="mt-2 text-body font-semibold text-fg-1">
                              {wp.label}
                            </h4>
                            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                              <div
                                className="h-full rounded-full bg-accent"
                                style={{
                                  width: `${Math.max(8, Math.min(100, wp.percentage))}%`,
                                }}
                              />
                            </div>
                            <p className="mt-2 text-meta text-fg-3">
                              关联 {wp.mistake_count} 道错题
                              {wp.merged_aliases.length > 1
                                ? ` · 已合并：${wp.merged_aliases.join('、')}`
                                : ''}
                            </p>
                          </div>

                          {wp.sample_questions[0] && (
                            <div className="mt-2.5 rounded-sm bg-surface-2 px-2.5 py-1.5">
                              <p className="line-clamp-2 text-meta leading-[1.45] text-fg-2">
                                例：
                                <MarkdownView
                                  content={wp.sample_questions[0].question}
                                  inline
                                />
                              </p>
                            </div>
                          )}
                        </button>
                      )
                    })}
                  </div>
                </section>

                {/* 薄弱点急救包展示与一键特训 */}
                <section className="rounded-md border border-line-subtle bg-surface-2 p-5 shadow-e1">
                  {rescuePack ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line-subtle pb-4">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-success-soft px-2.5 py-0.5 text-meta font-semibold text-success">
                              专属薄弱点急救包
                            </span>
                            {rescuePack.weak_points.map((wp) => (
                              <span
                                key={`rp-${wp}`}
                                className="rounded-full bg-accent-soft px-2.5 py-0.5 text-meta font-semibold text-accent"
                              >
                                【{wp}】
                              </span>
                            ))}
                          </div>
                          <p className="mt-1 text-meta text-fg-3">
                            生成于 {formatDateTime(rescuePack.created_at)} · 包含原理精讲与 3 道极易错题
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void copyRescuePackMarkdown()}
                            className="rounded-full border border-line-subtle px-3.5 py-1.5 text-meta font-medium text-fg-2 transition hover:border-line-subtle hover:text-fg-1"
                          >
                            {copiedRescuePack ? '已复制 Markdown' : '复制急救包'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handlePracticeMistakes(
                                rescuePack.related_mistake_ids,
                              )
                            }
                            disabled={practicingMistakes}
                            className="rounded-full bg-accent px-5 py-2 text-meta font-semibold text-on-accent shadow-e1 transition hover:bg-accent-hover disabled:opacity-50"
                          >
                            {practicingMistakes
                              ? '正在生成特训考卷…'
                              : '一键开始特训（针对薄弱点练 5 题）'}
                          </button>
                        </div>
                      </div>

                      <div className="mt-4 rounded-md bg-surface-2 p-4 lg:p-5">
                        <MarkdownView content={rescuePack.markdown} />
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-3 py-8 text-center">
                      <p className="text-body font-semibold text-fg-1">
                        已锁定你的高频薄弱点：
                        {analysisData.top_weak_points
                          .slice(0, 2)
                          .map((w) => `【${w.label}】`)
                          .join('、')}
                      </p>
                      <p className="max-w-lg text-meta leading-5 text-fg-3">
                        点击上方「生成薄弱点急救包」，AI 将像特级教师一样提炼核心漏洞原理精讲与 3 道极易错题；也可以直接点击下方按钮立即开启 5 道变式特训。
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void handleGenerateRescuePack()}
                          disabled={generatingRescuePack}
                          className="rounded-full bg-accent px-5 py-2 text-meta font-semibold text-on-accent transition hover:bg-accent-hover disabled:opacity-50"
                        >
                          {generatingRescuePack
                            ? '正在生成急救包…'
                            : '生成薄弱点急救包'}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handlePracticeMistakes(
                              analysisData.top_weak_points[0]?.mistake_ids,
                            )
                          }
                          disabled={practicingMistakes}
                          className="rounded-full bg-accent px-5 py-2 text-meta font-semibold text-on-accent transition hover:bg-accent-hover disabled:opacity-50"
                        >
                          {practicingMistakes
                            ? '正在生成特训卷…'
                            : '一键开始特训（5 道靶向变式题）'}
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}

        {/* 标签页 3：模拟考场 / 历史试卷 */}
        {activeTab === 'exams' && (
          <div className="grid flex-1 grid-cols-1 overflow-hidden lg:grid-cols-12">
            {/* 左侧试卷列表 */}
            <aside className="max-h-[28dvh] overflow-y-auto border-b border-line-subtle bg-surface-2 p-3 lg:col-span-4 lg:max-h-none lg:border-r lg:border-b-0">
              <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-meta font-semibold text-fg-2">
                  全部试卷 ({exams.length})
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('create')}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-accent px-3 py-1 text-meta font-medium text-on-accent hover:bg-accent-hover active:bg-accent-press lg:min-h-0 lg:min-w-0 lg:px-2.5"
                >
                  + 新组卷
                </button>
              </div>

              {examsLoading ? (
                <p className="px-2 py-4 text-meta text-fg-3">正在加载…</p>
              ) : exams.length === 0 ? (
                <div className="rounded-md border border-dashed border-line-subtle p-5 text-center text-meta text-fg-3">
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
                          className={`w-full rounded-md border p-3 text-left transition ${
                            selected
                              ? 'border-accent bg-accent text-on-accent shadow-e1'
                              : 'border-line bg-surface-2 text-fg-1 hover:border-line-strong hover:bg-surface-3'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-meta font-semibold">
                              {item.title}
                            </span>
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-meta font-medium ${
                                selected
                                  ? 'bg-on-accent/15 text-on-accent'
                                  : item.status === 'submitted'
                                    ? 'bg-success-soft text-success'
                                    : 'bg-accent-soft text-accent'
                              }`}
                            >
                              {item.status === 'submitted'
                                ? `${item.score ?? 0} 分`
                                : '待作答'}
                            </span>
                          </div>
                          <div
                            className={`mt-1.5 flex items-center justify-between text-meta ${
                              selected ? 'text-on-accent/80' : 'text-fg-3'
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
                <div className="flex h-full items-center justify-center text-body text-fg-3">
                  正在加载试卷内容…
                </div>
              ) : !activeExam ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-fg-3">
                  <p className="text-body font-medium text-fg-2">
                    在左侧选择一份试卷开始作答，或新建模拟考试
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveTab('create')}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-accent px-5 py-2 text-meta font-medium text-on-accent hover:bg-accent-hover active:bg-accent-press lg:min-h-0 lg:min-w-0"
                  >
                    前往智能组卷
                  </button>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* 试卷头部信息 / 成绩横幅 */}
                  <div className="rounded-md border border-line-subtle bg-surface-2 p-4 shadow-e1">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-read font-semibold text-fg-1">
                            {activeExam.title}
                          </h3>
                          <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-meta font-medium text-fg-2">
                            {activeExam.exam_type}
                          </span>
                        </div>
                        <p className="mt-1 text-meta text-fg-3">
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
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-accent px-4 py-2 text-meta font-semibold text-on-accent transition hover:bg-accent-hover active:bg-accent-press disabled:opacity-50 lg:min-h-0 lg:min-w-0"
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
                          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-accent px-5 py-2 text-meta font-semibold text-on-accent transition hover:bg-accent-hover active:bg-accent-press disabled:opacity-50 lg:min-h-0 lg:min-w-0"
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
                        className="rounded-md border border-line-subtle bg-surface-2 p-4 shadow-e1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-meta">
                            <span className="rounded-full bg-accent px-2.5 py-0.5 font-semibold text-on-accent">
                              第 {idx + 1} 题
                            </span>
                            {q.knowledge_point && (
                              <span className="rounded-full bg-surface-2 px-2.5 py-0.5 text-fg-2">
                                {q.knowledge_point}
                              </span>
                            )}
                            {q.difficulty && (
                              <span className="rounded-full bg-accent-soft px-2 py-0.5 text-accent">
                                {q.difficulty}
                              </span>
                            )}
                          </div>

                          {submitted && (
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-meta font-semibold ${
                                isCorrect
                                  ? 'bg-success-soft text-success'
                                  : 'bg-danger-soft text-danger'
                              }`}
                            >
                              {isCorrect ? '回答正确' : '已自动记入错题本'}
                            </span>
                          )}
                        </div>

                        <p className="mt-3 text-body font-medium leading-6 text-fg-1">
                          <MarkdownView content={q.question} inline />
                        </p>

                        <div className="mt-3 space-y-2">
                          {q.options.map((opt, optIdx) => {
                            const letter = ['A', 'B', 'C', 'D'][optIdx] ?? 'A'
                            const isPicked = chosen === letter
                            const isAnswer = q.correct_answer === letter

                            let cardCls =
                              'border-line bg-surface-2 text-fg-1 hover:border-line-strong hover:bg-surface-3'
                            if (!submitted && isPicked) {
                              cardCls =
                                'border-accent bg-accent text-on-accent'
                            } else if (submitted && isAnswer) {
                              cardCls =
                                'border-success/40 bg-success-soft text-success'
                            } else if (submitted && isPicked && !isAnswer) {
                              cardCls =
                                'border-danger/40 bg-danger-soft text-danger'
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
                                className={`flex min-h-[44px] w-full items-center gap-2 rounded-sm border px-3.5 py-2.5 text-left text-meta leading-5 transition active:bg-surface-3 ${cardCls}`}
                              >
                                <span className="flex-1">
                                  <MarkdownView content={opt} inline />
                                </span>
                              </button>
                            )
                          })}
                        </div>

                        {submitted && q.explanation && (
                          <div className="mt-3 rounded-sm border border-line bg-surface-3 px-3.5 py-2.5 text-meta leading-5 text-fg-1">
                            <span className="font-semibold text-fg-1">
                              解析（正确答案 {q.correct_answer}）：
                            </span>
                            <MarkdownView content={q.explanation} inline />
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
      </motion.div>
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
