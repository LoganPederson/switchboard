import { create } from 'zustand'
import type { SessionInfo, Status } from '../shared/protocol'
import type { Favorite } from '../shared/ipc'

export const TILE_FONT = 11
export const FOCUS_FONT = 14
export const MIN_FONT = 6
export const MAX_FONT = 32

export type View = 'overview' | 'focus'

interface State {
  sessions: Record<string, SessionInfo>
  order: string[]
  view: View
  focusedId: string | null
  zoom: Record<string, number> // per-tile focus-view font size
  favorites: Favorite[] // persisted project tiles (auto-spawn on cold start)
  connected: boolean

  setSessions: (list: SessionInfo[]) => void
  upsert: (s: SessionInfo) => void
  remove: (id: string) => void
  setStatus: (id: string, status: Status) => void
  setExit: (id: string, code: number | null) => void
  applyRename: (id: string, name: string, color: string) => void

  setView: (v: View) => void
  focus: (id: string | null) => void
  openFocus: (id: string) => void
  cycle: (dir: 1 | -1) => void

  setZoom: (id: string, size: number) => void
  getZoom: (id: string) => number

  setFavorites: (list: Favorite[]) => void
  isFavorite: (cwd: string, name: string) => boolean
  favorite: (cwd: string, name: string, color: string) => void
  unfavorite: (cwd: string, name: string) => void

  setConnected: (c: boolean) => void
}

function clampFont(n: number): number {
  return Math.max(MIN_FONT, Math.min(MAX_FONT, n))
}

// Per-tile zoom persists across restarts (renderer-local preference).
const ZOOM_KEY = 'sb.zoom'
function loadZoom(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(ZOOM_KEY) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
}
function saveZoom(z: Record<string, number>): void {
  try {
    localStorage.setItem(ZOOM_KEY, JSON.stringify(z))
  } catch {
    /* storage unavailable */
  }
}

export const useStore = create<State>((set, get) => ({
  sessions: {},
  order: [],
  view: 'overview',
  focusedId: null,
  zoom: loadZoom(),
  favorites: [],
  connected: false,

  setSessions: (list) =>
    set(() => {
      const sessions: Record<string, SessionInfo> = {}
      const order: string[] = []
      for (const s of [...list].sort((a, b) => a.createdAt - b.createdAt)) {
        sessions[s.id] = s
        order.push(s.id)
      }
      return { sessions, order }
    }),

  upsert: (s) =>
    set((st) => {
      const order = st.order.includes(s.id) ? st.order : [...st.order, s.id]
      return { sessions: { ...st.sessions, [s.id]: s }, order }
    }),

  remove: (id) =>
    set((st) => {
      const sessions = { ...st.sessions }
      delete sessions[id]
      const order = st.order.filter((x) => x !== id)
      let { focusedId, view } = st
      if (focusedId === id) {
        const idx = st.order.indexOf(id)
        focusedId = order[idx] ?? order[idx - 1] ?? order[0] ?? null
        if (!focusedId) view = 'overview'
      }
      return { sessions, order, focusedId, view }
    }),

  setStatus: (id, status) =>
    set((st) => {
      const s = st.sessions[id]
      if (!s) return {}
      return { sessions: { ...st.sessions, [id]: { ...s, status } } }
    }),

  setExit: (id, code) =>
    set((st) => {
      const s = st.sessions[id]
      if (!s) return {}
      return {
        sessions: { ...st.sessions, [id]: { ...s, alive: false, exitCode: code, status: 'exited' } },
      }
    }),

  applyRename: (id, name, color) =>
    set((st) => {
      const s = st.sessions[id]
      if (!s) return {}
      return { sessions: { ...st.sessions, [id]: { ...s, name, color } } }
    }),

  setView: (view) => set({ view }),
  focus: (focusedId) => set({ focusedId }),
  openFocus: (id) => set({ focusedId: id, view: 'focus' }),

  cycle: (dir) =>
    set((st) => {
      if (st.order.length === 0) return {}
      const i = st.focusedId ? st.order.indexOf(st.focusedId) : -1
      const next = st.order[(i + dir + st.order.length) % st.order.length]
      return { focusedId: next }
    }),

  setZoom: (id, size) =>
    set((st) => {
      const zoom = { ...st.zoom, [id]: clampFont(size) }
      saveZoom(zoom)
      return { zoom }
    }),
  getZoom: (id) => get().zoom[id] ?? FOCUS_FONT,

  // Favorites are owned by the main process (persisted to disk); these actions fire IPC and the
  // 'sb:favorites' broadcast feeds the result back through setFavorites (single source of truth).
  setFavorites: (favorites) => set({ favorites }),
  isFavorite: (cwd, name) => get().favorites.some((f) => f.cwd === cwd && f.name === name),
  favorite: (cwd, name, color) => void window.sbFav.add({ cwd, name, color }),
  unfavorite: (cwd, name) => void window.sbFav.remove({ cwd, name }),

  setConnected: (connected) => set({ connected }),
}))
