import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { test } from 'vitest';
import { solveSmsSlider } from '../../../services/hbu/slider-solver.mjs';

test('slider solver locates a high-contrast puzzle gap and creates a complete trajectory', () => {
  const pieceMask = (x, y) => (
    x >= 4 && x < 36 && y >= 4 && y < 36
    && !(x < 10 && y >= 16 && y < 24)
    && !(x >= 30 && y >= 16 && y < 24)
  );
  const background = createPng(280, 200, 3, (x, y) => {
    const insideGap = x >= 135 && x < 175 && y >= 85 && y < 125
      && pieceMask(x - 135, y - 85);
    return insideGap ? [225, 225, 225] : [20, 25, 40];
  });
  const piece = createPng(40, 40, 4, (x, y) => [80, 100, 130, pieceMask(x, y) ? 255 : 0]);

  const motion = solveSmsSlider({
    background: `data:image/png;base64,${background.toString('base64')}`,
    piece: `data:image/png;base64,${piece.toString('base64')}`,
    top: 85,
  });

  assert.equal(motion.width, 135);
  assert.equal(motion.locations.at(-1).x - motion.locations[0].x, 135);
  assert.equal(motion.locations.at(-1).y, motion.locations[0].y);
  assert.ok(motion.elapsedMs >= 720 && motion.elapsedMs <= 980);
  assert.ok(motion.locations.length >= 32 && motion.locations.length <= 40);
});

function createPng(width, height, channels, pixel) {
  const scanlines = Buffer.alloc((width * channels + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * channels + 1);
    scanlines[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const values = pixel(x, y);
      for (let channel = 0; channel < channels; channel += 1) {
        scanlines[row + 1 + x * channels + channel] = values[channel];
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(scanlines)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type, data) {
  const buffer = Buffer.alloc(data.length + 12);
  buffer.writeUInt32BE(data.length, 0);
  buffer.write(type, 4, 4, 'ascii');
  data.copy(buffer, 8);
  return buffer;
}
