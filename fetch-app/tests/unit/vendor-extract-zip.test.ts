/**
 * Tests for the vendored, patched extract-zip (vendor/extract-zip).
 *
 * The zips are built by hand (stored entries, Unix attributes) so a test can
 * contain the symlink tricks behind GHSA-jmr9-qjv8-65gv and GHSA-7pqw-9j4j-h8q3.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

const require = createRequire(import.meta.url);
const extract = require('extract-zip') as (zipPath: string, opts: { dir: string }) => Promise<void>;

type Entry =
  | { name: string; type: 'file'; data: string }
  | { name: string; type: 'dir' }
  | { name: string; type: 'symlink'; target: string };

const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;

/** Builds a zip with stored (uncompressed) entries and Unix mode bits. */
function buildZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.from(
      entry.type === 'file' ? entry.data : entry.type === 'symlink' ? entry.target : '',
      'utf8',
    );
    const mode =
      entry.type === 'dir' ? S_IFDIR | 0o755 : entry.type === 'symlink' ? S_IFLNK | 0o777 : S_IFREG | 0o644;
    const crc = zlib.crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // method: stored
    local.writeUInt32LE(0, 10); // time/date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE((3 << 8) | 20, 4); // made by: Unix
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE((mode << 16) >>> 0, 38); // external attrs
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + data.length;
  }

  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, end]);
}

describe('vendored extract-zip (symlink containment)', () => {
  let root: string;
  let dest: string;
  let outside: string;

  const writeZip = (entries: Entry[]): string => {
    const zipPath = path.join(root, 'test.zip');
    fs.writeFileSync(zipPath, buildZip(entries));
    return zipPath;
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-extract-zip-'));
    dest = path.join(root, 'dest');
    outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('is the vendored copy', () => {
    const pkg = require('extract-zip/package.json') as { version: string };
    expect(pkg.version).toBe('2.0.1-fetch.1');
  });

  it('extracts ordinary files, folders and an inside symlink', async () => {
    const zip = writeZip([
      { name: 'chrome/', type: 'dir' },
      { name: 'chrome/chrome', type: 'file', data: 'binary' },
      { name: 'chrome/lib/', type: 'dir' },
      { name: 'chrome/lib/a.so', type: 'file', data: 'lib' },
      { name: 'chrome/current', type: 'symlink', target: 'lib/a.so' },
    ]);
    await extract(zip, { dir: dest });

    expect(fs.readFileSync(path.join(dest, 'chrome/chrome'), 'utf8')).toBe('binary');
    expect(fs.readlinkSync(path.join(dest, 'chrome/current'))).toBe('lib/a.so');
    expect(fs.readFileSync(path.join(dest, 'chrome/current'), 'utf8')).toBe('lib');
  });

  it('refuses a symlink with an absolute target', async () => {
    const zip = writeZip([{ name: 'evil', type: 'symlink', target: outside }]);
    await expect(extract(zip, { dir: dest })).rejects.toThrow(/Out of bound symlink/);
    expect(fs.existsSync(path.join(dest, 'evil'))).toBe(false);
  });

  it('refuses a symlink that climbs out of the folder', async () => {
    const zip = writeZip([{ name: 'a/evil', type: 'symlink', target: '../../outside' }]);
    await expect(extract(zip, { dir: dest })).rejects.toThrow(/Out of bound symlink/);
  });

  it('refuses a symlink followed by a write through it (the planted-link attack)', async () => {
    const zip = writeZip([
      { name: 'link', type: 'symlink', target: outside },
      { name: 'link/pwned.txt', type: 'file', data: 'owned' },
    ]);
    await expect(extract(zip, { dir: dest })).rejects.toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('refuses to write a file over an existing symlink', async () => {
    fs.mkdirSync(dest, { recursive: true });
    const victim = path.join(outside, 'victim.txt');
    fs.writeFileSync(victim, 'original');
    fs.symlinkSync(victim, path.join(dest, 'file.txt'));

    const zip = writeZip([{ name: 'file.txt', type: 'file', data: 'overwritten' }]);
    await expect(extract(zip, { dir: dest })).rejects.toThrow(/Refusing to overwrite/);
    expect(fs.readFileSync(victim, 'utf8')).toBe('original');
  });

  it('refuses a duplicate entry that would replace an inside symlink', async () => {
    const zip = writeZip([
      { name: 'sub/', type: 'dir' },
      { name: 'a', type: 'symlink', target: 'sub' },
      { name: 'a', type: 'file', data: 'x' },
    ]);
    await expect(extract(zip, { dir: dest })).rejects.toThrow(/Refusing to overwrite/);
  });

  it('refuses entry names that climb out with ..', async () => {
    const zip = writeZip([{ name: '../outside/escaped.txt', type: 'file', data: 'x' }]);
    // yauzl itself refuses these names; the patch refuses them too, as a
    // second line in case yauzl's check ever changes.
    await expect(extract(zip, { dir: dest })).rejects.toThrow(/invalid relative path|Out of bound path/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });
});
