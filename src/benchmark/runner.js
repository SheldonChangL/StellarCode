import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { prepareBenchmarkSnapshot } from './snapshot.js'
import { runAgent, commandVersion, envPath, PROMPT_STYLES, LIST_USERS_TOOL_NOTES } from './agents.js'
import { loadBenchmarkTasks, benchmarkConfigPath } from './tasks.js'
import { StellarError } from '../core/errors.js'
import { stripAgentRule } from '../core/agent-rule.js'
import { sourceCoverage, completedEvidence } from './evidence.js'
import { stellarContextArgs } from './agents.js'
import { DELIVERY_MODES, PREFETCH_MODES, HOOK_MODES, latinSquareOrder, seededTaskOrder, newOrderSeed, buildContextEnvelope, deliveryMetrics } from './delivery.js'
import { classifyIntent } from '../query/intent.js'
import { runtimeFingerprint, fileSha256, latencyDecomposition, repositoryIdentity } from './campaign.js'
import { portablePath, portablePathMap } from './portable-path.js'

const execFileAsync=promisify(execFile)

async function git(root,args) { return (await execFileAsync('git',['-C',root,...args],{maxBuffer:10*1024*1024})).stdout.trim() }

function shellQuote(value) {return "'"+String(value).replaceAll("'", "'\\''")+"'"}

// Node refuses to spawn a .cmd file directly, so on Windows the runner's own calls do what the
// shim does: the same Node, the same entry script, the same slice switch.
function shimCall(stellarExecutable, stellarBin, mode, args, env) {
  if (process.platform !== 'win32') return [stellarExecutable, args, env]
  return [process.execPath, [stellarBin, ...args], { ...env, STELLAR_SEMANTIC_SLICE: mode === 'stellar-lexical' ? '0' : '1' }]
}

// A hook sees the whole prompt the agent was given. In the benchmark that prompt wraps the
// task in instructions, so this wrapper hands the product hook the task text alone, as a
// user's own message would be. Everything else is the product path.
async function writeHookSettings(dir, taskPrompt, [file, args, env]) {
  const promptFile=path.join(dir,'hook-task.txt'), wrapper=path.join(dir,'hook-wrapper.mjs'), settings=path.join(dir,'hook-settings.json')
  await fs.writeFile(promptFile,taskPrompt)
  await fs.writeFile(wrapper,`import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
const event=JSON.parse(fs.readFileSync(0,'utf8'))
event.prompt=fs.readFileSync(${JSON.stringify(promptFile)},'utf8')
const run=spawnSync(${JSON.stringify(file)},${JSON.stringify(args)},{input:JSON.stringify(event),env:{...process.env,...${JSON.stringify(Object.fromEntries(Object.entries(env).filter(([key])=>key.startsWith('STELLAR_'))))}},encoding:'utf8'})
process.stdout.write(run.stdout??'')
`)
  await fs.writeFile(settings,JSON.stringify({hooks:{UserPromptSubmit:[{hooks:[{type:'command',command:`"${process.execPath}" "${wrapper}"`,timeout:20}]}]}},null,2))
  return settings
}

