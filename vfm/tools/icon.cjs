const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { deflateSync } = require('node:zlib');

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const contents = Buffer.concat([Buffer.from(type), data]);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(contents));
  return Buffer.concat([length, contents, checksum]);
}

function inTriangle(x, y, a, b, c) {
  const sign = (p, q) => (x - q[0]) * (p[1] - q[1]) - (p[0] - q[0]) * (y - q[1]);
  const signs = [sign(a, b), sign(b, c), sign(c, a)];
  return signs.every(value => value >= 0) || signs.every(value => value <= 0);
}

function lineDistance(x, y, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}

function createIcon(size) {
  const background = Buffer.alloc(size * (size * 4 + 1));
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const x = (column + 0.5) / size;
      const y = (row + 0.5) / size;
      const across = Math.max(0, Math.abs(x - 0.5) - 0.31);
      const down = Math.max(0, Math.abs(y - 0.5) - 0.31);
      const edge = 0.155 - Math.hypot(across, down);
      const falloff = Math.max(0, 1 - Math.hypot(x - 0.18, y - 0.14));
      const palette = [21 + 61 * falloff, 19 + 27 * falloff, 32 + 44 * falloff];
      const glyphEdge = Math.min(lineDistance(x, y, [0.24, 0.31], [0.43, 0.68]),
        lineDistance(x, y, [0.43, 0.68], [0.62, 0.31]));
      let ink = Math.max(0, Math.min(1, (0.048 - glyphEdge) * size + 0.5));
      if (inTriangle(x, y, [0.64, 0.48], [0.64, 0.71], [0.83, 0.595])) ink = 0.9;
      const offset = row * (size * 4 + 1) + 1 + column * 4;
      [255, 199, 131].forEach((color, i) => { background[offset + i] = Math.round(color * ink + palette[i] * (1 - ink)); });
      background[offset + 3] = Math.round(255 * Math.max(0, Math.min(1, edge * size + 0.5)));
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(background, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

if (require.main === module) {
  const assets = path.resolve(__dirname, '../app/assets');
  mkdirSync(assets, { recursive: true });
  writeFileSync(path.join(assets, 'icon.png'), createIcon(80));
  writeFileSync(path.join(assets, 'icon-large.png'), createIcon(130));
}

module.exports = { createIcon };
