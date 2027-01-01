import { useEffect, useRef } from 'react'

/** Lists what would change on the map, and changes nothing until the user says yes. */
export default function ConfirmChange({ lines, note, onYes, onClose }: {
  lines: readonly string[]
  note?: string
  onYes: () => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return (
    <dialog
      ref={ref} aria-labelledby="confirm-change-title" onClose={onClose}
      className="m-auto w-[28rem] rounded-lg border border-gray-600 bg-gray-800 p-5 text-sm text-ink shadow-xl backdrop:bg-black/40"
    >
      <h2 id="confirm-change-title" className="text-base font-semibold">Change your map?</h2>
      <ul className="my-3 ml-5 list-disc space-y-1">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
      <p className="text-xs text-gray-400">{note} Nothing else on the map changes, and Undo takes it all back in one go.</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" autoFocus onClick={onClose} className="rounded bg-gray-700 px-3 py-1 hover:bg-gray-600">No, leave it</button>
        <button type="button" onClick={onYes} className="rounded bg-blue-600 px-3 py-1 font-medium text-white hover:bg-blue-700">Yes, change my map</button>
      </div>
    </dialog>
  )
}
