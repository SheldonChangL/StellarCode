import readline from 'node:readline'
import { searchProject, fileDetail, symbolLookup, related, impact, contextForTask, architectureOverview, sourceExcerpt } from '../query/query-service.js'
import { projectSummaries } from '../storage/registry.js'
import { DEFAULT_CONTEXT_BYTES } from '../core/constants.js'
import { resolveAnyProject } from '../core/global-runtime.js'
import { VERSION } from '../core/version.js'

const PROTOCOL_VERSION = '2025-06-18'
const projectFields = {
  project:{type:'string',description:'Registered project name, UUID/prefix, or path. Omit when MCP runs inside a StellarCode repo.'},
  projectId:{type:'string',description:'Registered project UUID or prefix.'},
  projectPath:{type:'string',description:'Repository path (backward compatible).'}
}

const tools = [
  { name:'stellar_projects', description:'List all StellarCode projects registered on this computer, including active/idle/missing lifecycle state.', inputSchema:{type:'object',properties:{},additionalProperties:false} },
  { name:'stellar_search', description:'Search indexed files and symbols. Use this before broad repository grep/find.', inputSchema:{type:'object',properties:{query:{type:'string'},limit:{type:'integer',minimum:1,maximum:50},...projectFields},required:['query'],additionalProperties:false} },
  { name:'stellar_file', description:'Return compact facts for one indexed file: purpose, symbols, imports, reverse dependencies and tests.', inputSchema:{type:'object',properties:{path:{type:'string'},...projectFields},required:['path'],additionalProperties:false} },
  { name:'stellar_symbol', description:'Resolve a symbol name to file and line ranges.', inputSchema:{type:'object',properties:{query:{type:'string'},limit:{type:'integer',minimum:1,maximum:30},...projectFields},required:['query'],additionalProperties:false} },
  { name:'stellar_related', description:'Return direct incoming/outgoing repository relationships for a file or symbol.', inputSchema:{type:'object',properties:{target:{type:'string'},limit:{type:'integer',minimum:1,maximum:100},...projectFields},required:['target'],additionalProperties:false} },
  { name:'stellar_impact', description:'Files that use a symbol (target "path#Name" or a name) or any symbol of a file (target a path): every direct user, through re-exports and workspace packages, then importers of those up to depth. Method calls matched only by name are marked confidence "name".', inputSchema:{type:'object',properties:{target:{type:'string'},depth:{type:'integer',minimum:1,maximum:6},limit:{type:'integer',minimum:1,maximum:200},...projectFields},required:['target'],additionalProperties:false} },
  { name:'stellar_context', description:'Return compact primary targets plus bounded grounded related evidence. relatedHints are metadata only.', inputSchema:{type:'object',properties:{task:{type:'string'},withSource:{type:'boolean',description:'Attach bounded live source excerpts for primary targets and high-confidence related evidence.'},depth:{type:'integer',minimum:0,maximum:2,description:'Related navigation depth. Defaults to 1 when withSource=true, otherwise 0.'},...projectFields},required:['task'],additionalProperties:false} },
  { name:'stellar_source', description:'Read a bounded repository source excerpt after StellarCode locates a file. Use this before implementation claims instead of answering from metadata alone.', inputSchema:{type:'object',properties:{path:{type:'string'},lines:{type:'string',description:'Line range START:END, e.g. 47:116'},...projectFields},required:['path'],additionalProperties:false} },
  { name:'stellar_architecture', description:'Return deterministic application entries, structural core files, role counts, galaxies and modules.', inputSchema:{type:'object',properties:{...projectFields},additionalProperties:false} }
]

async function projectPathFor(args, defaultProject, queryOptions) {
  const reference = args.projectId || args.project || args.projectPath || defaultProject || null
  const resolved = await resolveAnyProject(reference, queryOptions)
  return resolved.root
}

