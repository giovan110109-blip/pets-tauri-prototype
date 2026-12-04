import type { WebContents } from 'electron'

/** Keep app-owned windows on their local renderer without changing their lifecycle. */
export function lockLocalNavigation(contents: Pick<WebContents, 'on' | 'setWindowOpenHandler'>) {
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
}
