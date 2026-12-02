import type { CommandRunInput, On, SessionEndInput, ToolCallArgs } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

import { bandPersona, choiceOf, choicesFromStored, isPersonaTool, mainChoices, personaNameIn, personaNames, withChoice } from './persona'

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
/** What the person is asked and what they answer, one answer per question. */
type Dialog = { asked: Record<string, unknown>[]; answers: string[] }

function engine(
  on: On,
  sessionId: { current: string },
  dialog: Dialog = { asked: [], answers: [] },
): { calls: Record<string, unknown>[]; created: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = []
  const created: Record<string, unknown>[] = []
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'strata' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: sessionId.current }))
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'strata' } }))
  on('mcp.call', (_, e) => {
    if (e.tool === 'use_persona') {
      return e.args.name === 'Reviewer' ? text({ name: 'Reviewer', claimedItemCount: 0, howToAct: 'x' }) : refusal(`personaNotFound: ${String(e.args.name)}`)
    }
    if (e.tool === 'create_persona') {
      created.push(e.args)
      return text({ name: String(e.args.name) })
    }
    if (e.tool === 'list_personas') return text({ personas: [{ name: 'Reviewer' }, { name: 'Builder' }] })
    return refusal('unexpected')
  })
  on('tool.call', (_, e) => {
    if ((e as { tool: string }).tool === 'AskUserQuestion') {
      dialog.asked.push(e as unknown as Record<string, unknown>)
      const questions = (e as unknown as { questions: { question: string }[] }).questions
      const answered = dialog.answers.shift() ?? ''
      return { result: { questions, answers: { [questions[0]?.question ?? '']: answered } }, text: answered }
    }
    // The engine's own tag on the call is not what the module was given to change.
    const { tool_use_id: _tag, ...given } = e as unknown as Record<string, unknown>
    calls.push(given)
    if ((e as { tool: string }).tool.endsWith('__use_persona')) {
      return (e as { name?: string }).name === 'Reviewer' ? { result: {}, text: JSON.stringify({ name: 'Reviewer' }) } : { result: {}, isError: true, text: 'personaNotFound' }
    }
    return { result: {}, text: '{}' }
  })
  return { calls, created }
}

const call = (tool: string, args: Record<string, unknown>, agentId?: string): ToolCallArgs =>
  ({ tool, ...args, ...(agentId === undefined ? {} : { agentId }) }) as unknown as ToolCallArgs

const strataCommand = (args: string): CommandRunInput =>
  ({ command: 'strata', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } }) as unknown as CommandRunInput

test('persona is added to a Strata call when the model left it out, and nothing else changes', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  mock.store(on)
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
  mock.store(on)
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
  mock.store(on)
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
  mock.store(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__use_persona', { name: 'Reviewer' }))

  // The subagent has chosen nothing: its call carries no persona.
  await $.tool.call(call('mcp__strata__find', { query: 'x' }, 'agent_1'))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'x', agentId: 'agent_1' })

  // Its own choice is its own: another subagent and the main loop keep theirs.
  await $.tool.call({ tool: 'mcp__strata__use_persona', name: 'Reviewer', agentId: 'agent_1' } as unknown as ToolCallArgs)
  await $.tool.call(call('mcp__strata__find', { query: 'y' }, 'agent_1'))
  expect(calls.at(-1)).toMatchObject({ agentId: 'agent_1', persona: 'Reviewer' })
  await $.tool.call(call('mcp__strata__find', { query: 'z' }, 'agent_2'))
  expect(calls.at(-1)).not.toHaveProperty('persona')
  await $.tool.call(call('mcp__strata__find', { query: 'm' }))
  expect(calls.at(-1)).toEqual({ tool: 'mcp__strata__find', query: 'm', persona: 'Reviewer' })
})

test('/strata persona <name> switches the session and the band shows it; an unknown name changes nothing', async ($, on) => {
  const { calls } = engine(on, { current: 's1' })
  mock.store(on)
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
  mock.store(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const bare = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await bare.find({ type: 'Text', text: /strata/ })).toBeUndefined()
  await bare.unmount()

  await $.command.run(strataCommand('persona Reviewer'))

  // A /clear: the session ends with that reason, and the next one has another id and no start of its own.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as unknown as SessionEndInput)
  id.current = 's2'
  const band = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await band.find({ type: 'Text', text: /Reviewer/ }))?.text).toContain('Reviewer')
  await band.unmount()
  await $.tool.call(call('mcp__strata__find', { query: 'x' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })

  // The choice is the new session's own from then on: it outlives that session's resume under its id.
  await $.session.end({ reason: 'other', sessionId: 's2', resume: { id: 's2' } } as unknown as SessionEndInput)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call(call('mcp__strata__find', { query: 'again' }))
  expect(calls.at(-1)).toMatchObject({ persona: 'Reviewer' })
})

test('a session that never chose gets no persona from another session\'s choice', async ($, on) => {
  const id = { current: 's1' }
  const { calls } = engine(on, id)
  mock.store(on)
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
  expect(choicesFromStored({ strata: 'B', bad: 3, '': 'x' })).toEqual([{ server: 'strata', agentId: null, name: 'B' }])
  expect(choicesFromStored(['a'])).toEqual([])
  expect(choicesFromStored(undefined)).toEqual([])
  expect(bandPersona(many, 'strata')).toBe('B')
  expect(bandPersona([], 'strata')).toBe(null)

  expect(personaNameIn('{"name":" Reviewer "}', 'x')).toBe('Reviewer')
  expect(personaNameIn('not json', ' Asked ')).toBe('Asked')
  expect(personaNameIn(undefined, 3)).toBe(null)
  expect(personaNames('{"personas":[{"name":"A"},{"name":""},{"x":1},{"name":"B"}]}')).toEqual(['A', 'B'])
  expect(personaNames('nope')).toEqual([])
})

const labelsAsked = (dialog: Dialog, index: number): string[] =>
  (dialog.asked[index] as unknown as { questions: { options: { label: string }[] }[] }).questions[0]?.options.map(option => option.label) ?? []

test('/strata persona alone offers the personas and Create new, and takes the one picked', async ($, on) => {
  const dialog: Dialog = { asked: [], answers: ['Builder'] }
  const { calls } = engine(on, { current: 's1' }, dialog)
  mock.store(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const picked = await $.command.run(strataCommand('persona'))
  expect(labelsAsked(dialog, 0)).toEqual(['Reviewer', 'Builder', 'Create new'])
  // The pick is checked with the server like a typed name: the stand-in knows only Reviewer.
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
  mock.store(on)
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
