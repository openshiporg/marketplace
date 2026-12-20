import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

// Run the page's restore callback with its render refs, not a storage or chat client.
const ts: typeof import('typescript') = createRequire(process.cwd() + '/package.json')('typescript')
const source = readFileSync('app/page.tsx', 'utf8')
const start = source.indexOf('  const restoreThread =')
const end = source.indexOf('  // A returning shopper', start)
assert.ok(start >= 0 && end > start)
const code = ts.transpileModule(source.slice(start, end), {
  compilerOptions: {target: ts.ScriptTarget.ES2022}, reportDiagnostics: true,
})
assert.deepEqual(code.diagnostics, [])
function prompt(typedEarly = 'red shoes') {
  let input = '', visits = 0
  const restoredThreadIdRef = {current: null as string | null}
  const ports = {
    typedEarly, restoredThreadIdRef, restoringMessagesSignatureRef:{current:null},
    useCallback: (fn: unknown) => fn, endDiscoveryVisit: () => { visits++ },
    setInput: (value: string) => { input = value }, setMessages: () => {}, setDirectCartMessage: () => {},
  }
  const restore = Function(...Object.keys(ports), code.outputText + ';return restoreThread')(...Object.values(ports))
  return (id: string, draft = '') => {
    const prior = visits
    restore({id, draft, messages: []})
    assert.equal(restoredThreadIdRef.current, id)
    assert.equal(visits, prior + 1)
    return input
  }
}
test('first prompt retains text typed before hydration', () => {
  assert.equal(prompt()('A'), 'red shoes')
})
test('an existing draft retains priority over early input', () => {
  assert.equal(prompt()('A','coffee'), 'coffee')
})
test('a new search starts blank after early input', () => {
  const visit = prompt(); visit('A'); assert.equal(visit('B'), '')
})
test('early input cannot leak out of a restored draft', () => {
  const visit = prompt(); visit('A','coffee'); assert.equal(visit('B'), '')
})
test('returning to a cleared prompt does not resurrect the original query', () => {
  const visit = prompt(); visit('A'); visit('B','tea'); assert.equal(visit('A'), '')
})
test('later thread restores its own query verbatim', () => {
  const visit = prompt(); visit('A'); assert.equal(visit('B',' winter coats '), ' winter coats ')
})
test('returning to an edited query uses the saved text', () => {
  const visit = prompt(); visit('A'); visit('B'); assert.equal(visit('A','blue shoes'), 'blue shoes')
})
test('another empty thread stays blank after several switches', () => {
  const visit = prompt(); visit('A'); visit('B','tea'); visit('A','coffee'); assert.equal(visit('C'), '')
})
test('no pre-hydration input leaves both blank prompts empty', () => {
  const visit = prompt(''); assert.equal(visit('A'), ''); assert.equal(visit('B'), '')
})
