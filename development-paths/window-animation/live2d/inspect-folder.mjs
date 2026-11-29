import {readFile, realpath} from 'node:fs/promises';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {inspectPackage} from './preflight.mjs';

try {
  const [, , rootArg, manifest] = process.argv;
  if (!rootArg || !manifest) throw Error('用法 · node inspect-folder.mjs <导出目录> <包内的模型清单>');
  const root = await realpath(rootArg);
  async function read(path) {
    const target = await realpath(resolve(root,path));
    const sub = relative(root,target);
    if (!sub || isAbsolute(sub) || sub === '..' || sub.startsWith('..' + sep)) throw Error('引用超出导出目录 · ' + path);
    return readFile(target);
  }
  const report = await inspectPackage(manifest,read);
  console.log(JSON.stringify(report,null,2));
} catch (error) { console.error(error.message); process.exitCode = 1; }
