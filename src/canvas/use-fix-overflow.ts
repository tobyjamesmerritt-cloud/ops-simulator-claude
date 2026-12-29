import { useCallback } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useWorkflowStore } from '../store/workflowStore'
import { fixOverflow } from './overflow'
import { describeNode } from './workflow-edit'

/** The Fix it button for extra work with nowhere to go: one edit, then the whole map in view, so the new step can be seen. */
export function useFixOverflow(): (stepId: string) => void {
  const { fitView } = useReactFlow()
  return useCallback(
    (stepId) => {
      const { workflow, setWorkflow, selectNode } = useWorkflowStore.getState()
      setWorkflow(fixOverflow(workflow, stepId), { description: `Connect ${describeNode(workflow, stepId)} to a vendor` })
      selectNode(stepId)
      // React Flow has to draw and measure the new box first.
      setTimeout(() => void fitView({ duration: 300 }), 100)
    },
    [fitView],
  )
}
