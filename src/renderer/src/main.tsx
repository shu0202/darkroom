import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'

// The same page also runs as the hidden render worker window (see src/main/renderWorker.ts)
if (location.hash === '#render-worker') {
  void import('./worker').then((m) => m.startRenderWorker())
} else {
  void import('./lib/tooltip').then((m) => m.startTooltips())
  void import('./App').then(({ default: App }) =>
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>
    )
  )
}
