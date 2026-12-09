/**
 * RFC 7748 X25519 + RFC 9180 HPKE Base Mode (X25519_HKDF_SHA256 / HKDF-SHA256 / AES-256-GCM)
 * Wire-compatible with opl-link Apple CryptoKit PushCrypto (`info = "opl-link-push-v1"`).
 */

const P = (1n << 255n) - 19n;
const A24 = 121665n;
const OPL_LINK_PUSH_INFO = new TextEncoder().encode("opl-link-push-v1");

const KEM_ID = 0x0020;
const KDF_ID = 0x0001;
const AEAD_ID = 0x0002;
const KEM_SUITE_ID = concatBytes(ascii("KEM"), i2osp(KEM_ID, 2));
const HPKE_SUITE_ID = concatBytes(ascii("HPKE"), i2osp(KEM_ID, 2), i2osp(KDF_ID, 2), i2osp(AEAD_ID, 2));
const HPKE_V1 = ascii("HPKE-v1");

function ascii(str: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(str);
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

function i2osp(value: number, length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(length));
  let v = value;
  for (let i = length - 1; i >= 0; i -= 1) {
    out[i] = v & 0xff;
    v >>>= 8;
  }
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  out.set(bytes);
  return out;
}

function modP(x: bigint): bigint {
  const r = x % P;
  return r >= 0n ? r : r + P;
}

function modPow(base: bigint, exp: bigint): bigint {
  let result = 1n;
  let b = modP(base);
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

function decodeLittleEndian255(bytes: Uint8Array, maskHighBit: boolean): bigint {
  const copy = new Uint8Array(bytes);
  if (maskHighBit) {
    copy[31]! &= 127;
  }
  let v = 0n;
  for (let i = 31; i >= 0; i -= 1) {
    v = (v << 8n) | BigInt(copy[i]!);
  }
  return v;
}

function encodeLittleEndian32(v: bigint): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(32));
  let cur = modP(v);
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number(cur & 0xffn);
    cur >>= 8n;
  }
  return out;
}

function clampScalar(k: Uint8Array): bigint {
  if (k.byteLength !== 32) throw new Error("X25519 scalar must be 32 bytes");
  const clamped = new Uint8Array(k);
  clamped[0]! &= 248;
  clamped[31]! &= 127;
  clamped[31]! |= 64;
  return decodeLittleEndian255(clamped, false);
}

export function x25519(scalarBytes: Uint8Array, uBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (uBytes.byteLength !== 32) throw new Error("X25519 point must be 32 bytes");
  const k = clampScalar(scalarBytes);
  const x1 = decodeLittleEndian255(uBytes, true);
  let x2 = 1n;
  let z2 = 0n;
  let x3 = x1;
  let z3 = 1n;
  let swap = 0n;

  for (let t = 254; t >= 0; t -= 1) {
    const kt = (k >> BigInt(t)) & 1n;
    swap ^= kt;
    if (swap === 1n) {
      [x2, x3] = [x3, x2];
      [z2, z3] = [z3, z2];
    }
    swap = kt;

    const a = modP(x2 + z2);
    const aa = (a * a) % P;
    const b = modP(x2 - z2);
    const bb = (b * b) % P;
    const e = modP(aa - bb);
    const c = modP(x3 + z3);
    const d = modP(x3 - z3);
    const da = (d * a) % P;
    const cb = (c * b) % P;

    const sumDaCb = modP(da + cb);
    const diffDaCb = modP(da - cb);
    x3 = (sumDaCb * sumDaCb) % P;
    z3 = (x1 * ((diffDaCb * diffDaCb) % P)) % P;
    x2 = (aa * bb) % P;
    z2 = (e * ((aa + ((A24 * e) % P)) % P)) % P;
  }

  if (swap === 1n) {
    [x2, x3] = [x3, x2];
    [z2, z3] = [z3, z2];
  }

  const outVal = (x2 * modPow(z2, P - 2n)) % P;
  return encodeLittleEndian32(outVal);
}

export function x25519BasePoint(privateKeyBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const basePoint = new Uint8Array(32);
  basePoint[0] = 9;
  return x25519(privateKeyBytes, basePoint);
}

function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (const b of bytes) acc |= b;
  return acc === 0;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const normalizedKey = keyBytes.byteLength === 0 ? new Uint8Array(new ArrayBuffer(32)) : toArrayBufferView(keyBytes);
  const key = await crypto.subtle.importKey("raw", normalizedKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, toArrayBufferView(data));
  return new Uint8Array(sig);
}

