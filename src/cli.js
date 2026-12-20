#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const server = path.join(path.dirname(fileURLToPath(import.meta.url)), 'server.js');
const r = spawnSync(process.execPath, [server, ...process.argv.slice(2)], { stdio: 'inherit' });
process.exit(r.status ?? 1);
