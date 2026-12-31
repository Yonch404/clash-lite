export function safeProfileId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    /^[a-z0-9_-]{1,128}$/i.test(id) &&
    !/^(__proto__|prototype|constructor|con|prn|aux|nul|com\d|lpt\d)$/i.test(id)
  )
}
