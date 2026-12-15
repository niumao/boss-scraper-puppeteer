#!/usr/bin/env node
/**
 * BOSS直聘 CDP 爬虫 — 基于原生 CDP fetch
 *
 * 核心策略：不用 Puppeteer 导航页面（会被反自动化检测），
 * 而是连接到手动启动的 Chromium，在已有页面上下文中
 * 通过 fetch() 调用 BOSS API，复用真实 Cookie。
 *
 * 用法:
 *   node scripts/scraper.js --login                               只登录不抓取
 *   node scripts/scraper.js --keyword "AI Agent" --city 上海       抓取（默认5页约75条）
 *   node scripts/scraper.js --keyword "Java" --pages 10           抓10页约150条
 */

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const WebSocket = require('ws');

// ============================================================
// 配置
// ============================================================
const CONFIG = {
  browserPaths: [
    '/snap/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
  ],
  profileDir: path.join(require('os').homedir(), 'snap', 'chromium', 'common', 'boss-scraper-profile'),
  resultDir: path.join(require('os').homedir(), '.boss-scraper-puppeteer', 'job-result'),
  cdpPort: 9333,
  apiBase: 'https://www.zhipin.com/wapi/zpgeek/search/joblist.json',
  defaultKeyword: 'AI Agent',
  defaultCity: '上海',
  defaultPages: 5,            // 默认 5 页，每页约 15 条，共约 75 条
  maxPages: 20,               // 页数上限，BOSS 搜索最多 20 页

  // 加权随机间隔：70% 概率 3-8s，30% 概率 8-18s
  detailDelayShort: [3000, 8000],
  detailDelayLong: [8000, 18000],
  detailDelayLongChance: 0.3,
  // 风控暂停后重试
  restrictedPause: 18000,         // 遇到异常暂停 18s
  restrictedMaxRetry: 60,         // 最多重试 60 次（约 18 分钟）
};

// ============================================================
// 城市码表
// ============================================================
let cityCodesMap = null;

function loadCityCodes() {
  if (cityCodesMap) return cityCodesMap;
  const cityFile = path.join(__dirname, '..', 'data', 'city_codes.json');
  if (fs.existsSync(cityFile)) {
    cityCodesMap = JSON.parse(fs.readFileSync(cityFile, 'utf-8'));
  } else {
    cityCodesMap = {
      "全国": "100010000", "北京": "101010100", "上海": "101020100",
      "广州": "101280100", "深圳": "101280600", "杭州": "101210100",
      "成都": "101270100", "南京": "101190100", "武汉": "101200100",
      "西安": "101110100", "苏州": "101190400", "长沙": "101250100",
      "天津": "101030100", "重庆": "101040100", "郑州": "101180100",
      "厦门": "101230200", "东莞": "101281600", "佛山": "101280800",
      "合肥": "101220100", "青岛": "101120200", "赣州": "101240700",
    };
  }
  return cityCodesMap;
}

function resolveCity(input) {
  const codes = loadCityCodes();
  if (codes[input]) return { name: input, code: codes[input] };
  for (const [name, code] of Object.entries(codes)) {
    if (code === input) return { name, code };
  }
  if (/^\d{9}$/.test(input)) return { name: input, code: input };
  throw new Error(`无法解析城市: ${input}`);
}

// ============================================================
// 工具函数
// ============================================================
function rand(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
// 格式化为 YYYYMMDD_HHMM（如 20251223_1233），而非原始 Unix 时间戳
function formatDateTime() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
}
function md5(str) { return crypto.createHash('md5').update(str).digest('hex').slice(0, 16); }
function ensureDir(dir) { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); }
// 文件名安全化：去掉路径分隔符等非法字符，中文/字母数字保留
function slugify(s) {
  return String(s || '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
}
function log(msg) {
  const now = new Date().toTimeString().slice(0, 8);
  console.log(`[${now}] ${msg}`);
}

// 实测 Node SEA 打包后的可执行文件 argv 布局与普通 `node script.js ...` 一致
// （argv[0] 始终是 execPath，argv[1] 是调用时的原始 argv[0]），因此统一取 slice(2) 即可
function getCliArgs() {
  return process.argv.slice(2);
}

// ============================================================
// CDP 原生客户端
// ============================================================
class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.msgId = 0;
    this.ready = new Promise((resolve, reject) => {
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
  }

  async send(method, params = {}) {
    await this.ready;
    return new Promise((resolve, reject) => {
      const id = ++this.msgId;
      const cleanup = () => { clearTimeout(timeout); this.ws.off('message', handler); };
      const handler = (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.id === id) {
            cleanup();
            resolve(msg);
          }
        } catch (e) { /* ignore */ }
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`CDP timeout: ${method}`));
      }, 30000);
      this.ws.on('message', handler);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const val = result.result && result.result.result && result.result.result.value;
    return val;
  }

  close() { this.ws.close(); }
}

