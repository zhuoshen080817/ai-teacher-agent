import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * 返回引用永久稳定且始终调用最新闭包的回调，用于阻断高频状态刷新向 memo 子树传播。
 */
export function useStableCallback<Args extends unknown[], Result>(
  fn: (...args: Args) => Result,
): (...args: Args) => Result {
  const ref = useRef(fn)

  useLayoutEffect(() => {
    ref.current = fn
  })

  return useCallback((...args: Args) => ref.current(...args), [])
}
