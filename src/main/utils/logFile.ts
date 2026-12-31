import { appendFile, open, stat, writeFile } from 'fs/promises'
import { Writable } from 'stream'

const MB = 1024 * 1024
const DEFAULT_MAX_LOG_FILE_SIZE_MB = 10
const MIN_MAX_LOG_FILE_SIZE_MB = 1
const TRUNCATE_MARKER = Buffer.from('\n[LOG] File truncated because size limit reached.\n')
const COMPACTION_RETAIN_RATIO = 0.5

type LogFilePath = string | (() => string)

interface LogFileState {
  queue: Promise<void>
  size: number | null
}

const logFileStates = new Map<string, LogFileState>()

let globalMaxLogFileSizeBytes = DEFAULT_MAX_LOG_FILE_SIZE_MB * MB

function getLogFileState(filePath: string): LogFileState {
  const existing = logFileStates.get(filePath)
  if (existing) return existing

  const created: LogFileState = {
    queue: Promise.resolve(),
    size: null
  }
  logFileStates.set(filePath, created)
  return created
}

export function normalizeMaxLogFileSizeMB(value: unknown): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return DEFAULT_MAX_LOG_FILE_SIZE_MB
  return Math.max(MIN_MAX_LOG_FILE_SIZE_MB, Math.floor(num))
}

export function setGlobalMaxLogFileSizeMB(value: unknown): void {
  const normalized = normalizeMaxLogFileSizeMB(value)
  globalMaxLogFileSizeBytes = normalized * MB
}

export function getGlobalMaxLogFileSizeBytes(): number {
  return globalMaxLogFileSizeBytes
}

async function readTail(filePath: string, bytes: number): Promise<Buffer> {
  if (bytes <= 0) return Buffer.alloc(0)

  try {
    const file = await open(filePath, 'r')
    try {
      const fileStat = await file.stat()
      const readSize = Math.min(bytes, fileStat.size)
      if (readSize <= 0) return Buffer.alloc(0)

      const buffer = Buffer.alloc(readSize)
      await file.read(buffer, 0, readSize, fileStat.size - readSize)
      return buffer
    } finally {
      await file.close()
    }
  } catch {
    return Buffer.alloc(0)
  }
}

async function getCurrentSize(filePath: string, state: LogFileState): Promise<number> {
  if (state.size !== null) return state.size

  try {
    const fileStat = await stat(filePath)
    state.size = fileStat.size
  } catch {
    state.size = 0
  }

  return state.size
}

async function appendToFileWithLimitInternal(
  filePath: string,
  data: Buffer,
  state: LogFileState,
  maxBytes: number
): Promise<void> {
  if (data.length === 0) return

  if (maxBytes <= 0) {
    await appendFile(filePath, data)
    const size = await getCurrentSize(filePath, state)
    state.size = size + data.length
    return
  }

  if (data.length >= maxBytes) {
    const sliced = data.subarray(data.length - maxBytes)
    await writeFile(filePath, sliced)
    state.size = sliced.length
    return
  }

  const size = await getCurrentSize(filePath, state)
  if (size + data.length <= maxBytes) {
    await appendFile(filePath, data)
    state.size = size + data.length
    return
  }

  const retainBudget = Math.floor(maxBytes * COMPACTION_RETAIN_RATIO)
  const keepBytes = Math.max(0, retainBudget - data.length - TRUNCATE_MARKER.length)
  const tail = await readTail(filePath, keepBytes)
  let rewritten = Buffer.concat([tail, TRUNCATE_MARKER, data])

  if (rewritten.length > maxBytes) {
    rewritten = rewritten.subarray(rewritten.length - maxBytes)
  }

  await writeFile(filePath, rewritten)
  state.size = rewritten.length
}

export async function appendToFileWithLimit(
  filePath: string,
  data: string | Buffer,
  maxBytes = getGlobalMaxLogFileSizeBytes()
): Promise<void> {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)
  const state = getLogFileState(filePath)

  state.queue = state.queue
    .catch(() => {
      // Keep queue alive after previous failures.
    })
    .then(() => appendToFileWithLimitInternal(filePath, buffer, state, maxBytes))

  await state.queue
}

class CappedLogWritable extends Writable {
  private readonly resolvePath: () => string
  private readonly maxBytes: number

  constructor(
    filePath: LogFilePath,
    maxBytes: number,
    private readonly secret?: string
  ) {
    super()
    this.resolvePath = typeof filePath === 'function' ? filePath : (): string => filePath
    this.maxBytes = maxBytes
  }

  _write(
    chunk: Buffer | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void
  ): void {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)
    // Native restarts at info level can print the full controller command line.
    const output =
      this.secret && buffer.includes(this.secret)
        ? buffer.toString().replaceAll(this.secret, '[redacted]')
        : buffer
    appendToFileWithLimit(this.resolvePath(), output, this.maxBytes).then(
      () => callback(),
      (error) => callback(error as Error)
    )
  }
}

export function createCappedLogWritableStream(
  filePath: LogFilePath,
  maxBytes = getGlobalMaxLogFileSizeBytes(),
  secret?: string
): Writable {
  return new CappedLogWritable(filePath, maxBytes, secret)
}