async function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch(e) { reject(e); } });
    }).on('error', reject);
  });
}

async function getCdpVersion() { return httpGetJson(`http://127.0.0.1:${CONFIG.cdpPort}/json/version`); }
async function getCdpTargets() { return httpGetJson(`http://127.0.0.1:${CONFIG.cdpPort}/json/list`); }

async function findBossPage() {
  const targets = await getCdpTargets();
  const pages = targets.filter(t => t.type === 'page');
  let target = pages.find(p => p.url.includes('zhipin.com'));
  if (!target) target = pages[0];
  if (!target) throw new Error('没有可用的标签页');
  return target;
}

// ============================================================
// 通过 CDP 在已有页面中 fetch BOSS API
// ============================================================
async function fetchBossApi(cdp, url) {
  const js = `
    fetch(${JSON.stringify(url)}, {
      credentials: 'include',
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'Referer': 'https://www.zhipin.com/web/geek/job',
      }
    })
    .then(r => r.text())
    .catch(e => JSON.stringify({error: e.message}))
  `;
  const text = await cdp.evaluate(js);
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}

// ============================================================
// 映射 API 职位数据
// ============================================================
function mapApiJob(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const encryptJobId = String(raw.encryptJobId || '');
  const encryptBrandId = String(raw.encryptBrandId || '');
  return {
    title: raw.jobName || '',
    salary: raw.salaryDesc || '',
    salary_source: raw.salaryDesc ? 'api' : 'api_empty',
    location: [raw.cityName, raw.areaDistrict, raw.businessDistrict].filter(Boolean).join('·'),
    tags: [raw.jobExperience, raw.jobDegree].filter(t => t && t !== '不限').join(' | '),
    boss_name: raw.brandName || '',
    boss_title: raw.bossTitle || '',
    boss_active_status: raw.activeTimeDesc || (raw.bossOnline ? '在线' : ''),
    company_scale: raw.brandScaleName || '',
    company_stage: raw.brandStageName || '',
    company_industry: raw.brandIndustry || '',
    job_labels: (raw.jobLabels || []).join(' | '),
    skills: (raw.skills || []).join(' | '),
    welfare: (raw.welfareList || []).join(' | '),
    security_id: raw.securityId || '',
    lid: raw.lid || '',
    encrypt_job_id: encryptJobId,
    encrypt_brand_id: encryptBrandId,
    job_link: encryptJobId ? `https://www.zhipin.com/job_detail/${encryptJobId}.html` : '',
    company_link: encryptBrandId ? `https://www.zhipin.com/gongsi/${encryptBrandId}.html` : '',
  };
}

function classifyResponse(data) {
  if (!data || typeof data !== 'object') return 'error';
  if (data.error) return 'error';
  if (data.code === 37 || data.code === 31) return 'restricted';
  if (data.code !== 0) return 'error';
  const zpData = data.zpData;
  if (!zpData || !Array.isArray(zpData.jobList)) return 'error';
  if (zpData.jobList.length === 0) return 'empty';
  return zpData.jobList.some(j => (j.salaryDesc || '').trim()) ? 'available' : 'unauthenticated';
}

// 加权随机间隔：70% 走短间隔 3-8s，30% 走长间隔 8-18s
function weightedDelay() {
  if (Math.random() < CONFIG.detailDelayLongChance) {
    return rand(CONFIG.detailDelayLong[0], CONFIG.detailDelayLong[1]);
  }
  return rand(CONFIG.detailDelayShort[0], CONFIG.detailDelayShort[1]);
}

