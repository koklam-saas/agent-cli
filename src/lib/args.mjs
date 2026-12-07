// 通用参数解析：位置参数 + 白名单 flags（--json 等布尔、--store 等带值）。
// 独立成模块是为了让商户公开包（lib/agent/*）不必连带打包 lib/semantic.mjs 里的运维快照命令。
export function parseSemArgs(argv, { valueFlags = [], positional = 0 } = {}) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') flags.json = true;
    else if (valueFlags.includes(a)) {
      const v = argv[++i];
      if (!v) throw new Error(`${a} 需要一个值`);
      flags[a.slice(2)] = v;
    } else if (a.startsWith('--')) {
      throw new Error(`无法识别的参数：${a}`);
    } else {
      rest.push(a);
    }
  }
  if (rest.length > positional) throw new Error(`多余的位置参数：${rest[positional]}`);
  return { flags, rest };
}
