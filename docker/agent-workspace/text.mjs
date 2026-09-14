/** The text bridge must never silently replace undecodable bytes. */
export function decodeText(bytes) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  if (/[\x00-\x08\x0b\x0e-\x1f\x7f]/.test(text)) {
    throw new Error('File contains binary control bytes. Use a binary format parser instead of text read/edit.')
  }
  return text
}
