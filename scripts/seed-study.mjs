import path from 'node:path';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_VERSION, Store } from '../core/store.mjs';
import { ApplicationService } from '../core/service.mjs';
import { seedStudyExamples } from '../core/study-examples.mjs';

const file = process.argv[2];
if (!file || !existsSync(file)) throw new Error('请指定已有研伴数据库的完整路径。');
const probe = new DatabaseSync(file, { readOnly: true });
let projects;
try {
  projects = ['考研英语', '计算机'].map((name) => {
    const rows = probe.prepare('SELECT id,name FROM projects WHERE name=?').all(name);
    if (rows.length !== 1) throw new Error('需要恰好一个名为「' + name + '」的已有项目。');
    return rows[0];
  });
  if (
    JSON.parse(
      probe.prepare("SELECT value FROM settings WHERE key='memoryWriting'").get()?.value ?? 'true',
    ) === false
  )
    throw new Error('记忆写入已关闭。');
  if (probe.prepare('PRAGMA user_version').get().user_version < SCHEMA_VERSION) {
    const backup = path.resolve(file) + '.before-study-' + Date.now() + '.bak';
    probe.prepare('VACUUM INTO ?').run(backup);
    console.log('升级前的数据库备份：' + backup);
  }
} finally {
  probe.close();
}
const store = new Store(file, { recoverMessages: false });
try {
  const service = new ApplicationService(store);
  for (const project of projects) {
    const added = seedStudyExamples(service, project.id);
    const info = service.command('studyOverview', { projectId: project.id });
    console.log(
      project.name,
      added ? '已导入' : '已存在',
      info.cards.length +
        ' 条复习记录，' +
        info.graph.stats.domains +
        ' 个领域、' +
        info.graph.stats.topics +
        ' 个考点、' +
        info.graph.stats.links +
        ' 条关联',
    );
  }
} finally {
  store.close();
}
