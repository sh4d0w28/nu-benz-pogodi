const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const ROOT = path.resolve(__dirname, "..");
const ATLAS_PATH = path.join(ROOT, "assets", "sprite-atlas.json");
const GENERATED_ATLAS_PATH = path.join(ROOT, "src", "atlas.generated.js");
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function readPngInfo(filePath) {
  const buffer = fs.readFileSync(filePath);
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`${filePath} is not a PNG file.`);
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  const bitDepth = buffer[24];
  const colorType = buffer[25];
  const interlace = buffer[28];

  if (bitDepth !== 8) {
    throw new Error(`${filePath} uses bit depth ${bitDepth}; expected 8.`);
  }
  if (interlace !== 0) {
    throw new Error(`${filePath} is interlaced; expected a non-interlaced PNG.`);
  }

  return {
    width,
    height,
    colorType,
    hasAlpha: colorType === 4 || colorType === 6,
    buffer
  };
}

function readChunk(buffer, offset) {
  const length = buffer.readUInt32BE(offset);
  const type = buffer.toString("ascii", offset + 4, offset + 8);
  const dataStart = offset + 8;
  const dataEnd = dataStart + length;
  return {
    length,
    type,
    data: buffer.subarray(dataStart, dataEnd),
    next: dataEnd + 4
  };
}

function bytesPerPixel(colorType) {
  if (colorType === 2) {
    return 3;
  }
  if (colorType === 6) {
    return 4;
  }
  throw new Error(`Unsupported PNG color type ${colorType}; only RGB and RGBA sprites are supported.`);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) {
    return a;
  }
  return pb <= pc ? b : c;
}

function decodePng(filePath) {
  const info = readPngInfo(filePath);
  const idat = [];
  let offset = 8;

  while (offset < info.buffer.length) {
    const chunk = readChunk(info.buffer, offset);
    offset = chunk.next;
    if (chunk.type === "IDAT") {
      idat.push(chunk.data);
    } else if (chunk.type === "IEND") {
      break;
    }
  }

  const bpp = bytesPerPixel(info.colorType);
  const rowBytes = info.width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idat));
  const pixels = Buffer.alloc(info.width * info.height * 4);
  let srcOffset = 0;
  let prev = Buffer.alloc(rowBytes);

  for (let y = 0; y < info.height; y += 1) {
    const filter = inflated[srcOffset];
    srcOffset += 1;
    const encoded = inflated.subarray(srcOffset, srcOffset + rowBytes);
    srcOffset += rowBytes;
    const row = Buffer.alloc(rowBytes);

    for (let x = 0; x < rowBytes; x += 1) {
      const raw = encoded[x];
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = prev[x] || 0;
      const upLeft = x >= bpp ? prev[x - bpp] : 0;

      if (filter === 0) {
        row[x] = raw;
      } else if (filter === 1) {
        row[x] = (raw + left) & 255;
      } else if (filter === 2) {
        row[x] = (raw + up) & 255;
      } else if (filter === 3) {
        row[x] = (raw + Math.floor((left + up) / 2)) & 255;
      } else if (filter === 4) {
        row[x] = (raw + paeth(left, up, upLeft)) & 255;
      } else {
        throw new Error(`${filePath} uses unsupported PNG filter ${filter}.`);
      }
    }

    for (let x = 0; x < info.width; x += 1) {
      const inOffset = x * bpp;
      const outOffset = (y * info.width + x) * 4;
      pixels[outOffset] = row[inOffset];
      pixels[outOffset + 1] = row[inOffset + 1];
      pixels[outOffset + 2] = row[inOffset + 2];
      pixels[outOffset + 3] = info.colorType === 6 ? row[inOffset + 3] : 255;
    }
    prev = row;
  }

  return { ...info, pixels };
}

function hasVisibleBorderBackground(decoded) {
  if (decoded.hasAlpha) {
    return false;
  }

  const samples = [
    [0, 0],
    [decoded.width - 1, 0],
    [0, decoded.height - 1],
    [decoded.width - 1, decoded.height - 1]
  ];
  return samples.some(([x, y]) => {
    const offset = (y * decoded.width + x) * 4;
    const r = decoded.pixels[offset];
    const g = decoded.pixels[offset + 1];
    const b = decoded.pixels[offset + 2];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 40;
  });
}

function spriteFileName(name) {
  return `${name.replaceAll("_", "-")}.png`;
}

function resolveFromRoot(rawPath) {
  return path.join(ROOT, rawPath);
}

function cleanOutputDirectory(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const entry of fs.readdirSync(outDir)) {
    if (entry.endsWith(".png")) {
      fs.unlinkSync(path.join(outDir, entry));
    }
  }
}

function main() {
  const atlas = JSON.parse(fs.readFileSync(ATLAS_PATH, "utf8"));
  const sourceDir = resolveFromRoot(atlas.sourceDir || "assets/sprites");
  const outDir = resolveFromRoot(atlas.generatedDir || "assets/generated");
  cleanOutputDirectory(outDir);

  const generated = {
    sourceDir: atlas.sourceDir || "assets/sprites",
    generatedDir: atlas.generatedDir || "assets/generated",
    spriteBase: atlas.generatedDir || "assets/generated",
    canvas: atlas.canvas,
    sprites: {}
  };

  const warnings = [];
  for (const [name, sprite] of Object.entries(atlas.sprites)) {
    const file = sprite.file || spriteFileName(name);
    const sourcePath = path.join(sourceDir, file);
    const generatedPath = path.join(outDir, file);

    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Missing source sprite ${path.relative(ROOT, sourcePath)}.`);
    }

    const decoded = decodePng(sourcePath);
    if (decoded.width !== sprite.w || decoded.height !== sprite.h) {
      throw new Error(`${path.relative(ROOT, sourcePath)} is ${decoded.width}x${decoded.height}; atlas expects ${sprite.w}x${sprite.h}.`);
    }

    if (hasVisibleBorderBackground(decoded)) {
      warnings.push(`${path.relative(ROOT, sourcePath)} is opaque and has visible corner pixels; generated copy may include background.`);
    }

    fs.copyFileSync(sourcePath, generatedPath);
    generated.sprites[name] = {
      x: sprite.x,
      y: sprite.y,
      w: decoded.width,
      h: decoded.height,
      file,
      source: `${generated.sourceDir}/${file}`
    };
  }

  fs.writeFileSync(
    GENERATED_ATLAS_PATH,
    `window.PoprobuiAtlas = ${JSON.stringify(generated, null, 2)};\n`
  );

  console.log(`Generated ${Object.keys(generated.sprites).length} sprites from ${generated.sourceDir}`);
  warnings.forEach((warning) => console.warn(`Warning: ${warning}`));
}

main();
