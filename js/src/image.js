/**
 * Reads an image the Prompt API accepts into bytes the host can decode. Blobs
 * and buffers are sent as they are. Other sources are drawn and sent as PNG.
 * The value is copied now, so later changes to it don't affect the prompt.
 * @param {unknown} value
 * @returns {Promise<Uint8Array>}
 */
export function readImage(value) {
  if (value === null || typeof value !== 'object') {
    throw new TypeError('Image content must be an image or its bytes.');
  }
  if (value instanceof ArrayBuffer) {
    return Promise.resolve(new Uint8Array(value.slice(0)));
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength
    );
    return Promise.resolve(bytes.slice());
  }
  if (typeof Blob === 'function' && value instanceof Blob) {
    return value.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  if (typeof ImageData === 'function' && value instanceof ImageData) {
    const { data, width, height, colorSpace } = value;
    return png(
      new ImageData(new Uint8ClampedArray(data), width, height, { colorSpace })
    );
  }
  if (typeof createImageBitmap !== 'function') {
    throw new DOMException(
      "This context can't read images other than blobs and buffers.",
      'NotSupportedError'
    );
  }
  // Rejects with a TypeError for anything that isn't an image source.
  return createImageBitmap(value).then(png);
}

/** @param {ImageBitmap | ImageData} image */
async function png(image) {
  const canvas = new OffscreenCanvas(image.width, image.height);
  const context = /** @type {OffscreenCanvasRenderingContext2D} */ (
    canvas.getContext('2d')
  );
  if (typeof ImageData === 'function' && image instanceof ImageData) {
    context.putImageData(image, 0, 0);
  } else {
    try {
      context.drawImage(image, 0, 0);
    } finally {
      image.close();
    }
  }
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Encodes bytes as base64, since native messages are JSON.
 * @param {Uint8Array} bytes
 */
export function base64(bytes) {
  // @ts-ignore: newer than the TypeScript library this package targets.
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}
