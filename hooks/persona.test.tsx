import type { CommandRunInput, On, SessionEndInput, ToolCallArgs } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { bandPersona, choiceOf, choicesFromStored, isPersonaTool, mainChoices, personaNameIn, personaNames, storedPersonas, withChoice, writtenAt } from './persona'

const BAND = {
  plugin: 'strata-mod',
  component: 'AbovePrompt',
  requestId: 'band',
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 6,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 5 },
    view: {},
  },
} as const

const text = (value: unknown): { value: { content: { type: 'text'; text: string }[]; isError: boolean } } => ({
  value: { content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError: false },
})
const refusal = (message: string): { value: { content: { type: 'text'; text: string }[]; isError: boolean } } => ({
  value: { content: [{ type: 'text', text: message }], isError: true },
})

/** What the engine stands for beneath the module, with the tool calls that reached it recorded. */
/** The plugin's store in memory, as the engine keeps it, with faults a test can switch on. */
type MemoryStore = { rows: Map<string, unknown>; failGets: number; isSetFailing: boolean }

function memoryStore(on: On, entries: Record<string, unknown> = {}): MemoryStore {
  const store: MemoryStore = { rows: new Map(Object.entries(entries)), failGets: 0, isSetFailing: false }
  on('store.get', (_, e) => {
    if (store.failGets > 0) {
      store.failGets -= 1
      throw new Error('store unavailable')
    }
    return { value: store.rows.get(e.key) }
  })
  on('store.set', (_, e) => {
    if (store.isSetFailing) throw new Error('store full')
    store.rows.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    store.rows.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...store.rows.keys()] }))
  return store
}

/** A `use_persona` answer held until the test lets it go. */
type Gate = { held: Promise<void> | null }

/** What the person is asked and what they answer, one answer per question. */
type Dialog = { asked: Record<string, unknown>[]; answers: string[] }

function engine(
  on: On,
  sessionId: { current: string },
  dialog: Dialog = { asked: [], answers: [] },
  gate: Gate = { held: null },
): { calls: Record<string, unknown>[]; created: Record<string, unknown>[]; clock: ReturnType<typeof mock.clock> } {
  const calls: Record<string, unknown>[] = []
  const created: Record<string, unknown>[] = []
  const clock = mock.clock(on)
  on('command.register', () => ({ value: { command: 'strata' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: sessionId.current }))
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'strata' } }))
  on('mcp.call', (_, e) => {
    if (e.tool === 'use_persona') {
      return ['Reviewer', 'Builder'].includes(String(e.args.name)) ? text({ name: String(e.args.name), claimedItemCount: 0, howToAct: 'x' }) : refusal(`personaNotFound: ${String(e.args.name)}`)
    }
    if (e.tool === 'create_persona') {
      created.push(e.args)
      return text({ name: String(e.args.name) })
    }
    if (e.tool === 'list_personas') return text({ personas: [{ name: 'Reviewer' }, { name: 'Builder' }] })
    return refusal('unexpected')
  })
  on('tool.call', async (_, e) => {
    if ((e as { tool: string }).tool === 'AskUserQuestion') {
      dialog.asked.push(e as unknown as Record<string, unknown>)
      const questions = (e as unknown as { questions: { question: string }[] }).questions
      const answered = dialog.answers.shift() ?? ''
      return { result: { questions, answers: { [questions[0]?.question ?? '']: answered } }, text: answered }
    }
    // The engine's own tag on the call is not what the module was given to change.
    const { tool_use_id: _tag, ...given } = e as unknown as Record<string, unknown>
    calls.push(given)
    // Another server's tool of the same name, answering as one that does not know personas.
    if ((e as { tool: string }).tool === 'mcp__other__use_persona') return { result: {}, text: 'unsupported' }
    if ((e as { tool: string }).tool.endsWith('__use_persona')) {
      if (gate.held !== null) await gate.held
      const asked = (e as { name?: string }).name ?? ''
      return ['Reviewer', 'Builder'].includes(asked) ? { result: {}, text: JSON.stringify({ name: asked }) } : { result: {}, isError: true, text: 'personaNotFound' }
    }
    return { result: {}, text: '{}' }
  })
  return { calls, created, clock }
}

const call = (tool: string, args: Record<string, unknown>, agentId?: string): ToolCallArgs =>
  ({ tool, ...args, ...(agentId === undefined ? {} : { agentId }) }) as unknown as ToolCallArgs

