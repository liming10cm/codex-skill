'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify, parseArgs } = require('node:util');

const groups = {
  class3: '三年级5班',
  class2: '深外龙岗学习二（6）班',
  chinese: '206春笋班语文学习群',
};
const vendor = path.join(os.homedir(), '.workbuddy', 'binaries', 'node',
  'cli-connector-packages', 'node_modules', 'dingtalk-workspace-cli', 'vendor', 'dws.exe');
const dws = process.platform === 'win32' && fs.existsSync(vendor) ? vendor : 'dws';
const execute = promisify(execFile);

function reportWindow({ date, start, end }, now = Date.now()) {
  const local = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 19) + '+08:00';
  if (start || end) {
    if (date || !start || !end || ![start, end].every(s => /T.*(Z|[+-]\d\d:\d\d)$/.test(s))
        || !(Date.parse(start) < Date.parse(end))) {
      throw new Error('请提供带时区的 --start 和 --end，结束时间应晚于开始时间，不能与 --date 混用');
    }
    return { start, end };
  }
  const day = date ?? local(now).slice(0, 10);
  const midnight = Date.parse(day + 'T00:00:00+08:00');
  if (!Number.isFinite(midnight) || local(midnight).slice(0, 10) !== day || midnight >= now)
    throw new Error('请使用今天或过去的有效日期 YYYY-MM-DD');
  return { start: local(midnight), end: local(Math.min(midnight + 86400000, now)) };
}

// 保留 DWS 原始的分页状态和部分成功结果。认证命令只取必要字段。
async function query(args, profile) {
  if (profile) args.push('--profile', profile);
  args.push('--format', 'json');
  let result;
  try {
    result = await execute(dws, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('本机未找到 dws');
    result = error;
    process.exitCode = 1;
  }
  const parse = value => { try { return JSON.parse(value); } catch { return undefined; } };
  const data = parse(result.stdout);
  if (!result.code && data != null) return data;
  const error = parse(result.stderr)?.error ?? data?.error;
  return { complete: false, result: data, error: error ?? { code: result.code, reason: '未取得完整 JSON' } };
}

async function collect() {
  const options = Object.fromEntries(['date', 'start', 'end', 'profile', ...Object.keys(groups)]
    .map(key => [key, { type: 'string' }]));
  const { values, positionals } = parseArgs({ options, allowPositionals: true });
  const [action, source, ...ids] = positionals;
  const run = (...args) => query(args, values.profile);
  if (action === 'search') {
    const auth = await run('auth', 'status');
    if (!auth.authenticated) {
      const reason = auth.error?.reason ?? auth.error?.code;
      throw new Error(reason ? 'dws 登录状态检查失败，' + reason : 'dws 未登录，可用已登录的本机钉钉客户端读取');
    }
    const results = await Promise.all(Object.entries(groups).map(async ([key, name]) =>
      [key, await run('chat', '+chat-search', '--query', name, '--page-all')]));
    return Object.fromEntries(results);
  }
  if (action === 'read') {
    const keys = Object.keys(groups).filter(key => values[key]);
    if (!keys.length || new Set(keys.map(key => values[key])).size !== keys.length)
      throw new Error('请按群传入已核实且各不相同的会话 ID');
    const { start, end } = reportWindow(values);
    const results = await Promise.all(keys.map(async key =>
      [key, await run('chat', '+chat-messages', '--group', values[key], '--start', start, '--end', end,
        '--order', 'asc', '--page-all', '--no-reactions')]));
    return { start, end, ...Object.fromEntries(results) };
  }
  if (action === 'images') {
    if (!Object.hasOwn(groups, source) || !ids.length || ids.length > 50 || ids.some(id => !id || id.includes(',')))
      throw new Error('按群提供 1–50 个真实图片消息 ID，以空格分隔');
    return run('chat', '+messages-mget', '--msg-ids', ids.join(','), '--no-reactions', '--no-threads',
      '--download-resources', '--output-dir', './' + source);
  }
  throw new Error('请选择 search、read 或 images');
}

module.exports = { groups, reportWindow };
if (require.main === module) {
  collect().then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
