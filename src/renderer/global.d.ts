import type { SbApi, SbFsApi, SbAppApi, SbFavApi } from '../shared/ipc'

declare global {
  interface Window {
    sb: SbApi
    sbFs: SbFsApi
    sbApp: SbAppApi
    sbFav: SbFavApi
  }
}

export {}
