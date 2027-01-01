import { readdir, readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const build = new URL('../dist-portfolio/', import.meta.url);
const destination = new URL('../numo-demo.zip', import.meta.url);
await readFile(new URL('index.html', build));

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function* files(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    // Construct portable ZIP paths explicitly, including on Windows.
    const name = prefix + entry.name;
    const url = new URL(encodeURIComponent(entry.name), directory);
    if (entry.isDirectory()) yield* files(new URL(url.href + '/'), name + '/');
    else if (entry.isFile()) yield { name, data: await readFile(url) };
  }
}

const localRecords = [];
const centralRecords = [];
let offset = 0;
for await (const { name, data } of files(build)) {
  const filename = Buffer.from(name);
  const compressed = deflateRawSync(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x800, 6); // UTF-8 filenames
  local.writeUInt16LE(8, 8); // Deflate
  local.writeUInt16LE(33, 12); // 1980-01-01 DOS date
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(filename.length, 26);
  localRecords.push(local, filename, compressed);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  local.copy(central, 6, 4, 30);
  central.writeUInt32LE(offset, 42);
  centralRecords.push(central, filename);
  offset += local.length + filename.length + compressed.length;
}

const directory = Buffer.concat(centralRecords);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(centralRecords.length / 2, 8);
end.writeUInt16LE(centralRecords.length / 2, 10);
end.writeUInt32LE(directory.length, 12);
end.writeUInt32LE(offset, 16);
const temporary = new URL('../numo-demo.pending.zip', import.meta.url);
await writeFile(temporary, Buffer.concat([...localRecords, directory, end]));
await rename(temporary, destination);
console.log(`Created ${fileURLToPath(destination)} (${centralRecords.length / 2} files). Upload as a prebuilt app.`);
