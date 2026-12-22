import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

/**
 * Dark mode (coord's dark audit, 18 Dec): the theme never reached the site before 3.18.0, so nobody had seen the app dark.
 * Every colour must come from an Atlassian design token. A raw colour is allowed only as the light fallback inside
 * var(--ds-<token>, <fallback>), and the token must be a real one, or the fallback is the only colour that ever shows.
 */
const SRC = resolve(__dirname, '../src')
const require = createRequire(import.meta.url)
const tokenFile = join(dirname(require.resolve('@atlaskit/tokens/package.json')), 'dist/cjs/artifacts/token-names.js')
const TOKENS = new Set(readFileSync(tokenFile, 'utf8').match(/--ds-[a-z0-9-]+/g) ?? [])

/** Raw colours that are truly needed, as "file: literal". None so far. */
const ALLOWED: string[] = []

const RAW = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g
const NAMED = /\b(?:white|black|red|green|blue|gr[ae]y|orange|yellow|purple|pink|navy|silver)\b/i
const CSS_COLOUR_PROP = /^\s*(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|fill|stroke|outline(?:-color)?|box-shadow|accent-color|caret-color|text-decoration-color)\s*:\s*([^;]*)/
const STYLE_COLOUR_PROP = /\b(?:color|background(?:Color)?|border(?:Top|Right|Bottom|Left)?(?:Color)?|fill|stroke|outline(?:Color)?|boxShadow)\s*:\s*['"`](?!var\(--)([^'"`]*)['"`]/g
const SVG_PAINT_ATTR = /\b(?:fill|stroke|stopColor|stop-color)=\{?['"]([^'"]*)['"]/g

/** The line with every var(--ds-…, fallback) taken out, fallbacks (and their own parentheses) included. */
function withoutTokenFallbacks(line: string): string {
  let out = ''
  let i = 0
  while (i < line.length) {
    const at = line.indexOf('var(--ds-', i)
    if (at < 0) return out + line.slice(i)
    out += line.slice(i, at)
    let depth = 0
    let j = at
    for (; j < line.length; j++) {
      if (line[j] === '(') depth++
      else if (line[j] === ')' && --depth === 0) break
    }
    i = j + 1
  }
  return out
}

/** Problems in one file's text, one line each. */
function colourProblems(file: string, text: string): string[] {
  const css = file.endsWith('.css')
  const out: string[] = []
  text.split('\n').forEach((line, n) => {
    const where = `${file}:${n + 1}`
    const code = line.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '')
    for (const name of code.match(/--ds-[a-z0-9-]+/g) ?? []) if (!TOKENS.has(name)) out.push(`${where} unknown token ${name}`)
    for (const m of withoutTokenFallbacks(code).match(RAW) ?? []) if (!ALLOWED.includes(`${file}: ${m}`)) out.push(`${where} raw colour ${m}`)
    if (css) {
      const prop = code.match(CSS_COLOUR_PROP)
      if (prop && NAMED.test(withoutTokenFallbacks(prop[1]!))) out.push(`${where} named colour in ${prop[0].trim()}`)
    } else {
      for (const m of code.matchAll(STYLE_COLOUR_PROP)) if (!/^(?:inherit|currentColor|transparent|none)$/.test(m[1]!)) out.push(`${where} style colour ${m[0]}`)
      for (const m of code.matchAll(SVG_PAINT_ATTR)) if (!/^(?:none|currentColor)$/.test(m[1]!)) out.push(`${where} paint ${m[0]}`)
    }
  })
  return out
}

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : /\.(?:tsx?|css)$/.test(f) ? [p] : []
  })

describe('colours come from design tokens (dark audit)', () => {
  it('the token list was read', () => {
    expect(TOKENS.has('--ds-text')).toBe(true)
    expect(TOKENS.size).toBeGreaterThan(100)
  })

  it('catches each way a colour can bypass the tokens', () => {
    expect(colourProblems('a.css', '  color: #172b4d;')).toEqual(['a.css:1 raw colour #172b4d'])
    expect(colourProblems('a.css', '  background: rgba(0, 0, 0, 0.5);')).toEqual(['a.css:1 raw colour rgba('])
    expect(colourProblems('a.css', '  border-color: white;')).toEqual(['a.css:1 named colour in border-color: white'])
    expect(colourProblems('a.css', '  color: var(--ds-text-nope, #172b4d);')).toEqual(['a.css:1 unknown token --ds-text-nope'])
    expect(colourProblems('a.tsx', "<div style={{ color: 'red' }} />")).toEqual(["a.tsx:1 style colour color: 'red'"])
    expect(colourProblems('a.tsx', '<circle fill="#fff" />')).toEqual(['a.tsx:1 raw colour #fff', 'a.tsx:1 paint fill="#fff"'])
    expect(colourProblems('a.tsx', "const c = 'hsl(0 0% 0%)'")).toEqual(['a.tsx:1 raw colour hsl('])
  })

  it('lets through a real token with its light fallback, and the colour-free keywords', () => {
    expect(colourProblems('a.css', '  --cp-text: var(--ds-text, #172b4d);')).toEqual([])
    expect(colourProblems('a.css', '  box-shadow: var(--ds-shadow-raised, 0 1px 1px rgba(9, 30, 66, 0.25));')).toEqual([])
    expect(colourProblems('a.css', '  color: inherit;')).toEqual([])
    expect(colourProblems('a.tsx', '<path fill="none" stroke="currentColor" />')).toEqual([])
    expect(colourProblems('a.tsx', "<div style={{ color: 'var(--cp-text)' }} />")).toEqual([])
  })

  it('static/ui/src has no colour outside the tokens', () => {
    const problems = files(SRC).flatMap((p) => colourProblems(relative(SRC, p).replace(/\\/g, '/'), readFileSync(p, 'utf8')))
    expect(problems).toEqual([])
  })
})
