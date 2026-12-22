import Button from '@atlaskit/button/new'
import { DEV_STATES, SCENARIOS, SCENARIO_LABELS, STATE_LABELS, SURFACE_LABELS } from '../data/devConfig'
import type { DevConfig } from '../data/devConfig'
import type { SurfaceId } from '../forge/context'

/** Shown only outside Forge: pick a surface, a state of architecture section 9, and a sample design. */
export function DevBar({ config, onChange }: { config: DevConfig; onChange: (c: DevConfig) => void }) {
  return (
    <div role="group" aria-label="Preview controls" className="cp-devbar">
      <span className="cp-devbar-label">Preview (fixtures, not Forge)</span>
      {(Object.keys(SURFACE_LABELS) as SurfaceId[]).map((s) => (
        <Button key={s} spacing="compact" appearance={config.surface === s ? 'primary' : 'default'} isSelected={config.surface === s} onClick={() => onChange({ ...config, surface: s })}>
          {SURFACE_LABELS[s]}
        </Button>
      ))}
      <label>
        State{' '}
        <select value={config.state} onChange={(e) => onChange({ ...config, state: e.target.value as DevConfig['state'] })}>
          {DEV_STATES.map((s) => (
            <option key={s} value={s}>
              {STATE_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Design{' '}
        <select value={config.scenario} onChange={(e) => onChange({ ...config, scenario: e.target.value as DevConfig['scenario'] })}>
          {SCENARIOS.map((s) => (
            <option key={s} value={s}>
              {SCENARIO_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
