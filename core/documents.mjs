import { Worker } from 'node:worker_threads';
export function parseFile(path) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./parse-worker.mjs', import.meta.url), {
      workerData: { path },
      resourceLimits: { maxOldGenerationSizeMb: 512 },
    });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('文件解析超时，请拆分或转换文件后重试。'));
    }, 120000);
    worker.once('message', (value) => {
      clearTimeout(timer);
      value.error ? reject(new Error(value.error)) : resolve(value);
    });
    worker.once('error', () => {
      clearTimeout(timer);
      reject(new Error('文件解析失败，请检查文件格式或尝试较小文件。'));
    });
    worker.once('exit', (code) => {
      clearTimeout(timer);
      if (code) reject(new Error('文件解析进程异常结束。'));
    });
  });
}
