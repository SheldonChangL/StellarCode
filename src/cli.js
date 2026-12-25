#!/usr/bin/env node
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { initializeProject } from './core/project.js'
import { DEFAULT_CONTEXT_BYTES } from './core/constants.js'
import { openProjectStore, projectMeta } from './storage/project-store.js'
import { syncProject } from './indexer/sync.js'
import { resolveProject } from './core/runtime.js'
import { resolveAnyProject } from './core/global-runtime.js'
import { searchProject, fileDetail, related, impact, contextForTask, symbolLookup, architectureOverview, sourceExcerpt } from './query/query-service.js'
import { createWebServer } from './web/server.js'
import { createGlobalWebServer } from './web/global-server.js'
import { startMcpServer } from './mcp/server.js'
import { VERSION_LABEL } from './core/version.js'
import { benchmarkReport, writeBenchmarkReport, MIN_REPETITIONS } from './benchmark/report.js'
import { initBenchmarkConfig, benchmarkConfigPath } from './benchmark/tasks.js'
import { runBenchmark, benchmarkDoctor } from './benchmark/runner.js'
import { writeComparison } from './benchmark/generalization-report.js'
import { writeDeliveryReport } from './benchmark/delivery-report.js'
import { writeSemanticDiagnostics } from './benchmark/semantic-diagnostics.js'
import { writeSemanticReport } from './benchmark/semantic-report.js'
import { runLocalLatency } from './benchmark/latency.js'
import { lintTaskSet } from './benchmark/tasklint.js'
import { decomposeDiagnosticDirectory } from './benchmark/campaign.js'
import { readJsonl } from './benchmark/report.js'
import { resolvePortablePath } from './benchmark/portable-path.js'
import { installAgentRule, AGENT_RULE } from './core/agent-rule.js'
import { preflight, claudeHookOutput, installClaudeHook, CLAUDE_HOOK_MAX_CHARS, claudeHookGuidance } from './core/preflight.js'
import { appDirectories } from './platform/paths.js'
import { projectSummaries, removeRegisteredProject, garbageCollect, reconcileProjects } from './storage/registry.js'
import { StellarError } from './core/errors.js'
import { traceCliResult } from './core/benchmark-trace.js'

const USAGE = `  stellar init [path] [--dry-run] [--install-agent-rule] [--install-hook]
  stellar projects [--json]
  stellar ui [--port 7432]
  stellar scan [path] [--json]
  stellar sync [path] [--json]
  stellar status [path] [--project NAME_OR_ID] [--json]
  stellar search <query> [path] [--project NAME_OR_ID] [--json]
  stellar find <query> [path] [--project NAME_OR_ID] [--json]  # alias
  stellar file <relative-path> [project-path] [--project NAME_OR_ID] [--json]
  stellar symbol <query> [project-path] [--project NAME_OR_ID] [--json]
  stellar related <path-or-symbol> [project-path] [--project NAME_OR_ID] [--json]
  stellar impact <path|path#Symbol|Symbol> [project-path] [--project NAME_OR_ID] [--depth N] [--json]   # users of a symbol, or of every symbol in a file
  stellar context <task> [project-path] [--compact] [--with-source] [--max-files N] [--max-lines N] [--max-bytes N] [--project NAME_OR_ID] [--json]
  stellar preflight <task> [project-path] [--claude] [--guidance full|brief] [--gate strict|any] [--json]   # the context a first turn would ask for
  stellar preflight --hook [--guidance full|brief] [--gate strict|any] [--session-hints off|on]    # Claude Code UserPromptSubmit hook (JSON on stdin); hints are off by default
  stellar source <relative-path> [project-path] [--project NAME_OR_ID] [--lines START:END] [--json]
  stellar architecture [project-path] [--project NAME_OR_ID] [--json]
  stellar remove <project> [--purge] [--json]
  stellar gc [--purge-orphaned] [--json]
  stellar mcp [project-path]
  stellar serve [project-path] [--port 7432]  # legacy single-project when path is supplied; otherwise global UI
  stellar agent-rule
  stellar benchmark init [project-path] [--force]
  stellar benchmark doctor [--agent claude|codex|all] [--json]
  stellar benchmark run [project-path] --agent claude|codex [--mode both|delivery|baseline,stellar,stellar-lexical,pull,prefetch,prefetch-contract] [--task-ids ID,...] [--model MODEL] [--repeat N] [--limit N] [--tasks FILE] [--out DIR] [--keep-worktree-on-failure] [--follow-up] [--seed SEED] [--prompt-style default|list-users] [--exploratory] [--json]   # --repeat defaults to 3; fewer needs --exploratory and cannot pass acceptance
  stellar benchmark report <baseline.jsonl> <stellar.jsonl> [--html FILE] [--json-out FILE]
  stellar benchmark compare [NAME=]<report.json>... [--html FILE] [--json-out FILE]
  stellar benchmark delivery-report [NAME=]<run-dir>... [--json-out FILE]
  stellar benchmark semantic-slice [project-path] --tasks FILE [--json-out FILE]
  stellar benchmark semantic-report [NAME=]<run-dir>... [--json-out FILE] [--md FILE]
  stellar benchmark latency [project-path] --tasks FILE [--repeat N] [--json-out FILE]
  stellar benchmark lint-tasks <tasks.json> [--repo PATH] [--commit REV] [--json]
  stellar benchmark first-relevant <run-dir> [--json-out FILE]`