async function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return hmacSha256(salt, ikm);
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(new ArrayBuffer(length));
  let t = new Uint8Array(new ArrayBuffer(0));
  let offset = 0;
  let counter = 1;
  while (offset < length) {
    t = await hmacSha256(prk, concatBytes(t, info, new Uint8Array([counter])));
    const take = Math.min(t.byteLength, length - offset);
    out.set(t.subarray(0, take), offset);
    offset += take;
    counter += 1;
  }
  return out;
}

async function labeledExtract(
  suiteId: Uint8Array,
  salt: Uint8Array,
  label: string,
  ikm: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  return hkdfExtract(salt, concatBytes(HPKE_V1, suiteId, ascii(label), ikm));
}

async function labeledExpand(
  suiteId: Uint8Array,
  prk: Uint8Array,
  label: string,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  return hkdfExpand(prk, concatBytes(i2osp(length, 2), HPKE_V1, suiteId, ascii(label), info), length);
}

async function extractAndExpandKemSecret(dh: Uint8Array, kemContext: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const eaePrk = await labeledExtract(KEM_SUITE_ID, new Uint8Array(0), "eae_prk", dh);
  return labeledExpand(KEM_SUITE_ID, eaePrk, "shared_secret", kemContext, 32);
}

async function deriveKeyAndNonce(sharedSecret: Uint8Array): Promise<{ key: Uint8Array<ArrayBuffer>; nonce: Uint8Array<ArrayBuffer> }> {
  const pskIdHash = await labeledExtract(HPKE_SUITE_ID, new Uint8Array(0), "psk_id_hash", new Uint8Array(0));
  const infoHash = await labeledExtract(HPKE_SUITE_ID, new Uint8Array(0), "info_hash", OPL_LINK_PUSH_INFO);
  const keyScheduleContext = concatBytes(new Uint8Array([0]), pskIdHash, infoHash);
  const secret = await labeledExtract(HPKE_SUITE_ID, sharedSecret, "secret", new Uint8Array(0));
  const key = await labeledExpand(HPKE_SUITE_ID, secret, "key", keyScheduleContext, 32);
  const nonce = await labeledExpand(HPKE_SUITE_ID, secret, "base_nonce", keyScheduleContext, 12);
  return { key, nonce };
}

export function decodeBase64Flexible(input: string): Uint8Array<ArrayBuffer> {
  const normalized = input.trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const raw = atob(normalized + pad);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export function encodeBase64UrlNoPad(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export async function sealOplLinkPush(
  plaintext: Uint8Array,
  recipientPublicKey: Uint8Array,
  ephemeralPrivateKey?: Uint8Array,
): Promise<{ enc: Uint8Array<ArrayBuffer>; ct: Uint8Array<ArrayBuffer> }> {
  if (recipientPublicKey.byteLength !== 32) {
    throw new Error("Recipient X25519 public key must be 32 bytes");
  }
  const skE = ephemeralPrivateKey
    ? toArrayBufferView(ephemeralPrivateKey)
    : crypto.getRandomValues(new Uint8Array(new ArrayBuffer(32)));
  const enc = x25519BasePoint(skE);
  const dh = x25519(skE, recipientPublicKey);
  if (isAllZero(dh)) {
    throw new Error("Invalid X25519 recipient public key (low-order point)");
  }

  const kemContext = concatBytes(enc, recipientPublicKey);
  const sharedSecret = await extractAndExpandKemSecret(dh, kemContext);
  const { key, nonce } = await deriveKeyAndNonce(sharedSecret);

  const aesKey = await crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce, additionalData: new Uint8Array(0), tagLength: 128 },
    aesKey,
    toArrayBufferView(plaintext),
  );
  return { enc, ct: new Uint8Array(ciphertext) };
}

export async function openOplLinkPush(
  enc: Uint8Array,
  ct: Uint8Array,
  recipientPrivateKey: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  if (enc.byteLength !== 32) throw new Error("enc must be 32 bytes");
  if (recipientPrivateKey.byteLength !== 32) throw new Error("recipientPrivateKey must be 32 bytes");
  const pkR = x25519BasePoint(recipientPrivateKey);
  const dh = x25519(recipientPrivateKey, enc);
  if (isAllZero(dh)) {
    throw new Error("Invalid X25519 encapsulated key");
  }
  const kemContext = concatBytes(enc, pkR);
  const sharedSecret = await extractAndExpandKemSecret(dh, kemContext);
  const { key, nonce } = await deriveKeyAndNonce(sharedSecret);

  const aesKey = await crypto.subtle.importKey("raw", key, { name: "AES-GCM" }, false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonce, additionalData: new Uint8Array(0), tagLength: 128 },
    aesKey,
    toArrayBufferView(ct),
  );
  return new Uint8Array(plaintext);
}
