import { useThemeStore } from './theme'

export default function ThemeButton() {
  const theme = useThemeStore((s) => s.theme)
  const setTheme = useThemeStore((s) => s.setTheme)
  const other = theme === 'light' ? 'dark' : 'light'
  return (
    <button onClick={() => setTheme(other)} className="px-3 py-1 rounded text-sm bg-gray-700 hover:bg-gray-600">
      {other === 'dark' ? 'Dark mode' : 'Light mode'}
    </button>
  )
}
