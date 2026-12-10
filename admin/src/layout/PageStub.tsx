import type { ReactNode } from 'react'

interface PageStubProps {
  title: string
  /** Что будет в разделе — одной-двумя фразами */
  about: string
  children?: ReactNode
}

/** Заготовка раздела: заголовок и пояснение, пока экран не сделан */
export function PageStub({ title, about, children }: PageStubProps) {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          <p className="muted">{about}</p>
        </div>
      </div>
      {children}
      <section className="card empty">
        <p>Раздел готовится. Здесь появится содержимое, как только экран будет сделан.</p>
      </section>
    </>
  )
}