const strataCommand = (args: string): CommandRunInput =>
  ({ command: 'strata', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } }) as unknown as CommandRunInput

test('persona is added to a Strata call when the model left it out, and nothing else changes', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__use_persona', { name: 'Reviewer' }))

  await $.tool.call(call('mcp__strata__replace_document_text', { documentId: 'doc_1', oldText: 'a', newText: 'b' }))
  const sent = calls.at(-1)
  expect(sent).toEqual({ tool: 'mcp__strata__replace_document_text', documentId: 'doc_1', oldText: 'a', newText: 'b', persona: 'Reviewer' })

  // The plugin's own bundled server and a user's server of another name are Strata servers by what the loop chose on them, not by a prefix.
  await $.tool.call(call('mcp__plugin_strata-mod_strata__use_persona', { name: 'Reviewer' }))
  await $.tool.call(call('mcp__plugin_strata-mod_strata__find', { query: 'x' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__plugin_strata-mod_strata__find', query: 'x', persona: 'Reviewer' })
})

test('a persona the model passed wins, and a server with no choice gets none', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // No choice yet: the call goes as the model made it.
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'x' })

  await $.tool.call(call('mcp__strata__use_persona', { name: 'Reviewer' }))
  await $.tool.call(call('mcp__strata__find', { query: 'x', persona: 'Builder' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'x', persona: 'Builder' })

  // A server the loop chose nothing on, and any tool that is not an MCP tool, are left alone.
  await $.tool.call(call('mcp__other__find', { query: 'x' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__other__find', query: 'x' })
  await $.tool.call(call('Bash', { command: 'ls' }))
  expect(calls.at(-1)).toEqual({ tool: 'Bash', command: 'ls' })
})

test('the persona tools take no persona argument, and a refused use_persona chooses nothing', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__use_persona', { name: 'Nobody' }))
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'x' })

  await $.tool.call(call('mcp__strata__use_persona', { name: 'Reviewer' }))
  for (const tool of ['list_personas', 'use_persona', 'create_persona']) {
    await $.tool.call(call(`mcp__strata__${tool}`, tool === 'list_personas' ? {} : { name: 'Reviewer' }))
    expect(calls.at(-1)).not.toHaveProperty('persona')
  }
})

test('each agent loop has its own persona: a subagent neither takes the main one nor changes it', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__use_persona', { name: 'Reviewer' }))

  // The subagent has chosen nothing: its call carries no persona.
  await $.tool.call(call('mcp__strata__find', { query: 'x' }, 'agent_1'))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'x', agentId: 'agent_1' })

  // Its own choice is its own, and a different name: another subagent and the main loop keep theirs.
  await $.tool.call({ tool: 'mcp__strata__use_persona', name: 'Builder', agentId: 'agent_1' } as unknown as ToolCallArgs)
  await $.tool.call(call('mcp__strata__find', { query: 'y' }, 'agent_1'))
  expect(calls.at(-1)).toMatchObject({ agentId: 'agent_1', persona: 'Builder' })
  await $.tool.call(call('mcp__strata__find', { query: 'z' }, 'agent_2'))
  expect(calls.at(-1)).not.toHaveProperty('persona')
  await $.tool.call(call('mcp__strata__find', { query: 'm' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'm', persona: 'Reviewer' })
})

test('/strata persona <name> switches the session and the band shows it; an unknown name changes nothing', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const refused = await $.command.run(strataCommand('persona Nobody'))
  expect(refused.text).toContain('not changed')
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).not.toHaveProperty('persona')

  const done = await $.command.run(strataCommand('persona Reviewer'))
  expect(done.text).toContain('Reviewer')
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const band = await $.ui.mount({ ...BAND, surface })
    expect((await band.find({ type: 'Text', text: /Reviewer/ }))?.text).toContain('Reviewer')
    await band.unmount()
  }
})

test('the band names no persona before one is chosen, and the choice outlives a /clear and a resume', async ($, on) => {
  const id = { current: 's1' }
  const { calls } = engine(on, id)
  const store = memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const bare = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await bare.find({ type: 'Text', text: /strata/ })).toBeUndefined()
  await bare.unmount()

  await $.command.run(strataCommand('persona Reviewer'))

  // A /clear: the session ends with that reason, and the next one has another id and no start of its own.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as unknown as SessionEndInput)
  id.current = 's2'
  // What the /clear hands on lives in this process only: the store holds the session's own row and nothing shared another process could take.
  expect([...store.rows.keys()]).toEqual(['personas:s1'])
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Text', text: /Reviewer/ }))?.text).toContain('Reviewer')
  await band.unmount()
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })
  expect([...store.rows.keys()].sort()).toEqual(['personas:s1', 'personas:s2'])

  // The choice is the new session's own from then on: it outlives that session's resume under its id.
  await $.session.end({ reason: 'other', sessionId: 's2', resume: { id: 's2' } } as unknown as SessionEndInput)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__find', { query: 'again' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })
})

