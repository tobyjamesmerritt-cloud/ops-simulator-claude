import { useCallback } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useWorkflowStore } from '../store/workflowStore'
import type { Workflow } from '../types'
import { boxHolding } from '../utils/sub-process'
import { fixOverflowAnywhere } from './overflow'
import { describeNode } from './workflow-edit'

/**
 * The Fix it button for extra work with nowhere to go: one edit, then the whole map in view, so the new step can be seen.
 * `edit` is the change it makes.
 */
export function useFixOverflow(edit: (workflow: Workflow, stepId: string) => Workflow = fixOverflowAnywhere): (stepId: string) => void {
  const { fitView } = useReactFlow()
  return useCallback(
    (stepId) => {
      const { workflow, openBox, setWorkflow, selectNode } = useWorkflowStore.getState()
      // The step can be inside a sub-process that is not on screen.
      const boxId = boxHolding(workflow, stepId)
      openBox(boxId)
      const { map } = useWorkflowStore.getState()
      setWorkflow(edit(workflow, stepId), { description: `Send work outside from ${describeNode(map, stepId)}`, map: boxId })
      selectNode(stepId)
      // React Flow has to draw and measure the new box first.
      setTimeout(() => void fitView({ duration: 300 }), 100)
    },
    [fitView, edit],
  )
}