// ============================================================
// 详情页：通过 card.json API 获取（含完整 JD）
// ============================================================
async function fetchDetailPage(cdp, job) {
  if (!job.encrypt_job_id) return null;

  const params = new URLSearchParams();
  params.set('encryptJobId', job.encrypt_job_id);
  if (job.security_id) params.set('securityId', job.security_id);
  if (job.lid) params.set('lid', job.lid);
  const cardUrl = `https://www.zhipin.com/wapi/zpgeek/job/card.json?${params.toString()}`;

  const js = `
    fetch(${JSON.stringify(cardUrl)}, {
      credentials: 'include',
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'Referer': 'https://www.zhipin.com/web/geek/job',
      }
    })
    .then(r => r.text())
    .catch(e => JSON.stringify({error: e.message}))
  `;
  const text = await cdp.evaluate(js);
  if (!text) return null;

  let data;
  try { data = JSON.parse(text); } catch (e) { return null; }

  if (!data || data.code !== 0 || !data.zpData || !data.zpData.jobCard) {
    const code = data && data.code;
    const msg = data && data.message || '';
    if (code) log(`  ⚠️ card.json code=${code}: ${msg}`);
    // 返回错误信息供调用方判断是否需要重试
    return { _error: true, code, message: msg };
  }

  const card = data.zpData.jobCard;
  const jd = (card.postDescription || '').trim();
  const bossActive = card.activeTimeDesc || (card.online ? '在线' : '') || job.boss_active_status || '';

  // 从 JD 和 jobLabels 提取技能标签
  const skillTags = (card.jobLabels || []).filter(t => t && t.length >= 2 && t.length <= 15);

  return {
    job_id: job.job_id,
    title: job.title,
    company: card.brandName || job.boss_name,
    salary: card.salaryDesc || job.salary,
    salary_source: job.salary_source,
    location: job.location,
    boss_active_status: bossActive,
    boss_name: card.bossName || '',
    boss_title: card.bossTitle || '',
    tags_list: [card.experienceName, card.degreeName].filter(t => t && t !== '不限').join(' | ') || job.tags,
    job_link: job.job_link,
    address: card.address || '',
    skill_tags: skillTags,
    jd: jd,
  };
}

// ============================================================
// 保存文件
// ============================================================
function saveJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function writeCsv(csvPath, jobs) {
  const cols = [
    'job_id', 'title', 'salary', 'salary_source', 'location', 'tags',
    'boss_name', 'boss_active_status', 'company_scale', 'company_stage',
    'company_industry', 'skills', 'job_link', 'welfare',
  ];
  const esc = v => `"${String(v || '').replace(/"/g, '""')}"`;
  const lines = [cols.join(',')];
  for (const j of jobs) lines.push(cols.map(c => esc(j[c])).join(','));
  fs.writeFileSync(csvPath, '\ufeff' + lines.join('\n'), 'utf-8');
  log(`CSV 已保存: ${csvPath}`);
}

// ============================================================
// 子命令: --setup
// ============================================================
function findBrowser() {
  for (const p of CONFIG.browserPaths) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('未找到 Chrome/Chromium');
}

