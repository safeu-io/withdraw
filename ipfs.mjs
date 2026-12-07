/**
 * The page's address on IPFS, and the page as one file ready to be put there.
 *
 * On IPFS a file has no place; it has an address that is worked out from its content, so
 * whoever holds the same bytes holds the same address, and whoever fetches by the address can
 * check what they got. The page goes there as a folder holding one file, `index.html`, which
 * is the form every IPFS gateway shows as a web page.
 *
 * The address is nothing secret and nothing of SafeU's: it follows from the page's bytes
 * alone, by the rules below, which are IPFS's own for a small file in a folder (the address
 * forms CIDv1, the SHA-256 hash, a "raw" block for the file and a "dag-pb" block for the
 * folder). `ipfs add -r --cid-version 1` on a folder holding the page gives the same address.
 * Nothing here needs a library, because a page of this size is one block and the folder is one
 * more.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

/**
 * The largest file that every IPFS tool keeps as one block (256 KiB). A larger page would be
 * cut into pieces, differently by different tools, and the plain rules here would no longer
 * give the address everybody else works out.
 */
export const ONE_BLOCK = 262144;

const RAW = 0x55;
const DAG_PB = 0x70;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest();

/** A whole number the way IPFS's formats write lengths: seven bits a byte, lowest first. */
function varint(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Not a length: ${String(value)}`);
  const bytes = [];
  let rest = value;
  while (rest >= 0x80) {
    bytes.push((rest % 0x80) + 0x80);
    rest = Math.floor(rest / 0x80);
  }
  bytes.push(rest);
  return Buffer.from(bytes);
}

/** An address as bytes: version 1, the kind of block, "SHA-256", 32 bytes of hash. */
const cid = (kind, block) => Buffer.concat([Buffer.from([0x01, kind, 0x12, 0x20]), sha256(block)]);

/** An address as text: `b`, then the bytes in lower-case base 32 without padding. */
function text(bytes) {
  const letters = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = 'b';
  let held = 0;
  let bits = 0;
  for (const byte of bytes) {
    held = (held << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += letters[(held >> bits) & 31];
    }
    held &= (1 << bits) - 1;
  }
  if (bits > 0) out += letters[(held << (5 - bits)) & 31];
  return out;
}

/**
 * A folder holding one small file, as IPFS keeps it: the folder's address, the file's own
 * address, and both blocks as one archive (a "CAR" file), which is what a storage service or
 * `ipfs dag import` takes in so that the address comes out exactly as worked out here.
 */
export function folderOfOne(fileName, content) {
  if (content.length === 0) throw new Error('The file is empty');
  if (content.length > ONE_BLOCK) {
    throw new Error(
      `The file has ${String(content.length)} bytes, more than the ${String(ONE_BLOCK)} that IPFS keeps as one block: its address can no longer be worked out this plain way`,
    );
  }
  const file = cid(RAW, content);
  // The folder: one entry (the file's address, its name, its size), then "this is a folder".
  const name = Buffer.from(fileName, 'utf8');
  const entry = Buffer.concat([
    Buffer.from([0x0a]),
    varint(file.length),
    file,
    Buffer.from([0x12]),
    varint(name.length),
    name,
    Buffer.from([0x18]),
    varint(content.length),
  ]);
  const folderBlock = Buffer.concat([
    Buffer.from([0x12]),
    varint(entry.length),
    entry,
    Buffer.from([0x0a, 0x02, 0x08, 0x01]),
  ]);
  const folder = cid(DAG_PB, folderBlock);

  // The archive: a heading that names the folder as what it holds, then each block behind
  // its address.
  const heading = Buffer.concat([
    Buffer.from([0xa2, 0x65]),
    Buffer.from('roots'),
    Buffer.from([0x81, 0xd8, 0x2a, 0x58, folder.length + 1, 0x00]),
    folder,
    Buffer.from([0x67]),
    Buffer.from('version'),
    Buffer.from([0x01]),
  ]);
  const block = (address, bytes) =>
    Buffer.concat([varint(address.length + bytes.length), address, bytes]);
  const car = Buffer.concat([
    varint(heading.length),
    heading,
    block(folder, folderBlock),
    block(file, content),
  ]);
  return { address: text(folder), file: text(file), car };
}

/**
 * The page on IPFS: a folder holding it as `index.html`. `address` is the one to open and to
 * keep.
 */
export const pageOnIpfs = (page) => folderOfOne('index.html', page);
