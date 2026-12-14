import { useEffect, useState } from 'react'

export interface VisualViewportState {
  keyboardOffset: number
  viewportHeight: number
}

/**
 * 监听移动端系统软键盘对 visualViewport 的挤压，
 * 返回键盘底部遮挡偏移量与当前可视高度，保证底部输入框不被遮挡或顶飞。
 */
export function useVisualViewportInset(enabled: boolean): VisualViewportState {
  const [state, setState] = useState<VisualViewportState>({
    keyboardOffset: 0,
    viewportHeight: 0,
  })

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return
    }

    const vv = window.visualViewport
    if (!vv) {
      return
    }

    const update = () => {
      const viewportHeight = Math.round(vv.height)
      const keyboardOffset = Math.max(
        0,
        Math.round(window.innerHeight - vv.height - vv.offsetTop),
      )
      setState((prev) =>
        prev.keyboardOffset === keyboardOffset &&
        prev.viewportHeight === viewportHeight
          ? prev
          : { keyboardOffset, viewportHeight },
      )
    }

    update()
    vv.addEventListener('resize', update)
    vv.addEventListener('scroll', update)
    window.addEventListener('resize', update)

    return () => {
      vv.removeEventListener('resize', update)
      vv.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [enabled])

  if (!enabled) {
    return { keyboardOffset: 0, viewportHeight: 0 }
  }

  return state
}
