import stripAnsi from 'strip-ansi'
import type { Status } from '../shared/protocol'

const ESC = String.fromCharCode(27)

// strip-ansi (via ansi-regex) removes CSI/OSC/SGR sequences. We then drop any leftover
// C0 control bytes (except tab/newline). Hex (\x..) escapes are ASCII-safe in source.
const LEFTOVER_CTRL = /[\x00-\x08\x0B-\x1F\x7F]/g
function clean(s: string): string {
  return stripAnsi(s).replace(LEFTOVER_CTRL, '')
}

// Screen-clearing / alt-screen sequences. When one appears, the on-screen content is
// being replaced, so we reset our rolling "screen" tail instead of accumulating history.
// (Built from ESC char code so no raw control byte is embedded in source.)
const CLEAR_RE = new RegExp(`${ESC}\\[[23]J|${ESC}c|${ESC}\\[\\?1049[hl]`, 'g')
function lastClearEnd(raw: string): number {
  let end = -1
  CLEAR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = CLEAR_RE.exec(raw))) end = m.index + m[0].length
  return end
}

/**
 * Default markers. Anchored on STABLE Claude Code chrome only:
 *  - the spinner line always ends in "esc to interrupt"
 *  - the live token counter "(12s · … tokens …)"
 * Never matches the spinner VERB (Claude rotates 180+ user-customizable verbs).
 * Permission prompts ("Do you want…", "❯ 1. Yes") mark BLOCKED.
 */
export interface MarkerSet {
  working: RegExp[]
  blockedQuestion: RegExp
  blockedMenu: RegExp
}

export const DEFAULT_MARKERS: MarkerSet = {
  working: [/esc to interrupt/i, /\(\s*\d+s\b[^)]*\btokens?\b/i],
  blockedQuestion: /\bDo you want\b|\bAllow\b.*\bto\b|\bproceed\?|\bpermission\b|\(y\/n\)/i,
  blockedMenu: /❯\s*\d+\.|\b1\.\s*Yes\b/,
}

// How long after the last spinner sighting we still consider the session "working".
// Claude redraws the spinner continuously while working, so a fresh sighting is frequent.
const WORKING_TTL = 1500
const TAIL = 4096

/**
 * Heuristic status state machine (Tier 2). Honest about being imperfect; Tier-1
 * Claude Code hooks (when installed) override it via applyHook().
 *
 * Model: `tail` approximates the current SCREEN (reset on clear/alt-screen). The spinner
 * is detected by RECENCY (lastWorkingAt) from the fresh chunk, not tail-presence, so a
 * stale spinner line can't out-vote a later prompt. When the spinner goes quiet, we read
 * the current screen: a permission menu -> blocked, otherwise -> idle.
 */
export class StatusDetector {
  private tail = ''
  private status: Status = 'idle'
  private lastWorkingAt = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private now: () => number
  private markers: MarkerSet

  constructor(
    private onChange: (next: Status, prev: Status) => void,
    markers: MarkerSet = DEFAULT_MARKERS,
    now: () => number = Date.now,
  ) {
    this.markers = markers
    this.now = now
  }

  get current(): Status {
    return this.status
  }

  feed(chunk: Buffer | string): void {
    if (this.status === 'exited') return
    const raw = typeof chunk === 'string' ? chunk : chunk.toString('utf8')

    // Reset the rolling screen on a clear/alt-screen sequence; keep content after it.
    const clearEnd = lastClearEnd(raw)
    let segment = raw
    if (clearEnd >= 0) {
      this.tail = ''
      segment = raw.slice(clearEnd)
    }
    const text = clean(segment)
    if (text.length) this.tail = (this.tail + text).slice(-TAIL)

    this.evaluate(text)
    this.arm()
  }

  private evaluate(chunkText: string): void {
    const now = this.now()
    const workingInChunk = this.markers.working.some((re) => re.test(chunkText))
    if (workingInChunk) {
      this.lastWorkingAt = now
      this.set('working')
      return
    }
    if (this.lastWorkingAt && now - this.lastWorkingAt < WORKING_TTL) {
      this.set('working') // spinner was active very recently
      return
    }
    // Spinner is quiet — read the current screen.
    const blocked =
      this.markers.blockedQuestion.test(this.tail) || this.markers.blockedMenu.test(this.tail)
    this.set(blocked ? 'blocked' : 'idle')
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    // After the spinner TTL lapses with no new output, re-read the screen (working -> blocked/idle).
    this.timer = setTimeout(() => this.evaluate(''), WORKING_TTL + 150)
  }

  /**
   * Tier-1 (authoritative) hook event. Sets status immediately and resets the screen so a
   * stale marker can't re-trigger; Tier-2 continues from here. Hook wins by running last.
   */
  applyHook(status: Status): void {
    if (this.status === 'exited') return
    this.tail = ''
    this.lastWorkingAt = status === 'working' ? this.now() : 0
    this.set(status)
    this.arm()
  }

  markExited(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.set('exited')
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private set(next: Status): void {
    if (next === this.status) return
    const prev = this.status
    this.status = next
    this.onChange(next, prev)
  }
}