async function invoke(name, args = {}, defaultProject = null, queryOptions = {}) {
  if (name === 'stellar_projects') return projectSummaries(queryOptions)
  const project = await projectPathFor(args, defaultProject, queryOptions)
  if (name === 'stellar_search') return searchProject(project, args.query, { ...queryOptions, limit: args.limit ?? 10 })
  if (name === 'stellar_file') return fileDetail(project, args.path, queryOptions)
  if (name === 'stellar_symbol') return symbolLookup(project, args.query, { ...queryOptions, limit: args.limit ?? 10 })
  if (name === 'stellar_related') return related(project, args.target, { ...queryOptions, limit: args.limit ?? 30 })
  if (name === 'stellar_impact') return impact(project, args.target, { ...queryOptions, depth: args.depth ?? 3, limit: args.limit ?? 50 })
  if (name === 'stellar_context') return contextForTask(project,args.task,{...queryOptions,compact:true,depth:args.depth??(args.withSource===true?1:0),maxFiles:6,maxLines:160,maxBytes:DEFAULT_CONTEXT_BYTES,withSource:args.withSource===true})
  if (name === 'stellar_source') return sourceExcerpt(project, args.path, { ...queryOptions, lines: args.lines })
  if (name === 'stellar_architecture') return architectureOverview(project, queryOptions)
  throw new Error(`Unknown tool: ${name}`)
}

function write(message, output = process.stdout) { output.write(JSON.stringify(message) + '\n') }

function rpcError(id, code, message) { return { jsonrpc:'2.0', id, error:{ code, message } } }

// A JSON-RPC id is a string or number; anything else cannot be echoed back.
function validId(id) { return typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id)) }

export async function handleMcpMessage(message, { defaultProject = null, queryOptions = {} } = {}) {
  // `null`, arrays (batches are not part of MCP) and other non-objects are not requests.
  if (!message || typeof message !== 'object' || Array.isArray(message)) return rpcError(null, -32600, 'Invalid Request')
  const { id, method, params } = message
  const isNotification = !('id' in message)
  if (typeof method !== 'string') return isNotification ? null : rpcError(validId(id) ? id : null, -32600, 'Invalid Request')
  // Notifications never get a response, whatever the method.
  if (isNotification) return null
  if (!validId(id)) return rpcError(null, -32600, 'Invalid Request')
  if (method === 'initialize') {
    return { jsonrpc:'2.0', id, result:{ protocolVersion: params?.protocolVersion || PROTOCOL_VERSION, capabilities:{ tools:{ listChanged:false } }, serverInfo:{ name:'stellarcode', version:VERSION }, instructions:'StellarCode is global. Prefer one stellar_context call with withSource=true before broad search. Source in targets or relatedEvidence is grounded repository source and need not be re-read. relatedHints is navigation metadata only; do not cite it as inspected implementation.' } }
  }
  if (method === 'ping') return { jsonrpc:'2.0', id, result:{} }
  if (method === 'tools/list') return { jsonrpc:'2.0', id, result:{ tools } }
  if (method === 'tools/call') {
    try {
      const data = await invoke(params?.name, params?.arguments ?? {}, defaultProject, queryOptions)
      return { jsonrpc:'2.0', id, result:{ content:[{ type:'text', text:JSON.stringify(data) }], structuredContent:{ result:data }, isError:false } }
    } catch (error) {
      return { jsonrpc:'2.0', id, result:{ content:[{ type:'text', text:JSON.stringify({ error:error.code ?? 'STELLAR_ERROR', message:error.message }) }], isError:true } }
    }
  }
  return rpcError(id, -32601, `Method not found: ${method}`)
}

export async function startMcpServer(options = {}) {
  const input = options.input ?? process.stdin
  const output = options.output ?? process.stdout
  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  for await (const line of rl) {
    if (!line.trim()) continue
    let message
    try { message = JSON.parse(line) } catch {
      write(rpcError(null, -32700, 'Parse error'), output)
      continue
    }
    // One bad message must never end the loop: later requests still get answers.
    let response
    try {
      response = await handleMcpMessage(message, { defaultProject: options.projectPath ?? null, queryOptions: options.queryOptions ?? {} })
    } catch (error) {
      const id = message && typeof message === 'object' && !Array.isArray(message) && validId(message.id) ? message.id : null
      response = rpcError(id, -32603, `Internal error: ${error?.message ?? error}`)
    }
    if (response) write(response, output)
  }
}

export { tools as mcpTools, invoke as invokeMcpTool }
