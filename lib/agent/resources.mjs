// 随包 Skill 的落盘：读取包内的 skills/koklam/，原样写到目标目录。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 读取随包 Skill：返回 { 相对路径: 文本 }。 */
export function readSkillFiles() {
  const root = fileURLToPath(new URL('../../skills/koklam/', import.meta.url));
  const files = {};
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), `${relative}/`);
      else files[relative] = fs.readFileSync(path.join(dir, entry.name), 'utf8');
    }
  };
  walk(root, '');
  return files;
}

/**
 * 把随包 Skill 写到 target（调用方已保证 target 不存在或是 koklam 自己的 Skill 目录）。
 */
export function installSkillFiles(target) {
  const files = readSkillFiles();
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(target, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}
