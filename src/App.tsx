import { useState } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import ThemeButton from './theme/ThemeButton'
import TipsButton from './tips/TipsButton'
import Canvas from './canvas/Canvas'
import NodePalette from './palette/NodePalette'
import Inspector from './inspector/Inspector'
import ResultsPanel from './results/ResultsPanel'
import ArrivalsScreen from './arrivals/ArrivalsScreen'
import WorkTypesScreen from './work-types/WorkTypesScreen'
import RunDialog from './run/RunDialog'
import { compileWorkflow } from './utils/compile-workflow'
import { useWorkflowStore } from './store/workflowStore'
import { useRunStore } from './store/runStore'
import UndoButtons from './project/UndoButtons'
import { DEFAULT_PROJECT_NAME, emptyProject } from './project/project'
import { parseProject, projectNotices, serializeProject } from './project/project-file'
import { localFileStorage as storage } from './project/storage'
import simpleExample from '../examples/simple.project.json'

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

type AppMode = 'build' | 'work types' | 'arrivals' | 'run'

export default function App() {
  const [mode, setMode] = useState<AppMode>('build')
  /** The input whose arrivals were asked for from the map. Null shows them all from the top. */
  const [arrivalsFor, setArrivalsFor] = useState<string | null>(null)
  const [choosingPeriod, setChoosingPeriod] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [notices, setNotices] = useState<string[]>([])
  const loadProject = useWorkflowStore((s) => s.loadProject)
  const projectName = useWorkflowStore((s) => s.project.name)
  const setProjectName = useWorkflowStore((s) => s.setProjectName)
  const startRun = useRunStore((s) => s.start)
  const resetRun = useRunStore((s) => s.reset)
  const running = useRunStore((s) => s.phase === 'running')

  /** The other modes are screens of their own, in place of the map. */
  const onMap = mode === 'build' || mode === 'run'

  const run = (): void => {
    setChoosingPeriod(false)
    setMode('run')
    void startRun(useWorkflowStore.getState().workflow)
  }

  /** Asks for the period first. A map that can't run says why straight away instead. */
  const askToRun = (): void => {
    if (compileWorkflow(useWorkflowStore.getState().workflow).model) setChoosingPeriod(true)
    else run()
  }

  /** After a Fix it button in the results: back to Build, where the change shows and can be undone. */
  const showFix = (): void => {
    resetRun()
    setMode('build')
  }

  const openArrivals = (inputId: string | null): void => {
    setArrivalsFor(inputId)
    setMode('arrivals')
  }

  const newWorkflow = (): void => {
    const current = useWorkflowStore.getState().workflow
    const empty = current.nodes.length === 0 && !current.workTypes?.length && !current.stages && !current.lanes && !current.closedWithoutPayment
    if (!empty && !window.confirm('Start a new project? Anything not saved is lost.')) return
    resetRun()
    loadProject(emptyProject(current.settings))
    setFileError(null)
    setNotices([])
    setMode('build')
  }

  const openExample = (): void => {
    resetRun()
    // Through the same checks as an opened file.
    loadProject(parseProject(JSON.stringify(simpleExample)))
    setFileError(null)
    setNotices([])
  }

  const save = async (): Promise<void> => {
    setFileError(null)
    const { project } = useWorkflowStore.getState()
    try {
      await storage.save({ name: project.name, text: serializeProject(project) })
    } catch (e) {
      setFileError(`Couldn’t save the project: ${messageOf(e)}`)
    }
  }

  const open = async (): Promise<void> => {
    setFileError(null)
    try {
      const file = await storage.open()
      if (!file) return
      const project = parseProject(file.text, file.name)
      resetRun()
      loadProject(project)
      setNotices(projectNotices(project))
      setMode('build')
    } catch (e) {
      // The project already on screen stays as it was.
      setFileError(`Couldn’t open that file: ${messageOf(e)}`)
    }
  }

  return (
    <div className="flex flex-col h-full bg-gray-900 text-ink">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 bg-gray-800 border-b border-gray-700 shrink-0">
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
        <button onClick={() => void save()} className="px-3 py-1 rounded text-sm bg-gray-700 hover:bg-gray-600">
          Save…
        </button>
        <input
          aria-label="Project name"
          value={projectName}
          placeholder={DEFAULT_PROJECT_NAME}
          onChange={(e) => setProjectName(e.target.value)}
          className="w-56 rounded bg-gray-900 border border-gray-600 px-2 py-1 text-sm focus:border-blue-500 focus:outline-none"
        />
        <UndoButtons enabled={mode !== 'run' && !choosingPeriod} />
        <div className="flex gap-2 ml-auto shrink-0">
          <TipsButton />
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
            onClick={() => setMode('work types')}
            className={`px-3 py-1 rounded text-sm font-medium transition-colors ${
              mode === 'work types' ? 'bg-blue-600 text-white' : 'bg-gray-700 hover:bg-gray-600'
            }`}
          >
            Work types
          </button>
          <button
            onClick={() => openArrivals(null)}
            className={`px-3 py-1 rounded text-sm font-medium transition-colors ${
              mode === 'arrivals' ? 'bg-blue-600 text-white' : 'bg-gray-700 hover:bg-gray-600'
            }`}
          >
            Arrivals
          </button>
          <button
            onClick={askToRun}
            disabled={running}
            className={`px-3 py-1 rounded text-sm font-medium transition-colors disabled:opacity-60 ${
              mode === 'run' ? 'bg-green-700 text-white' : 'bg-gray-700 hover:bg-gray-600'
            }`}
          >
            {running ? 'Running…' : '▶ Run…'}
          </button>
        </div>
      </header>
      {fileError && (
        <Banner tone="error" title={fileError} onClose={() => setFileError(null)} />
      )}
      {notices.length > 0 && (
        <Banner tone="notice" title="Opened. Worth knowing before you run it:" items={notices} onClose={() => setNotices([])} />
      )}
      {choosingPeriod && <RunDialog onStart={run} onClose={() => setChoosingPeriod(false)} />}
      {mode === 'work types' && <WorkTypesScreen />}
      {mode === 'arrivals' && <ArrivalsScreen inputId={arrivalsFor} />}
      <ReactFlowProvider>
        {/* Hidden, not removed, so the map keeps its zoom and position. As in Run, its keys are off. */}
        <div className={!onMap ? 'hidden' : 'flex flex-1 overflow-hidden'}>
          {mode === 'build' && <NodePalette />}
          <div className="flex flex-col flex-1 min-w-0">
            <Canvas mode={mode === 'build' ? 'build' : 'run'} onOpenExample={openExample} onOpenArrivals={openArrivals} />
            <ResultsPanel onFixed={showFix} />
          </div>
          {onMap && <Inspector mode={mode} onOpenArrivals={openArrivals} />}
        </div>
      </ReactFlowProvider>
    </div>
  )
}

function Banner(props: { tone: 'error' | 'notice'; title: string; items?: string[]; onClose: () => void }) {
  const colour = props.tone === 'error' ? 'bg-red-900/60 text-red-100' : 'bg-yellow-900/50 text-yellow-100'
  return (
    <div role={props.tone === 'error' ? 'alert' : 'status'} className={`flex items-start gap-4 px-4 py-2 text-xs shrink-0 ${colour}`}>
      <div className="flex-1 max-h-32 overflow-y-auto">
        {props.title}
        {props.items && (
          <ul className="list-disc ml-4 mt-1">
            {props.items.map((item, i) => <li key={i}>{item}</li>)}
          </ul>
        )}
      </div>
      <button onClick={props.onClose} className="hover:underline">Dismiss</button>
    </div>
  )
}
