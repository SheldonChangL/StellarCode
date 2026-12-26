import fs from 'node:fs/promises'
import { openSync, writeSync, closeSync } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { DEFAULT_CONTEXT_BYTES } from '../core/constants.js'

import { completedEvidence, strings as flattenStrings } from './evidence.js'
import { GROUNDING_CONTRACT, HOOK_MODES } from './delivery.js'
import { AGENT_RULE } from '../core/agent-rule.js'
import { STELLAR_GUIDANCE } from '../core/context-envelope.js'

function parseJsonLine(line) {
  try { return JSON.parse(line) } catch { return null }
}

function jsonObjectsFromText(text) {
  const result=[]
  let start=-1,depth=0,inString=false,escaped=false
  for(let i=0;i<text.length;i++) {
    const c=text[i]
    if(start<0) {
      if(c==='{'){start=i;depth=1;inString=false;escaped=false}
      continue
    }
    if(inString) {
      if(escaped){escaped=false;continue}
      if(c==='\\'){escaped=true;continue}
      if(c==='"')inString=false
      continue
    }
    if(c==='"'){inString=true;continue}
    if(c==='{')depth++
    else if(c==='}') {
      depth--
      if(depth===0){result.push(text.slice(start,i+1));start=-1}
    }
  }
  return result
}

function finalJsonFromText(text) {
  if (!text) return null
  try { return JSON.parse(text) } catch {}
  // Claude often explains first and then emits the requested JSON. Prose may itself
  // contain brace examples such as `new Game({...})`, so first-{ / last-} is unsafe.
  const objects=jsonObjectsFromText(text)
  for(let i=objects.length-1;i>=0;i--) {
    try { return JSON.parse(objects[i]) } catch {}
  }
  return null
}

function claudeUsage(raw = {}) {
  const input = Number(raw.input_tokens ?? 0)
  const cacheCreate = Number(raw.cache_creation_input_tokens ?? 0)
  const cacheRead = Number(raw.cache_read_input_tokens ?? 0)
  return {
    inputTokens: input + cacheCreate + cacheRead,
    uncachedInputTokens: input,
    cachedInputTokens: cacheRead,
    cacheWriteInputTokens: cacheCreate,
    outputTokens: Number(raw.output_tokens ?? 0),
    reasoningOutputTokens: 0
  }
}

function codexUsage(raw = {}) {
  return {
    inputTokens: Number(raw.input_tokens ?? 0),
    uncachedInputTokens: Math.max(0, Number(raw.input_tokens ?? 0) - Number(raw.cached_input_tokens ?? 0)),
    cachedInputTokens: Number(raw.cached_input_tokens ?? 0),
    cacheWriteInputTokens: Number(raw.cache_write_input_tokens ?? 0),
    outputTokens: Number(raw.output_tokens ?? 0),
    reasoningOutputTokens: Number(raw.reasoning_output_tokens ?? 0)
  }
}

function estimateTokens(value) { return Math.ceil(Buffer.byteLength(String(value ?? ''), 'utf8') / 4) }

function interactionKind(input) {
  const text=flattenStrings(input).join(' ').toLowerCase()
  if (/\bstellar\s+context\b/.test(text)) return 'stellarContext'
  if (/\bstellar\s+source\b/.test(text)) return 'stellarSource'
  if (/\b(cat|sed|head|tail|awk|bat|less|more)\b|\bread[_-]?file\b/.test(text)) return 'nativeSourceRead'
  return 'otherTool'
}

export function agentBinary(agent, env = process.env) {
  if (agent === 'claude') return env.STELLAR_BENCH_CLAUDE_BIN || 'claude'
  if (agent === 'codex') return env.STELLAR_BENCH_CODEX_BIN || 'codex'
  throw new Error(`Unsupported agent: ${agent}`)
}

// A Node script cannot be spawned directly on Windows, so one named by its .js/.mjs/.cjs path
// runs through the current Node on every platform. Any other binary is spawned as given.
export function agentSpawnTarget(bin, args) {
  return /\.[cm]?js$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args]
}

