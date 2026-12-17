#!/usr/bin/env node
// Lists the symbols IMPACT_PLAN.md may draw tasks from, with their affected files, using the
// target repository's own TypeScript compiler. Never runs StellarCode.
//
// Usage: node validation/v0.9/impact-candidates.mjs <repo-dir> <tsconfig> [--exclude DIR,DIR] [--out FILE]
// --exclude: no task is drawn from symbols defined under a DIR (its files can still be affected).
//
// 1. One program over the tracked production files. A workspace package imported by name is
//    mapped from its published dist types to its source, so references cross packages.
// 2. A first pass over every identifier counts referencing files per declaration (cheap).
// 3. Symbols near the 6-20 range are settled with the language service's findReferences.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'

const argv = process.argv.slice(2)
const outAt = argv.indexOf('--out')
const outFile = outAt >= 0 ? argv.splice(outAt, 2)[1] : null
const excludeAt = argv.indexOf('--exclude')
const excluded = excludeAt >= 0 ? argv.splice(excludeAt, 2)[1].split(',').map(dir => dir.replace(/\/?$/, '/')) : []
if (argv.length !== 2) { console.error('usage: impact-candidates.mjs <repo-dir> <tsconfig> [--exclude DIR,DIR] [--out FILE]'); process.exit(2) }
const root = fs.realpathSync(argv[0])
const ts = createRequire(path.join(root, 'package.json'))('typescript')

const MIN = 6, MAX = 20, DISTINCT = 1.5, SHARED = 2
const NOT_PRODUCTION = /(^|\/)(tests?|__tests__|__mocks__|e2e|specs?|fixtures?|__fixtures__|examples?|docs?|playgrounds?|benchmarks?|stories|integration|samples?|templates?|demos?|node_modules|dist|build|vendor|generated)(\/|$)|\.(test|spec|stories|bench|e2e|e2e-spec|test-d)\.|\.d\.[mc]?ts$/i

const tracked = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter(Boolean)
const production = tracked.filter(f => /\.(ts|tsx|mts|cts)$/.test(f) && !NOT_PRODUCTION.test(f))
const rel = file => path.relative(root, file).split(path.sep).join('/')
const isProduction = new Set(production)

// `@scope/pkg/sub` -> source, read from each workspace package's exports (dist/x.d.ts -> src/x.ts).
function workspacePaths() {
  const map = {}
  for (const file of tracked.filter(f => /(^|\/)package\.json$/.test(f) && f !== 'package.json')) {
    const dir = path.dirname(file), pkg = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'))
    if (!pkg.name) continue
    const entries = pkg.exports && typeof pkg.exports === 'object' ? pkg.exports : { '.': { types: pkg.types ?? pkg.typings } }
    for (const [sub, value] of Object.entries(entries)) {
      const types = typeof value === 'string' ? value : value?.types ?? value?.import?.types ?? value?.require?.types
      if (typeof types !== 'string' || !types.includes('dist/')) continue
      const stem = types.replace(/^\.\//, '').replace('dist/', 'src/').replace(/\.d\.[mc]?ts$/, '')
      const source = ['.ts', '.tsx', '.mts'].map(ext => path.join(dir, stem + ext)).find(p => fs.existsSync(path.join(root, p)))
      if (source) map[path.posix.join(pkg.name, sub)] = [path.join(root, source)]
    }
  }
  return map
}

const configFile = path.resolve(root, argv[1])
const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(configFile, ts.sys.readFile).config, ts.sys, path.dirname(configFile), undefined, configFile)
const own = Object.fromEntries(Object.entries(parsed.options.paths ?? {}).map(([k, v]) => [k, v.map(p => path.resolve(parsed.options.pathsBasePath ?? path.dirname(configFile), p))]))
const options = { ...parsed.options, paths: { ...workspacePaths(), ...own }, noEmit: true, composite: false, incremental: false, emitDeclarationOnly: false, declaration: false, rootDir: undefined, tsBuildInfoFile: undefined, jsx: parsed.options.jsx ?? ts.JsxEmit.ReactJSX, skipLibCheck: true }
const ambient = tracked.filter(f => /\.d\.ts$/.test(f) && !/(^|\/)(tests?|fixtures?|dist|examples?|playground)\//.test(f))
const rootNames = [...production, ...ambient].map(f => path.join(root, f))
const host = {
  getScriptFileNames: () => rootNames, getScriptVersion: () => '1', getCurrentDirectory: () => root, getCompilationSettings: () => options,
  getScriptSnapshot: f => fs.existsSync(f) ? ts.ScriptSnapshot.fromString(fs.readFileSync(f, 'utf8')) : undefined,
  getDefaultLibFileName: o => ts.getDefaultLibFilePath(o), fileExists: ts.sys.fileExists, readFile: ts.sys.readFile,
  readDirectory: ts.sys.readDirectory, directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories, realpath: ts.sys.realpath
}
const service = ts.createLanguageService(host)
const program = service.getProgram(), checker = program.getTypeChecker()
const sources = production.map(f => program.getSourceFile(path.join(root, f))).filter(Boolean)

const exported = node => (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0
const declarations = new Map()
const add = (node, kind, label) => { if (node.name && ts.isIdentifier(node.name)) declarations.set(node, { name: node.name.text, label: label ?? node.name.text, kind, file: rel(node.getSourceFile().fileName), pos: node.name.getStart() }) }
for (const sf of sources) {
  // `export { a }` and `export default a` count as exported too.
  const symbol = checker.getSymbolAtLocation(sf)
  const viaModule = new Set(symbol ? checker.getExportsOfModule(symbol).flatMap(s => (s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s).declarations ?? []) : [])
  const isOut = node => exported(node) || viaModule.has(node)
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && isOut(st)) add(st, 'function')
    else if ((ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) && isOut(st)) add(st, 'type')
    else if (ts.isClassDeclaration(st) && isOut(st)) {
      add(st, 'class')
      for (const m of st.members) if (ts.isMethodDeclaration(m) && !(ts.getCombinedModifierFlags(m) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))) add(m, 'method', `${st.name?.text}.${m.name.getText()}`)
    } else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) && isOut(d)) add(d, 'function')
    }
  }
}

