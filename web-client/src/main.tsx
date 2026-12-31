import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { isDemo } from './demo/mode'
import './index.css'
import './numo.css'
import './demo/demo.css'

if (isDemo) document.title = 'Numo — Interactive mail demo'
const App = import.meta.env.MODE === 'portfolio' || isDemo
  ? (await import('./demo/DemoApp')).default
  : (await import('./App')).default
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