// Windows names the variable Path, and a copied environment object is case-sensitive.
export function envPath(env) {
  if (process.platform !== 'win32') return env.PATH
  const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH')
  return key ? env[key] : undefined
}

// Agent runs get a time limit and are ended as a whole process tree, so a hung CLI cannot
// stall a campaign and the shells/tools it started cannot outlive it.
export const DEFAULT_AGENT_TIMEOUT_MS = 15 * 60 * 1000
const DEFAULT_KILL_GRACE_MS = 5000
const DEFAULT_PROBE_TIMEOUT_MS = 30 * 1000

function positiveMs(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

// On POSIX the agent leads its own process group (spawned detached), so signalling -pid
// reaches everything it started. Windows has no groups: taskkill /T walks the tree.
function signalTree(child, signal) {
  if (child.pid == null) return
  if (process.platform === 'win32') {
    try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }).on('error', () => {}) } catch {}
    return
  }
  try { process.kill(-child.pid, signal) } catch { try { child.kill(signal) } catch {} }
}

// A detached group does not receive the terminal's Ctrl+C, so end live agents when the
// campaign itself is interrupted or exits, then let the signal take its normal effect.
const liveAgents = new Set()
let exitHooks = null
function removeExitHooks() {
  if (!exitHooks) return
  for (const [event, handler] of Object.entries(exitHooks)) process.removeListener(event, handler)
  exitHooks = null
}
function trackAgent(child) {
  liveAgents.add(child)
  if (exitHooks) return
  const endAll = () => { for (const c of liveAgents) signalTree(c, 'SIGKILL'); liveAgents.clear() }
  exitHooks = { exit: endAll }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    exitHooks[sig] = () => { endAll(); removeExitHooks(); process.kill(process.pid, sig) }
  }
  for (const [event, handler] of Object.entries(exitHooks)) process.on(event, handler)
}
function untrackAgent(child) {
  liveAgents.delete(child)
  if (!liveAgents.size) removeExitHooks()
}

// Spawns `bin args` as a tree that can be ended as one. `onTimeout` runs once when
// `timeoutMs` passes; the tree then gets SIGTERM, and SIGKILL after `killGraceMs`.
function spawnTree(bin, args, options, { timeoutMs, killGraceMs = DEFAULT_KILL_GRACE_MS, onTimeout } = {}) {
  const child = spawn(...agentSpawnTarget(bin, args), { ...options, detached: process.platform !== 'win32' })
  trackAgent(child)
  let timer = null, grace = null
  if (timeoutMs) {
    timer = setTimeout(() => {
      onTimeout?.()
      signalTree(child, 'SIGTERM')
      grace = setTimeout(() => signalTree(child, 'SIGKILL'), killGraceMs)
    }, timeoutMs)
  }
  // When the agent itself is gone, anything still in its group is an orphan.
  child.on('exit', () => { clearTimeout(timer); if (process.platform !== 'win32') signalTree(child, 'SIGKILL') })
  child.on('close', () => { clearTimeout(timer); clearTimeout(grace); untrackAgent(child) })
  child.on('error', () => { clearTimeout(timer); clearTimeout(grace); untrackAgent(child) })
  return child
}

function capture(bin,args,env) {
  const timeoutMs=positiveMs(env?.STELLAR_BENCH_PROBE_TIMEOUT_MS,DEFAULT_PROBE_TIMEOUT_MS)
  return new Promise(resolve=>{
    let timedOut=false
    const child=spawnTree(bin,args,{env,stdio:['ignore','pipe','pipe']},{timeoutMs,killGraceMs:1000,onTimeout:()=>{timedOut=true}})
    let out='';child.stdout.on('data',d=>out+=d);child.stderr.on('data',d=>out+=d)
    child.on('error',e=>resolve({code:null,out,error:e.message}))
    child.on('close',code=>resolve(timedOut?{code:null,out:out.trim(),error:`${path.basename(bin)} ${args.join(' ')} timed out after ${timeoutMs} ms`}:{code,out:out.trim(),error:null}))
  })
}

