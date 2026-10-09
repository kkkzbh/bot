import { inflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function decodePngDataUrl(value, label = 'image') {
  if (typeof value !== 'string') throw new Error(`${label} is invalid`);
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
  if (!match) throw new Error(`${label} must be a PNG data URL`);
  const bytes = Buffer.from(match[1], 'base64');
  if (bytes.length === 0 || bytes.length > 2 * 1024 * 1024 || bytes.toString('base64') !== match[1]) {
    throw new Error(`${label} is invalid`);
  }
  return decodePng(bytes, label);
}

export function decodePng(bytes, label = 'image') {
  if (!Buffer.isBuffer(bytes)
    || bytes.length < PNG_SIGNATURE.length
    || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new Error(`${label} PNG signature is invalid`);
  }
  let offset = PNG_SIGNATURE.length;
  let width = 0;
  let height = 0;
  let channels = 0;
  const compressed = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) throw new Error(`${label} PNG is truncated`);
    const data = bytes.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      if (length !== 13) throw new Error(`${label} PNG header is invalid`);
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      const colorType = data[9];
      if (bitDepth !== 8 || ![2, 6].includes(colorType) || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error(`${label} PNG format is unsupported`);
      }
      channels = colorType === 6 ? 4 : 3;
      if (width < 1 || height < 1 || width > 1024 || height > 1024) {
        throw new Error(`${label} PNG dimensions are invalid`);
      }
    } else if (type === 'IDAT') {
      compressed.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!width || !height || !channels || compressed.length === 0) {
    throw new Error(`${label} PNG structure is invalid`);
  }
  const scanlines = inflateSync(Buffer.concat(compressed), {
    maxOutputLength: (width * channels + 1) * height,
  });
  const rowBytes = width * channels;
  if (scanlines.length !== (rowBytes + 1) * height) throw new Error(`${label} PNG data length is invalid`);
  const pixels = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const sourceOffset = y * (rowBytes + 1);
    const filter = scanlines[sourceOffset];
    for (let x = 0; x < rowBytes; x += 1) {
      const raw = scanlines[sourceOffset + 1 + x];
      const left = x >= channels ? pixels[y * rowBytes + x - channels] : 0;
      const above = y > 0 ? pixels[(y - 1) * rowBytes + x] : 0;
      const upperLeft = y > 0 && x >= channels ? pixels[(y - 1) * rowBytes + x - channels] : 0;
      pixels[y * rowBytes + x] = unfilterByte(filter, raw, left, above, upperLeft);
    }
  }
  return {
    width,
    height,
    pixel(x, y) {
      const index = (y * width + x) * channels;
      return [pixels[index], pixels[index + 1], pixels[index + 2], channels === 4 ? pixels[index + 3] : 255];
    },
  };
}

function unfilterByte(filter, raw, left, above, upperLeft) {
  switch (filter) {
    case 0: return raw;
    case 1: return (raw + left) & 0xff;
    case 2: return (raw + above) & 0xff;
    case 3: return (raw + Math.floor((left + above) / 2)) & 0xff;
    case 4: return (raw + paeth(left, above, upperLeft)) & 0xff;
    default: throw new Error('PNG filter is unsupported');
  }
}

function paeth(left, above, upperLeft) {
  const prediction = left + above - upperLeft;
  const leftDistance = Math.abs(prediction - left);
  const aboveDistance = Math.abs(prediction - above);
  const upperLeftDistance = Math.abs(prediction - upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  if (aboveDistance <= upperLeftDistance) return above;
  return upperLeft;
}
