// The four unsigned conversion helpers used by @solana/buffer-layout-utils.
// Stay in JS in browsers and on Node. Never load native bindings.
const { Buffer } = require("buffer");

function read(bytes, little) {
  let n = 0n;
  for (let i = 0; i < bytes.length; i++) {
    n = (n << 8n) | BigInt(bytes[little ? bytes.length - i - 1 : i]);
  }
  return n;
}

function write(n, width, little) {
  if (typeof n !== "bigint" || n < 0n || !Number.isSafeInteger(width) || width < 0)
    throw new RangeError("Invalid unsigned integer or width");
  const bytes = Buffer.alloc(width);
  for (let i = 0; i < width; i++) {
    bytes[little ? i : width - i - 1] = Number(n & 255n);
    n >>= 8n;
  }
  if (n !== 0n) throw new RangeError("Unsigned integer exceeds layout width");
  return bytes;
}

exports.toBigIntLE = bytes => read(bytes, true);
exports.toBigIntBE = bytes => read(bytes, false);
exports.toBufferLE = (n, width) => write(n, width, true);
exports.toBufferBE = (n, width) => write(n, width, false);
