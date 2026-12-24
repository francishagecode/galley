// `node:crypto`: SHA-1, which names the projects' thumbnails. The browser's own
// only comes with a promise.

function sha1(bytes) {
  const length = bytes.length;
  const words = new Uint32Array((((length + 8) >> 6) + 1) << 4);
  for (let i = 0; i < length; i++) words[i >> 2] |= bytes[i] << (24 - (i & 3) * 8);
  words[length >> 2] |= 0x80 << (24 - (length & 3) * 8);
  words[words.length - 1] = length * 8;
  const roll = (x, n) => (x << n) | (x >>> (32 - n));
  const hash = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Uint32Array(80);
  for (let block = 0; block < words.length; block += 16) {
    let [a, b, c, d, e] = hash;
    for (let i = 0; i < 80; i++) {
      w[i] = i < 16 ? words[block + i] : roll(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
      const [f, k] =
        i < 20
          ? [(b & c) | (~b & d), 0x5a827999]
          : i < 40
            ? [b ^ c ^ d, 0x6ed9eba1]
            : i < 60
              ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc]
              : [b ^ c ^ d, 0xca62c1d6];
      const next = (roll(a, 5) + f + e + k + w[i]) | 0;
      [a, b, c, d, e] = [next, a, roll(b, 30), c, d];
    }
    [a, b, c, d, e].forEach((x, i) => (hash[i] = (hash[i] + x) | 0));
  }
  return hash.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}

export function createHash(algorithm) {
  if (algorithm !== "sha1") throw new Error(`no ${algorithm} here`);
  let text = "";
  const hash = {
    update: (more) => ((text += more), hash),
    digest: () => sha1(new TextEncoder().encode(text)),
  };
  return hash;
}
