import { useEffect, useRef, useState } from 'react'
import { reducedMotion } from '../lib/motion'

const COUNT = /([\d,]+)( states explored)/
const DURATION = 400
const read = (text: string) => {
  const m = COUNT.exec(text)
  return m ? Number(m[1]!.replace(/,/g, '')) : null
}
const nextFrame = (f: FrameRequestCallback) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(f) : (setTimeout(() => f(performance.now()), 16) as unknown as number))
const cancelFrame = (id: number) => (typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : clearTimeout(id))

/**
 * A bounds line whose "N states explored" counts to its new value when a check reruns (T-UI-MOTION), so the change is seen
 * rather than swapped. The first paint and reduced motion show the number at once. The text is the engine's number throughout:
 * only the in-between frames are interpolated, and the last frame is exactly the value given.
 */
export function CountUp({ text }: { text: string }) {
  const target = read(text)
  const [shown, setShown] = useState(target)
  const from = useRef(target)
  useEffect(() => {
    if (target === null || from.current === null || from.current === target || reducedMotion()) {
      from.current = target
      setShown(target)
      return
    }
    const start = from.current
    let t0: number | null = null
    let id = 0
    const tick = (now: number) => {
      t0 ??= now
      const p = Math.min(1, (now - t0) / DURATION)
      const eased = 1 - (1 - p) ** 3
      const value = p === 1 ? target : Math.round(start + (target - start) * eased)
      from.current = value
      setShown(value)
      if (p < 1) id = nextFrame(tick)
    }
    id = nextFrame(tick)
    return () => cancelFrame(id)
  }, [target])
  if (target === null || shown === null) return <>{text}</>
  return <>{text.replace(COUNT, `${shown.toLocaleString()}$2`)}</>
}