export async function commandVersion(agent, env = process.env) {
  const bin = agentBinary(agent, env)
  const version=await capture(bin,['--version'],env)
  if(version.code!==0)return {agent,bin,available:false,error:version.error||version.out||'not found',exitCode:version.code}
  const help=await capture(bin,agent==='codex'?['exec','--help']:['--help'],env)
  const required=agent==='codex'
    ? ['--json','--sandbox','--ephemeral','--ignore-user-config','--ignore-rules']
    : ['--output-format','--permission-mode','--allowedTools','--setting-sources','--strict-mcp-config','--mcp-config']
  const missingFlags=help.code===0?required.filter(flag=>!help.out.includes(flag)):required
  return {agent,bin,available:true,compatible:missingFlags.length===0,missingFlags,version:version.out,exitCode:version.code}
}

// The exact StellarCode context command the STELLAR condition must run first. Shared with
// the local latency benchmark so both measure the same request. Built from the prompt only.
export const STELLAR_CONTEXT_FLAGS = ['--compact', '--with-source', '--depth', '1', '--max-files', '6', '--max-lines', '160', '--max-bytes', String(DEFAULT_CONTEXT_BYTES), '--json']
export function stellarContextArgs(prompt) { return ['context', String(prompt), ...STELLAR_CONTEXT_FLAGS] }


// The prompt is built from the task prompt and, for prefetch modes, the StellarCode
// envelope only. Benchmark metadata (category, expected files, match mode) is never an
// input here: callers pass { prompt } alone.
export function benchmarkPrompt(task, mode, { envelope = null, promptStyle = 'default' } = {}) {
  if (promptStyle === 'list-users') return listUsersPrompt(task, mode)
  const common = `You are running a repository-navigation benchmark. Work only inside the current repository. Do not modify files.

Task: ${task.prompt}

Repository source is the source of truth. Before making implementation claims, you must read the relevant source file or source range. Return a concise final JSON object with exactly these fields: {"summary":"...","files":["repo/relative/path"],"symbols":["name"]}. The files field must contain only key source files you actually read during this run.`
  if (mode === 'baseline') return `${common}

Benchmark condition: BASELINE. StellarCode is disabled. Use your normal repository exploration tools (search, grep, file reads, directory inspection) as needed. Do not list a file in the final answer unless you opened its source.`
  if (mode === 'prefetch' || mode === 'prefetch-contract') {
    if (!envelope) throw new Error(`${mode} requires a prefetched StellarCode envelope`)
    // Identical to the pull condition except for delivery: the output of the same
    // stellar context command is already attached, so no first call is needed.
    const contract = mode === 'prefetch-contract' ? `\n\nGrounding contract: ${GROUNDING_CONTRACT}` : ''
    return `${common}

Benchmark condition: STELLAR. The output of the command stellar context ${JSON.stringify(task.prompt)} ${STELLAR_CONTEXT_FLAGS.join(' ')} was already retrieved for this repository before you started; it is attached below as <stellar-grounded-context> (targets and related evidence with source, then related hints). Do not run that command again. ${STELLAR_GUIDANCE}

${envelope}${contract}`
  }
  // The product path: the context arrives through the hook, and the agent rule (which a
  // project carries in CLAUDE.md) is the only StellarCode guidance in the prompt.
  if (HOOK_MODES.has(mode)) return `${common}

Benchmark condition: STELLAR. This repository's project instructions include:

${AGENT_RULE}`
  return `${common}

Benchmark condition: STELLAR. Your first action must be exactly one command: stellar context ${JSON.stringify(task.prompt)} ${STELLAR_CONTEXT_FLAGS.join(' ')}. ${STELLAR_GUIDANCE}`
}