// What the hook attached to a prompt, read from the agent CLI's own session transcript (the
// event stream does not report it): whether grounded source arrived, its size, the source
// files and the session hints. `since` (epoch ms) skips attachments of earlier prompts in the
// same session. Fields are null when the transcript is not found.
const HINT_HEADER = /already in this conversation[^\n]*\(navigation hints only; NOT inspected source\):\n((?:- \S+\n?)+)/
export function hookAttachment(content) {
  const text = String(content ?? '')
  return {
    hookDelivered: text.includes('<stellar-grounded-context>'),
    hookChars: text.length,
    hookSourceFiles: [...new Set([...text.matchAll(/\[Source: (\S+) lines \d+-\d+/g)].map(match => match[1]))],
    hookHints: (HINT_HEADER.exec(text)?.[1] ?? '').split('\n').map(line => line.replace(/^- /, '').trim()).filter(Boolean)
  }
}

async function hookDelivery(diagnosticDir, { env = process.env, since = null } = {}) {
  const missing = { hookDelivered: null, hookChars: null, hookSourceFiles: null, hookHints: null }
  try {
    const events=await fs.readFile(path.join(diagnosticDir,'raw-events.jsonl'),'utf8')
    const sessionId=/"session_id":"([0-9a-f-]{36})"/.exec(events)?.[1]
    if(!sessionId)return missing
    const projects=path.join(env.CLAUDE_CONFIG_DIR||path.join(os.homedir(),'.claude'),'projects')
    for(const dir of await fs.readdir(projects)) {
      let text
      try{text=await fs.readFile(path.join(projects,dir,`${sessionId}.jsonl`),'utf8')}catch{continue}
      for(const line of text.split('\n')) {
        if(!line.includes('"hook_additional_context"'))continue
        const entry=JSON.parse(line), attachment=entry.attachment
        if(attachment?.hookEvent!=='UserPromptSubmit')continue
        if(since!=null&&Date.parse(entry.timestamp)<since)continue
        return hookAttachment(Array.isArray(attachment.content)?attachment.content.join('\n'):attachment.content)
      }
      return hookAttachment('')
    }
  } catch {}
  return missing
}

async function writeShim(binDir, mode, stellarBin, snapshot) {
  await fs.mkdir(binDir,{recursive:true})
  const file=path.join(binDir,process.platform==='win32'?'stellar.cmd':'stellar')
  if(process.platform==='win32') {
    const body=mode!=='baseline' ? `@echo off\r\nset STELLAR_SEMANTIC_SLICE=${mode==='stellar-lexical'?'0':'1'}\r\n"${process.execPath}" "${stellarBin}" %*\r\n` : '@echo off\r\necho StellarCode disabled for baseline benchmark 1>&2\r\nexit /b 64\r\n'
    await fs.writeFile(file,body)
  } else {
    const body=mode!=='baseline' ? `#!/bin/sh\n${snapshot ? `export STELLAR_BENCH_INDEX_FILE=${shellQuote(snapshot.indexFile)}\n` : ''}export STELLAR_SEMANTIC_SLICE=${mode==='stellar-lexical'?'0':'1'}\nexec ${shellQuote(process.execPath)} ${shellQuote(stellarBin)} "$@"\n` : '#!/bin/sh\necho "StellarCode disabled for baseline benchmark" >&2\nexit 64\n'
    await fs.writeFile(file,body,{mode:0o755})
  }
  return file
}

function normalizePath(value) { return String(value).replaceAll('\\','/').replace(/^\.\//,'') }

function answerFiles(structured) {
  return Array.isArray(structured?.files) ? structured.files.map(normalizePath) : []
}

function judgePaths(task, paths) {
  if (!task.expectedFiles.length) return {verified:false,success:null,matched:[],missing:[],observed:[...new Set(paths)]}
  const got=new Set(paths.map(normalizePath))
  const matched=task.expectedFiles.filter(v=>got.has(v))
  const success=task.expectedMatch==='all' ? matched.length===task.expectedFiles.length : matched.length>0
  return {verified:true,success,matched,missing:task.expectedFiles.filter(v=>!got.has(v)),observed:[...got]}
}

function judgeAnswer(task, structured) {
  const verdict=judgePaths(task,answerFiles(structured))
  return {...verdict,answerFiles:verdict.observed}
}

async function sanitizeStellarAgentRules(root) {
  for (const name of ['AGENTS.md','CLAUDE.md']) {
    const file = path.join(root, name)
    try {
      const text = await fs.readFile(file, 'utf8')
      const cleaned = stripAgentRule(text)
      if (cleaned !== text) await fs.writeFile(file, cleaned)
    } catch {}
  }
}

async function makeWorktree(root, base) {
  const head=await git(root,['rev-parse','HEAD'])
  const worktree=path.join(base,'repo')
  await execFileAsync('git',['-C',root,'worktree','add','--detach','--quiet',worktree,head],{maxBuffer:10*1024*1024})
  await sanitizeStellarAgentRules(worktree)
  return {head,worktree,cleanup:async()=>{try{await execFileAsync('git',['-C',root,'worktree','remove','--force',worktree])}catch{};await fs.rm(base,{recursive:true,force:true})}}
}

export async function benchmarkDoctor({agents=['claude','codex'],env=process.env}={}) {
  const results=[]
  for(const agent of agents)results.push(await commandVersion(agent,env))
  return results
}

// `stellar-lexical` is the v0.6 comparison condition: the same runtime, index and prompt
// as `stellar`, with the semantic slice switched off inside the stellar shim.
// `impact` offers `stellar impact` without requiring it; it exists only with --prompt-style list-users.
export const BENCHMARK_CONDITIONS = ['baseline', 'stellar', 'stellar-lexical', 'impact', ...DELIVERY_MODES, ...HOOK_MODES.keys()]

// --mode both | delivery | a condition | a comma-separated list of conditions.
export function parseBenchmarkModes(mode) {
  if (mode === 'both') return ['baseline', 'stellar']
  if (mode === 'delivery') return [...DELIVERY_MODES]
  return String(mode ?? '').split(',').map(value => value.trim()).filter(Boolean)
}

// Order of conditions within one task and repetition. With a campaign seed (every
// runBenchmark campaign has one) each task gets its own seeded order, rotated across
// repetitions. Without a seed the pre-seed schedule is kept so old campaigns reproduce:
// the two-condition design alternates by task and repetition; any other set uses a
// Latin square by repetition.
export function conditionOrder(modes, mode, taskIndex, repetition, { seed = null, taskId = null } = {}) {
  if (seed != null) return latinSquareOrder(seededTaskOrder(modes, seed, taskId ?? String(taskIndex)), repetition)
  if (mode === 'both') return (taskIndex + repetition) % 2 === 1 ? [...modes].reverse() : modes
  return latinSquareOrder(modes, repetition)
}

export async function runBenchmark({projectRoot,tasksFile,agent='codex',mode='both',model,limit,repeat=1,outDir,stellarBin,env=process.env,onProgress,keepWorktreeOnFailure=false,repository,taskIds,followUp=false,seed=null,promptStyle='default'}) {
  // Recorded in the manifest and every row; pass it back (--seed) to replay the schedule.
  const orderSeed=seed!=null&&String(seed).trim()!==''?String(seed).trim():newOrderSeed()
  const configFile=tasksFile ?? await benchmarkConfigPath(projectRoot)
  const {tasks:loadedTasks}=await loadBenchmarkTasks(configFile)
  // A fixed subset is selected by id; the task file itself (and its hash) stays unchanged.
  const wanted=taskIds?.length?new Set(taskIds):null
  if(wanted){const missing=[...wanted].filter(id=>!loadedTasks.some(task=>task.id===id));if(missing.length)throw new StellarError(`Unknown task ids: ${missing.join(', ')}`,'USAGE',2)}
  const allTasks=wanted?loadedTasks.filter(task=>wanted.has(task.id)):loadedTasks
  const tasks=Number(limit)>0?allTasks.slice(0,Number(limit)):allTasks
  const modes=parseBenchmarkModes(mode)
  if(tasks.some(t=>t.category==='edit'))throw new StellarError('v0.5.1 benchmark run supports read-only navigation tasks only; edit benchmarks are not yet implemented.','BENCHMARK_EDIT_UNSUPPORTED',2)
  if(!['claude','codex'].includes(agent))throw new StellarError('--agent must be claude or codex','USAGE',2)
  if(followUp&&agent!=='claude')throw new StellarError('--follow-up needs --agent claude: the second turn resumes a Claude Code session','USAGE',2)
  if(followUp){const missing=tasks.filter(task=>!task.followUp).map(task=>task.id);if(missing.length)throw new StellarError(`--follow-up needs a followUp for every task; missing: ${missing.join(', ')}`,'USAGE',2)}
  if(!modes.length||!modes.every(v=>BENCHMARK_CONDITIONS.includes(v))||new Set(modes).size!==modes.length)throw new StellarError(`--mode must be both, delivery, or a list of ${BENCHMARK_CONDITIONS.join('|')}`,'USAGE',2)
  if(!PROMPT_STYLES.includes(promptStyle))throw new StellarError(`--prompt-style must be ${PROMPT_STYLES.join('|')}`,'USAGE',2)
  if(promptStyle==='list-users'&&(followUp||!modes.every(v=>Object.hasOwn(LIST_USERS_TOOL_NOTES,v))))throw new StellarError(`--prompt-style list-users supports only ${Object.keys(LIST_USERS_TOOL_NOTES).join(', ')}, without --follow-up`,'USAGE',2)
  if(promptStyle!=='list-users'&&modes.includes('impact'))throw new StellarError('--mode impact needs --prompt-style list-users','USAGE',2)
  const agentInfo=(await benchmarkDoctor({agents:[agent],env}))[0]
  if(!agentInfo.available)throw new StellarError(`${agent} CLI is unavailable: ${agentInfo.error??agentInfo.version??'not found'}`,'BENCHMARK_AGENT_UNAVAILABLE',2)
  if(agentInfo.compatible===false)throw new StellarError(`${agent} CLI is missing benchmark-required flags: ${agentInfo.missingFlags.join(', ')}. Upgrade the CLI or use a compatible version.`,'BENCHMARK_AGENT_INCOMPATIBLE',2)
  const commit=await git(projectRoot,['rev-parse','HEAD'])
  const dirty=await git(projectRoot,['status','--porcelain']).then(v=>v?v.split(/\r?\n/).filter(line=>{const p=line.slice(3).trim().replaceAll('\\','/');return p!=='.stellar'&&!p.startsWith('.stellar/')}).length:0)
  const destination=outDir??path.join(projectRoot,'.stellar','benchmark','runs',`${new Date().toISOString().replace(/[:.]/g,'-')}-${agent}`)
  await fs.mkdir(destination,{recursive:true})
  const files=Object.fromEntries((mode==='both'?['baseline','stellar']:modes).map(condition=>[condition,path.join(destination,`${condition}.jsonl`)]))
  // Follow-up rows (the second turn of each run) go to <condition>-followup.jsonl.
  const followUpFiles=followUp?Object.fromEntries(Object.keys(files).map(condition=>[condition,path.join(destination,`${condition}-followup.jsonl`)])):{}
  await Promise.all([...Object.values(files),...Object.values(followUpFiles)].map(f=>fs.writeFile(f,'')))
  const packageRoot=path.resolve(fileURLToPath(new URL('../../',import.meta.url)))
  stellarBin=stellarBin??path.join(packageRoot,'bin','stellar.js')
  // Campaign identity is recorded for comparability only; none of it reaches the agent or
  // StellarCode. The runtime fingerprint must not change while the campaign runs.
  const startedAt=new Date().toISOString()
  const runtime=await runtimeFingerprint(packageRoot)
  const taskHash=await fileSha256(configFile)
  const assertRuntimeUnchanged=async()=>{
    const now=await runtimeFingerprint(packageRoot)
    if(now.contentHash!==runtime.contentHash){
      await fs.writeFile(path.join(destination,'manifest.json'),JSON.stringify({schemaVersion:3,invalid:true,reason:'runtime source changed during campaign',startedAt,orderSeed,runtime:{...runtime,changedDuringCampaign:true,contentHashAfter:now.contentHash}},null,2)+'\n')
      throw new StellarError('StellarCode runtime source changed during the benchmark campaign; the campaign is invalid.','BENCHMARK_RUNTIME_CHANGED',2)
    }
  }
  let completed=0,total=tasks.length*modes.length*repeat*(followUp?2:1)
  for(let r=1;r<=repeat;r++) {
    for(let i=0;i<tasks.length;i++) {
      const task=tasks[i]
      const ordered=conditionOrder(modes,mode,i,r,{seed:orderSeed,taskId:task.id})
      for(const [orderIndex,condition] of ordered.entries()) {
        await assertRuntimeUnchanged()
        const base=await fs.mkdtemp(path.join(os.tmpdir(),'stellar-bench-'))
        const {worktree,cleanup}=await makeWorktree(projectRoot,base)
        let failed=true
        const diagnosticDir=path.join(destination,'diagnostics',encodeURIComponent(task.id),`${condition}-${r}`)
        await fs.mkdir(diagnosticDir,{recursive:true,mode:0o700})
        await fs.writeFile(path.join(diagnosticDir,'diagnostic.json'),JSON.stringify({mode:condition,taskId:task.id,projectRoot,worktreeRoot:worktree,agentVersion:agentInfo.version},null,2)+'\n',{mode:0o600})
        try {
          const dirs={data:path.join(base,'stellar-data'),cache:path.join(base,'stellar-cache'),logs:path.join(base,'stellar-logs')}
          const snapshot=condition!=='baseline'?await prepareBenchmarkSnapshot(projectRoot,worktree,base,commit,env):null
          const binDir=path.join(base,'bin');const stellarExecutable=await writeShim(binDir,condition,stellarBin,snapshot)
          const inherited=process.platform==='win32'?Object.fromEntries(Object.entries(env).filter(([name])=>name.toUpperCase()!=='PATH')):env
          const childEnv={...inherited,PATH:`${binDir}${path.delimiter}${envPath(env)??''}`,STELLAR_DATA_DIR:dirs.data,STELLAR_CACHE_DIR:dirs.cache,STELLAR_LOG_DIR:dirs.logs,STELLAR_BENCH_TRACE_FILE:'',STELLAR_BENCH_INDEX_FILE:snapshot?.indexFile??''}
          let preflight={stellarAvailable:false,stellarVersion:null,projectResolved:false}
          if(condition!=='baseline') {
            const checks=[]
            for(const args of [['--version'],['status','--json'],['projects','--json']]) {
              const [file,fileArgs,fileEnv]=shimCall(stellarExecutable,stellarBin,condition,args,childEnv)
              const {stdout,stderr}=await execFileAsync(file,fileArgs,{cwd:worktree,env:fileEnv})
              checks.push({command:['stellar',...args],stdout,stderr})
            }
            const status=JSON.parse(checks[1].stdout)
            if(status.projectId!==snapshot.projectId || status.lastIndexedHead!==commit)throw new Error('Benchmark preflight project/index mismatch')
            preflight={stellarAvailable:true,stellarVersion:checks[0].stdout.trim(),projectResolved:true,projectId:status.projectId,indexFile:status.dbPath,checks}
          }
          // Prefetch: the runner itself runs the exact command the pull condition asks the
          // agent to run, from the task prompt alone, before the agent starts.
          let prefetch=null
          if(PREFETCH_MODES.has(condition)) {
            const args=stellarContextArgs(task.prompt)
            const t0=performance.now()
            const [file,fileArgs,fileEnv]=shimCall(stellarExecutable,stellarBin,condition,args,childEnv)
            const {stdout}=await execFileAsync(file,fileArgs,{cwd:worktree,env:fileEnv,maxBuffer:64*1024*1024})
            const localMs=Math.round(performance.now()-t0)
            const envelope=buildContextEnvelope(JSON.parse(stdout),{snapshotCommit:commit})
            // Same verbatim-source check as a pull-mode context call: only excerpts that match
            // the working tree count as inspected source; hints never do.
            // Delivered before the agent starts, so not on the agent's clock (atMs null).
            const evidence=await completedEvidence({input:`stellar ${args.join(' ')}`,output:stdout,ok:true,cwd:worktree,atMs:null,via:'prefetch'})
            prefetch={envelope,localMs,reads:evidence.reads.map(read=>({...read,turn:0,atMs:null,deliveredBeforeStart:true})),discovered:evidence.discovered}
            await fs.writeFile(path.join(diagnosticDir,'prefetch-envelope.txt'),envelope.text)
          }
          // Hook: the agent CLI runs the product hook itself. The runner only records what the
          // hook will attach (the same deterministic call) and points the CLI at the hook.
          let settingsFile=null
          if(HOOK_MODES.has(condition)) {
            const guidanceArgs=HOOK_MODES.get(condition)
            if(agent!=='claude')throw new StellarError('--mode hook needs --agent claude: the hook is a Claude Code hook','USAGE',2)
            const t0=performance.now()
            const [file,fileArgs,fileEnv]=shimCall(stellarExecutable,stellarBin,condition,['preflight',task.prompt,'--claude',...guidanceArgs,'--json'],childEnv)
            const {stdout}=await execFileAsync(file,fileArgs,{cwd:worktree,env:fileEnv,maxBuffer:64*1024*1024})
            const attached=JSON.parse(stdout)
            if(attached.deliver) {
              const reads=attached.excerpts.map(e=>({path:e.path,startLine:e.startLine,endLine:e.endLine,bytes:e.bytes,via:'prefetch',turn:0,atMs:null,deliveredBeforeStart:true}))
              prefetch={envelope:{text:attached.text,excerpts:attached.excerpts,hintPaths:attached.hintPaths,topTarget:attached.targets[0]??null,sourceBytes:attached.sourceBytes,payloadBytes:Buffer.byteLength(attached.text)},localMs:Math.round(performance.now()-t0),reads,discovered:[...new Set([...attached.excerpts.map(e=>e.path),...attached.hintPaths])]}
              await fs.writeFile(path.join(diagnosticDir,'prefetch-envelope.txt'),attached.text)
            }
            settingsFile=await writeHookSettings(diagnosticDir,task.prompt,shimCall(stellarExecutable,stellarBin,condition,['preflight','--hook',...guidanceArgs],childEnv))
          }
          onProgress?.({phase:'start',task:task.id,mode:condition,repetition:r,completed,total})
          const result=await runAgent({agent,task:{prompt:task.prompt},mode:condition,cwd:worktree,env:childEnv,model,maxTurns:task.maxTurns,diagnosticDir,envelope:PREFETCH_MODES.has(condition)?prefetch?.envelope.text??null:null,promptStyle,settingsFile,diagnostic:{mode:condition,taskId:task.id,agentVersion:agentInfo.version,stellarExecutable,projectRoot,worktreeRoot:worktree,...preflight,snapshot}})
          // The hook result is known only from the agent's transcript. Its precomputed source
          // counts as read only when the hook actually attached it, and only for the files
          // the attachment names; a failed or timed-out hook delivered nothing.
          const hook=HOOK_MODES.has(condition)?await hookDelivery(diagnosticDir,{env}):{}
          if(prefetch&&HOOK_MODES.has(condition)) {
            if(hook.hookDelivered!==true) prefetch=null
            else if(Array.isArray(hook.hookSourceFiles)&&hook.hookSourceFiles.length) {
              const attachedFiles=new Set(hook.hookSourceFiles)
              prefetch={...prefetch,reads:prefetch.reads.filter(read=>attachedFiles.has(read.path))}
            }
          }
          if(prefetch) {
            // Delivered source was supplied to the model before turn 1: it counts as read.
            result.metrics.sourceReads=[...prefetch.reads,...(result.metrics.sourceReads??[])]
            result.metrics.filesOpened=[...new Set([...prefetch.reads.map(read=>read.path),...(result.metrics.filesOpened??[])])].sort()
            result.metrics.filesMentioned=[...new Set([...prefetch.discovered,...(result.metrics.filesMentioned??[])])].sort()
          }
          const discoveryPaths=[...new Set(result.metrics.filesMentioned??[])]
          const sourceReadPaths=[...new Set(result.metrics.filesOpened??[])]
          const discovery=judgePaths(task,discoveryPaths)
          const grounding=judgePaths(task,sourceReadPaths)
          const answer=judgeAnswer(task,result.metrics.structured)
          const groundedSuccess=result.exitCode===0 && answer.success===true && grounding.success===true
          // Time to the first relevant source the agent read itself. Delivered (prefetch/hook) source
          // has no agent time; whether it covered an expected file is reported separately.
          const firstRelevantCandidates=(result.metrics.sourceReads??[]).filter(read=>!read.deliveredBeforeStart&&task.expectedFiles.includes(read.path)).map(read=>read.atMs).filter(v=>v!=null&&Number.isFinite(v))
          const relevantSourceDelivered=Boolean(prefetch?.reads.some(read=>task.expectedFiles.includes(read.path)))
          const firstRelevantMs=firstRelevantCandidates.length?Math.min(...firstRelevantCandidates):null
          const coverage=await sourceCoverage(worktree,result.metrics.sourceReads??[],task.expectedFiles)
          const latency=latencyDecomposition(result.metrics,firstRelevantMs)
          // Diagnostic only: what StellarCode's deterministic classifier infers from the prompt,
          // recorded next to the author's category to measure classification accuracy later.
          const classifiedIntent=classifyIntent(task.prompt).intent
          const delivery=condition==='baseline'?{}:deliveryMetrics({condition,result,prefetch,expectedFiles:task.expectedFiles,answerFiles:answer.answerFiles??[]})
          const row={
            schemaVersion:4,taskId:task.id,repetition:r,category:task.category,categorySource:task.categorySource,benchmarkCategory:task.category,classifiedIntent,mode:condition,agent,agentVersion:agentInfo.version,model:model??null,runId:result.runId??null,signal:result.signal??null,timedOut:result.timedOut===true,
            projectCommit:commit,projectDirtyCount:dirty,exitCode:result.exitCode,durationMs:result.durationMs,firstRelevantMs,firstRelevantSourceMs:firstRelevantMs,relevantSourceDelivered,...latency,
            inputTokens:result.metrics.usage.inputTokens,uncachedInputTokens:result.metrics.usage.uncachedInputTokens,cachedInputTokens:result.metrics.usage.cachedInputTokens,cacheWriteInputTokens:result.metrics.usage.cacheWriteInputTokens,
            outputTokens:result.metrics.usage.outputTokens,reasoningOutputTokens:result.metrics.usage.reasoningOutputTokens,costUsd:result.metrics.costUsd,
            toolCalls:result.metrics.toolCalls,searchCalls:result.metrics.searchCalls,stellarCalls:result.metrics.stellarCalls,filesOpened:sourceReadPaths.length,filesOpenedList:sourceReadPaths,filesActuallyRead:sourceReadPaths,sourceReads:result.metrics.sourceReads??[],rawSourceBytesRead:result.metrics.sourceBytesRead,sourceBytesRead:coverage.uniqueSourceBytesRead,...coverage,
            verified:answer.verified,success:groundedSuccess,
            discoveryVerified:discovery.verified,discoverySuccess:result.exitCode===0?discovery.success:false,discoveredExpectedFiles:discovery.matched,
            sourceGroundingVerified:grounding.verified,sourceGrounded:result.exitCode===0?grounding.success:false,groundedExpectedFiles:grounding.matched,
            answerVerified:answer.verified,answerSuccess:result.exitCode===0?answer.success:false,matchedExpectedFiles:answer.matched,missingExpectedFiles:answer.missing,answerFiles:answer.answerFiles??[],
            final:result.metrics.structured??result.metrics.finalText,stderr:result.exitCode===0?'':result.stderr.slice(0,4000),
            conditionOrder:orderIndex+1,orderSeed,...delivery,...hook
          }
          failed=!groundedSuccess
          const diagnosticFile=path.join(diagnosticDir,'diagnostic.json')
          const diagnostic=JSON.parse(await fs.readFile(diagnosticFile,'utf8'))
          await fs.writeFile(diagnosticFile,JSON.stringify({...diagnostic,worktreeRetained:failed&&keepWorktreeOnFailure,commands:result.commands,
            stellarContextCalls:result.commands.filter(c=>/\bstellar\s+context\b/.test(c)),stellarSourceCalls:result.commands.filter(c=>/\bstellar\s+source\b/.test(c)),
            filesActuallyRead:sourceReadPaths,sourceRangesRead:result.metrics.sourceReads,nativeSourceReads:result.metrics.sourceReads.filter(read=>read.via!=='stellar'),firstRelevantSourceMs:firstRelevantMs,
            discoverySuccess:row.discoverySuccess,sourceGrounded:row.sourceGrounded,answerSuccess:row.answerSuccess,success:row.success},null,2)+'\n')
          await fs.appendFile(files[condition],JSON.stringify(row)+'\n')
          completed++;onProgress?.({phase:'done',task:task.id,mode:condition,repetition:r,completed,total,row})
          if(followUp) {
            const followRow=await runFollowUp({agent,model,task,condition,r,orderIndex,orderSeed,commit,dirty,worktree,childEnv,settingsFile,diagnosticDir,agentInfo,first:result,firstRow:row,firstReads:sourceReadPaths,env})
            failed=failed||!followRow.success
            await fs.appendFile(followUpFiles[condition],JSON.stringify(followRow)+'\n')
            completed++;onProgress?.({phase:'done',task:task.id,mode:condition,repetition:r,completed,total,row:followRow,turn:2})
          }
        } catch(error) {
          const file=path.join(diagnosticDir,'diagnostic.json')
          const diagnostic=JSON.parse(await fs.readFile(file,'utf8'))
          await fs.writeFile(file,JSON.stringify({...diagnostic,error:error.message,worktreeRetained:keepWorktreeOnFailure},null,2)+'\n')
          throw error
        } finally { if(!failed||!keepWorktreeOnFailure)await cleanup() }
      }
    }
  }
  await assertRuntimeUnchanged()
  const manifest={schemaVersion:3,followUp:Boolean(followUp),followUpFiles:portablePathMap(followUpFiles,destination),createdAt:new Date().toISOString(),startedAt,completedAt:new Date().toISOString(),repository:repository??path.basename(projectRoot),repositoryIdentity:await repositoryIdentity(projectRoot),agent,agentVersion:agentInfo.version,model:model??null,projectRoot:portablePath(projectRoot,destination),projectCommit:commit,projectDirtyCount:dirty,tasksFile:portablePath(configFile,destination),taskHash,taskCount:tasks.length,repeat,modes,promptStyle,files:portablePathMap(files,destination),orderSeed,orderDesign:'seeded per-task shuffle, Latin square across repetitions',
    runtime:{...runtime,changedDuringCampaign:false},environment:{os:`${os.type()} ${os.release()} ${os.arch()}`,platform:process.platform,node:process.version},isolation:{freshAgentSession:true,detachedWorktree:true,stellarRulesRemovedFromWorktree:true,stellarContractInjectedViaPrompt:true,stableProjectIdentity:true,readOnlyIndexSnapshot:true,userMcpConfigIgnored:true,stellarIndexPreparedBeforeTimedRun:true,sourceGroundingRequired:true,rawAgentTelemetryPersisted:true}}
  await fs.writeFile(path.join(destination,'manifest.json'),JSON.stringify(manifest,null,2)+'\n')
  return {outDir:destination,files,followUpFiles,manifest}
}

// The second turn: the same agent session resumed with the task's follow-up message. With a
// hook condition the CLI runs the product hook again, now with a transcript that shows what
// the first turn read, so session-aware delivery and session hints act as in real use.
// Usage and cost are this turn's own. The answer is judged on the follow-up's expected
// files; source counts as grounded when it was read in either turn or attached to this one.
async function runFollowUp({agent,model,task,condition,r,orderIndex,orderSeed,commit,dirty,worktree,childEnv,settingsFile,diagnosticDir,agentInfo,first,firstRow,firstReads,env}) {
  const judgeTask={expectedFiles:task.followUp.expectedFiles,expectedMatch:task.followUp.expectedMatch}
  const base={schemaVersion:4,turn:2,taskId:task.id,repetition:r,category:task.category,mode:condition,agent,agentVersion:agentInfo.version,model:model??null,firstRunId:first.runId??null,sessionId:first.sessionId??null,projectCommit:commit,projectDirtyCount:dirty,conditionOrder:orderIndex+1,orderSeed,firstTurnCostUsd:firstRow.costUsd,firstTurnSuccess:firstRow.success}
  if(!first.sessionId)return {...base,success:false,skipped:'no-session'}
  const followDir=`${diagnosticDir}-followup`
  await fs.mkdir(followDir,{recursive:true,mode:0o700})
  // The hook wrapper hands the product hook the follow-up text, as the user would type it.
  if(settingsFile)await fs.writeFile(path.join(diagnosticDir,'hook-task.txt'),task.followUp.prompt)
  const result=await runAgent({agent,task:{prompt:task.prompt},mode:condition,cwd:worktree,env:childEnv,model,maxTurns:task.maxTurns,diagnosticDir:followDir,settingsFile,resume:first.sessionId,followUp:task.followUp.prompt,diagnostic:{mode:condition,taskId:task.id,turn:2,agentVersion:agentInfo.version,resumedSession:first.sessionId}})
  const hook=HOOK_MODES.has(condition)?await hookDelivery(followDir,{env,since:result.startedAtEpochMs}):{}
  const reads=[...new Set(result.metrics.filesOpened??[])]
  const answer=judgeAnswer(judgeTask,result.metrics.structured)
  const grounding=judgePaths(judgeTask,[...firstReads,...reads,...(hook.hookSourceFiles??[])])
  const hints=hook.hookHints??[]
  return {...base,runId:result.runId,exitCode:result.exitCode,signal:result.signal??null,timedOut:result.timedOut===true,durationMs:result.durationMs,
    inputTokens:result.metrics.usage.inputTokens,uncachedInputTokens:result.metrics.usage.uncachedInputTokens,cachedInputTokens:result.metrics.usage.cachedInputTokens,cacheWriteInputTokens:result.metrics.usage.cacheWriteInputTokens,
    outputTokens:result.metrics.usage.outputTokens,reasoningOutputTokens:result.metrics.usage.reasoningOutputTokens,costUsd:result.metrics.costUsd,modelTurns:result.metrics.turns.length,resultNumTurns:result.metrics.resultNumTurns,
    toolCalls:result.metrics.toolCalls,searchCalls:result.metrics.searchCalls,stellarCalls:result.metrics.stellarCalls,filesOpened:reads.length,filesOpenedList:reads,rawSourceBytesRead:result.metrics.sourceBytesRead,
    rereadFiles:reads.filter(file=>firstReads.includes(file)),newFilesRead:reads.filter(file=>!firstReads.includes(file)),
    answerVerified:answer.verified,answerSuccess:result.exitCode===0?answer.success:false,matchedExpectedFiles:answer.matched,missingExpectedFiles:answer.missing,answerFiles:answer.answerFiles??[],
    sourceGrounded:result.exitCode===0?grounding.success:false,success:result.exitCode===0&&answer.success===true&&grounding.success===true,
    ...hook,hintsRead:hints.filter(file=>reads.includes(file)),hintsExpected:hints.filter(file=>judgeTask.expectedFiles.includes(file)),
    final:result.metrics.structured??result.metrics.finalText,stderr:result.exitCode===0?'':result.stderr.slice(0,4000)}
}