// First pass: files per declaration, and files per identifier text.
const uses = new Map(), words = new Map()
for (const sf of sources) {
  const file = rel(sf.fileName)
  for (const word of new Set(sf.text.match(/[A-Za-z_$][\w$]*/g) ?? [])) words.set(word, (words.get(word) ?? 0) + 1)
  const visit = node => {
    if (ts.isIdentifier(node)) {
      let s = checker.getSymbolAtLocation(node)
      if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s)
      for (const d of s?.declarations ?? []) if (declarations.has(d)) { let set = uses.get(d); if (!set) uses.set(d, set = new Set()); set.add(file) }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
}

const identifierAt = (sf, pos) => { let found = null; const go = n => { if (pos >= n.getStart(sf) && pos < n.end) { found = n; ts.forEachChild(n, go) } }; go(sf); return found }
const inModuleSyntax = node => { for (let n = node; n; n = n.parent) { if (ts.isExportSpecifier(n) || ts.isExportDeclaration(n)) return 'export'; if (ts.isImportDeclaration(n)) return 'import'; if (ts.isStatement(n)) return null } return null }

const candidates = []
for (const [node, info] of declarations) {
  if (excluded.some(dir => info.file.startsWith(dir))) continue
  const rough = [...(uses.get(node) ?? [])].filter(f => f !== info.file).length
  if (rough < MIN / 2 || rough > MAX * 1.5) continue
  const perFile = new Map()
  for (const group of service.findReferences(path.join(root, info.file), info.pos) ?? []) for (const ref of group.references) {
    const file = rel(ref.fileName)
    if (file === info.file || !isProduction.has(file)) continue
    const at = inModuleSyntax(identifierAt(program.getSourceFile(ref.fileName), ref.textSpan.start))
    perFile.set(file, (perFile.get(file) ?? false) || at === null)
  }
  const affected = [...perFile].filter(([, used]) => used).map(([f]) => f).sort()
  if (affected.length < MIN || affected.length > MAX) continue
  const ratio = (words.get(info.name) ?? 0) / (affected.length + 1)
  candidates.push({ ...info, affectedFiles: affected, ignoredReexports: [...perFile].filter(([, used]) => !used).map(([f]) => f).sort(), nameRatio: Number(ratio.toFixed(2)), stratum: ratio <= DISTINCT ? 'distinct' : ratio >= SHARED ? 'shared' : null })
}

const count = (key, list) => list.reduce((o, c) => { o[c[key]] = (o[c[key]] ?? 0) + 1; return o }, {})
const unresolved = sources.flatMap(sf => program.getSemanticDiagnostics(sf)).filter(d => d.code === 2307 || d.code === 2792)
const summary = {
  repository: path.basename(root), commit: execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), typescript: ts.version, excluded,
  productionFiles: production.length, exportedSymbols: declarations.size, unresolvedImports: unresolved.length, candidates: candidates.length,
  strata: { distinct: candidates.filter(c => c.stratum === 'distinct').length, shared: candidates.filter(c => c.stratum === 'shared').length, between: candidates.filter(c => !c.stratum).length },
  sharedKinds: count('kind', candidates.filter(c => c.stratum === 'shared')), distinctKinds: count('kind', candidates.filter(c => c.stratum === 'distinct')),
  sharedDefiningFiles: new Set(candidates.filter(c => c.stratum === 'shared').map(c => c.file)).size
}
if (outFile) fs.writeFileSync(outFile, JSON.stringify({ summary, candidates }, null, 2) + '\n')
console.log(JSON.stringify(summary, null, 2))
