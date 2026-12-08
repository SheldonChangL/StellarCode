// The oldest Node releases where node:sqlite works without a flag. Keep in step with
// package.json "engines" (^22.13.0 || >=23.4.0); a test checks that they agree.
// This module is loaded by bin/stellar.js before anything that needs node:sqlite, so it
// must stay plain: no node:sqlite, no newer syntax.
export const SUPPORTED_NODE = '22.13+ (or 23.4+)'

function parse(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version))
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null
}

export function isSupportedNode(version) {
  const v = parse(version)
  if (!v) return false
  const [major, minor] = v
  if (major === 22) return minor >= 13
  if (major === 23) return minor >= 4
  return major > 23
}

export function unsupportedNodeMessage(version) {
  return 'StellarCode needs Node.js ' + SUPPORTED_NODE + ', where the built-in node:sqlite module works without a flag.\n' +
    'This is Node.js ' + version + '. Upgrade Node.js (https://nodejs.org) and run the command again.'
}
