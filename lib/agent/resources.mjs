// 随包只安装引导 Skill；业务 Skill 从云端读取。
import fs from 'node:fs';
import path from 'node:path';

const BOOTSTRAP_SKILL = new URL('../../skills/koklam/SKILL.md', import.meta.url);

export function installSkillFiles(target) {
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(BOOTSTRAP_SKILL, path.join(target, 'SKILL.md'));
}
