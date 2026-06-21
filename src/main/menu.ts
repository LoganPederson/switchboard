import { Menu } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'

/**
 * Custom application menu. Crucially OMITS the default View > Zoom In/Out/Reset roles,
 * whose ⌘=/⌘-/⌘0 accelerators zoom the entire page (all tiles at once). Per-tile zoom is
 * handled in-app instead. Keeps Edit roles so copy/paste and text inputs work normally.
 */
export function buildAppMenu(): Menu {
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        // intentionally NO zoomIn / zoomOut / resetZoom
      ],
    },
    { role: 'windowMenu' },
  ]
  return Menu.buildFromTemplate(template)
}
