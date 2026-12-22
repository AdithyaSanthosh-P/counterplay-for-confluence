import { useMemo } from 'react'
import type { Model, TraceStep } from '@contract'
import { buildDiagram } from '../lib/diagram'
import type { Arrow } from '../lib/diagram'

const GUTTER = 72
const LANE_W = 250
const HEAD = 44
const ROW = 48
const TICK_ROW = 22

interface Props {
  model: Model
  steps: TraceStep[]
  /** How many steps have been played. Later steps are not drawn. */
  shown: number
  /** How many steps the diagram reserves room for, so its height, and the controls below it, stay put while it plays. */
  reserve?: number
  /** Playback is stopped at a decision: the current row takes a quiet warning tint. */
  atDecision?: boolean
}

export function TimeSpaceDiagram({ model, steps, shown, reserve, atDecision = false }: Props) {
  const d = useMemo(() => buildDiagram(model, steps), [model, steps])
  const laneX = (id: string) => GUTTER + LANE_W * (Math.max(0, d.lanes.findIndex((l) => l.id === id)) + 0.5)
  const width = GUTTER + LANE_W * d.lanes.length
  const rows = d.rows.slice(0, shown)
  const tops: number[] = []
  let y = HEAD
  for (const r of d.rows) {
    tops.push(y)
    y += r.isTick ? TICK_ROW : ROW
  }
  const mid = (i: number) => tops[i]! + (d.rows[i]!.isTick ? TICK_ROW : ROW) / 2
  const bottomOf = (n: number) => (n > 0 ? tops[n - 1]! + (d.rows[n - 1]!.isTick ? TICK_ROW : ROW) : HEAD)
  const bottom = bottomOf(rows.length)
  // The height covers every row up to the reserve, not just the rows shown: a growing diagram pushed the controls down each step.
  const height = Math.max(bottomOf(Math.min(d.rows.length, Math.max(reserve ?? 0, rows.length))) + 24, HEAD + 60)
  const current = shown - 1
  // The band is one element that moves with a transform: a fast step or a step back retargets it from where it is on screen.
  const bandH = current >= 0 && d.rows[current]!.isTick ? TICK_ROW : ROW
  const bandStyle = current >= 0 ? { transform: `translateY(${tops[current]}px) scaleY(${bandH / ROW})` } : undefined

  const arrow = (a: Arrow, k: number) => {
    if (a.fromRow >= shown) return null
    const resolved = a.toRow !== null && a.toRow < shown
    const fate = resolved ? a.fate : 'inflight'
    const x1 = laneX(a.fromLane)
    const y1 = mid(a.fromRow)
    const x2 = laneX(a.toLane)
    const y2 = resolved ? mid(a.toRow!) : Math.min(bottom - 4, y1 + ROW)
    const cls = `cp-arrow cp-arrow-${fate}${a.isCopy ? ' cp-arrow-copy' : ''}`
    const endX = fate === 'lost' ? x1 + (x2 - x1) * 0.62 : x2
    const endY = fate === 'lost' ? y1 + (y2 - y1) * 0.62 : y2
    // A lost message is labelled beside its X; every other arrow at its middle.
    const lx = fate === 'lost' ? endX : (x1 + x2) / 2
    const ly = fate === 'lost' ? endY + 24 : (y1 + y2) / 2 + 16
    const note = fate === 'lost' ? 'lost' : fate === 'ignored' ? 'ignored' : fate === 'inflight' ? 'in flight' : a.isCopy ? 'copy' : a.duplicated ? 'duplicated' : ''
    return (
      <g key={k} className={cls} data-fate={fate} data-type={a.type}>
        <line x1={x1} y1={y1} x2={endX} y2={endY} markerEnd={fate === 'delivered' || fate === 'inflight' ? 'url(#cp-head)' : undefined} />
        {fate === 'lost' && (
          <g className="cp-x" transform={`translate(${endX} ${endY})`}>
            <line x1={-7} y1={-7} x2={7} y2={7} />
            <line x1={-7} y1={7} x2={7} y2={-7} />
          </g>
        )}
        {fate === 'ignored' && <circle cx={endX} cy={endY} r={6} className="cp-ring" />}
        <text x={lx} y={ly} textAnchor="middle" className="cp-halo">
          {a.label}
          {note ? ` (${note})` : ''}
        </text>
      </g>
    )
  }

  const summary = `Time-space diagram, one lane per actor: ${d.lanes.map((l) => l.label).join(', ')}. Time runs downward. Read the step list for each step in words.`
  // In a narrow frame (the Jira panel) the diagram keeps at least 80% of its size, so its text stays readable, and scrolls sideways.
  return (
    <div className="cp-diagram-scroll">
      <svg role="img" aria-label={summary} viewBox={`0 0 ${width} ${height}`} width="100%" style={{ maxWidth: width, minWidth: Math.round(width * 0.8) }} className="cp-diagram">
        <defs>
          <marker id="cp-head" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto">
            <path d="M0 0 L10 5 L0 10 z" className="cp-head" />
          </marker>
        </defs>
        {d.lanes.map((l) => (
          <g key={l.id}>
            <text x={laneX(l.id)} y={24} textAnchor="middle" className="cp-lane-title">
              {l.label}
            </text>
            <line x1={laneX(l.id)} y1={HEAD - 8} x2={laneX(l.id)} y2={height - 8} className="cp-lifeline" />
          </g>
        ))}
        {current >= 0 && (
          <>
            <rect x={0} y={0} width={width} height={ROW} className="cp-band" style={bandStyle} />
            <rect x={0} y={0} width={width} height={ROW} className={atDecision ? 'cp-band-gate cp-band-gate-on' : 'cp-band-gate'} style={bandStyle} aria-hidden="true" />
          </>
        )}
        {rows.map((r) => (
          <g key={r.i} data-row={r.i} className={r.isTick ? 'cp-row cp-row-tick' : 'cp-row'}>
            {r.isTick ? (
              <>
                <line x1={GUTTER - 8} y1={mid(r.i)} x2={width} y2={mid(r.i)} className="cp-tickline" />
                <text x={GUTTER - 12} y={mid(r.i) + 4} textAnchor="end" className="cp-gutter">
                  {`tick ${r.at} → ${r.at + 1}`}
                </text>
              </>
            ) : (
              r.showClock && (
                <text x={GUTTER - 12} y={mid(r.i) + 4} textAnchor="end" className="cp-gutter">
                  {`tick ${r.at}`}
                </text>
              )
            )}
          </g>
        ))}
        {d.arrows.map(arrow)}
        {d.events
          .filter((e) => e.row < shown)
          .map((e) => (
            <g key={e.row} className={`cp-event${e.row === current ? ' cp-event-current' : ''}`}>
              <circle cx={laneX(e.lane)} cy={mid(e.row)} r={e.row === current ? 8 : 6} />
              <text x={laneX(e.lane) + 14} y={mid(e.row) + 4} className="cp-halo">
                {e.label}
              </text>
            </g>
          ))}
      </svg>
    </div>
  )
}
