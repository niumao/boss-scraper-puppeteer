#!/usr/bin/env node
/**
 * 抓取结果处理工具 — 子命令: merge / salary / filter
 * 全部走显式文件参数，不做目录扫描。
 *
 * 用法:
 *   node scripts/results.js merge --jt <jt文件> --jd <jd文件> --out <输出文件>
 *   node scripts/results.js salary --in <输入文件> --out <输出文件> [--dry]
 *   node scripts/results.js filter --in <输入文件> --out <输出文件> [筛选参数...]
 *
 * 也可以被 scraper.js 作为模块调用: node scripts/scraper.js result <子命令> ...
 */
const path = require('path');
const fs = require('fs');

function log(msg) {
  const now = new Date().toTimeString().slice(0, 8);
  console.log(`[${now}] ${msg}`);
}

function ensureDir(dir) { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); }

function saveJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function readJson(filePath) { return JSON.parse(fs.readFileSync(filePath, 'utf-8')); }

function nextValue(args, i) {
  const v = args[i + 1];
  return (v === undefined || v.startsWith('--')) ? undefined : v;
}

function parseFlags(args, boolFlags = []) {
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) continue;
    const name = a.slice(2);
    if (boolFlags.includes(name)) { opts[name] = true; continue; }
    const v = nextValue(args, i);
    opts[name] = v;
    if (v !== undefined) i++; // 只有真正消费了下一个 token 才跳过它，否则会把紧跟的下一个 flag 一起吞掉
  }
  return opts;
}

function requireFlags(opts, names, usage) {
  const missing = names.filter(n => !opts[n]);
  if (missing.length > 0) {
    console.error(`❌ 缺少必需参数: ${missing.map(n => '--' + n).join(', ')}\n\n用法: ${usage}`);
    return false;
  }
  return true;
}

// --out 为空或缺省时，默认写到当前目录下 <stem>.<ext>
function resolveOutPath(out, stem, ext) {
  if (out) return out;
  return path.join(process.cwd(), `${stem}.${ext}`);
}

// ============================================================
// merge: 合并列表文件(jt)与详情文件(jd) → 输出到指定文件
// ============================================================
function deriveKeyword(jtFile, jtData) {
  if (!Array.isArray(jtData) && jtData.keyword) return jtData.keyword;
  const base = path.basename(jtFile, '.json');
  const m = base.match(/^(.+)_jobs_.*$/);
  return m ? m[1] : base;
}

function cmdMerge(args) {
  const opts = parseFlags(args);
  const usage = 'node scripts/results.js merge --jt <jt文件> --jd <jd文件> [--out <输出文件>]';
  if (!requireFlags(opts, ['jt', 'jd'], usage)) return 1;

  const jtData = readJson(opts.jt);
  const jobs = Array.isArray(jtData) ? jtData : (jtData.jobs || []);

  const jdData = readJson(opts.jd);
  const details = Array.isArray(jdData) ? jdData : (jdData.details || []);
  const detailMap = new Map(details.filter(d => d && d.job_id).map(d => [d.job_id, d]));

  let withDetail = 0;
  const mergedJobs = jobs.map(job => {
    const detail = detailMap.get(job.job_id) || null;
    if (detail) withDetail++;
    return {
      ...job,
      boss_name: (detail && detail.company) || job.boss_name || '',
      salary: (detail && detail.salary) || job.salary || '',
      boss_active_status: (detail && detail.boss_active_status) || job.boss_active_status || '',
      tags: (detail && detail.tags_list) || job.tags || '',
      skill_tags: detail ? (detail.skill_tags || []) : [],
      address: (detail && detail.address) || '',
      jd: detail ? (detail.jd || '') : '',
      has_detail: !!detail,
    };
  });

  const keyword = deriveKeyword(opts.jt, jtData);
  const out = {
    keyword,
    city: (!Array.isArray(jtData) && jtData.city) || '',
    merged_at: new Date().toISOString(),
    total: mergedJobs.length,
    with_detail: withDetail,
    jobs: mergedJobs,
  };

  const outPath = resolveOutPath(opts.out, `${keyword}_full`, 'json');
  saveJson(outPath, out);
  log(`✓ ${mergedJobs.length} 条，含详情 ${withDetail} 条 → ${outPath}`);
  return 0;
}

