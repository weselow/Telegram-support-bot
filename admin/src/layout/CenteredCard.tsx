import type { ReactNode } from 'react'
import { Brand } from './Brand'

/** Экран по центру: вход, ожидание заявки, сбой при открытии кабинета */
export function CenteredCard({ children }: { children: ReactNode }) {
  return (
    <div className="auth">
      <main className="auth-card">
        <Brand />
        <div className="stack">{children}</div>
      </main>
    </div>
  )
}
