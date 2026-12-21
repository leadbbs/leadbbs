export function* unpack(bytes) {
  const view = new DataView(bytes);
  const decoder = new TextDecoder();
  let at = 0;
  while (at < bytes.byteLength) {
    const nameLength = view.getUint16(at, true);
    const length = view.getUint32(at + 2, true);
    at += 6;
    const name = decoder.decode(new Uint8Array(bytes, at, nameLength));
    at += nameLength;
    yield [name, new Uint8Array(bytes, at, length)];
    at += length;
  }
}
