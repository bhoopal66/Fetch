# extract-zip (vendored, patched)

This is [extract-zip](https://github.com/maxogden/extract-zip) 2.0.1, the last release (2020), with two
security fixes. It replaces the registry package through the `overrides` entry in
`fetch-app/package.json`.

## Why

`whatsapp-web.js` → `puppeteer` → `@puppeteer/browsers` 2.x depends on `extract-zip`, which has two
advisories with no fixed release:

- GHSA-jmr9-qjv8-65gv: unvalidated symlink path traversal.
- GHSA-7pqw-9j4j-h8q3: arbitrary file writes through symlink archive entries.

`@puppeteer/browsers` 3.x drops `extract-zip`, but it needs Node 22.12+ and a newer puppeteer than
`whatsapp-web.js` pins.

## What changed from 2.0.1

In `index.js`, marked `FETCH PATCH`:

1. A symlink entry is refused if its target is absolute or resolves outside the extraction directory.
2. A file or symlink is never written over something that already exists at its path, so a later
   entry can't write through a symlink planted by an earlier one (files open with `wx`).
3. An entry name that is absolute or contains `..` is refused before anything is created.

Everything else is unchanged. The CLI (`cli.js`) is left out; nothing in Fetch uses it.

## Removing it

Drop the override and this folder once `whatsapp-web.js` moves to a puppeteer whose
`@puppeteer/browsers` no longer uses `extract-zip`, or once `extract-zip` publishes a fix.