function help() {
  console.log(`${VERSION_LABEL}\n\nUsage:\n${USAGE}\n\nGlobal v0.5 workflow:\n  Run 'stellar init' once per repo. Then run 'stellar ui' from anywhere.\n`)
}

// Usage lines for one command (and an optional sub-command such as `benchmark run`).
// Matching is on the words right after `stellar`, so `search` does not pick up `find`.
function commandUsage(command, sub) {
  const lines = USAGE.split('\n')
  const matches = words => lines.filter(line => {
    const [, ...rest] = line.trim().split(/\s+/)
    return words.every((w, i) => rest[i] === w)
  })
  if (sub && !sub.startsWith('-')) {
    const subLines = matches([command, sub])
    if (subLines.length) return subLines
  }
  return matches([command])
}

function hasFlag(args, flag) { return args.includes(flag) }
function flagValue(args, flag, fallback) { const i=args.indexOf(flag); return i>=0 && args[i+1] ? args[i+1] : fallback }
function positional(args) { const out=[]; for(let i=0;i<args.length;i++){if(args[i].startsWith('--')){if(!['--json','--dry-run','--install-agent-rule','--install-hook','--hook','--claude','--purge','--purge-orphaned','--force','--keep-worktree-on-failure','--follow-up','--compact','--with-source','--exploratory'].includes(args[i]))i++;continue}out.push(args[i])} return out }
function print(value, json = false, dense = false) {
  traceCliResult(process.argv[2], process.argv.slice(3), value)
  if (json && dense) console.log(JSON.stringify(value))
  else if (json) console.log(JSON.stringify(value, null, 2))
  else if (typeof value === 'string') console.log(value)
  else console.log(JSON.stringify(value, null, 2))
}
function projectReference(args, fallback) { return flagValue(args, '--project', fallback) }

async function cmdInit(args) {
  const pos = positional(args)
  const root = path.resolve(pos[0] ?? process.cwd())
  const dryRun = hasFlag(args, '--dry-run')
  const result = await initializeProject(root, { dryRun })
  if (dryRun) {
    console.log(`Dry run: would initialize ${root}\nProject ID: ${result.metadata.projectId}\nNo files were written.`)
    return
  }
  const { db, registration } = await openProjectStore(root, result.metadata)
  db.close()
  let rules=[]
  // The hook attaches context to a prompt; the agent rule tells the agent what that block is.
  if (hasFlag(args, '--install-agent-rule') || hasFlag(args, '--install-hook')) rules = await installAgentRule(root, { ensure: hasFlag(args, '--install-hook') ? 'CLAUDE.md' : null })
  const hook = hasFlag(args, '--install-hook') ? await installClaudeHook(root) : null
  console.log(`${result.created ? 'Initialized' : 'Already initialized'} StellarCode project\nProject: ${root}\nProject ID: ${result.metadata.projectId}\nIndex DB: ${registration.db_path}${rules.length?`\nAgent rule: ${rules.join(', ')}`:''}${hook?`\nClaude Code hook: ${hook.file}${hook.installed?'':' (already present)'}`:''}`)
}

