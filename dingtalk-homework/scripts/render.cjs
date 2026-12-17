'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { groups } = require('./collect.cjs');

const lists = [
  { title: '三年级5班', keys: ['class3'], color: '#12645c' },
  { title: '二（6）班', keys: ['class2', 'chinese'], color: '#315c9d' },
];
const esc = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const hasText = value => typeof value === 'string' && value.trim().length > 0;

function readImage(root, key, file) {
  if (!hasText(file) || path.isAbsolute(file) || /[:\\]/.test(file) || file.split('/').includes('..'))
    throw new Error('不是有效的群内相对路径');
  const group = path.join(root, key);
  const real = fs.realpathSync(path.join(group, file));
  if (!real.startsWith(group + path.sep) || !fs.statSync(real).isFile()) throw new Error('图片不在对应群目录内');
  const bytes = fs.readFileSync(real);
  const header = bytes.subarray(0, 12).toString('hex');
  let mime;
  if (header.startsWith('ffd8ff')) mime = 'jpeg';
  else if (header.startsWith('89504e470d0a1a0a')) mime = 'png';
  else if (/^47494638(37|39)61/.test(header)) mime = 'gif';
  else if (/^52494646.{8}57454250/.test(header)) mime = 'webp';
  else throw new Error('不支持的图片格式');
  return 'data:image/' + mime + ';base64,' + bytes.toString('base64');
}

function render(root, data, { title, keys, color }) {
  const items = data.items.filter(item => keys.includes(item.sources[0].group));
  const gaps = keys.filter(k => data.coverage[k] !== '完整').map(k => groups[k] + ' · ' + data.coverage[k]);
  let pictures = 0, missing = 0;
  const cards = items.map(item => {
    const images = new Map();
    const errors = [];
    const refs = item.sources.map(({ group, time, photos = [], missingPhoto }) => {
      const ref = groups[group] + ' ' + time;
      if (missingPhoto) errors.push(ref + ' · ' + missingPhoto);
      for (const photo of photos) {
        try {
          const src = readImage(root, group, photo);
          if (!images.has(src)) images.set(src, new Set());
          images.get(src).add(ref);
        } catch {
          errors.push(ref + ' · 第 ' + (photos.indexOf(photo) + 1) + ' 张配图无法读取');
        }
      }
      return ref;
    });
    pictures += images.size;
    missing += errors.length;
    const detail = [item.due && '截止 ' + item.due, item.submit && '提交方式 ' + item.submit].filter(Boolean);
    return `<article>
      <label><input type="checkbox"><span><b>${esc(item.subject)}</b> ${esc(item.task)}</span></label>
      ${detail.length ? '<p>' + esc(detail.join('　·　')) + '</p>' : ''}
      ${item.note ? '<p class="warn">' + esc(item.note) + '</p>' : ''}
      <small>${esc([...new Set(refs)].join('　/　'))}</small>
      ${[...images].map(([src, captions], i) => `<figure><img alt="${esc(item.subject)}作业图 ${i + 1}" src="${src}"><figcaption>${esc([...captions].join('　/　'))}</figcaption></figure>`).join('')}
      ${errors.map(msg => '<p class="warn">' + esc(msg) + '</p>').join('')}
    </article>`;
  });
  const empty = gaps.length ? '消息未读全，暂无法确认是否有作业。' : '本时段未发现明确布置的作业。';
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${title}作业清单 · ${esc(data.range)}</title>
<style>
body{margin:auto;max-width:740px;padding:24px 18px 48px;color:#192d37;background:#f3f6f8;font:16px/1.65 "Microsoft YaHei",sans-serif}
h1{font-size:1.6em;margin:0;color:${color}}header{border-bottom:3px solid ${color};padding-bottom:16px}
article{background:white;border:1px solid #dae2e7;border-radius:12px;padding:18px;margin-top:16px}
label{display:flex;gap:12px;cursor:pointer;font-size:1.1em;white-space:pre-line;overflow-wrap:anywhere}
input{flex:none;width:20px;height:20px;accent-color:${color};margin:5px 0}
input:checked+span{text-decoration:line-through;color:#607581}b{color:${color};margin-right:6px}
p{margin:6px 0}small,figcaption{display:block;color:#506675;font-size:13px}
.warn{color:#8a4606;background:#fff4de;padding:6px 10px;border-radius:5px}
figure{margin:14px 0 0;text-align:center}img{display:block;max-width:100%;height:auto;margin:auto}
@media print{body{background:white;padding:0}article,figure{break-inside:avoid}img{max-height:72vh}label{break-after:avoid}}
</style></head><body>
<header><h1>${title}作业清单</h1><p>${esc(data.range)} · ${items.length} 项 · ${pictures} 张图</p>
<small>${esc(keys.map(k => groups[k]).join('　/　'))}</small></header>
${gaps.map(msg => '<p class="warn">' + esc(msg) + '</p>').join('')}
${cards.join('') || '<p>' + empty + '</p>'}
</body></html>`;
  return { file: title + '作业清单.html', html, items: items.length, pictures, missing, gaps };
}

function main(input) {
  if (!input) throw new Error('请指定清单 JSON 路径');
  const root = path.dirname(fs.realpathSync(input));
  const data = JSON.parse(fs.readFileSync(input, 'utf8').replace(/^\uFEFF/, ''));
  if (!hasText(data.range) || !Array.isArray(data.items) ||
      !Object.keys(groups).every(k => hasText(data.coverage?.[k])))
    throw new Error('必须填写时间范围、三个群的读取情况及作业数组');
  for (const item of data.items) {
    if (!hasText(item.subject) || !hasText(item.task) || !Array.isArray(item.sources) || !item.sources.length ||
        !lists.some(list => item.sources.every(s => list.keys.includes(s.group) && hasText(s.time) &&
          (s.photos === undefined || Array.isArray(s.photos)))))
      throw new Error('每项作业需有科目、任务和带时间的同班来源，禁止跨班合并');
  }
  const pages = lists.map(list => render(root, data, list));
  if (pages.some(page => fs.existsSync(path.join(root, page.file))))
    throw new Error('已有同名清单，请使用新的本次输出目录');
  for (const { file, html, ...stats } of pages) {
    const output = path.join(root, file);
    fs.writeFileSync(output, html, { flag: 'wx' });
    console.log(JSON.stringify({ output, ...stats }));
  }
}

try { main(process.argv[2]); }
catch (error) { console.error(error.message); process.exitCode = 1; }
