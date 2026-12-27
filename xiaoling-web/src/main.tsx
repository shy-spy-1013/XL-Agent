import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { startSession } from './session.ts'
import { useChatStore } from './store/chat-store.ts'
import './styles.css'
import 'highlight.js/styles/github.css'
import './ui/surfaces.css'

const container = document.getElementById('root')
if (container === null) throw new Error('#root 不存在：index.html 被改坏了')

;(window as unknown as { __wp13ChatStore?: typeof useChatStore }).__wp13ChatStore = useChatStore

startSession()

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
