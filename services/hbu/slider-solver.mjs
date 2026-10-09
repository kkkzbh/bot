import { randomInt } from 'node:crypto';
import { decodePngDataUrl } from './png.mjs';

export function solveSmsSlider(slider) {
  const background = decodePngDataUrl(slider?.background, 'background');
  const piece = decodePngDataUrl(slider?.piece, 'piece');
  const top = Number(slider?.top);
  if (!Number.isInteger(top) || top < 0 || top + piece.height > background.height) {
    throw new Error('SMS slider vertical position is invalid');
  }
  if (piece.width > background.width || background.width - piece.width > 240) {
    throw new Error('SMS slider dimensions are unsupported');
  }
  const mask = [];
  for (let y = 0; y < piece.height; y += 1) {
    for (let x = 0; x < piece.width; x += 1) {
      if (piece.pixel(x, y)[3] >= 128) mask.push([x, y]);
    }
  }
  if (mask.length < 100) throw new Error('SMS slider piece mask is too small');

  const boundary = createMaskBoundary(mask, piece.width, piece.height);
  if (boundary.length < 20) throw new Error('SMS slider piece boundary is too small');
  const candidates = [];
  for (let offset = 0; offset <= background.width - piece.width; offset += 1) {
    let score = 0;
    for (const [insideX, insideY, outsideX, outsideY] of boundary) {
      const inside = background.pixel(offset + insideX, top + insideY);
      const outside = background.pixel(offset + outsideX, top + outsideY);
      score += Math.hypot(
        inside[0] - outside[0],
        inside[1] - outside[1],
        inside[2] - outside[2],
      );
    }
    candidates.push({ offset, score: score / boundary.length });
  }
  const best = candidates.reduce((current, candidate) => (
    candidate.score > current.score ? candidate : current
  ));
  const distantCandidates = candidates
    .filter((candidate) => Math.abs(candidate.offset - best.offset) > piece.width / 2);
  if (distantCandidates.length === 0) throw new Error('SMS slider search range is too small');
  const distant = distantCandidates.reduce((current, candidate) => (
    candidate.score > current.score ? candidate : current
  ));
  if (best.score < 80 || best.score - distant.score < 40) {
    throw new Error('SMS slider gap could not be identified confidently');
  }
  return createSliderMotion(best.offset);
}

function createMaskBoundary(maskPixels, width, height) {
  const mask = new Uint8Array(width * height);
  for (const [x, y] of maskPixels) mask[y * width + x] = 1;
  const boundary = [];
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [insideX, insideY] of maskPixels) {
    for (const [dx, dy] of directions) {
      const outsideX = insideX + dx;
      const outsideY = insideY + dy;
      if (outsideX < 0 || outsideY < 0 || outsideX >= width || outsideY >= height) continue;
      if (mask[outsideY * width + outsideX] === 0) {
        boundary.push([insideX, insideY, outsideX, outsideY]);
      }
    }
  }
  return boundary;
}

function createSliderMotion(distance) {
  const startX = randomInt(80, 141);
  const startY = randomInt(220, 361);
  const steps = randomInt(32, 41);
  const elapsedMs = randomInt(720, 981);
  const locations = [];
  for (let index = 0; index < steps; index += 1) {
    const progress = index / (steps - 1);
    const eased = 1 - ((1 - progress) ** 3);
    const jitter = index === 0 || index === steps - 1 ? 0 : randomInt(-1, 2);
    locations.push({
      x: startX + Math.max(0, Math.min(distance, Math.round(distance * eased) + jitter)),
      y: startY + (index % 7 === 0 ? 1 : index % 11 === 0 ? -1 : 0),
    });
  }
  locations[0] = { x: startX, y: startY };
  locations[locations.length - 1] = { x: startX + distance, y: startY };
  return { width: distance, elapsedMs, locations };
}
