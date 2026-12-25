import type { SVGProps } from 'react'

export type IconName =
  | 'sidebar'
  | 'notes'
  | 'mindmap'
  | 'exam'
  | 'bookmark'
  | 'bookmark-filled'
  | 'more'
  | 'mic'
  | 'settings'
  | 'copy'
  | 'check'
  | 'volume'
  | 'stop'
  | 'chevron-left'
  | 'chevron-right'
  | 'send'
  | 'upload'
  | 'file'
  | 'image'
  | 'camera'
  | 'close'
  | 'alert'
  | 'refresh'
  | 'plus'
  | 'folder'
  | 'arrow-down'
  | 'x-mark'
  | 'chat'
  | 'chevron-up'
  | 'chevron-down'
  | 'sliders'
  | 'lock'
  | 'record'
  | 'pause'
  | 'play'
  | 'eye'
  | 'eye-off'

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName
}

const FILLED_ICONS = new Set<IconName>(['more', 'stop', 'record'])

/** 统一 16px、1.5px 描边、currentColor 图标原语 */
export function Icon({ name, className = '', ...rest }: IconProps) {
  const baseClass = `h-4 w-4 shrink-0 ${className}`.trim()
  const isFillOnly = FILLED_ICONS.has(name)
  const isBoth = name === 'bookmark-filled'

  const renderGlyph = () => {
    switch (name) {
      case 'sidebar':
        return (
          <>
            <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
            <path strokeLinecap="round" d="M9.5 4.5v15" />
          </>
        )
      case 'notes':
        return (
          <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 4.5h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2Z" />
            <path strokeLinecap="round" d="M9 9h6M9 12.5h6M9 16h3.5" />
          </>
        )
      case 'mindmap':
        return (
          <>
            <circle cx="5.5" cy="12" r="2.25" />
            <circle cx="18.5" cy="6.5" r="2.25" />
            <circle cx="18.5" cy="17.5" r="2.25" />
            <path strokeLinecap="round" d="M7.75 12h3.75c1.5 0 2-5.5 4.75-5.5M7.75 12h3.75c1.5 0 2 5.5 4.75 5.5" />
          </>
        )
      case 'exam':
        return (
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75M5.5 4.5h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2Z" />
        )
      case 'bookmark':
      case 'bookmark-filled':
        return (
          <path strokeLinecap="round" strokeLinejoin="round" d="M17.25 4.5H6.75a1.5 1.5 0 0 0-1.5 1.5v14.25l6.75-4.25 6.75 4.25V6a1.5 1.5 0 0 0-1.5-1.5Z" />
        )
      case 'more':
        return (
          <>
            <circle cx="6" cy="12" r="1.5" />
            <circle cx="12" cy="12" r="1.5" />
            <circle cx="18" cy="12" r="1.5" />
          </>
        )
      case 'mic':
        return (
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 18.75a5.5 5.5 0 0 0 5.5-5.5v-1.25m-5.5 6.75a5.5 5.5 0 0 1-5.5-5.5v-1.25m5.5 6.75V21m-3.25 0h6.5M12 15.25a2.75 2.75 0 0 1-2.75-2.75V6.25a2.75 2.75 0 1 1 5.5 0v6.25a2.75 2.75 0 0 1-2.75 2.75Z" />
        )
      case 'settings':
        return (
          <>
            <circle cx="12" cy="12" r="3" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c0 .69.4 1.31 1.02 1.59.16.07.33.11.51.11H21a2 2 0 1 1 0 4h-.09c-.69 0-1.31.4-1.51 1.02Z" />
          </>
        )
      case 'copy':
        return (
          <>
            <rect x="9" y="9" width="11" height="11" rx="2" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
          </>
        )
      case 'check':
        return <path strokeLinecap="round" strokeLinejoin="round" d="m5 12.5 4.5 4.5L19 7.5" />
      case 'volume':
        return (
          <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M11 5.5 6.5 9.25H3.75v5.5H6.5L11 18.5V5.5Z" />
            <path strokeLinecap="round" strokeLinejoin="round" d="M15.25 9.25a4.25 4.25 0 0 1 0 5.5m2.75-8a8 8 0 0 1 0 10.5" />
          </>
        )
      case 'stop':
        return <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
      case 'chevron-left':
        return <path strokeLinecap="round" strokeLinejoin="round" d="m14.5 6.5-5.5 5.5 5.5 5.5" />
      case 'chevron-right':
        return <path strokeLinecap="round" strokeLinejoin="round" d="m9.5 6.5 5.5 5.5-5.5 5.5" />
      case 'send':
        return <path strokeLinecap="round" strokeLinejoin="round" d="M12 19V5m0 0-5.5 5.5M12 5l5.5 5.5" />
      case 'upload':
        return <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 16.5v2.25A2 2 0 0 0 5.75 20.75h12.5a2 2 0 0 0 2-2V16.5M16.5 8 12 3.5m0 0L7.5 8M12 3.5v13" />
      case 'file':
        return (
          <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 14.5V11a3 3 0 0 0-3-3h-1.5a1 1 0 0 1-1-1V5.5a3 3 0 0 0-3-3H6.5A1.5 1.5 0 0 0 5 4v16a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 20v-5.5Z" />
            <path strokeLinecap="round" d="M8.5 13h7M8.5 16.5h4.5" />
          </>
        )
      case 'image':
        return (
          <>
            <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
            <circle cx="8.5" cy="9.5" r="1.25" />
            <path strokeLinecap="round" strokeLinejoin="round" d="m5.5 17 4.25-4.25a1.5 1.5 0 0 1 2.12 0L14.5 15.5l1.75-1.75a1.5 1.5 0 0 1 2.12 0L20.5 16" />
          </>
        )
      case 'camera':
        return (
          <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 8.5h2.25l1.5-2.25h7.5l1.5 2.25h2.25a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18v-8a1.5 1.5 0 0 1 1.5-1.5Z" />
            <circle cx="12" cy="13.5" r="3.25" />
          </>
        )
      case 'close':
      case 'x-mark':
        return <path strokeLinecap="round" strokeLinejoin="round" d="m6.5 6.5 11 11m0-11-11 11" />
      case 'alert':
        return <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 3.5h.01M10.29 4.5 2.5 18a1.8 1.8 0 0 0 1.56 2.7h15.88A1.8 1.8 0 0 0 21.5 18L13.71 4.5a1.98 1.98 0 0 0-3.42 0Z" />
      case 'refresh':
        return <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9m0-4.5V9h-4.5" />
      case 'plus':
        return <path strokeLinecap="round" d="M12 5v14M5 12h14" />
      case 'folder':
        return <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 6.5a2 2 0 0 1 2-2h3.75l2 2h7.25a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V6.5Z" />
      case 'arrow-down':
        return <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14m0 0-5.5-5.5M12 19l5.5-5.5" />
      case 'chat':
        return (
          <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 18.25 3.75 20.5v-4.25A7.75 7.75 0 0 1 11.5 4.5h1A7.75 7.75 0 0 1 20.25 12.25v.5A7.75 7.75 0 0 1 12.5 20.5h-5Z" />
            <path strokeLinecap="round" d="M8.5 11.5h7M8.5 14.5h4.5" />
          </>
        )
      case 'chevron-up':
        return <path strokeLinecap="round" strokeLinejoin="round" d="m6.5 14.5 5.5-5.5 5.5 5.5" />
      case 'chevron-down':
        return <path strokeLinecap="round" strokeLinejoin="round" d="m6.5 9.5 5.5 5.5 5.5-5.5" />
      case 'sliders':
        return (
          <>
            <path strokeLinecap="round" d="M4 7h9m4 0h3M4 12h3m4 0h9M4 17h11m4 0h1" />
            <circle cx="15" cy="7" r="2" />
            <circle cx="9" cy="12" r="2" />
            <circle cx="17" cy="17" r="2" />
          </>
        )
      case 'lock':
        return (
          <>
            <rect x="4.5" y="10.5" width="15" height="9.5" rx="2.5" />
            <path strokeLinecap="round" d="M8 10.5V7.75a4 4 0 1 1 8 0v2.75" />
            <circle cx="12" cy="15.25" r="1" fill="currentColor" stroke="none" />
          </>
        )
      case 'record':
        return <circle cx="12" cy="12" r="6" />
      case 'pause':
        return (
          <>
            <rect x="6.5" y="5.5" width="3.5" height="13" rx="1" />
            <rect x="14" y="5.5" width="3.5" height="13" rx="1" />
          </>
        )
      case 'play':
        return <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 5.5 18.5 12 7.5 18.5V5.5Z" />
      case 'eye':
        return (
          <>
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" />
            <circle cx="12" cy="12" r="2.75" />
          </>
        )
      case 'eye-off':
        return (
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.5 3.5 20.5 20.5M10.58 10.58a2.75 2.75 0 0 0 3.84 3.84M9.88 5.78A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.8 16.8 0 0 1-3.12 3.92M6.23 7.36A16.7 16.7 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.6 9.6 0 0 0 4.02-.86" />
        )
    }
  }

  return (
    <svg
      className={baseClass}
      viewBox="0 0 24 24"
      fill={isFillOnly || isBoth ? 'currentColor' : 'none'}
      stroke={isFillOnly ? undefined : 'currentColor'}
      strokeWidth={isFillOnly ? undefined : '1.5'}
      aria-hidden="true"
      {...rest}
    >
      {renderGlyph()}
    </svg>
  )
}
