import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Each case builds a TypeScript program over fixture declarations, which is
  // slow on shared CI runners. Other packages in this repo use the same limit.
  test: { include: ['tests/**/*.test.ts'], testTimeout: 30000 },
})