// list-users: name every file that uses something, opened or not. The default prompt accepts
// only files the agent read, which would penalize a complete list confirmed by a search.
// All conditions get the same text; a tool condition only adds a note that its tool exists.
export const PROMPT_STYLES = ['default', 'list-users']
export const LIST_USERS_TOOL_NOTES = {
  baseline: '',
  impact: `

One more command is available through Bash: stellar impact. It reads a prebuilt index of this repository and lists the files that use a symbol. Usage: stellar impact "<path>#<Symbol>" --depth 1, where <path> is the file that defines the symbol and a method is written <Class>.<method>. Each result has a path, isTest, and confidence: "graph" means a resolved reference, "name" means only a call to a member with the same name was found.`
}
function listUsersPrompt(task, mode) {
  if (!Object.hasOwn(LIST_USERS_TOOL_NOTES, mode)) throw new Error(`Prompt style list-users does not support the condition ${mode}`)
  return `You are running a repository-navigation benchmark. Work only inside the current repository. Do not modify files.

Task: ${task.prompt}

Return a concise final JSON object with exactly these fields: {"summary":"...","files":["repo/relative/path"],"symbols":["name"]}. The files field must list every production source file that directly uses what the task describes, whether or not you opened the file. Leave out files that do not use it, the file that defines it, and tests, documentation, examples and generated files.

Use your normal repository exploration tools (search, grep, file reads, directory inspection) as needed.${LIST_USERS_TOOL_NOTES[mode]}`
}

// Every run starts its prompt with a line of its own. Without it, a repeated run of the same
// task inside the provider's prompt-cache lifetime reads the earlier run's prompt from cache
// instead of writing it, and a condition with a long identical prompt looks cheaper than it
// is in real use, where no prompt is sent twice. The system prompt before it stays shared.
export function isolatedPrompt(prompt, runId = randomUUID()) { return `Benchmark run ${runId}.\n\n${prompt}` }

// The second message of a two-turn run: a user's follow-up in the same conversation. The
// conversation already carries the benchmark instructions and a unique first prompt.
export function followUpPrompt(text) {
  return `${text}

Answer with the same final JSON object as before: {"summary":"...","files":["repo/relative/path"],"symbols":["name"]}. The files field must contain only key source files you actually read in this conversation.`
}

