// Fixture-only replacement for the pinned check-505.cjs, targeting 507-discovery.patch.
// Offline only. Supply a trusted reviewed app/page.tsx and an existing TypeScript module.
const assert = require('node:assert/strict')
const ts = require(process.env.TYPESCRIPT || 'typescript')
const source = require('node:fs').readFileSync(process.argv[2], 'utf8')

function section(first, after) {
  const start = source.indexOf(first)
  const end = source.indexOf(after, start + first.length)
  assert.ok(start >= 0 && end > start, `Missing fixture boundary: ${first} / ${after}`)
  assert.equal(source.lastIndexOf(first), start, `Ambiguous fixture boundary: ${first}`)
  return source.slice(start, end)
}

// Use the candidate's own Set creation, rotation, cleanup, restore and click logic.
// No page import, real hooks, storage, chat client, cart handler or MCP implementation.
const lifecycle = section('  const pendingSuggestions =', '  // A returning shopper')
const handler = section('  const handleSuggestionClick =', '  // When the assistant')
const compiled = ts.transpileModule(lifecycle + '\n' + handler, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true,
})
assert.deepEqual(compiled.diagnostics, [])
const request = {toolName:'discoverProducts',input:{query:'shirts'},prompt:'find shirts'}
const copy = () => JSON.parse(JSON.stringify(request))
const other = {...request,input:{query:'socks'},prompt:'find socks'}

function fixture() {
  const activeThreadIdRef = {current:null}
  const restoredThreadIdRef = {current:null}
  const jobs = [], queued = [], fallbacks = [], errors = []
  const listeners = new Map()
  let stops = 0, visible = [], cleanup
  const bindings = {
    activeThreadIdRef, restoredThreadIdRef, restoringMessagesSignatureRef:{current:null},
    typedEarly:'', setInput:()=>{}, setDirectCartMessage:()=>{},
    useRef:current=>({current}), useCallback:fn=>fn,
    useEffect:effect=>{ cleanup = effect() },
    window:{
      addEventListener:(name,fn)=>listeners.set(name,fn),
      removeEventListener:(name,fn)=>{ assert.equal(listeners.get(name),fn); listeners.delete(name) },
    },
    stop:()=>{ stops++ },
    callDiscoveryTool:input=>new Promise((resolve,reject)=>jobs.push({input,resolve,reject})),
    // restoreThread installs an array. Hold suggestion updaters until explicitly released.
    setMessages:update=>{
      if (typeof update === 'function') queued.push(update)
      else { assert.ok(Array.isArray(update)); visible = update }
    },
    discoveryMessage:(_request,output)=>({role:'assistant',output}),
    sendMessage:value=>{ fallbacks.push(value.text) },
    console:{error:(...args)=>errors.push(args)},
  }
  const {click,restore,pending} = Function(...Object.keys(bindings), compiled.outputText +
    '\nreturn {click:handleSuggestionClick,restore:restoreThread,pending:pendingSuggestions}')(...Object.values(bindings))
  function visit(id, marker) {
    const before = pending.current
    const messages = Object.freeze([Object.freeze({id:marker})])
    // The caller restores synchronously, then the active ID ref follows on render.
    restore({id,messages,draft:''})
    activeThreadIdRef.current = id
    assert.equal(restoredThreadIdRef.current,id)
    assert.equal(visible,messages)
    assert.notEqual(pending.current,before,'restore must replace, not clear, the visit set')
    assert.equal(pending.current.size,0)
    return pending.current
  }
  function flush() {
    assert.equal(queued.length,1)
    visible = queued.shift()(visible)
    return visible
  }
  return {click, visit, pending, jobs, queued, fallbacks, errors, flush,
    visible:()=>visible, stops:()=>stops, hide:()=>listeners.get('pagehide')(),
    dispose:()=>{ cleanup(); assert.equal(listeners.size,0) }}
}

function settle(job, fail, label) {
  if (fail) job.reject(new Error(label))
  else job.resolve(label)
}
function quiet(f) {
  assert.deepEqual(f.fallbacks,[])
  assert.deepEqual(f.errors,[])
  assert.equal(f.queued.length,0)
}
function currentOutcome(f, fail, label, marker) {
  assert.equal(f.pending.current.size,0)
  if (fail) {
    assert.deepEqual(f.fallbacks,[request.prompt])
    assert.equal(f.errors.length,1)
    assert.equal(f.errors[0][1].message,label)
    assert.equal(f.queued.length,0)
    assert.deepEqual(f.visible(),[{id:marker}])
  } else {
    const rows = f.flush()
    assert.equal(rows.length,3)
    assert.deepEqual(rows[0],{id:marker})
    assert.equal(rows[1].role,'user')
    assert.equal(rows[1].parts[0].text,request.prompt)
    assert.deepEqual(rows[2],{role:'assistant',output:label})
    quiet(f)
  }
}