test('a session that never chose gets no persona from another session\'s choice', async ($, on) => {
  const id = { current: 's1' }
  const { calls } = engine(on, id)
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run(strataCommand('persona Reviewer'))
  // The session ends by an exit: nothing is left for the one after it.
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's1', resume: { id: 's1' } } as unknown as SessionEndInput)

  id.current = 'unrelated'
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'x' })
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await band.find({ type: 'Text', text: /Reviewer/ })).toBeUndefined()
  await band.unmount()

  // The first session, resumed under its own id, has its choice back.
  await $.session.end({ reason: 'resume', sessionId: 'unrelated', resume: { id: 'unrelated' } } as unknown as SessionEndInput)
  id.current = 's1'
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })
})

test('the pure side: choices per server and loop, the stored shape, and the answers read', () => {
  expect(isPersonaTool('use_persona')).toBe(true)
  expect(isPersonaTool('find')).toBe(false)
  const one = withChoice([], { server: 'strata', agentId: null, name: 'A' })
  const two = withChoice(one, { server: 'strata', agentId: null, name: 'B' })
  expect(two).toEqual([{ server: 'strata', agentId: null, name: 'B' }])
  expect(choiceOf(two, 'strata', null)).toBe('B')
  expect(choiceOf(two, 'strata', 'agent_1')).toBe(null)
  expect(choiceOf(two, 'other', null)).toBe(null)

  let many = two
  for (let index = 0; index < 60; index += 1) many = withChoice(many, { server: 'strata', agentId: `agent_${String(index)}`, name: 'X' })
  expect(many.filter(choice => choice.agentId !== null)).toHaveLength(50)
  expect(choiceOf(many, 'strata', null)).toBe('B')
  expect(choiceOf(many, 'strata', 'agent_0')).toBe(null)
  expect(choiceOf(many, 'strata', 'agent_59')).toBe('X')

  expect(mainChoices(many)).toEqual({ strata: 'B' })
  expect(choicesFromStored({ at: 1, choices: { strata: 'B', bad: 3, '': 'x' } })).toEqual([{ server: 'strata', agentId: null, name: 'B' }])
  expect(choicesFromStored({ strata: 'B' })).toEqual([])
  expect(choicesFromStored(['a'])).toEqual([])
  expect(choicesFromStored(undefined)).toEqual([])
  expect(bandPersona(many, 'strata')).toBe('B')
  expect(bandPersona([], 'strata')).toBe(null)

  expect(personaNameIn('{"name":" Reviewer "}')).toBe('Reviewer')
  // Another server's answer is not Strata's: the name asked for is never taken in its place.
  expect(personaNameIn('unsupported')).toBe(null)
  expect(personaNameIn('{"ok":true}')).toBe(null)
  expect(personaNameIn('{"name":"  "}')).toBe(null)
  expect(personaNameIn(undefined)).toBe(null)
  // A server named like a prototype key keeps its choice.
  const odd = mainChoices([{ server: '__proto__', agentId: null, name: 'P' }])
  expect(Object.keys(odd)).toEqual(['__proto__'])
  expect(choicesFromStored(JSON.parse(JSON.stringify(storedPersonas([{ server: '__proto__', agentId: null, name: 'P' }], 7))))).toEqual([
    { server: '__proto__', agentId: null, name: 'P' },
  ])
  expect(writtenAt(storedPersonas([], 7))).toBe(7)
  expect(writtenAt('x')).toBe(0)
  expect(personaNames('{"personas":[{"name":"A"},{"name":""},{"x":1},{"name":"B"}]}')).toEqual(['A', 'B'])
  expect(personaNames('nope')).toEqual([])
})

const labelsAsked = (dialog: Dialog, index: number): string[] =>
  (dialog.asked[index] as unknown as { questions: { options: { label: string }[] }[] }).questions[0]?.options.map(option => option.label) ?? []