// followUp: continue the session `resume` with a follow-up message instead of starting one.
export async function runAgent({ agent, task, mode, cwd, env, model, maxTurns, onEvent, diagnosticDir, diagnostic = {}, envelope = null, promptStyle = 'default', settingsFile = null, resume = null, followUp = null, timeoutMs = null, killGraceMs = DEFAULT_KILL_GRACE_MS }) {
  timeoutMs = positiveMs(timeoutMs ?? env?.STELLAR_BENCH_AGENT_TIMEOUT_MS, DEFAULT_AGENT_TIMEOUT_MS)
  const runId = randomUUID()
  if (followUp != null && (agent !== 'claude' || !resume)) throw new Error('A follow-up turn needs --agent claude and the session to resume')
  const prompt = followUp != null ? followUpPrompt(followUp) : isolatedPrompt(benchmarkPrompt({ prompt: task.prompt }, mode, { envelope, promptStyle }), runId)
  const bin = agentBinary(agent, env)
  let args
  if (agent === 'codex') {
    args=['exec','--json','--sandbox','read-only','--ephemeral','--ignore-user-config','--ignore-rules']
    if (model) args.push('--model',model)
    args.push(prompt)
  } else {
    const isolationDir=env.STELLAR_CACHE_DIR || path.join(cwd,'.stellar-benchmark-cache')
    await fs.mkdir(isolationDir,{recursive:true})
    const emptyMcp=path.join(isolationDir,'empty-mcp.json')
    await fs.writeFile(emptyMcp,JSON.stringify({mcpServers:{}}))
    env={...env,ENABLE_CLAUDEAI_MCP_SERVERS:'false'}
    args=['-p',prompt,'--output-format','stream-json','--verbose','--permission-mode','dontAsk','--allowedTools','Bash,Read,Grep,Glob','--setting-sources','','--strict-mcp-config','--mcp-config',emptyMcp]
    if (resume) args.push('--resume',resume)
    if (model) args.push('--model',model)
    if (maxTurns) args.push('--max-turns',String(maxTurns))
    // Settings given on the command line still apply with every settings source switched off.
    if (settingsFile) args.push('--settings',settingsFile)
  }

  const outputFiles=[]
  if (diagnosticDir) {
    await fs.mkdir(diagnosticDir,{recursive:true,mode:0o700})
    await fs.writeFile(path.join(diagnosticDir,'diagnostic.json'),JSON.stringify({...diagnostic,runId,promptSent:prompt,cwd,PATH:envPath(env),agentBinary:bin,args},null,2)+'\n',{mode:0o600})
    for (const name of ['raw-events.jsonl','stdout.log','stderr.log','event-times.jsonl','interactions.jsonl']) outputFiles.push(openSync(path.join(diagnosticDir,name),'w',0o600))
  }
  const closeOutputs=()=>{for(const fd of outputFiles.splice(0))closeSync(fd)}
  const started=performance.now()
  const startedAtEpochMs=Date.now()
  const metrics={timing:{firstEventMs:null,firstModelEventMs:null},toolCalls:0,searchCalls:0,stellarCalls:0,filesMentioned:new Set(),filesOpened:new Set(),sourceReads:[],sourceBytesRead:0,firstRelevantMs:null,usage:{inputTokens:0,uncachedInputTokens:0,cachedInputTokens:0,cacheWriteInputTokens:0,outputTokens:0,reasoningOutputTokens:0},costUsd:null,finalText:'',structured:null,rawEvents:0,turns:[],resultNumTurns:null,sessionId:null}
  // Model turns: one per distinct assistant message id (one provider call each). Usage on
  // an assistant message is that call's own input accounting.
  const turnById=new Map()
  const pending=new Set()
  const commands=[]
  const toolInputs=new Map(), interactions=[]
  let interactionSequence=0
  const countTool=(input,name)=>{
    const joined=[name,...flattenStrings(input)].join(' ')
    metrics.toolCalls++
    if(isSearchText(joined))metrics.searchCalls++
    if(/\bstellar\b|stellar_/.test(joined))metrics.stellarCalls++
    if(typeof input==='string')commands.push(input)
    else if(input?.command)commands.push(input.command)
  }
  const observe=(input,output,ok,via,startedAt=null,turn=null)=>{
    const atMs=Math.round(performance.now()-started)
    const request=flattenStrings(input).join('\n'),response=flattenStrings(output).join('\n')
    const name=typeof input==='string'?input.slice(0,120):(input?.tool??input?.name??via)
    const interaction={sequence:++interactionSequence,turn,tool:name,kind:interactionKind(input),search:isSearchText([name,...flattenStrings(input)].join(' ')),requestBytes:Buffer.byteLength(request),responseBytes:Buffer.byteLength(response),estimatedRequestTokens:estimateTokens(request),estimatedResponseTokens:estimateTokens(response),durationMs:startedAt==null?null:Math.max(0,atMs-startedAt),startedAtMs:startedAt,completedAtMs:atMs,success:Boolean(ok)}
    if(interaction.kind==='stellarContext') {
      // Which file the agent's own context call returned first (delivery stratification).
      const text=flattenStrings(output).join('\n')
      for(const candidate of [text,...jsonObjectsFromText(text).reverse()]) {
        try { const parsed=JSON.parse(candidate); if(parsed?.targets){interaction.topTarget=parsed.targets[0]?.path??null;interaction.semanticEdges=Array.isArray(parsed.semanticEvidence)?parsed.semanticEvidence.length:null;break} } catch {}
      }
    }
    interactions.push(interaction)
    if(outputFiles.length)writeSync(outputFiles[4],JSON.stringify(interaction)+'\n')
    const evidenceVia=/\bstellar\s+source\b|stellar_source/.test(flattenStrings(input).join(' '))?'stellar':interaction.kind==='stellarContext'?'stellar-context':via
    const p=completedEvidence({input,output,ok,cwd,atMs,via:evidenceVia}).then(e=>{
      for(const file of e.discovered)metrics.filesMentioned.add(file)
      for(const read of e.reads){const r={...read,turn};metrics.filesOpened.add(r.path);metrics.sourceReads.push(r);metrics.sourceBytesRead+=r.bytes}
    })
    pending.add(p);p.finally(()=>pending.delete(p))
  }

  function isSearchText(text) { return /(?:^|[\s;&|])(rg|grep|find|fd|tree|ls)(?:\s|$)/.test(text) || /search|glob|grep/i.test(text) }

  return await new Promise((resolve,reject)=>{
    let timedOut=false
    const child=spawnTree(bin,args,{cwd,env,stdio:['ignore','pipe','pipe']},{timeoutMs,killGraceMs,onTimeout:()=>{timedOut=true}})
    let stdout='',stderr='',buffer=''
    child.on('error',error=>{closeOutputs();reject(error)})
    child.stderr.on('data',d=>{if(outputFiles.length)writeSync(outputFiles[2],d);stderr+=d.toString()})
    child.stdout.on('data',d=>{
      if(outputFiles.length){writeSync(outputFiles[0],d);writeSync(outputFiles[1],d)}
      const text=d.toString();stdout+=text;buffer+=text
      const lines=buffer.split(/\r?\n/);buffer=lines.pop() ?? ''
      for (const line of lines) processLine(line)
    })

    async function processLine(line) {
      const event=parseJsonLine(line); if(!event)return
      metrics.rawEvents++
      if(metrics.sessionId==null&&typeof event.session_id==='string')metrics.sessionId=event.session_id
      const eventAtMs=Math.round(performance.now()-started)
      if(metrics.timing.firstEventMs==null)metrics.timing.firstEventMs=eventAtMs
      if(metrics.timing.firstModelEventMs==null && (event.type==='assistant' || (event.type==='item.started'||event.type==='item.completed')))metrics.timing.firstModelEventMs=eventAtMs
      if(outputFiles.length)writeSync(outputFiles[3],JSON.stringify({event:metrics.rawEvents,atMs:Math.round(performance.now()-started),type:event.type,itemId:event.item?.id??null})+'\n')
      onEvent?.(event)
      if (agent==='codex') {
        if (event.type==='turn.completed' && event.usage) metrics.usage=codexUsage(event.usage)
        const item=event.item
        if (event.type==='item.started' && item && ['command_execution','mcp_tool_call','web_search','file_change','file_read','read_file','tool_call'].includes(item.type)) {
          const input=item.command??{tool:item.tool,input:item.arguments??item.input??item}
          toolInputs.set(item.id,{input,startedAt:Math.round(performance.now()-started)})
          countTool(input,item.tool??item.type)
        }
        if(event.type==='item.completed' && item && item.type!=='agent_message') {
          const recorded=toolInputs.get(item.id)
          const input=recorded?.input??item.command??item.arguments??item.input
          if(input) {
            const output=item.aggregated_output??item.result??item.output??item.content
            const ok=item.type==='command_execution'?item.exit_code===0:item.status!=='failed'&&!item.error&&!item.is_error&&item.result?.isError!==true
            observe(input,output,ok,item.type,recorded?.startedAt)
          }
        }
        if(event.type==='item.completed' && item?.type==='agent_message' && item.text) metrics.finalText=item.text
      } else {
        if (event.type==='result') {
          metrics.usage=claudeUsage(event.usage)
          metrics.costUsd=event.total_cost_usd ?? null
          metrics.finalText=event.result ?? metrics.finalText
          metrics.structured=event.structured_output ?? null
          metrics.resultNumTurns=Number.isFinite(Number(event.num_turns))?Number(event.num_turns):null
        }
        if(event.type==='user' && Array.isArray(event.message?.content)) {
          for(const block of event.message.content) if(block.type==='tool_result') {
            const tool=toolInputs.get(block.tool_use_id)
            if(tool)observe(tool.input,block.content,!block.is_error,tool.name,tool.startedAt,tool.turn)
          }
        }
        const content=event?.message?.content
        let turn=null
        if (event.type==='assistant' && event.message?.id) {
          if(!turnById.has(event.message.id)){const record={turn:turnById.size+1,id:event.message.id,inputTokens:null,outputTokens:null,toolUses:0};turnById.set(event.message.id,record);metrics.turns.push(record)}
          const record=turnById.get(event.message.id);turn=record.turn
          const usage=event.message.usage
          if(usage)record.inputTokens=Number(usage.input_tokens??0)+Number(usage.cache_creation_input_tokens??0)+Number(usage.cache_read_input_tokens??0),record.outputTokens=Number(usage.output_tokens??0)
          if(Array.isArray(content))record.toolUses+=content.filter(block=>block?.type==='tool_use').length
        }
        if (event.type==='assistant' && Array.isArray(content)) {
          for (const block of content) if(block?.type==='tool_use') {
            toolInputs.set(block.id,{name:block.name,input:block.input,startedAt:Math.round(performance.now()-started),turn})
            countTool(block.input,block.name)
          }
        }
      }
    }

    child.on('close',async (code,signal)=>{
      if(buffer.trim()) await processLine(buffer.trim())
      closeOutputs()
      await Promise.allSettled([...pending])
      const durationMs=Math.round(performance.now()-started)
      const structured=metrics.structured ?? finalJsonFromText(metrics.finalText)
      if(diagnosticDir) {
        const estimated={benchmarkPrompt:estimateTokens(prompt),stellarContextRequest:0,stellarContextResponse:0,stellarSourceRequest:0,stellarSourceResponse:0,nativeSourceReads:0,otherToolInputs:0,otherToolOutputs:0}
        for(const interaction of interactions) {
          if(interaction.kind==='stellarContext') { estimated.stellarContextRequest+=interaction.estimatedRequestTokens;estimated.stellarContextResponse+=interaction.estimatedResponseTokens }
          else if(interaction.kind==='stellarSource') { estimated.stellarSourceRequest+=interaction.estimatedRequestTokens;estimated.stellarSourceResponse+=interaction.estimatedResponseTokens }
          else if(interaction.kind==='nativeSourceRead') estimated.nativeSourceReads+=interaction.estimatedResponseTokens
          else { estimated.otherToolInputs+=interaction.estimatedRequestTokens;estimated.otherToolOutputs+=interaction.estimatedResponseTokens }
        }
        estimated.knownTotal=Object.values(estimated).reduce((sum,value)=>sum+value,0)
        estimated.unattributedVsProvider=Math.max(0,metrics.usage.inputTokens-estimated.knownTotal)
        await fs.writeFile(path.join(diagnosticDir,'token-attribution.json'),JSON.stringify({providerReported:{inputTokens:metrics.usage.inputTokens,cachedInputTokens:metrics.usage.cachedInputTokens,outputTokens:metrics.usage.outputTokens},estimated:{...estimated,note:'Estimated from UTF-8 bytes divided by four; provider input includes model context and tool schema that cannot be attributed exactly.'},interactions},null,2)+'\n')
      }
      if(timedOut)stderr+=`${stderr&&!stderr.endsWith('\n')?'\n':''}StellarCode benchmark: agent timed out after ${timeoutMs} ms and was stopped.\n`
      resolve({runId,sessionId:metrics.sessionId,exitCode:code,signal:signal??null,timedOut,timeoutMs,stdout,stderr,durationMs,startedAtEpochMs,commands,metrics:{...metrics,interactions,filesMentioned:[...metrics.filesMentioned].sort(),filesOpened:[...metrics.filesOpened].sort(),structured}})
    })
  })
}
