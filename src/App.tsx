import React, { useState } from 'react'
import Canvas from './canvas/Canvas'
import Inspector from './inspector/Inspector'

type AppMode = 'build' | 'run'

export default function App() {
  const [mode, setMode] = useState<AppMode>('build')

  return (
    <div className="flex flex-col h-full bg-gray-900 text-white">
      <header className="flex items-center gap-4 px-4 py-2 bg-gray-800 border-b border-gray-700 shrink-0">
        <span className="font-semibold text-lg tracking-tight">OPS Simulator</span>
        <div className="flex gap-2 ml-auto">
          <button
            onClick={() => setMode('build')}
            className={`px-3 py-1 rounded text-sm font-medium transition-colors ${
              mode === 'build' ? 'bg-blue-600' : 'bg-gray-700 hover:bg-gray-600'
            }`}
          >
            Build
          </button>
          <button
            onClick={() => setMode('run')}
            className={`px-3 py-1 rounded text-sm font-medium transition-colors ${
              mode === 'run' ? 'bg-green-600' : 'bg-gray-700 hover:bg-gray-600'
            }`}
          >
            Run
          </button>
        </div>
      </header>
      <div className="flex flex-1 overflow-hidden">
        <Canvas mode={mode} />
        <Inspector mode={mode} />
      </div>
    </div>
  )
}
