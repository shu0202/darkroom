import type { DarkroomApi } from '../shared/types'

declare global {
  interface Window {
    api: DarkroomApi
  }
}

export {}
