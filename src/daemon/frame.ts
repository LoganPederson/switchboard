import { FRAME_CONTROL, FRAME_DATA, MAX_FRAME } from '../shared/protocol'

// ---- UUID <-> 16 bytes (binary session id in DATA frames) -------------------

export function uuidToBytes(uuid: string): Buffer {
  return Buffer.from(uuid.replace(/-/g, ''), 'hex')
}

export function bytesToUuid(buf: Buffer): string {
  const h = buf.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

// ---- Encoders ---------------------------------------------------------------

export function encodeControl(obj: unknown): Buffer {
  const json = Buffer.from(JSON.stringify(obj), 'utf8')
  const buf = Buffer.allocUnsafe(5 + json.length)
  buf.writeUInt32BE(1 + json.length, 0)
  buf.writeUInt8(FRAME_CONTROL, 4)
  json.copy(buf, 5)
  return buf
}

/** sessionIdBytes must be exactly 16 bytes. */
export function encodeData(sessionIdBytes: Buffer, bytes: Buffer): Buffer {
  const payloadLen = 16 + bytes.length
  const buf = Buffer.allocUnsafe(5 + payloadLen)
  buf.writeUInt32BE(1 + payloadLen, 0)
  buf.writeUInt8(FRAME_DATA, 4)
  sessionIdBytes.copy(buf, 5, 0, 16)
  bytes.copy(buf, 21)
  return buf
}

// ---- Streaming decoder ------------------------------------------------------

/** Accumulates partial frames across socket chunks. */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0)
  onControl: (json: unknown) => void = () => {}
  onData: (sessionIdBytes: Buffer, bytes: Buffer) => void = () => {}
  onError: (err: Error) => void = () => {}

  push(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    while (this.buf.length >= 4) {
      const len = this.buf.readUInt32BE(0)
      if (len < 1 || len > MAX_FRAME) {
        this.onError(new Error(`frame length out of range: ${len}`))
        this.buf = Buffer.alloc(0)
        return
      }
      if (this.buf.length < 4 + len) break
      const type = this.buf.readUInt8(4)
      const payload = this.buf.subarray(5, 4 + len)
      if (type === FRAME_CONTROL) {
        try {
          this.onControl(JSON.parse(payload.toString('utf8')))
        } catch (e) {
          this.onError(e as Error)
        }
      } else if (type === FRAME_DATA) {
        // copy out the slices so they survive the buffer being re-sliced below
        const sid = Buffer.from(payload.subarray(0, 16))
        const data = Buffer.from(payload.subarray(16))
        this.onData(sid, data)
      }
      this.buf = this.buf.subarray(4 + len)
    }
  }
}
