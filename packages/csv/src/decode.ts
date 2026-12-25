/**
 * Decodes a delimited text file. Spreadsheets still save CSV in the system's
 * own encoding, so bytes that are not UTF-8 are read as Chinese (GB 18030) or
 * Western European text instead of being filled with replacement characters.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder("utf-16be").decode(bytes);
  return (
    decodeStrictly(bytes, "utf-8") ??
    (looksLikeChinese(bytes) ? decodeStrictly(bytes, "gb18030") : undefined) ??
    new TextDecoder("windows-1252").decode(bytes)
  );
}

function decodeStrictly(
  bytes: Uint8Array,
  encoding: string,
): string | undefined {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Walks the bytes as GB 18030 characters. Most Chinese ones end in a high byte
 * as well; an accented Latin letter is followed by a plain one, which only
 * some Chinese characters share.
 */
function looksLikeChinese(bytes: Uint8Array): boolean {
  let highEnding = 0;
  let plainEnding = 0;
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index]! < 0x80) continue;
    index += 1;
    if ((bytes[index] ?? 0) >= 0x80) highEnding += 1;
    else plainEnding += 1;
  }
  return highEnding > 0 && highEnding >= plainEnding;
}
