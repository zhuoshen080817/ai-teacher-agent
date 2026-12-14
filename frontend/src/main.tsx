import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import { registerSW } from 'virtual:pwa-register'
import './index.css'
import 'katex/dist/katex.min.css'
import App from './App.tsx'
import ErrorBoundary from './components/ErrorBoundary.tsx'

if (typeof window !== 'undefined' && 'caches' in window) {
  // 清理历史版本遗留的 api-cache，避免升级后仍残留旧接口缓存
  void window.caches.delete('api-cache')
}

registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        void registration.update()
      }
    })
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </MotionConfig>
  </StrictMode>,
)
