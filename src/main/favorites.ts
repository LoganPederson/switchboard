// Favorited project tiles, persisted to ~/.switchboard/favorites.json. The client UI writes
// them; on a fresh (cold-start) daemon the main process re-spawns one `claude` session per
// favorite (see index.ts). Keyed by cwd + name, so several tiles in the same repo can each be
// favorited independently.
import fs from 'node:fs'
import { FAVORITES_PATH, SB_HOME } from '../shared/paths'
import type { Favorite } from '../shared/ipc'

type FavKey = { cwd: string; name: string }
const sameFav = (a: FavKey, b: FavKey): boolean => a.cwd === b.cwd && a.name === b.name

function isFavorite(v: unknown): v is Favorite {
  const f = v as Partial<Favorite> | null
  return !!f && typeof f.cwd === 'string' && typeof f.name === 'string' && typeof f.color === 'string'
}

export function readFavorites(): Favorite[] {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(FAVORITES_PATH, 'utf8'))
    return Array.isArray(parsed) ? parsed.filter(isFavorite) : []
  } catch {
    return [] // absent or corrupt -> no favorites
  }
}

function write(list: Favorite[]): void {
  try {
    fs.mkdirSync(SB_HOME, { recursive: true })
    fs.writeFileSync(FAVORITES_PATH, JSON.stringify(list, null, 2) + '\n', 'utf8')
  } catch {
    /* disk unavailable -> favorites just won't persist */
  }
}

/** Add (or refresh the color of) a favorite; de-dupes on cwd + name. Returns the new list. */
export function addFavorite(fav: Favorite): Favorite[] {
  const list = readFavorites().filter((f) => !sameFav(f, fav))
  list.push({ cwd: fav.cwd, name: fav.name, color: fav.color })
  write(list)
  return list
}

export function removeFavorite(key: FavKey): Favorite[] {
  const list = readFavorites().filter((f) => !sameFav(f, key))
  write(list)
  return list
}
