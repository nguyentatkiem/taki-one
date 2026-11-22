/** ID opaque dạng ULID-like (thời gian + ngẫu nhiên), không suy ra tenant từ ID. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function newId(prefix?: string, at = Date.now()): string {
  let t = at;
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  let rand = "";
  for (let i = 0; i < 16; i++) rand += ALPHABET[bytes[i] % 32];
  const id = (time + rand).toLowerCase();
  return prefix ? `${prefix}_${id}` : id;
}
