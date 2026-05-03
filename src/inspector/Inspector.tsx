import React from 'react'
import { useWorkflowStore } from '../store/workflowStore'

interface InspectorProps {
  mode: 'build' | 'run'
}

export default function Inspector({ mode }: InspectorProps) {
  const selectedNodeId = useWorkflowStore((s) => s.selectedNodeId)
  const workflow = useWorkflowStore((s) => s.workflow)
  const queueDepths = useWorkflowStore((s) => s.queueDepths)
  const failStates = useWorkflowStore((s) => s.failStates)
  const node = workflow.nodes.find((n) => n.id === selectedNodeId)

  return (
    <aside className="w-64 shrink-0 bg-gray-800 border-l border-gray-700 p-4 overflow-y-auto">
      <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">Inspector</h2>

      {!node && (
        <p className="text-xs text-gray-500">Select a node to inspect.</p>
      )}

      {node && (
        <div className="space-y-3">
          <div>
            <div className="text-xs text-gray-400">Type</div>
            <div className="text-sm text-white font-medium capitalize">{node.type}</div>
          </div>
          <div>
            <div className="text-xs text-gray-400">Label</div>
            <div className="text-sm text-white">{node.label}</div>
          </div>
          <div>
            <div className="text-xs text-gray-400">ID</div>
            <div className="text-xs text-gray-500 font-mono break-all">{node.id}</div>
          </div>

          {mode === 'run' && (
            <div className="pt-2 border-t border-gray-700 space-y-2">
              <div>
                <div className="text-xs text-gray-400">Queue depth</div>
                <div className="text-sm text-white font-mono">{queueDepths[node.id] ?? 0}</div>
              </div>
              {failStates[node.id] && (
                <div className="text-xs font-semibold text-red-400 animate-pulse">FAIL</div>
              )}
            </div>
          )}

          {mode === 'build' && node.params && (
            <div className="pt-2 border-t border-gray-700">
              <div className="text-xs text-gray-400 mb-1">Parameters</div>
              <pre className="text-xs text-gray-300 bg-gray-900 rounded p-2 overflow-x-auto">
                {JSON.stringify(node.params, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </aside>
  )
}