async function cmdProjects(args) {
  if(process.env.STELLAR_BENCH_INDEX_FILE) {
    const {root,metadata}=await resolveProject()
    const {db,registration}=await openProjectStore(root,metadata)
    const meta=projectMeta(db);db.close()
    return print([{projectId:metadata.projectId,path:root,dbPath:registration.db_path,lastIndexedHead:meta.last_indexed_head,readOnly:true}],hasFlag(args,'--json'))
  }
  const rows = await projectSummaries()
  if (hasFlag(args,'--json')) return print(rows,true)
  if (!rows.length) return console.log('No StellarCode projects registered. Run `stellar init` inside a repository.')
  const nameWidth = Math.min(28, Math.max(4, ...rows.map(r=>r.name.length)))
  console.log(`${'NAME'.padEnd(nameWidth)}  STATUS     FILES  LAST INDEXED  PATH`)
  for (const row of rows) {
    const when = row.lastIndexedAt ? new Date(row.lastIndexedAt).toLocaleString() : 'never'
    console.log(`${row.name.slice(0,nameWidth).padEnd(nameWidth)}  ${row.status.padEnd(10)} ${String(row.counts.files).padStart(5)}  ${when.padEnd(18)} ${row.path}`)
  }
}

async function cmdStatus(args) {
  const pos = positional(args)
  const ref = projectReference(args, pos[0] ?? process.cwd())
  const { root, metadata } = await resolveAnyProject(ref)
  const { db, registration } = await openProjectStore(root, metadata)
  const meta = projectMeta(db)
  const counts = {
    files: db.prepare('SELECT COUNT(*) c FROM files').get().c,
    symbols: db.prepare('SELECT COUNT(*) c FROM symbols').get().c,
    edges: db.prepare('SELECT COUNT(*) c FROM edges').get().c,
    warnings: db.prepare('SELECT COUNT(*) c FROM index_warnings').get().c
  }
  db.close()
  const result = { root, projectId:metadata.projectId, graphVersion:meta.graph_version, lastIndexedHead:meta.last_indexed_head, dbPath:registration.db_path, counts, appDirectories:appDirectories() }
  print(result, hasFlag(args,'--json'))
}

async function queryRoot(args, fallback) {
  const ref = projectReference(args, fallback)
  return (await resolveAnyProject(ref)).root
}

