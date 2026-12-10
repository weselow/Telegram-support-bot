interface SectionStubProps {
  title: string
  about: string
}

/** Заготовка вкладки или шага мастера внутри общего заголовка */
export function SectionStub({ title, about }: SectionStubProps) {
  return (
    <section className="card stack" aria-label={title}>
      <h2>{title}</h2>
      <p className="muted">{about}</p>
      <p className="caption">Раздел готовится.</p>
    </section>
  )
}
