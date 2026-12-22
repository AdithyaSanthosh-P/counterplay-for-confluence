/// <reference lib="webworker" />
/** The engine in a same-origin module worker (ADR-011), so a long check never blocks the page. */
import { createEngine } from '@engine'
import { handle } from './protocol'
import type { EngineRequest } from './protocol'

const engine = createEngine()
self.onmessage = (e: MessageEvent<EngineRequest>) => self.postMessage(handle(engine, e.data))
