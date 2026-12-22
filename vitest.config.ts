import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Lane worktrees live under .claude/worktrees/ inside this checkout; never run their tests from here.
    // static/ui has its own package and test runner (L3).
    exclude: [...configDefaults.exclude, '.claude/**', 'static/ui/**'],
  },
})