async function cmdSetup() {
  log('=== 启动浏览器 ===');
  try {
    await getCdpVersion();
    log('浏览器已在运行（CDP 端口 ' + CONFIG.cdpPort + '）');
    log('请在浏览器中登录 BOSS 直聘，然后运行: node scripts/scraper.js --check-login');
    return 0;
  } catch (e) { /* 未运行 */ }

  const browserPath = findBrowser();
  ensureDir(CONFIG.profileDir);
  log(`启动 ${browserPath}`);
  log(`Profile: ${CONFIG.profileDir}`);

  const { spawn } = require('child_process');
  const child = spawn(browserPath, [
    `--user-data-dir=${CONFIG.profileDir}`,
    `--remote-debugging-port=${CONFIG.cdpPort}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1440,900',
    'https://www.zhipin.com/web/user/',
  ], { detached: true, stdio: 'ignore' });
  child.unref();

  log('等待浏览器启动...');
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    try { await getCdpVersion(); break; } catch (e) {
      if (i === 29) { log('❌ 浏览器启动超时'); return 1; }
    }
  }

  log('✅ 浏览器已启动');
  log('');
  log('👉 请在浏览器中完成 BOSS 直聘登录（支持扫码 / 手机号登录）');
  log('');
  log('   登录后检查:  node scripts/scraper.js --check-login');
  log('   开始抓取:    node scripts/scraper.js --keyword "AI Agent"');
  log('   关闭浏览器:  node scripts/scraper.js --close');
  return 0;
}

// ============================================================
// 子命令: --close
// ============================================================
async function cmdClose() {
  let info;
  try { info = await getCdpVersion(); } catch (e) { log('浏览器未运行'); return 0; }

  const cdp = new CDPClient(info.webSocketDebuggerUrl);
  try {
    await cdp.send('Browser.close');
    log('✅ 浏览器已关闭');
  } catch (e) {
    log(`❌ 关闭失败: ${e.message}`);
    return 1;
  } finally { cdp.close(); }
  return 0;
}

// ============================================================
// 子命令: --check-login
// ============================================================
async function cmdCheckLogin() {
  log('=== 登录状态检查 ===\n');
  const target = await findBossPage();
  log(`使用标签页: ${target.url}\n`);

  const cdp = new CDPClient(target.webSocketDebuggerUrl);
  try {
    const url = `${CONFIG.apiBase}?query=Java&city=101020100&page=1`;
    const data = await fetchBossApi(cdp, url);
    const status = classifyResponse(data);

    if (status === 'available') {
      const sample = data.zpData.jobList.find(j => j.salaryDesc);
      log('✅ 登录成功！API 返回明文薪资');
      if (sample) log(`   样本: ${sample.jobName} | ${sample.salaryDesc} | ${sample.brandName}`);
      return 0;
    }
    if (status === 'unauthenticated') { log('❌ 未检测到明文薪资，可能未登录'); return 1; }
    if (status === 'restricted') { log('🚫 被风控限制，请在浏览器中处理验证'); return 1; }
    if (status === 'empty') { log('⚠️ 搜索结果为空'); return 0; }
    log(`❌ 状态异常: ${JSON.stringify(data)}`);
    return 1;
  } finally { cdp.close(); }
}

// ============================================================
// 子命令: --list-cities
// ============================================================
function cmdListCities(keyword) {
  const codes = loadCityCodes();
  let items = Object.entries(codes).sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'));

  if (keyword) {
    keyword = keyword.trim();
    items = items.filter(([name]) => name.includes(keyword));
    if (items.length === 0) {
      log(`没有匹配「${keyword}」的城市`);
      return 0;
    }
  }

  log(`共 ${items.length} 个城市（支持中文城市名或城市码）：`);
  for (const [name, code] of items) {
    console.log(`  ${name}\t${code}`);
  }
  return 0;
}

// ============================================================
// 历史任务管理
// ============================================================
function loadAllTasks() {
  const dir = CONFIG.resultDir;
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter(f => f.startsWith('boss_jobs_') && f.endsWith('.json'))
    .sort().reverse()
    .map(f => {
      try {
        const filePath = path.join(dir, f);
        const d = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        const detailPath = filePath.replace('boss_jobs_', 'boss_details_');
        let detailCount = 0;
        if (fs.existsSync(detailPath)) {
          try { const dd = JSON.parse(fs.readFileSync(detailPath, 'utf-8')); if (Array.isArray(dd)) detailCount = dd.length; } catch(e) {}
        }
        return {
          file: filePath, detailFile: detailPath, filename: f,
          keyword: d.keyword || '?', city: d.city || '?',
          pages: d.pages || '?', total: d.total || 0,
          detailCount, detail: d.detail !== false,
          status: d.status || 'unknown',
          started_at: d.started_at || d.scraped_at || '',
          finished_at: d.finished_at || '',
        };
      } catch(e) { return null; }
    }).filter(Boolean);
}

function cmdList() {
  const tasks = loadAllTasks();
  if (tasks.length === 0) { log('暂无抓取记录'); return 0; }

  log(`=== 抓取历史 (${tasks.length} 条) ===\n`);
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const statusIcon = { completed: '✅', interrupted: '⚠️', running: '🔄', unknown: '❓' };
    const icon = statusIcon[t.status] || '❓';
    const detailStr = t.detail ? `详情 ${t.detailCount}/${t.total}` : '无详情';
    const startStr = t.started_at ? new Date(t.started_at).toLocaleString('zh-CN', { hour12: false }) : '-';
    const endStr = t.finished_at ? new Date(t.finished_at).toLocaleString('zh-CN', { hour12: false }) : '-';
    log(`  [${i+1}] ${icon} ${t.keyword} @ ${t.city} | 列表 ${t.total}条 | ${detailStr} | ${t.pages}页`);
    log(`      开始: ${startStr}  完成: ${endStr}`);
    log(`      文件: ${t.filename}`);
  }
  log(`\n  目录: ${CONFIG.resultDir}`);
  return 0;
}

async function cmdResume() {
  const tasks = loadAllTasks();
  // 找详情未完成的任务：有列表数据，但详情数 < 列表数
  const resumable = tasks.filter(t => t.detail && t.total > 0 && t.detailCount < t.total);

  if (resumable.length === 0) {
    log(tasks.length === 0 ? '暂无抓取记录' : '所有任务的详情都已完成，无需恢复');
    log('使用 --list 查看历史');
    return 0;
  }

  log(`=== 可恢复的任务 (${resumable.length} 个) ===\n`);
  for (let i = 0; i < resumable.length; i++) {
    const t = resumable[i];
    const startStr = t.started_at ? new Date(t.started_at).toLocaleString('zh-CN', { hour12: false }) : '-';
    log(`  [${i+1}] ${t.keyword} @ ${t.city} | 列表 ${t.total}条 | 已抓详情 ${t.detailCount}条 | 待抓 ${t.total - t.detailCount}条`);
    log(`      ${startStr} | ${t.filename}`);
  }

  let chosen;
  if (resumable.length === 1) {
    log('\n自动选择唯一的任务...');
    chosen = resumable[0];
  } else {
    const readline = require('readline');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise(resolve => {
      rl.question(`\n选择要恢复的任务 (1-${resumable.length}): `, a => { rl.close(); resolve(a); });
    });
    const idx = parseInt(answer, 10);
    if (isNaN(idx) || idx < 1 || idx > resumable.length) { log('无效选择'); return 1; }
    chosen = resumable[idx - 1];
  }

  log(`\n📂 恢复: ${chosen.keyword} @ ${chosen.city}`);

  // 加载已有数据
  const prevData = JSON.parse(fs.readFileSync(chosen.file, 'utf-8'));
  const allJobs = prevData.jobs || [];
  let prevDetails = [];
  if (fs.existsSync(chosen.detailFile)) {
    try { const dd = JSON.parse(fs.readFileSync(chosen.detailFile, 'utf-8')); if (Array.isArray(dd)) prevDetails = dd; } catch(e) {}
  }
  const doneIds = new Set(prevDetails.map(d => d.job_id).filter(Boolean));
  const todoJobs = allJobs.filter(j => j.job_id && !doneIds.has(j.job_id) && j.job_link);

  log(`   列表: ${allJobs.length} 条 | 已抓详情: ${prevDetails.length} 条 | 待抓: ${todoJobs.length} 条\n`);

  if (todoJobs.length === 0) { log('详情已全部完成'); return 0; }

  const target = await findBossPage();
  const cdp = new CDPClient(target.webSocketDebuggerUrl);
  const details = [...prevDetails];

  try {
    for (let i = 0; i < todoJobs.length; i++) {
      const job = todoJobs[i];
      log(`[${details.length + 1}/${allJobs.length}] ${job.boss_name} - ${job.title}`);

      let detail = null;
      let retries = 0;
      while (retries <= CONFIG.restrictedMaxRetry) {
        try { detail = await fetchDetailPage(cdp, job); } catch(e) {
          detail = { _error: true, code: -1, message: e.message };
        }
        if (detail && !detail._error) {
          details.push(detail);
          if (detail.skill_tags && detail.skill_tags.length > 0) log(`  技能: ${detail.skill_tags.join(', ')}`);
          if (detail.boss_active_status) log(`  活跃: ${detail.boss_active_status}`);
          log(`  JD: ${detail.jd.length} 字`);
          saveJson(chosen.detailFile, details);
          break;
        }
        const errCode = detail && detail.code;
        if (errCode === 37 || errCode === 31) {
          retries++;
          log(`  🚫 被风控，暂停 ${CONFIG.restrictedPause/1000}s... (${retries}/${CONFIG.restrictedMaxRetry})`);
          log(`     请在浏览器中处理验证`);
          await sleep(CONFIG.restrictedPause);
          continue;
        }
        if (retries === 0) { retries++; await sleep(CONFIG.restrictedPause); continue; }
        log(`  ❌ 跳过`); break;
      }

      if (i < todoJobs.length - 1) {
        const gap = weightedDelay();
        const pct = gap >= CONFIG.detailDelayLong[0] ? '(长)' : '(短)';
        log(`  ⏱ ${Math.round(gap/1000)}s ${pct}`);
        await sleep(gap);
      }
    }

    // 更新状态
    prevData.status = details.length >= allJobs.length ? 'completed' : 'interrupted';
    prevData.finished_at = new Date().toISOString();
    saveJson(chosen.file, prevData);

    log(`\n✅ 详情恢复完成: ${details.length}/${allJobs.length} 条`);
    log(`已保存: ${chosen.detailFile}`);
  } finally { cdp.close(); }

  return 0;
}

// ============================================================
// 子命令: 抓取
// ============================================================
async function cmdScrape(options) {
  const { keyword, city: cityInput, pages: maxPages, detail: fetchDetail, format } = options;
  const { name: cityName, code: cityCode } = resolveCity(cityInput);

  log('=== BOSS 直聘抓取 ===');
  log(`关键词: ${keyword} | 城市: ${cityName} | 页数: ${maxPages}`);
  log(`抓详情: ${fetchDetail ? '是' : '否'}\n`);

  const target = await findBossPage();
  const cdp = new CDPClient(target.webSocketDebuggerUrl);

  ensureDir(CONFIG.resultDir);
  const startTimeStr = formatDateTime();
  // 文件名带上开始时间 + 关键词 + 城市，便于一眼看出内容；时间放在前面保证按文件名排序仍是按时间排序
  const slug = [slugify(keyword), slugify(cityName)].filter(Boolean).join('_') || 'job';
  const jobsFile = path.join(CONFIG.resultDir, `boss_jobs_${startTimeStr}_${slug}.json`);
  const detailsFile = path.join(CONFIG.resultDir, `boss_details_${startTimeStr}_${slug}.json`);
  const startedAt = new Date().toISOString();

  const allJobs = [];
  const seen = new Set();
  let listRestrictedRetries = 0;
  let finalStatus = 'completed';

  try {
    try {
      for (let pg = 1; pg <= maxPages; pg++) {
        log(`--- [${pg}/${maxPages} 页, ${allJobs.length} 条已抓] ---`);
        const url = `${CONFIG.apiBase}?query=${encodeURIComponent(keyword)}&city=${cityCode}&page=${pg}`;
        const data = await fetchBossApi(cdp, url);

        if (!data) { log('  ⚠️ 未获取到响应'); finalStatus = 'interrupted'; break; }

        // 风控自动暂停重试（有上限，避免无限重试）
        const status = classifyResponse(data);
        if (status === 'restricted') {
          listRestrictedRetries++;
          if (listRestrictedRetries > CONFIG.restrictedMaxRetry) {
            log(`  ❌ 风控重试超过上限 (${CONFIG.restrictedMaxRetry} 次)，终止抓取`);
            finalStatus = 'interrupted';
            break;
          }
          log(`  🚫 被风控限制，暂停 ${CONFIG.restrictedPause/1000}s 等待恢复... (${listRestrictedRetries}/${CONFIG.restrictedMaxRetry})`);
          log(`     请在浏览器中处理验证，处理完成后会自动继续`);
          await sleep(CONFIG.restrictedPause);
          pg--; // 重试当前页
          continue;
        }
        listRestrictedRetries = 0; // 成功一页后重置计数
        if (pg === 1) {
          if (status === 'available') log('✅ 已登录\n');
          else if (status === 'unauthenticated') { log('❌ 未登录'); finalStatus = 'interrupted'; break; }
          else if (status === 'empty') log('⚠️ 搜索结果为空');
          else { log(`❌ 状态: ${status}`); finalStatus = 'interrupted'; break; }
        }

        const jobList = (data.zpData && data.zpData.jobList) || [];
        let newCount = 0;

        for (const raw of jobList) {
          const job = mapApiJob(raw);
          if (!job) continue;
          const key = job.job_link || job.title;
          job.job_id = md5(key);
          if (seen.has(key)) continue;
          seen.add(key);
          allJobs.push(job);
          newCount++;
          const extra = [job.company_scale, job.boss_active_status].filter(Boolean).join(' | ');
          log(`  ✓ ${job.title} | ${job.salary || '?'} | ${job.location} | ${job.boss_name}${extra ? ' | ' + extra : ''}`);
        }

        log(`  本页 ${jobList.length} 条, 新增 ${newCount}, 累计 ${allJobs.length}`);

        saveJson(jobsFile, {
          keyword, city: cityName, pages: maxPages, detail: fetchDetail,
          started_at: startedAt,
          scraped_at: new Date().toISOString(),
          status: 'running', total: allJobs.length, jobs: allJobs,
        });

        if (data.zpData && data.zpData.hasMore === false) {
          log('  已到最后一页\n');
          break;
        }

        if (pg < maxPages) {
          const delay = weightedDelay();
          const pct = delay >= CONFIG.detailDelayLong[0] ? '(长)' : '(短)';
          log(`  翻页等待 ${Math.round(delay/1000)}s ${pct}...\n`);
          await sleep(delay);
        }
      }

      log(`\n${'='.repeat(60)}`);
      log(`列表完成: ${allJobs.length} 条`);
      if (allJobs.length > 0) log(`已保存: ${jobsFile}`);

      // ---- 抓详情（加权随机间隔 + 风控自动暂停重试）----
      if (fetchDetail && allJobs.length > 0) {
        log(`\n=== 抓取详情 (${allJobs.length} 个) ===`);
        log(`间隔策略: 70% 概率 3-8s, 30% 概率 8-18s\n`);
        const details = [];

        for (let i = 0; i < allJobs.length; i++) {
          const job = allJobs[i];
          if (!job.job_link) continue;
          log(`[${i+1}/${allJobs.length}] ${job.boss_name} - ${job.title}`);

          let detail = null;
          let retries = 0;

          while (retries <= CONFIG.restrictedMaxRetry) {
            try {
              detail = await fetchDetailPage(cdp, job);
            } catch (e) {
              log(`  ⚠️ 详情异常: ${e.message}`);
              detail = { _error: true, code: -1, message: e.message };
            }

            // 成功拿到详情
            if (detail && !detail._error) {
              details.push(detail);

              if (detail.skill_tags && detail.skill_tags.length > 0) log(`  技能: ${detail.skill_tags.join(', ')}`);
              if (detail.boss_active_status) log(`  活跃: ${detail.boss_active_status}`);
              log(`  JD: ${detail.jd.length} 字`);
              saveJson(detailsFile, details);
              break;
            }

            // 风控或异常：暂停等待用户处理
            const errCode = detail && detail.code;
            const errMsg = detail && detail.message || '';
            if (errCode === 37 || errCode === 31) {
              retries++;
              log(`  🚫 被风控 (code=${errCode})，暂停 ${CONFIG.restrictedPause/1000}s 等待恢复... (${retries}/${CONFIG.restrictedMaxRetry})`);
              log(`     请在浏览器中处理验证，处理完成后会自动继续`);
              await sleep(CONFIG.restrictedPause);
              continue;
            }

            // 其他错误（非风控），也暂停重试一次
            if (retries === 0) {
              retries++;
              log(`  ⚠️ 获取失败${errCode ? ' (code='+errCode+')' : ''}，暂停 ${CONFIG.restrictedPause/1000}s 后重试...`);
              await sleep(CONFIG.restrictedPause);
              continue;
            }

            // 重试一次后仍失败，跳过这条
            log(`  ❌ 跳过此条`);
            break;
          }

          // 加权随机间隔
          if (i < allJobs.length - 1) {
            const gap = weightedDelay();
            const pct = gap >= CONFIG.detailDelayLong[0] ? '(长)' : '(短)';
            log(`  ⏱ ${Math.round(gap/1000)}s ${pct}`);
            await sleep(gap);
          }
        }

        log(`\n详情完成: ${details.length} 条`);
        if (details.length > 0) log(`已保存: ${detailsFile}`);

        const expected = allJobs.filter(j => j.job_link).length;
        if (details.length < expected) finalStatus = 'interrupted';
      }

      if (format === 'csv' && allJobs.length > 0) {
        writeCsv(jobsFile.replace('.json', '.csv'), allJobs);
      }
    } catch (e) {
      log(`  ⚠️ 抓取异常，任务中断: ${e.message}`);
      finalStatus = 'interrupted';
    }

    saveJson(jobsFile, {
      keyword, city: cityName, pages: maxPages, detail: fetchDetail,
      started_at: startedAt,
      scraped_at: new Date().toISOString(),
      status: finalStatus,
      finished_at: new Date().toISOString(),
      total: allJobs.length, jobs: allJobs,
    });
  } finally { cdp.close(); }

  return 0;
}

// ============================================================
// 参数解析
// ============================================================
function parseArgs(args) {
  const opts = {
    login: false, close: false, checkLogin: false, resume: false, list: false, listCities: null,
    keyword: CONFIG.defaultKeyword, city: CONFIG.defaultCity,
    pages: CONFIG.defaultPages, detail: true, format: 'json',
  };
  let i;
  // 取下一个参数值；如果缺失或紧跟的是另一个 flag，返回 undefined（不消耗该 token）
  function nextValue() {
    const v = args[i + 1];
    if (v === undefined || v.startsWith('--')) return undefined;
    i++;
    return v;
  }
  function warnFallback(flagName, fallback) {
    console.error(`⚠️ ${flagName} 未提供有效值，使用默认值: ${fallback}`);
  }

  for (i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--login': opts.login = true; break;
      case '--close': opts.close = true; break;
      case '--check-login': opts.checkLogin = true; break;
      case '--resume': opts.resume = true; break;
      case '--list': opts.list = true; break;
      case '--list-cities': {
        // 支持 --list-cities 或 --list-cities 关键词
        const next = args[i + 1];
        if (next && !next.startsWith('--')) {
          opts.listCities = next;
          i++;
        } else {
          opts.listCities = '';
        }
        break;
      }
      case '--keyword': {
        const v = (nextValue() || '').trim();
        if (!v) warnFallback('--keyword', opts.keyword);
        else opts.keyword = v;
        break;
      }
      case '--city': {
        const v = (nextValue() || '').trim();
        if (!v) warnFallback('--city', opts.city);
        else opts.city = v;
        break;
      }
      case '--pages': {
        const raw = nextValue();
        const p = parseInt(raw, 10);
        if (raw === undefined || isNaN(p) || p < 1) {
          warnFallback('--pages', opts.pages);
        } else if (p > CONFIG.maxPages) {
          console.error(`⚠️ --pages 上限 ${CONFIG.maxPages} 页，已调整为 ${CONFIG.maxPages}`);
          opts.pages = CONFIG.maxPages;
        } else {
          opts.pages = p;
        }
        break;
      }
      case '--no-detail': opts.detail = false; break;
      case '--format': {
        const v = (nextValue() || '').trim().toLowerCase();
        if (v !== 'json' && v !== 'csv') warnFallback('--format', opts.format);
        else opts.format = v;
        break;
      }
      case '--help': case '-h':
        console.log(`
BOSS直聘 CDP 爬虫\n
用法:
  node scripts/scraper.js --login                                 启动浏览器并登录（只登录不抓取）
  node scripts/scraper.js --check-login                           检查登录状态
  node scripts/scraper.js --close                                 关闭浏览器
  node scripts/scraper.js --keyword "AI Agent" --city 上海          抓取（默认 5 页约 75 条）
  node scripts/scraper.js --keyword "Java" --pages 10 --no-detail  只抓列表，10 页
  node scripts/scraper.js --resume                                恢复中断的详情抓取
  node scripts/scraper.js --list                                   列出抓取历史
  node scripts/scraper.js --list-cities [关键词]                    查看支持的城市
  node scripts/scraper.js --format csv --keyword "Python"          CSV 格式输出
  node scripts/scraper.js result merge --jt a.json --jd b.json   合并/解析薪资/筛选结果（另见 result --help）\n
参数:
  --login         启动浏览器并登录（只登录不抓取）
  --check-login   检查登录状态（请求搜索 API，判断是否返回明文薪资）
  --close         关闭浏览器
  --resume        恢复中断的详情抓取（列表已抓完，详情未完成）
  --list          列出所有抓取历史记录
  --list-cities   打印支持的城市列表（可选关键词过滤，如 --list-cities 江）
  --keyword STR   搜索关键词 (默认: ${CONFIG.defaultKeyword})
  --city STR      城市名或城市码 (默认: ${CONFIG.defaultCity})
  --pages N       抓取页数，每页约 15 条 (默认: ${CONFIG.defaultPages}，上限 ${CONFIG.maxPages})
                  参考: 3页≈45条 | 5页≈75条 | 10页≈150条 | 20页≈300条
  --no-detail     不抓详情，只抓列表（速度快）
  --format FMT    输出格式 json 或 csv (默认: json)
`);
        process.exit(0);
      default: console.error(`未知参数: ${args[i]}，使用 --help 查看帮助`); process.exit(1);
    }
  }
  return opts;
}

async function main() {
  const cliArgs = getCliArgs();

  // node scripts/scraper.js result <merge|salary|filter> ... 委托给 results.js 的模块入口
  if (cliArgs[0] === 'result') {
    const results = require('./results');
    process.exit(results.run(cliArgs.slice(1)));
  }

  const opts = parseArgs(cliArgs);
  try {
    if (opts.login) process.exit(await cmdSetup());
    if (opts.close) process.exit(await cmdClose());
    if (opts.checkLogin) process.exit(await cmdCheckLogin());
    if (opts.listCities !== null) process.exit(cmdListCities(opts.listCities));
    if (opts.list) process.exit(cmdList());
    if (opts.resume) process.exit(await cmdResume());
    process.exit(await cmdScrape(opts));
  } catch (e) {
    console.error(`\n❌ 错误: ${e.message}`);
    process.exit(1);
  }
}

main();