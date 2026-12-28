import type { Workflow } from '../../src/types'
import { currentWorkflow, emptyProject, withCurrentWorkflow } from '../../src/project/project'
import { parseProject, serializeProject } from '../../src/project/project-file'

/** Saves a workflow inside a project file and opens it again, as Save and Open do. */
export function reopen(workflow: Workflow): Workflow {
  const project = withCurrentWorkflow(emptyProject(workflow.settings), workflow)
  return currentWorkflow(parseProject(serializeProject(project)))
}
