// Builds the sample report in docs/demo/ from the offline test fixtures.
// Usage: npm run demo
import { mkdir, writeFile } from 'node:fs/promises';
import { scan } from '../src/scan.js';
import { renderHtml } from '../src/report/html.js';
import { renderTerminal } from '../src/report/terminal.js';
import { FakeGitHub, NOW } from '../test/fake-github.js';

const report = await scan(new FakeGitHub(), 'acme', { version: 'demo' }, { now: NOW });
await mkdir(new URL('../docs/demo/', import.meta.url), { recursive: true });
await writeFile(new URL('../docs/demo/index.html', import.meta.url), renderHtml(report));
process.stdout.write(renderTerminal(report, { color: process.stdout.isTTY }));
