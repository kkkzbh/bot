import { decodePngDataUrl } from './png.mjs';

const DIGIT_TEMPLATES_LEFT = {
  0: 'AAAAAAAA+AP4D3gccDBgYMDBgYMDBgccD3gP4A+AAAAAAAAAAAA=',
  1: 'AAAAAAAA8APgBsABgAMABgAMABgAMABgAMAP8B/gAAAAAAAAAAA=',
  2: 'AAAAAAAB8Af4DHAAYADAA4AOADgA8APADwAf4D/AAAAAAAAAAAA=',
  3: 'AAAAAAAB+Af8DDgAMADgH4A/AA8ABgAMDHgf4B+AAAAAAAAAAAA=',
  4: 'AAAAAAAAHAB4APADYAzAGYBjAYYD/wf+ADAAYADAAAAAAAAAAAA=',
  5: 'AAAAAAAB+APwBgAMAB8APwBHAAYADAAYDPAfwB8AAAAAAAAAAAA=',
  6: 'AAAAAAAAfAP4BxAcADgAbwD/AccDBgYMDjgP4A+AAAAAAAAAAAA=',
  7: 'AAAAAAAD/Af4AHAAwAOABwAMADgAcADAAYAHAA4AAAAAAAAAAAA=',
  8: 'AAAAAAAB/Af8DjgYMDjgP4B/AccDBgYMDjgf8A+AAAAAAAAAAAA=',
  9: 'AAAAAAAA+AP4DjAYMDBgccD/gHsADgAcBHAP4B8AAAAAAAAAAAA=',
};

const OPERATOR_TEMPLATES = {
  '+': 'AAAAAAAAAAAAAMAAMAAMAAMAAMAH/4H/4AMAAMAAMAAMAAMAAAAAAAAAAAAA',
  '*': 'AAAAAAAAABAAJIAP4ADgADgAP4AJIABAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
};

const DIGIT_TEMPLATES_RIGHT = {
  0: 'AAAAAAAAfAH8B7wOOBgwMGBgwMGBgwOOB7wH8AfAAAAAAAAAAAA=',
  1: 'AAAAAAAAeAHwA2AAwAGAAwAGAAwAGAAwAGAH+A/wAAAAAAAAAAA=',
  2: 'AAAAAAAA+AP8BjgAMABgAcAHABwAeAHgB4AP8B/gAAAAAAAAAAA=',
  3: 'AAAAAAAA/AP+BhwAGABwD8AfgAeAAwAGBjwP8A/AAAAAAAAAAAA=',
  4: 'AAAAAAAADgA8AHgBsAZgDMAxgMMB/4P/ABgAMABgAAAAAAAAAAA=',
  5: 'AAAAAAAA/AH4AwAGAA+AH4AngAMABgAcBngP4A+AAAAAAAAAAAA=',
  6: 'AAAAAAAAPgH8A4gOABwAN4B/gOOBgwMGBxwH8AfAAAAAAAAAAAA=',
  7: 'AAAAAAAB/gP8ADgAYAHAA4AGABwAOABgAMADgAcAAAAAAAAAAAA=',
  8: 'AAAAAAAA/gP+BxwMGBxwH8A/gOOBgwMGBxwP+AfAAAAAAAAAAAA=',
  9: 'AAAAAAAAfAH8BxgMGBgwOOB/wD2ABwAOAjgH8A+AAAAAAAAAAAA=',
};

const REGIONS = [
  { x: 0, width: 15, templates: DIGIT_TEMPLATES_LEFT },
  { x: 24, width: 18, templates: OPERATOR_TEMPLATES },
  { x: 49, width: 15, templates: DIGIT_TEMPLATES_RIGHT },
];

export class CasArithmeticCaptchaSolver {
  async solve(imageUrl) {
    const startedAt = Date.now();
    const image = decodePngDataUrl(imageUrl, 'CAS arithmetic captcha');
    if (image.width !== 100 || image.height !== 25) {
      throw new Error('CAS arithmetic captcha dimensions changed');
    }
    const recognized = REGIONS.map((region) => classifyRegion(image, region));
    const left = Number(recognized[0].symbol);
    const operator = recognized[1].symbol;
    const right = Number(recognized[2].symbol);
    const answer = operator === '+' ? left + right : left * right;
    return {
      expression: `${left}${operator}${right}`,
      answer,
      confidence: Math.min(...recognized.map((value) => value.confidence)),
      latencyMs: Date.now() - startedAt,
    };
  }
}

function classifyRegion(image, { x, width, templates }) {
  const feature = extractFeature(image, x, width);
  const candidates = Object.entries(templates).map(([symbol, encoded]) => ({
    symbol,
    distance: hammingDistance(feature, Buffer.from(encoded, 'base64')),
  })).sort((left, right) => left.distance - right.distance);
  const best = candidates[0];
  const second = candidates[1];
  if (!best || !second || best.distance > 0.02 || second.distance - best.distance < 0.03) {
    throw new Error('CAS arithmetic captcha glyph is outside the verified template set');
  }
  return { symbol: best.symbol, confidence: 1 - best.distance };
}

function extractFeature(image, xOffset, width) {
  const differences = [];
  let maximum = 0;
  for (let y = 2; y < 22; y += 1) {
    for (let x = xOffset; x < xOffset + width; x += 1) {
      const [red, green, blue, alpha] = image.pixel(x, y);
      const difference = Math.max(255 - red, 255 - green, 255 - blue) * (alpha / 255);
      differences.push(difference);
      maximum = Math.max(maximum, difference);
    }
  }
  if (maximum < 20) throw new Error('CAS arithmetic captcha glyph is empty');
  const bytes = Buffer.alloc(Math.ceil(differences.length / 8));
  differences.forEach((difference, index) => {
    if (difference / maximum > 0.25) bytes[index >> 3] |= 1 << (7 - (index & 7));
  });
  return { bytes, bitLength: differences.length };
}

function hammingDistance(feature, template) {
  if (template.length !== feature.bytes.length) throw new Error('CAS arithmetic captcha template is invalid');
  let mismatches = 0;
  for (let index = 0; index < feature.bytes.length; index += 1) {
    let value = feature.bytes[index] ^ template[index];
    while (value) {
      mismatches += value & 1;
      value >>>= 1;
    }
  }
  return mismatches / feature.bitLength;
}
