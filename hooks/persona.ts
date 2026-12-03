// The persona the session acts as on Strata calls: which tools take one, the
// choices kept per MCP server and per agent loop, and the shapes the persona
// tools answer in. Pure functions: no `$`, no state.

/** The tools that name personas themselves: the server refuses a `persona` argument on them. */
const PERSONA_TOOLS: ReadonlySet<string> = new Set(['list_personas', 'use_persona', 'create_persona'])

/** How many subagent choices are kept: the oldest go first. The main loop's choices are never dropped. */
export const AGENT_CHOICES_MAX = 50

/** One persona chosen for one agent loop on one MCP server. `agentId` is null for the main conversation. */
export type PersonaChoice = { server: string; agentId: string | null; name: string }

/** Whether `tool` is one of the three persona tools, which take no `persona` argument. */
export function isPersonaTool(tool: string): boolean {
  return PERSONA_TOOLS.has(tool)
}

/** The persona chosen for this loop on this server, or null when the loop has not chosen. */
export function choiceOf(choices: readonly PersonaChoice[], server: string, agentId: string | null): string | null {
  return choices.find(one => one.server === server && one.agentId === agentId)?.name ?? null
}

/** `choices` with `choice` in place of the loop's earlier one, and the oldest subagent choices dropped past the cap. */
export function withChoice(choices: readonly PersonaChoice[], choice: PersonaChoice): PersonaChoice[] {
  const rest = choices.filter(one => !(one.server === choice.server && one.agentId === choice.agentId))
  const next = [...rest, choice]
  const agents = next.filter(one => one.agentId !== null)
  const dropped = new Set(agents.slice(0, Math.max(0, agents.length - AGENT_CHOICES_MAX)))
  return next.filter(one => !dropped.has(one))
}

/** The main conversation's choices, by server: what is kept across `/clear` and `--resume`. A prototype-less record, so a server named `__proto__` is a key like any other. */
export function mainChoices(choices: readonly PersonaChoice[]): Record<string, string> {
  const main: Record<string, string> = Object.create(null) as Record<string, string>
  for (const one of choices) if (one.agentId === null) main[one.server] = one.name
  return main
}

/** What the store keeps for one session: its main-conversation choices, and when they were last written. */
export type StoredPersonas = { at: number; choices: Record<string, string> }

/** The store's row for one session, as written. */
export function storedPersonas(choices: readonly PersonaChoice[], at: number): StoredPersonas {
  return { at, choices: mainChoices(choices) }
}

/** The main conversation's choices read from a store row; anything that is not server-to-name pairs reads as none. */
export function choicesFromStored(stored: unknown): PersonaChoice[] {
  const held = typeof stored === 'object' && stored !== null ? (stored as { choices?: unknown }).choices : null
  if (typeof held !== 'object' || held === null || Array.isArray(held)) return []
  const choices: PersonaChoice[] = []
  for (const [server, name] of Object.entries(held)) {
    if (server !== '' && typeof name === 'string' && name !== '') choices.push({ server, agentId: null, name })
  }
  return choices
}

/** When a store row was last written; 0 for a row that says none, so it is the first to go. */
export function writtenAt(stored: unknown): number {
  const at = typeof stored === 'object' && stored !== null ? (stored as { at?: unknown }).at : null
  return typeof at === 'number' && Number.isFinite(at) ? at : 0
}

/**
 * The persona the band names: the one chosen on `preferred` (the server the
 * panes call through), else the first main-conversation choice.
 */
export function bandPersona(choices: readonly PersonaChoice[], preferred: string | null): string | null {
  const main = choices.filter(one => one.agentId === null)
  return (preferred === null ? undefined : main.find(one => one.server === preferred))?.name ?? main[0]?.name ?? null
}

/** Parse a JSON text; null when it is not JSON. */
function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * The name a Strata server's `use_persona` or `create_persona` answered: the
 * `name` of its structured result. Null for any other answer, so a server
 * that has a tool of that name and answers otherwise is not taken for Strata,
 * and the name asked for is never taken in its place.
 */
export function personaNameIn(answer: string | undefined): string | null {
  const value = answer === undefined ? null : jsonOf(answer)
  if (typeof value !== 'object' || value === null || typeof (value as { name?: unknown }).name !== 'string') return null
  const named = (value as { name: string }).name.trim()
  return named === '' ? null : named
}

/** The persona names a `list_personas` answer holds, in the server's order. */
export function personaNames(answer: string): string[] {
  const value = jsonOf(answer)
  const rows = typeof value === 'object' && value !== null ? (value as { personas?: unknown }).personas : null
  if (!Array.isArray(rows)) return []
  const names: string[] = []
  for (const row of rows) {
    const name = typeof row === 'object' && row !== null ? (row as { name?: unknown }).name : null
    if (typeof name === 'string' && name !== '') names.push(name)
  }
  return names
}
