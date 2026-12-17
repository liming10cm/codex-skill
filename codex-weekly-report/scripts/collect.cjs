'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { parseArgs } = require('node:util');
const zlib = require('node:zlib');

const DAY = 86400000;
const BEIJING = 8 * 3600000;
const PAGE_SIZE = 6000;
const local = ms => new Date(ms + BEIJING).toISOString().slice(0, 19).replace('T', ' ');

function reportWindow(date, now) {
  const midnight = Date.parse(date + 'T00:00:00+08:00');
  if (!Number.isFinite(midnight) || local(midnight).slice(0, 10) !== date)
    throw new Error('请使用有效的 YYYY-MM-DD 日期');
  const weekday = new Date(midnight + BEIJING).getUTCDay();
  const monday = midnight - ((weekday + 6) % 7) * DAY;
  const start = monday - 4 * DAY;
  const end = start + 7 * DAY;
  return { start, end, now };
}

function message(payload, type) {
  if (type === 'response_item' && payload.type === 'message') {
    const { role, phase, content } = payload;
    if (role !== 'user' && !(role === 'assistant' && (!phase || phase === 'final_answer'))) return;
    const text = (Array.isArray(content) ? content.map(c => c.text || '').join('\n') : content || '').trim();
    if (/^(# AGENTS\.md instructions\b|<(environment_context|turn_aborted|permissions instructions)\b)/i.test(text)) return;
    return { role, text };
  }
  // Older histories may store only events, or mirror the same messages as events.
  if (type === 'event_msg') {
    if (payload.type === 'user_message') return { role: 'user', text: payload.message };
    if (payload.type === 'agent_message' && payload.phase !== 'commentary')
      return { role: 'assistant', text: payload.message };
  }
}

async function readThread(file, range, warnings) {
  const compressed = file.endsWith('.zst');
  if (compressed && !zlib.createZstdDecompress) throw new Error('读取 .zst 需要 Node.js 24+');
  const stream = fs.createReadStream(file);
  const input = compressed ? stream.pipe(zlib.createZstdDecompress()) : stream;
  if (compressed) stream.on('error', err => input.destroy(err));
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  const rows = [], events = [];
  let id, project, invalid = 0;
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); } catch { invalid++; continue; }
      const { type, payload: p, timestamp } = record;
      if (type === 'session_meta') {
        if (p.source?.subagent || ['subagent', 'guardian_review'].includes(p.thread_source)) return;
        id = p.id || p.session_id;
        project = path.win32.basename(p.cwd || '');
        continue;
      }
      if (type !== 'response_item' && type !== 'event_msg') continue;
      const time = Date.parse(timestamp);
      if (time < range.start || time >= range.end || time > range.now) continue;
      const item = message(p, type);
      if (!item?.text) continue;
      if (!Number.isFinite(time)) { invalid++; continue; }
      const target = type === 'response_item' ? rows : events;
      target.push({ time, ...item });
    }
  } finally {
    input.destroy();
    stream.destroy();
  }
  if (invalid) warnings.push(path.basename(file) + ' 存在无法解析的记录 ' + invalid + ' 条');
  if (!id) { warnings.push(path.basename(file) + ' 缺少会话标识'); return; }
  // A resumed thread can switch formats between turns. Keep event-only turns.
  const mirrored = new Set(rows.map(m => m.role + '\n' + m.text));
  for (const item of events) {
    if (!mirrored.has(item.role + '\n' + item.text.trim())) rows.push(item);
  }
  if (rows.length) return { id, project, rows: rows.sort((a, b) => a.time - b.time) };
}

function paginate(threads) {
  const pages = [];
  let used = PAGE_SIZE;
  for (const { id, rows } of threads) {
    for (const { time, role, text } of rows) {
      const parts = text.match(/[\s\S]{1,5400}/gu);
      for (const [i, chunk] of parts.entries()) {
        const item = { id, time: local(time), role, text: chunk };
        if (parts.length > 1) item.part = (i + 1) + '/' + parts.length;
        const size = JSON.stringify(item).length;
        if (used + size > PAGE_SIZE) { pages.push([]); used = 0; }
        pages.at(-1).push(item);
        used += size;
      }
    }
  }
  return pages;
}

async function main() {
  const { values } = parseArgs({ options: { date: { type: 'string' }, page: { type: 'string' } } });
  const now = Date.now();
  const range = reportWindow(values.date ?? local(now).slice(0, 10), now);
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const threads = [], warnings = [];
  for (const folder of ['sessions', 'archived_sessions']) {
    const root = path.join(home, folder);
    let files;
    try { files = fs.readdirSync(root, { recursive: true }); }
    catch (err) {
      if (folder !== 'archived_sessions' || err.code !== 'ENOENT') warnings.push(folder + ' ' + err.code);
      continue;
    }
    for (const file of files.sort()) {
      if (!/\.jsonl(?:\.zst)?$/.test(file)) continue;
      try {
        const thread = await readThread(path.join(root, file), range, warnings);
        if (thread) threads.push(thread);
      } catch (err) { warnings.push(path.basename(file) + ' ' + (err.code || err.message)); }
    }
  }
  const pages = paginate(threads);
  const summary = {
    from: local(range.start), untilExclusive: local(range.end),
    asOf: range.now < range.end ? local(range.now) : undefined,
    pages: pages.length, warnings
  };
  if (values.page === undefined) {
    summary.threads = threads.map(({ id, project, rows }) => ({ id, project, messages: rows.length }));
  } else {
    const page = Number(values.page);
    if (!Number.isInteger(page) || !pages[page - 1]) throw new Error('无此页，页数为 ' + pages.length);
    summary.page = page;
    summary.messages = pages[page - 1];
  }
  console.log(JSON.stringify(summary));
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
