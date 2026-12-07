// 随包 Skill 的落盘：源码运行时直接复制 skills/koklam/，Node SEA 单文件运行时写构建期嵌入的资产。
// SEA 资产 koklam-skill.json：{ "<skills/koklam/ 下相对路径>": "<UTF-8 文本>" }，由打包脚本从同一目录生成。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getRawAsset, isSea } from 'node:sea';

const SKILL_ASSET = 'koklam-skill.json';

/** 读取随包 Skill：返回 { 相对路径: 文本 }。资产键由构建脚本生成，仍拒绝越出目标目录的路径。 */
export function readSkillFiles() {
  if (!isSea()) {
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
  const files = JSON.parse(Buffer.from(getRawAsset(SKILL_ASSET)).toString('utf8'));
  for (const relative of Object.keys(files)) {
    if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
      throw new Error(`随包 Skill 资产含非法路径：${relative}`);
    }
  }
  return files;
}

/**
 * 把随包 Skill 写到 target（调用方已保证 target 不存在或是 koklam 自己的 Skill 目录）。
 * 两种运行方式走同一份内容与同一写法，保证 SEA 安装结果与源码运行一致。
 */
export function installSkillFiles(target) {
  const files = readSkillFiles();
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(target, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}
