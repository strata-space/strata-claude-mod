import type { CommandRunInput, On, ToolCallArgs } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const DOC_COUNT = 5
const MINUTE_MS = 60_000

const readOf = (id: string): string =>
  JSON.stringify({
    documentId: id,
    title: `Plan ${id}`,
    format: 'markdown',
    documentVersion: 3,
    content: '# Plan\n\nIntro.\n',
  })

const infoOf = (id: string): string =>
  JSON.stringify({ documentId: id, title: `Plan ${id}`, documentVersion: 3, url: `https://app.strata.space/w/acme/documents/${id}/plan` })

/** What the engine stands for beneath the module, counting the `find` info calls that reach the server. */
function engine(on: On): { infoCalls: string[]; clock: ReturnType<typeof mock.clock> } {
  const infoCalls: string[] = []
  const clock = mock.clock(on)
  on('command.register', () => ({ value: { command: 'strata' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', (_, e) => ({ result: {}, text: readOf(String((e as unknown as { documentId: string }).documentId)) }))
  on('mcp.call', (_, e) => {
    if (e.tool === 'find') {
      const id = String((e.args as { scope: { id: string } }).scope.id)
      infoCalls.push(id)
      return { value: { content: [{ type: 'text', text: infoOf(id) }], isError: false } }
    }
    return { value: { content: [{ type: 'text', text: JSON.stringify({ comments: [] }) }], isError: false } }
  })
  return { infoCalls, clock }
}

type Kit = Parameters<Parameters<typeof test>[1]>[0]

async function readFiveDocuments($: Kit): Promise<void> {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (let n = 1; n <= DOC_COUNT; n += 1) {
    await $.tool.call({ tool: 'mcp__strata__read_document', documentId: `doc_${String(n)}` } as unknown as ToolCallArgs)
  }
}

async function closePane($: Kit): Promise<void> {
  await $.command.run({
    command: 'strata',
    args: 'close',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  } as unknown as CommandRunInput)
}

test('a ledger of five documents with no pane makes no find calls on the clock', async ($, on) => {
  const { infoCalls, clock } = engine(on)
  await readFiveDocuments($)
  await closePane($)
  await clock.settle()
  infoCalls.length = 0
  await clock.advance(10 * MINUTE_MS)
  await clock.settle()
  expect(infoCalls).toEqual([])
})

test('a turn that completes checks the ledger once, a batch of five documents', async ($, on) => {
  const { infoCalls, clock } = engine(on)
  on('turn.complete', () => ({ text: 'done' }))
  await readFiveDocuments($)
  await closePane($)
  await clock.settle()
  infoCalls.length = 0
  await $.turn.complete({ text: 'done' } as never)
  await clock.settle()
  expect([...infoCalls].sort()).toEqual(['doc_1', 'doc_2', 'doc_3', 'doc_4', 'doc_5'])
})

test('a prompt the person submits checks the ledger before the turn starts', async ($, on) => {
  const { infoCalls, clock } = engine(on)
  on('prompt.submit', (_, e) => e)
  await readFiveDocuments($)
  await closePane($)
  await clock.settle()
  infoCalls.length = 0
  await $.prompt.submit({ text: 'continue', origin: { kind: 'composer' } } as never)
  await clock.settle()
  expect(infoCalls.length).toBe(DOC_COUNT)
})

test('a pane with no live watch makes one find call a minute', async ($, on) => {
  const { infoCalls, clock } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__strata__read_document', documentId: 'doc_1' } as unknown as ToolCallArgs)
  await clock.settle()
  infoCalls.length = 0
  await clock.advance(MINUTE_MS - 1)
  await clock.settle()
  expect(infoCalls).toEqual([])
  await clock.advance(1)
  await clock.settle()
  expect(infoCalls).toEqual(['doc_1'])
  await clock.advance(MINUTE_MS)
  await clock.settle()
  expect(infoCalls).toEqual(['doc_1', 'doc_1'])
})