test('/strata persona alone offers the personas and Create new, and takes the one picked', async ($, on) => {
  const dialog: Dialog = { asked: [], answers: ['Nobody'] }
  const { calls } = engine(on, { current: 's1' }, dialog)
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const picked = await $.command.run(strataCommand('persona'))
  expect(labelsAsked(dialog, 0)).toEqual(['Reviewer', 'Builder', 'Create new'])
  // The pick is checked with the server like a typed name: an unknown one changes nothing.
  expect(picked.text).toContain('not changed')
  dialog.answers.push('Reviewer')
  const again = await $.command.run(strataCommand('persona'))
  expect(again.text).toContain('Reviewer')
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })
})

test('Create new asks for a name, makes the persona, and acts as it; Cancel leaves the session as it was', async ($, on) => {
  const dialog: Dialog = { asked: [], answers: ['Create new', 'Cancel'] }
  const { calls, created } = engine(on, { current: 's1' }, dialog)
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const cancelled = await $.command.run(strataCommand('persona'))
  expect(cancelled.text).toContain('not changed')
  expect(created).toEqual([])

  dialog.answers.push('Create new', 'Triager')
  const made = await $.command.run(strataCommand('persona'))
  expect(created).toEqual([{ name: 'Triager' }])
  expect(made.text).toContain('Triager')
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Triager' })
})

test('a write after the call throws, and the call still ran once', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  const store = memoryStore(on)
  store.isSetFailing = true
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ran = await $.tool.call(call('mcp__strata__use_persona', { name: 'Reviewer' }))
  expect(calls.filter(one => one.tool === 'mcp__strata__use_persona')).toHaveLength(1)
  expect(ran.text).toContain('Reviewer')
})

test('a load that failed is tried again on the next call', async ($, on) => {
  const { calls } = engine(on, { current: 's9' })
  // A fresh process resumed session s9: the store holds its choice, and the first read fails.
  const store = memoryStore(on, { 'personas:s9': { at: 5, choices: { strata: 'Reviewer' } } })
  store.failGets = 1
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__find', { query: 'a' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'a' })
  await $.tool.call(call('mcp__strata__find', { query: 'b' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })
})

test('a resume in a fresh process reads the choice from the store, and an unrelated row stays out', async ($, on) => {
  const { calls } = engine(on, { current: 's9' })
  memoryStore(on, {
    'personas:s9': { at: 5, choices: { strata: 'Reviewer' } },
    'personas:other': { at: 6, choices: { strata: 'Builder' } },
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Text', text: /Reviewer/ }))?.text).toContain('Reviewer')
  await band.unmount()
})

test('a use_persona answer that arrives after the session moved on is saved to the session that asked', async ($, on) => {
  const id = { current: 's1' }
  let release: () => void = () => undefined
  const gate: Gate = { held: new Promise<void>(resolve => (release = resolve)) }
  const { calls, clock } = engine(on, id, { asked: [], answers: [] }, gate)
  const store = memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const pending = $.tool.call(call('mcp__strata__use_persona', { name: 'Reviewer' }))
  await clock.settle()
  // The session moves on to s2 (a /clear) while the answer is out.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as unknown as SessionEndInput)
  id.current = 's2'
  release()
  await pending
  expect([...store.rows.keys()]).toEqual(['personas:s1'])
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).not.toHaveProperty('persona')
})

test('a use_persona answer from a tool that is not Strata\'s marks no server', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  memoryStore(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__other__use_persona', { name: 'Reviewer' }))
  await $.tool.call(call('mcp__other__find', { query: 'x' }))
  expect(calls.filter(one => one.tool === 'mcp__other__find').at(-1)).toEqual({ tool: 'mcp__other__find', query: 'x' })
})

test('the store keeps the newest 50 rows by their own time, however the keys are ordered', async ($, on) => {
  engine(on, { current: 'zz-new' })
  const rows: Record<string, unknown> = {}
  // Keys sorted against their times: a key-order prune would drop the wrong ones.
  for (let index = 0; index < 60; index += 1) rows[`personas:s${String(99 - index).padStart(2, '0')}`] = { at: 1000 + index, choices: { strata: 'X' } }
  const store = memoryStore(on, rows)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run(strataCommand('persona Reviewer'))
  const kept = [...store.rows.keys()].filter(key => key.startsWith('personas:'))
  expect(kept).toHaveLength(50)
  expect(kept).toContain('personas:zz-new')
  // The oldest by time (at 1000, key s99) went, the newest by time (at 1059, key s40) stayed.
  expect(kept).not.toContain('personas:s99')
  expect(kept).toContain('personas:s40')
})
