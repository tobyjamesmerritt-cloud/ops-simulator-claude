import { useCallback } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useWorkflowStore } from '../store/workflowStore'
import { boxHolding } from '../utils/sub-process'
import { fixOverflow } from './overflow'
import { describeNode } from './workflow-edit'

/** The Fix it button for extra work with nowhere to go: one edit, then the whole map in view, so the new step can be seen. */
export function useFixOverflow(): (stepId: string) => void {
  const { fitView } = useReactFlow()
  return useCallback(
    (stepId) => {
      const { workflow, openBox, setMap, selectNode } = useWorkflowStore.getState()
      // The step can be inside a sub-process that is not on screen.
      openBox(boxHolding(workflow, stepId))
      const { map } = useWorkflowStore.getState()
      setMap(fixOverflow(map, stepId), { description: `Connect ${describeNode(map, stepId)} to a vendor` })
      selectNode(stepId)
      // React Flow has to draw and measure the new box first.
      setTimeout(() => void fitView({ duration: 300 }), 100)
    },
    [fitView],
  )
}
