/** OneBot acknowledges a completed file upload with an empty message id. */
export function fileUploadReceipt(result: unknown, requestId: string, index: number): string[] {
  if (!Array.isArray(result) || result.length !== 1 || typeof result[0] !== 'string') {
    throw new Error('File upload did not return its transport acknowledgment.');
  }
  return [`file-upload-ack:${requestId}:${index}`];
}
