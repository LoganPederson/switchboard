/* eslint-disable no-console */
// Deterministic unit test for the Tier-2 StatusDetector (bundled to /tmp/sb-detector.cjs
// by the build step). Uses an injected clock so spinner-recency logic is exact.
const { StatusDetector } = require('/tmp/sb-detector.cjs')

const ESC = String.fromCharCode(27)
const CLR = ESC + '[2J' + ESC + '[H' // clear screen + home (what Claude emits on redraw)

let clock = 0
const now = () => clock
const events = []
const d = new StatusDetector((n) => events.push(n), undefined, now)

let fails = 0
const check = (c, l) => {
  console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`)
  if (!c) fails++
}

// baseline idle
d.feed('Welcome\n~ ')
check(d.current === 'idle', 'starts idle')

// spinner -> working
d.feed(`${ESC}[36m· Smooshing${ESC}[0m esc to interrupt`)
check(d.current === 'working', 'spinner line -> working')

// spinner goes quiet (>TTL) and a permission menu is on screen -> blocked
clock = 2000
d.feed(`${CLR}Do you want to proceed?\n  1. Yes\n  2. No`)
check(d.current === 'blocked', 'quiet + permission menu -> blocked')

// fresh screen with no menu -> idle
clock = 4000
d.feed(`${CLR}Done. Here is the result.\n~ `)
check(d.current === 'idle', 'quiet + plain screen -> idle')

// a STALE spinner line must not out-vote a later prompt
clock = 5000
d.feed('· Working esc to interrupt')
check(d.current === 'working', 'back to working')
clock = 5100
d.feed(`${CLR}Allow this tool to run? 1. Yes`) // within TTL: still working briefly
check(d.current === 'working', 'within TTL stays working')
clock = 7000
d.feed('') // past TTL, re-read screen: menu present -> blocked (no stale spinner wins)
check(d.current === 'blocked', 'past TTL: current screen menu -> blocked')

// Tier-1 hook authority
d.applyHook('idle')
check(d.current === 'idle', 'hook forces idle')
d.applyHook('working')
check(d.current === 'working', 'hook forces working')

// exit is terminal + absorbing
d.markExited()
check(d.current === 'exited', 'markExited -> exited')
d.feed('trailing output')
check(d.current === 'exited', 'exited absorbs further output')

console.log('events:', events.join(' -> '))
console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILURE(S)`)
process.exit(fails ? 1 : 0)
