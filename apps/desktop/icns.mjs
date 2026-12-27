/**
 * An icon as macOS wants it. The format is a list of pictures, and since macOS 10.7 one of 1024 pixels may stand alone:
 * the Mac makes the smaller ones from it.
 */
export function icns(png) {
  const part = (type, data) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  };
  // ic10: 512 points on a screen with twice the pixels.
  return part('icns', part('ic10', png));
}
