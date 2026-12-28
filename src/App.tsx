import { useState } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import ThemeButton from './theme/ThemeButton'
import Canvas from './canvas/Canvas'
import NodePalette from './palette/NodePalette'
import { emptyWorkflow } from './canvas/workflow-edit'
import Inspector from './inspector/Inspector'
import ResultsPanel from './results/ResultsPanel'
import { useWorkflowStore } from './store/workflowStore'
import { useRunStore } from './store/runStore'
import { downloadWorkflow, uploadWorkflow } from './utils/workflowIO'

type AppMode = 'build' | 'run'

export default function App() {
  const [mode, setMode] = useState<AppMode>('build')
  const [openError, setOpenError] = useState<string | null>(null)
  const loadWorkflow = useWorkflowStore((s) => s.loadWorkflow)
  const startRun = useRunStore((s) => s.start)
  const resetRun = useRunStore((s) => s.reset)
  const running = useRunStore((s) => s.phase === 'running')

  const run = (): void => {
    setMode('run')
    void startRun(useWorkflowStore.getState().workflow)
  }

  const newWorkflow = (): void => {
    const current = useWorkflowStore.getState().workflow
    if (current.nodes.length > 0 && !window.confirm('Start a new workflow? Anything not saved is lost.')) return
    resetRun()
    loadWorkflow(emptyWorkflow(current.settings))
    setMode('build')
  }

  const save = (): void => downloadWorkflow(useWorkflowStore.getState().workflow)

  const open = async (): Promise<void> => {
    try {
      const workflow = await uploadWorkflow()
      resetRun()
      loadWorkflow(workflow)
      setOpenError(null)
    } catch (e) {
      // Closing the file picker without choosing is not an error worth showing.
      if (e instanceof Error && e.message === 'No file selected') return
      setOpenError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="flex flex-col h-full bg-gray-900 text-ink">
      <header className="flex items-center gap-4 px-4 py-2 bg-gray-800 border-b border-gray-700 shrink-0">
        <span className="font-semibold text-lg tracking-tight">OPS Simulator</span>
        <button onClick={newWorkflow} className="px-3 py-1 rounded text-sm bg-gray-700 hover:bg-gray-600">
          New
        </button>
        <button
          onClick={() => void open()}
          className="px-3 py-1 rounded text-sm bg-gray-700 hover:bg-gray-600"
        >
          Open…
        </button>
        <button onClick={save} className="px-3 py-1 rounded text-sm bg-gray-700 hover:bg-gray-600">
          Save…
        </button>
        {openError && <span className="text-xs text-red-400">Couldn’t open that file: {openError}</span>}
        <div className="flex gap-2 ml-auto">
          <ThemeButton />
          <button
            onClick={() => setMode('build')}
            className={`px-3 py-1 rounded text-sm font-medium transition-colors ${
              mode === 'build' ? 'bg-blue-600 text-white' : 'bg-gray-700 hover:bg-gray-600'
            }`}
          >
            Build
          </button>
          <button
            onClick={run}
            disabled={running}
            className={`px-3 py-1 rounded text-sm font-medium transition-colors disabled:opacity-60 ${
              mode === 'run' ? 'bg-green-700 text-white' : 'bg-gray-700 hover:bg-gray-600'
            }`}
          >
            {running ? 'Running…' : '▶ Run'}
          </button>
        </div>
      </header>
      <ReactFlowProvider>
        <div className="flex flex-1 overflow-hidden">
          {mode === 'build' && <NodePalette />}
          <div className="flex flex-col flex-1 min-w-0">
            <Canvas mode={mode} />
            <ResultsPanel />
          </div>
          <Inspector mode={mode} />
        </div>
      </ReactFlowProvider>
    </div>
  )
}
