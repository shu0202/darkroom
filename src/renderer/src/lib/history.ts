import type { HistoryCommand } from '../../../shared/types'

// Edit → Undo / Redo from the app menu. A focused text field gets the browser's own undo;
// otherwise the active handler (the editor, when it is open) gets the command.
type Handler = (cmd: HistoryCommand) => void

let handler: Handler | null = null

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'password', 'number', 'tel'])

function isTextField(el: Element | null): boolean {
  if (el instanceof HTMLTextAreaElement) return true
  if (el instanceof HTMLInputElement) return TEXT_INPUTS.has(el.type)
  return el instanceof HTMLElement && el.isContentEditable
}

window.api.onHistory((cmd) => {
  if (isTextField(document.activeElement)) document.execCommand(cmd)
  else handler?.(cmd)
})

/** Sets the handler for Undo / Redo. Returns a function that removes it again. */
export function setHistoryHandler(next: Handler): () => void {
  handler = next
  return () => {
    if (handler === next) handler = null
  }
}
