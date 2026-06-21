/**
 * Capped byte ring buffer holding recent PTY output for scrollback replay.
 * Evicts WHOLE chunks only, so any truncation lands on a chunk boundary
 * (the client prepends a soft-reset before replaying, neutralizing a clipped head).
 */
export class Ring {
  private chunks: Buffer[] = []
  private bytes = 0

  constructor(private cap = 512 * 1024) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.bytes += chunk.length
    while (this.bytes > this.cap && this.chunks.length > 1) {
      this.bytes -= this.chunks.shift()!.length
    }
  }

  snapshot(): Buffer {
    return Buffer.concat(this.chunks)
  }

  get size(): number {
    return this.bytes
  }

  clear(): void {
    this.chunks = []
    this.bytes = 0
  }
}
