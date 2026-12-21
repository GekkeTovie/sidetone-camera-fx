#!/usr/bin/env node
/**
 * CLI: verify a SideTone Camera FX release zip.
 *
 *   node scripts/verify-package.mjs release/sidetone-camera-fx-0.2.0.zip --index index.json
 *   node scripts/verify-package.mjs <zip> --sha256 <hash> --version 0.2.0
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPackage, summarizeVerification, safePackagePath } from './lib/package-verify.mjs';

function parseArgs(argv) {
  const args = { zip: '', index: '', sha256: '', version: '', allowPanel: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--index') args.index = argv[++i] ?? '';
    else if (arg === '--sha256') args.sha256 = argv[++i] ?? '';
    else if (arg === '--version') args.version = argv[++i] ?? '';
    else if (arg === '--allow-panel') args.allowPanel = true;
    else if (!arg.startsWith('--') && !args.zip) args.zip = arg;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
  if (!args.zip) {
    console.error('Usage: node scripts/verify-package.mjs <zip> [--index index.json] [--sha256 <hash>] [--version <semver>]');
    process.exit(2);
  }
  let index;
  if (args.index) {
    const indexFile = path.resolve(args.index);
    if (!safePackagePath(path.basename(indexFile))) {
      console.error('Invalid index path');
      process.exit(2);
    }
    if (!fs.existsSync(indexFile)) {
      console.error(`Index not found: ${indexFile}`);
      process.exit(1);
    }
    index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  }
  const result = verifyPackage(path.resolve(args.zip), {
    index,
    expectedSha256: args.sha256 || undefined,
    expectedVersion: args.version || undefined,
    allowPanel: args.allowPanel,
  });
  console.log(summarizeVerification(result));
  process.exit(result.ok ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