// ============================================================
// salary: 解析 salary 字段为结构化数据
//
// 支持的原始格式（来自 BOSS 直聘 API，见 jt 文件的 salary 字段）:
//   "15-25K"          月薪范围，单位 K（千元/月）
//   "15-25K·13薪"      月薪范围 + 年终倍薪（13薪 = 一年发13个月工资）
//   "200-300元/天"     日结/外包类，单位 元/天
//   "10000-20000元/月" 月薪范围，单位 元/月（等价于 k_month，只是未用 K 简写）
//   "面议"             薪资面议，无法解析为数值
// ============================================================
function parseSalary(raw) {
  const str = (raw || '').trim();
  if (!str) return { raw: str, unit: 'unknown', min: null, max: null, month_pay: null };
  if (str === '面议') return { raw: str, unit: 'negotiable', min: null, max: null, month_pay: null };

  let m = str.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)元\/天$/);
  if (m) {
    const min = Number(m[1]), max = Number(m[2]);
    return { raw: str, unit: 'yuan_day', min, max, month_pay: null, avg: (min + max) / 2 };
  }

  // 元/月：换算成 K 单位，归并到 k_month，便于和 "N-MK" 一起比较
  m = str.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)元\/月$/);
  if (m) {
    const min = Number(m[1]) / 1000, max = Number(m[2]) / 1000;
    return {
      raw: str, unit: 'k_month', min, max, month_pay: null,
      avg: (min + max) / 2,
      annual_min_k: min * 12,
      annual_max_k: max * 12,
      annual_estimated: true,
    };
  }

  m = str.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)K(?:·(\d+)薪)?$/i);
  if (m) {
    const min = Number(m[1]), max = Number(m[2]);
    const monthPay = m[3] ? Number(m[3]) : null;
    const months = monthPay || 12;
    return {
      raw: str, unit: 'k_month', min, max, month_pay: monthPay,
      avg: (min + max) / 2,
      annual_min_k: min * months,
      annual_max_k: max * months,
      annual_estimated: !monthPay,
    };
  }

  return { raw: str, unit: 'unknown', min: null, max: null, month_pay: null };
}

function cmdSalary(args) {
  const opts = parseFlags(args, ['dry']);
  const usage = 'node scripts/results.js salary --in <输入文件> [--out <输出文件>] [--dry]';
  if (!requireFlags(opts, ['in'], usage)) return 1;

  const data = readJson(opts.in);
  const jobs = data.jobs || [];
  const counts = {};
  for (const job of jobs) {
    job.salary_parsed = parseSalary(job.salary);
    counts[job.salary_parsed.unit] = (counts[job.salary_parsed.unit] || 0) + 1;
  }
  const summary = Object.entries(counts).map(([u, c]) => `${u}=${c}`).join(', ');
  log(`${opts.dry ? '(dry) ' : ''}${jobs.length} 条 (${summary})`);

  if (!opts.dry) {
    const outPath = resolveOutPath(opts.out, path.basename(opts.in, path.extname(opts.in)), 'json');
    saveJson(outPath, data);
    log(`已写入: ${outPath}`);
  }
  return 0;
}

// ============================================================
// filter: 按薪资/城市/公司/标签等条件筛选职位
// ============================================================
function matchesSalary(job, opts) {
  const min = opts.min != null ? Number(opts.min) : null;
  const max = opts.max != null ? Number(opts.max) : null;
  const unit = opts.unit || ((min != null || max != null) ? 'k_month' : null);
  if (unit && job.salary_parsed.unit !== unit) return false;
  if (min != null || max != null) {
    const sp = job.salary_parsed;
    if (sp.min == null || sp.max == null) return false;
    if (min != null && sp.max < min) return false;
    if (max != null && sp.min > max) return false;
  }
  return true;
}

function matchesText(haystack, needle) {
  if (!needle) return true;
  return (haystack || '').toLowerCase().includes(needle.toLowerCase());
}

function filterJobs(jobs, opts) {
  return jobs.filter(job => {
    if (!matchesSalary(job, opts)) return false;
    if (!matchesText(job.location, opts.city)) return false;
    if (!matchesText(job.boss_name, opts.company)) return false;
    if (opts.tag) {
      const tagBlob = [job.tags, (job.skill_tags || []).join(' '), job.job_labels].join(' ');
      if (!matchesText(tagBlob, opts.tag)) return false;
    }
    if (opts['has-jd'] && !job.has_detail) return false;
    return true;
  });
}

