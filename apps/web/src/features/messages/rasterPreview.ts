// Preview only bounded raster images; never turn arbitrary downloaded bytes into HTML/SVG.
export function previewType(bytes: Uint8Array): string {
  let width = 0, height = 0, type = '';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value) &&
    [73, 72, 68, 82].every((value, index) => bytes[index + 12] === value)) {
    width = view.getUint32(16); height = view.getUint32(20); type = 'image/png';
  } else if (bytes.length >= 13 && [71, 73, 70, 56].every((value, index) => bytes[index] === value) && [55, 57].includes(bytes[4]!) && bytes[5] === 97) {
    width = view.getUint16(6, true); height = view.getUint16(8, true); type = 'image/gif';
    if (width > 2048 || height > 2048) throw new Error('This image cannot be previewed. You can still download the file.');
  } else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    let offset = 2;
    while (offset < bytes.length) {
      if (bytes[offset++] !== 255) break;
      while (bytes[offset] === 255) offset++;
      const marker = bytes[offset++];
      if (marker === undefined || marker === 217 || marker === 218) break;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      if (offset + 2 > bytes.length) break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 8) {
        height = view.getUint16(offset + 3); width = view.getUint16(offset + 5); type = 'image/jpeg'; break;
      }
      offset += length;
    }
  }
  if (!type || width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 32_000_000)
    throw new Error('This image cannot be previewed. You can still download the file.');
  return type;
}
