/**
 * A step's three outputs. The dots on the map and the messages about them share these
 * names, so that they always match. The inspector uses the same names.
 */
export const STEP_OUTPUTS = [
  { id: 'igo', dot: 'green', name: 'In good order (IGO)', colour: '#22C55E', top: '25%' },
  { id: 'nigo', dot: 'amber', name: 'Not in good order (NIGO)', colour: '#EAB308', top: '50%' },
  { id: 'escalate', dot: 'red', name: 'Escalated', colour: '#EF4444', top: '75%' },
] as const

/**
 * The fourth output, only there when a step sends work outside: when it is full, after hours or
 * after a wait. It sits below the step, apart from the others, because this work was never done here.
 */
export const OVERFLOW_OUTPUT = { id: 'overflow', dot: 'purple', name: 'Sent outside', colour: '#A855F7' } as const

/** The single way out of a sub-process, drawn plain like a step's. */
export const plainWhenAlone = <T extends { id: string }>(ways: readonly T[]) => (ways.length === 1 && ways[0].id === 'igo' ? ONE_EXIT : ways)

export type StepOutput = (typeof STEP_OUTPUTS)[number]

/** For example: green dot, "In good order (IGO)". */
export const describeOutput = (o: StepOutput | typeof OVERFLOW_OUTPUT): string => `${o.dot} dot, "${o.name}"`

/** The single exit of a step that does not split. It is the "in good order" port, drawn plain. */
export const ONE_EXIT = [{ id: 'igo', name: 'All finished work', colour: '#6B7280', top: '50%' }] as const
