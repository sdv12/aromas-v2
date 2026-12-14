import { useEffect, useRef, useState } from 'react'

// Dispara `visible = true` la primera vez que el elemento entra al viewport.
// Una vez visible nunca vuelve a ocultar (ideal para scroll-reveal de una sola pasada).
export function useInView(threshold = 0.1) {
  const ref = useRef(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const obs = new IntersectionObserver(
      ([entry]) => { if (entry.isIntersecting) { setVisible(true); obs.unobserve(el) } },
      { threshold }
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [threshold])

  return [ref, visible]
}