function sortJobs(jobs, sort) {
  if (!sort) return jobs;
  const dir = sort === 'desc' ? -1 : 1;
  return [...jobs].sort((a, b) => {
    const av = a.salary_parsed.avg == null ? -Infinity : a.salary_parsed.avg;
    const bv = b.salary_parsed.avg == null ? -Infinity : b.salary_parsed.avg;
    return (av - bv) * dir;
  });
}

// CSV 转义，同时防止公式注入（单元格以 =+-@ 开头时加前缀单引号）
function csvEscape(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function writeCsv(filePath, jobs) {
  const cols = [
    'title', 'salary', 'salary_parsed.unit', 'salary_parsed.min', 'salary_parsed.max',
    'location', 'boss_name', 'tags', 'job_link',
  ];
  const getVal = (job, col) => col.split('.').reduce((o, k) => (o ? o[k] : undefined), job);
  const lines = [cols.join(',')];
  for (const j of jobs) lines.push(cols.map(c => csvEscape(getVal(j, c))).join(','));
  fs.writeFileSync(filePath, '﻿' + lines.join('\n'), 'utf-8');
}

function cmdFilter(args) {
  const opts = parseFlags(args, ['has-jd']);
  const usage = 'node scripts/results.js filter --in <输入文件> [--out <输出文件>] [--min N] [--max N] [--unit u] [--city c] [--company c] [--tag t] [--has-jd] [--sort asc|desc] [--limit N] [--format json|csv]';
  if (!requireFlags(opts, ['in'], usage)) return 1;

  const data = readJson(opts.in);
  const all = (data.jobs || []).map(job => ({
    ...job,
    salary_parsed: job.salary_parsed || parseSalary(job.salary),
  }));

  let result = filterJobs(all, opts);
  result = sortJobs(result, opts.sort);
  if (opts.limit != null) result = result.slice(0, Number(opts.limit));

  log(`共 ${all.length} 条，筛选后 ${result.length} 条`);

  const format = opts.format || 'json';
  const outPath = resolveOutPath(opts.out, `${path.basename(opts.in, path.extname(opts.in))}_filtered`, format);
  if (format === 'csv') writeCsv(outPath, result);
  else fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf-8');
  log(`已写入: ${outPath}`);
  return 0;
}

// ============================================================
// 入口
// ============================================================
function printHelp() {
  console.log(`
抓取结果处理工具

用法:
  node scripts/results.js merge --jt <jt文件> --jd <jd文件> [--out <输出文件>]
      合并列表文件与详情文件（按 job_id 匹配）
      --out 缺省时默认写到当前目录下 <keyword>_full.json

  node scripts/results.js salary --in <输入文件> [--out <输出文件>] [--dry]
      解析 salary 字段为 salary_parsed（min/max/unit/month_pay/annual_*）
      --out 缺省时默认写到当前目录下 <输入文件名>.json；--dry 只打印统计，不写文件

  node scripts/results.js filter --in <输入文件> [--out <输出文件>] [选项]
      --out 缺省时默认写到当前目录下 <输入文件名>_filtered.json（或 .csv）
      --min N          薪资下限（默认单位 k_month，与职位薪资区间取交集判断）
      --max N          薪资上限
      --unit STR       限定薪资单位: k_month | yuan_day | negotiable
      --city STR       地点包含该字符串
      --company STR    公司名包含该字符串
      --tag STR        tags/skill_tags/job_labels 中包含该字符串
      --has-jd         只保留抓到详情(JD)的职位
      --sort asc|desc  按薪资均值排序
      --limit N        最多输出 N 条
      --format FMT     json 或 csv（默认 json）

示例:
  node scripts/results.js merge --jt data/common/jt/cuda_jobs_xxx.json --jd data/common/jd/cuda_details_xxx.json
  node scripts/results.js salary --in cuda_full.json
  node scripts/results.js filter --in cuda_full.json --min 20 --max 40 --city 上海
`);
}

// run() 不调用 process.exit，方便被 scraper.js 以模块方式调用
function run(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') { printHelp(); return cmd ? 0 : 1; }

  switch (cmd) {
    case 'merge': return cmdMerge(rest);
    case 'salary': return cmdSalary(rest);
    case 'filter': return cmdFilter(rest);
    default:
      console.error(`未知子命令: ${cmd}，使用 --help 查看帮助`);
      return 1;
  }
}

if (require.main === module) {
  process.exit(run(process.argv.slice(2)));
}

module.exports = { run };
