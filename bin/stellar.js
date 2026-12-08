#!/usr/bin/env node

// Node 22 still labels node:sqlite as experimental. StellarCode intentionally targets
// Node 22.13+ (node:sqlite without a flag; see package.json engines) and exercises SQLite through its test suite, so hide only this one noisy
// runtime warning from the end-user CLI while preserving every other warning.
const originalEmitWarning = process.emitWarning.bind(process)
process.emitWarning = (warning, ...args) => {
  const message = typeof warning === 'string' ? warning : warning?.message ?? ''
  const type = typeof args[0] === 'string' ? args[0] : args[0]?.type
  if ((type === 'ExperimentalWarning' || warning?.name === 'ExperimentalWarning') && message.includes('SQLite is an experimental feature')) return
  return originalEmitWarning(warning, ...args)
}

// Check the runtime before loading anything that imports node:sqlite: on an older Node the
// import fails with an internal stack trace instead of a message the user can act on.
const { isSupportedNode, unsupportedNodeMessage } = await import('../src/core/node-version.js')
if (!isSupportedNode(process.version)) {
  console.error(unsupportedNodeMessage(process.version))
  process.exit(1)
}

await import('../src/cli.js')
