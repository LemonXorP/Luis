import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runProbe} from './vertex-probe.mjs';

const [corePath, modelPath, outputPath] = process.argv.slice(2);
if (!corePath || !modelPath || !outputPath) {
  throw new Error('Usage: node run.mjs /path/to/live2dcubismcore.min.js /path/to/Mark.moc3 result.json');
}
const hash = data => createHash('sha256').update(data).digest('hex');
const core = readFileSync(corePath);
const model = readFileSync(modelPath);
const modelSha256 = hash(model);
if (modelSha256 !== 'f6351429bd3dd655ac95d1027e463ae415e99e2b1b43431a9662fcd316373e9e') {
  throw new Error('This baseline requires the Mark.moc3 revision specified in the README.');
}
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.LUIS_PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({executablePath:process.env.LUIS_CHROME_PATH || undefined});
try {
  const page = await browser.newPage();
  await page.route('http://cubism-benchmark.test/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType:'text/html', body:'<script src="/core.js"></script>'});
    if (path === '/core.js') return route.fulfill({contentType:'text/javascript', body:core});
    if (path === '/Mark.moc3') return route.fulfill({contentType:'application/octet-stream', body:model});
    return route.abort();
  });
  await page.goto('http://cubism-benchmark.test/');
  const result = await page.evaluate(runProbe);
  const report = {
    model:'Live2D official Mark', modelSha256, coreSha256:hash(core), chromium:browser.version(),
    method:'Direct Core parameter evaluation, all drawable vertices, model canvas pixels',
    ...result
  };
  writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n');
  if (!report.passed) process.exitCode = 1;
} finally {
  await browser.close();
}
