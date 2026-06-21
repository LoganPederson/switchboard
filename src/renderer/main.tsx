import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { initDaemonClient } from './daemon-client'
import './styles/theme.css'

initDaemonClient()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
