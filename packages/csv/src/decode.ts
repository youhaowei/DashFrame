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
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder(
      looksLikeChinese(bytes) ? "gb18030" : "windows-1252",
    ).decode(bytes);
  }
}

/**
 * Chinese characters are pairs of high bytes, so their runs are even in
 * length; an accented letter among Latin ones is a run of one.
 */
function looksLikeChinese(bytes: Uint8Array): boolean {
  let even = 0;
  let odd = 0;
  let run = 0;
  for (const byte of bytes) {
    if (byte >= 0x80) {
      run += 1;
      continue;
    }
    if (run > 0) {
      if (run % 2 === 0) even += 1;
      else odd += 1;
    }
    run = 0;
  }
  if (run > 0) {
    if (run % 2 === 0) even += 1;
    else odd += 1;
  }
  return even > odd;
}