async function main() {
  const [, , command, ...args] = process.argv
  if (!command || ['help','--help','-h'].includes(command)) return help()
  if (command === '--version' || command === '-v') return console.log(VERSION_LABEL)
  // `stellar <command> --help` must only explain the command, never run it (`init --help`
  // used to initialize the current directory).
  if (args.includes('--help') || args.includes('-h')) {
    const lines = commandUsage(command, args[0])
    if (lines.length) return console.log(`Usage:\n${lines.join('\n')}`)
  }
  if (command === 'init') return cmdInit(args)
  if (command === 'projects') return cmdProjects(args)
  if (command === 'ui') {
    await reconcileProjects()
    const {server,url}=await createGlobalWebServer({port:Number(flagValue(args,'--port',7432))})
    console.log(`✦ StellarCode Global\n${url}\nAll registered projects are available from this one service.\nPress Ctrl+C to stop.`)
    const stop=()=>server.close(()=>process.exit(0));process.on('SIGINT',stop);process.on('SIGTERM',stop)
    return
  }
  if (command === 'scan' || command === 'sync') {
    const pos=positional(args)
    const root = await queryRoot(args, pos[0] ?? process.cwd())
    const result = await syncProject(root, { force: command === 'scan' })
    return print(result, hasFlag(args,'--json'))
  }
  if (command === 'status') return cmdStatus(args)
  if (command === 'find' || command === 'search') {
    const pos=positional(args); if(!pos[0])throw new StellarError(`${command} requires a query`,'USAGE',2)
    const root=await queryRoot(args,pos[1]??process.cwd())
    return print(await searchProject(root,pos[0],{limit:10}),hasFlag(args,'--json'))
  }
  if (command === 'file') {
    const pos=positional(args); if(!pos[0])throw new StellarError('file requires a project-relative path','USAGE',2)
    const root=await queryRoot(args,pos[1]??process.cwd())
    return print(await fileDetail(root,pos[0]),hasFlag(args,'--json'))
  }
  if (command === 'symbol') {
    const pos=positional(args); if(!pos[0])throw new StellarError('symbol requires a query','USAGE',2)
    const root=await queryRoot(args,pos[1]??process.cwd())
    return print(await symbolLookup(root,pos[0]),hasFlag(args,'--json'))
  }
  if (command === 'related') {
    const pos=positional(args); if(!pos[0])throw new StellarError('related requires a target','USAGE',2)
    const root=await queryRoot(args,pos[1]??process.cwd())
    return print(await related(root,pos[0]),hasFlag(args,'--json'))
  }
  if (command === 'impact') {
    const pos=positional(args); if(!pos[0])throw new StellarError('impact requires a target','USAGE',2)
    const root=await queryRoot(args,pos[1]??process.cwd())
    return print(await impact(root,pos[0],{depth:Number(flagValue(args,'--depth',3))}),hasFlag(args,'--json'))
  }
  if (command === 'context') {
    const pos=positional(args); if(!pos[0])throw new StellarError('context requires a task string','USAGE',2)
    const root=await queryRoot(args,pos[1]??process.cwd())
    return print(await contextForTask(root,pos[0],{compact:hasFlag(args,'--compact'),depth:Number(flagValue(args,'--depth',0)),maxFiles:Number(flagValue(args,'--max-files',3)),maxLines:Number(flagValue(args,'--max-lines',300)),maxBytes:Number(flagValue(args,'--max-bytes',DEFAULT_CONTEXT_BYTES)),withSource:hasFlag(args,'--with-source')}),hasFlag(args,'--json'),hasFlag(args,'--compact'))
  }
  if (command === 'preflight') {
    if (hasFlag(args, '--hook')) {
      // A hook must never block or break the user's prompt: any failure attaches nothing.
      try {
        let input = ''
        for await (const chunk of process.stdin) input += chunk
        const event = JSON.parse(input)
        process.stdout.write(claudeHookOutput(await preflight({ cwd: event.cwd ?? process.cwd(), prompt: event.prompt, sessionId: event.session_id ?? null, transcriptPath: event.transcript_path ?? null, sessionHints: flagValue(args,'--session-hints','off') === 'on', maxChars: CLAUDE_HOOK_MAX_CHARS, guidance: claudeHookGuidance(flagValue(args,'--guidance','full')), strict: flagValue(args,'--gate','strict') !== 'any' })))
      } catch {}
      return
    }
    const pos=positional(args); if(!pos[0])throw new StellarError('preflight requires a task string, or --hook','USAGE',2)
    // --claude: exactly what the Claude Code hook would attach (character limit, guidance, strict gate).
    const result=await preflight({ cwd: path.resolve(pos[1]??process.cwd()), prompt: pos[0], ...(hasFlag(args,'--claude') ? { maxChars: CLAUDE_HOOK_MAX_CHARS, guidance: claudeHookGuidance(flagValue(args,'--guidance','full')), strict: flagValue(args,'--gate','strict') !== 'any' } : {}) })
    return hasFlag(args,'--json') ? print(result,true) : console.log(result.deliver ? result.text : `No context attached: ${result.reason}`)
  }
  if (command === 'source') {
    const pos=positional(args); if(!pos[0])throw new StellarError('source requires a project-relative path','USAGE',2)
    const root=await queryRoot(args,pos[1]??process.cwd())
    const result=await sourceExcerpt(root,pos[0],{lines:flagValue(args,'--lines',undefined)})
    if(!result)throw new StellarError(`Indexed source file not found: ${pos[0]}`,'SOURCE_NOT_FOUND',2)
    return print(result,hasFlag(args,'--json'))
  }
  if (command === 'architecture') {
    const pos=positional(args);const root=await queryRoot(args,pos[0]??process.cwd())
    return print(await architectureOverview(root),hasFlag(args,'--json'))
  }
  if (command === 'remove') {
    const pos=positional(args);if(!pos[0])throw new StellarError('remove requires a project name or UUID','USAGE',2)
    return print(await removeRegisteredProject(pos[0],{purge:hasFlag(args,'--purge')}),hasFlag(args,'--json'))
  }
  if (command === 'gc') return print(await garbageCollect({purgeOrphaned:hasFlag(args,'--purge-orphaned')}),hasFlag(args,'--json'))
  if (command === 'serve') {
    const pos=positional(args)
    if (!pos[0]) {
      const {server,url}=await createGlobalWebServer({port:Number(flagValue(args,'--port',7432))})
      console.log(`✦ StellarCode Global\n${url}\nPress Ctrl+C to stop.`)
      const stop=()=>server.close(()=>process.exit(0));process.on('SIGINT',stop);process.on('SIGTERM',stop)
      return
    }
    const root=(await resolveProject(pos[0])).root
    await syncProject(root)
    const {server,url}=await createWebServer(root,{port:Number(flagValue(args,'--port',7432))})
    console.log(`✦ StellarCode Universe (legacy single-project mode)\n${url}\nProject: ${root}\nPress Ctrl+C to stop.`)
    const stop=()=>server.close(()=>process.exit(0));process.on('SIGINT',stop);process.on('SIGTERM',stop)
    return
  }
  if (command === 'mcp') {
    const pos=positional(args)
    const root = pos[0] ? (await resolveAnyProject(pos[0])).root : null
    return startMcpServer({projectPath:root})
  }
  if (command === 'agent-rule') return console.log(AGENT_RULE)
  if (command === 'benchmark') {
    const pos=positional(args), sub=pos[0]
    if(sub==='init') {
      const root=await queryRoot(args,pos[1]??process.cwd())
      const result=await initBenchmarkConfig(root,{force:hasFlag(args,'--force')})
      return print({...result,message:result.created?'Benchmark task template created. Edit expectedFiles and set enabled=true for real tasks.':'Benchmark task file already exists.'},hasFlag(args,'--json'))
    }
    if(sub==='doctor') {
      const requested=flagValue(args,'--agent','all')
      const agents=requested==='all'?['claude','codex']:[requested]
      return print(await benchmarkDoctor({agents}),hasFlag(args,'--json'))
    }
    if(sub==='semantic-report') {
      const specs=pos.slice(1)
      if(!specs.length)throw new StellarError('Usage: stellar benchmark semantic-report [NAME=]<run-dir>... [--json-out FILE] [--md FILE]','USAGE',2)
      return print(await writeSemanticReport(specs,{jsonFile:flagValue(args,'--json-out',undefined),markdownFile:flagValue(args,'--md',undefined)}),true)
    }
    if(sub==='semantic-slice') {
      const root=await queryRoot(args,pos[1]??process.cwd())
      const tasksFile=flagValue(args,'--tasks',null)
      if(!tasksFile)throw new StellarError('Usage: stellar benchmark semantic-slice [project-path] --tasks FILE [--json-out FILE]','USAGE',2)
      return print(await writeSemanticDiagnostics(root,path.resolve(tasksFile),{jsonFile:flagValue(args,'--json-out',undefined)}),true)
    }
    if(sub==='delivery-report') {
      const specs=pos.slice(1)
      if(!specs.length)throw new StellarError('Usage: stellar benchmark delivery-report [NAME=]<run-dir>... [--json-out FILE]','USAGE',2)
      const report=await writeDeliveryReport(specs,{jsonFile:flagValue(args,'--json-out',undefined)})
      return print(report,true)
    }
    if(sub==='run') {
      const agent=flagValue(args,'--agent',null)
      if(!agent)throw new StellarError('benchmark run requires --agent claude|codex','USAGE',2)
      // Acceptance needs MIN_REPETITIONS paired runs per task; fewer is only for exploration.
      const repeat=Number(flagValue(args,'--repeat',MIN_REPETITIONS))
      if(!Number.isInteger(repeat)||repeat<1)throw new StellarError('--repeat must be a positive integer','USAGE',2)
      if(repeat<MIN_REPETITIONS&&!hasFlag(args,'--exploratory'))throw new StellarError(`--repeat ${repeat} is below the ${MIN_REPETITIONS} repetitions acceptance requires; add --exploratory to run it anyway (its report cannot pass)`,'USAGE',2)
      const root=await queryRoot(args,pos[1]??process.cwd())
      const result=await runBenchmark({
        projectRoot:root,agent,repository:flagValue(args,'--repository',undefined),mode:flagValue(args,'--mode','both'),taskIds:(flagValue(args,'--task-ids','')||'').split(',').map(v=>v.trim()).filter(Boolean),model:flagValue(args,'--model',undefined),repeat,limit:Number(flagValue(args,'--limit',0)),
        keepWorktreeOnFailure:hasFlag(args,'--keep-worktree-on-failure'),followUp:hasFlag(args,'--follow-up'),seed:flagValue(args,'--seed',null),promptStyle:flagValue(args,'--prompt-style','default'),tasksFile:flagValue(args,'--tasks',undefined),outDir:flagValue(args,'--out',undefined),
        onProgress:hasFlag(args,'--json')?undefined:e=>{if(e.phase==='start')console.error(`[${e.completed+1}/${e.total}] ${e.mode} ${e.task}`)}
      })
      if(result.files.baseline&&result.files.stellar) {
        try {
          const report=await writeBenchmarkReport(result.files.baseline,result.files.stellar,{jsonFile:path.join(result.outDir,'report.json'),htmlFile:path.join(result.outDir,'report.html')})
          result.report={passGate:report.passGate,delta:report.delta,correctnessVerified:report.correctnessVerified}
        } catch {}
      }
      return print(result,hasFlag(args,'--json'))
    }
    if(sub==='report'&&pos[1]&&pos[2]) {
      const report=await writeBenchmarkReport(pos[1],pos[2],{jsonFile:flagValue(args,'--json-out',undefined),htmlFile:flagValue(args,'--html',undefined)})
      return print(report,true)
    }
    if(sub==='compare') {
      const specs=pos.slice(1)
      if(!specs.length)throw new StellarError('Usage: stellar benchmark compare [NAME=]<report.json>... [--html FILE] [--json-out FILE]','USAGE',2)
      return print(await writeComparison(specs,{jsonFile:flagValue(args,'--json-out',undefined),htmlFile:flagValue(args,'--html',undefined)}),true)
    }
    if(sub==='latency') {
      const tasksFile=flagValue(args,'--tasks',null)
      if(!tasksFile)throw new StellarError('benchmark latency requires --tasks FILE','USAGE',2)
      const root=path.resolve(pos[1]??process.cwd())
      const result=await runLocalLatency({projectRoot:root,tasksFile:path.resolve(tasksFile),repeat:Number(flagValue(args,'--repeat',5)),onProgress:e=>console.error(`[${e.done}/${e.total}] ${e.task}`)})
      const out=flagValue(args,'--json-out',undefined)
      if(out)await fs.writeFile(out,JSON.stringify(result,null,2)+'\n')
      return print(result,true)
    }
    if(sub==='lint-tasks'&&pos[1]) {
      const result=await lintTaskSet(pos[1],{repoRoot:flagValue(args,'--repo',null),commit:flagValue(args,'--commit','HEAD')})
      if(!result.ok)process.exitCode=1
      return print(result,true)
    }
    if(sub==='first-relevant'&&pos[1]) {
      const runDir=path.resolve(pos[1]),rows=[]
      const tasks=JSON.parse(await fs.readFile(resolvePortablePath(JSON.parse(await fs.readFile(path.join(runDir,'manifest.json'),'utf8')).tasksFile,runDir),'utf8')).tasks
      for(const mode of ['baseline','stellar']) {
        for(const row of await readJsonl(path.join(runDir,`${mode}.jsonl`))) {
          const task=tasks.find(t=>t.id===row.taskId)
          const decomposition=await decomposeDiagnosticDirectory(path.join(runDir,'diagnostics',encodeURIComponent(row.taskId),`${mode}-${row.repetition??1}`),{expectedFiles:task?.expectedFiles??[],firstRelevantMs:row.firstRelevantMs})
          rows.push({mode,taskId:row.taskId,repetition:row.repetition??1,category:row.category??null,firstRelevantMs:row.firstRelevantMs??null,durationMs:row.durationMs??null,toolCalls:row.toolCalls??null,...(decomposition??{decomposition:'unavailable'})})
        }
      }
      const out=flagValue(args,'--json-out',undefined),result={runDir,rows}
      if(out)await fs.writeFile(out,JSON.stringify(result,null,2)+'\n')
      return print(result,true)
    }
    throw new StellarError('Usage: stellar benchmark init|doctor|run|report|compare|delivery-report|latency|lint-tasks|first-relevant ...','USAGE',2)
  }
  throw new StellarError(`Unknown command: ${command}`,'USAGE',2)
}

main().catch(error=>{
  if (error instanceof StellarError) {
    console.error(`StellarCode: ${error.message}`)
    process.exitCode=error.exitCode
  } else {
    console.error(error.stack||error.message)
    process.exitCode=1
  }
})
