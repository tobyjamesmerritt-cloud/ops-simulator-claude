import { useTipsStore } from './tips-setting'

export default function TipsButton() {
  const on = useTipsStore((s) => s.on)
  const setOn = useTipsStore((s) => s.setOn)
  return (
    <button onClick={() => setOn(!on)} className="px-3 py-1 rounded text-sm bg-gray-700 hover:bg-gray-600">
      {on ? 'Hide tips' : 'Show tips'}
    </button>
  )
}