async function late(oldFails, currentFails) {
  const f = fixture()
  const firstSet = f.visit('A','A1')
  const first = f.click(request), duplicate = f.click(copy())
  assert.equal(f.jobs.length,1,'double tap dispatched twice')
  assert.equal(f.stops(),1)
  await duplicate
  const distinct = f.click(other)
  assert.equal(firstSet.size,2,'distinct serialized requests must be independent')
  const middleSet = f.visit('B','B1')
  const middle = f.click(copy())
  assert.equal(f.jobs.length,3)
  assert.equal(middleSet.size,1)
  const currentSet = f.visit('A','A2')
  assert.notEqual(firstSet,currentSet)
  const current = f.click(copy())
  assert.equal(f.jobs.length,4,'old A must not suppress identical restored A')
  assert.equal(currentSet.size,1)
  assert.equal(f.stops(),4)
  // Deliberately release A1 only after A2 owns an identical key.
  settle(f.jobs[0],oldFails,'A1')
  await first
  assert.equal(firstSet.size,1,'A1 finally must delete only its own key')
  assert.equal(currentSet.size,1,'A1 finally released A2')
  quiet(f)
  const third = f.click(copy())
  assert.equal(f.jobs.length,4,'third tap bypassed A2 suppression after stale cleanup')
  assert.equal(f.stops(),4)
  await third
  settle(f.jobs[1],!oldFails,'A1-other')
  settle(f.jobs[2],oldFails,'B1')
  await Promise.all([distinct,middle])
  assert.equal(firstSet.size,0)
  assert.equal(middleSet.size,0)
  assert.equal(currentSet.size,1)
  assert.deepEqual(f.visible(),[{id:'A2'}])
  quiet(f)
  settle(f.jobs[3],currentFails,'A2')
  await current
  currentOutcome(f,currentFails,'A2','A2')
  // Same visit can retry only after current completion. Retire it before settling.
  const retry = f.click(copy())
  assert.equal(f.jobs.length,5)
  assert.equal(f.stops(),5)
  f.hide()
  assert.notEqual(f.pending.current,currentSet)
  settle(f.jobs[4],true,'hidden')
  await retry
  assert.equal(currentSet.size,0)
  assert.equal(f.errors.length,currentFails ? 1 : 0)
  assert.equal(f.fallbacks.length,currentFails ? 1 : 0)
  assert.equal(f.queued.length,0)
  f.dispose()
}

async function deferredUpdater() {
  const f = fixture()
  const firstSet = f.visit('A','A1')
  const first = f.click(request)
  settle(f.jobs[0],false,'A1')
  await first
  assert.equal(f.queued.length,1,'expected a current result to enqueue its updater')
  assert.equal(firstSet.size,0,'finally precedes deferred updater execution')
  f.visit('B','B1')
  const currentSet = f.visit('A','A2')
  const current = f.click(copy())
  assert.equal(f.jobs.length,2)
  const restored = f.visible()
  assert.equal(f.flush(),restored,'old updater must return the exact restored array')
  assert.deepEqual(restored,[{id:'A2'}])
  assert.equal(currentSet.size,1)
  quiet(f)
  settle(f.jobs[1],false,'A2')
  await current
  currentOutcome(f,false,'A2','A2')
  f.dispose()
}

async function cleanupWhilePending() {
  const f = fixture()
  const old = f.visit('A','A1')
  const pending = f.click(request)
  f.dispose()
  assert.notEqual(f.pending.current,old)
  settle(f.jobs[0],false,'unmounted')
  await pending
  assert.equal(old.size,0)
  quiet(f)
}

async function check() {
  for (const oldFails of [false,true]) {
    for (const currentFails of [false,true]) await late(oldFails,currentFails)
  }
  await deferredUpdater()
  await cleanupWhilePending()
}
// Node can exit with outstanding promises. An unfinished sequence must not look green.
process.exitCode = 1
check().then(()=>{process.exitCode=0; console.log('PASS')}).catch(error=>{console.error(error);process.exitCode=1})
