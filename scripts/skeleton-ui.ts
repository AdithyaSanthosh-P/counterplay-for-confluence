// T-010 only: writes a placeholder static/ui/dist (git-ignored) so the skeleton can deploy before
// L3's UI (T-120) merges. Once static/ui has its own build, that build replaces this script.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'

const dist = new URL('../static/ui/dist/', import.meta.url)
mkdirSync(new URL('prompts/', dist), { recursive: true })
writeFileSync(
  new URL('index.html', dist),
  '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title>Counterplay</title></head>\n' +
    '<body><p>Counterplay skeleton: this surface is a placeholder.</p></body></html>\n',
)
copyFileSync(new URL('../static/ui/public/prompts/agent.txt', import.meta.url), new URL('prompts/agent.txt', dist))
console.log('wrote static/ui/dist (placeholder)')
