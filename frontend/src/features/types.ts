import type { ReactNode } from 'react'
import type { BoardTrigger } from '../components/DynamicBoard'
import type { TeachingBeat } from '../lib/keywordTrigger'

export type ConnectionStatus = 'loading' | 'connected' | 'error'
export type Phase = 'idle' | 'uploading' | 'processing' | 'completed' | 'failed' | 'error'
export type CopyState = 'idle' | 'copied' | 'error'
export type ChatRole = 'user' | 'assistant'
export type ChatAgent = 'companion' | 'teacher' | 'system'

export interface ChatMessage {
  id: string
  role: ChatRole
  agent: ChatAgent
  content: string
}

export interface StoryboardStep {
  board_highlight: string
  highlight_lines: number[]
  speech_text: string
}

export interface StoryboardQuiz {
  question: string
  options: string[]
  correct_answer: string
  explanation_correct: string
  explanation_wrong: string
  explanation_guess: string
}

export interface StoryboardAction {
  type: 'speak' | 'animate'
  text?: string
  trigger?: string
  highlight_lines?: number[]
  ppt_page?: number | null
}

export interface StoryboardSegment {
  segment_id: number
  speech_intro: string
  html_code: string
  animation_trigger: string
  beats?: TeachingBeat[]
  ppt_page?: number | null
  actions?: StoryboardAction[]
  speech_text: string
  board_content: string
  highlight_lines: number[]
  step_by_step: StoryboardStep[]
  quiz?: StoryboardQuiz | null
}

export interface QuickFeedbackState {
  kind: 'explain' | 'wrong' | 'correct' | 'guess'
  text: string
  streaming: boolean
  readyToContinue: boolean
  segmentIndex: number
  retryCount?: number
  chosenAnswer?: string
}

export interface TtsInfo {
  model?: string
  voice?: string
  display_name?: string
}

export interface LiveBoardPayload {
  boardTrigger: BoardTrigger | null
  liveHighlightLines: number[]
}

export type QuizInlineRenderer = (text: string) => ReactNode
