/** npm run engine:fingerprint [-- --compare [file]] [-- --write <file>]: see fingerprint.ts. */
import { readFileSync, writeFileSync } from 'node:fs'
import { compare, corpus, parse, REFERENCE, render, resultsOf } from './fingerprint'

const argv = process.argv.slice(2)
const after = (flag: string): string | undefined => {
  const v = argv[argv.indexOf(flag) + 1]
  return v === undefined || v.startsWith('--') ? undefined : v
}

const entries = resultsOf(corpus())
const text = render(entries)
const write = argv.includes('--write') ? after('--write') : undefined
if (argv.includes('--write') && !write) throw new Error('--write needs a file')
if (write) writeFileSync(write, text)

if (!argv.includes('--compare')) process.stdout.write(text)
else {
  const file = after('--compare') ?? REFERENCE
  const ref = parse(readFileSync(file, 'utf8'))
  const changes = compare(ref.entries, entries)
  console.log(`fingerprint now ${parse(text).total} (${entries.length} results); ${file}: ${ref.total ?? 'no total'} (${ref.entries.length} results)`)
  if (changes.length) {
    console.log(`${changes.length} result(s) differ:`)
    for (const c of changes) console.log(`  ${c}`)
    process.exitCode = 1
  } else console.log('same output')
}
