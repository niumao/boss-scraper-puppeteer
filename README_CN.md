# boss-scraper-puppeteer

[English](README.md) | 中文

BOSS直聘职位抓取工具 — 基于原生 CDP（Chrome DevTools Protocol），复用已登录的真实浏览器会话抓取明文薪资等职位信息。

## 核心策略

不用 Puppeteer 去导航/操控页面（容易触发反自动化检测），而是连接到手动启动的 Chromium/Chrome，在已登录的真实页面上下文中通过 `Runtime.evaluate` 执行 `fetch()`，直接调用 BOSS 直聘内部的搜索/详情 API，复用该页面的真实登录 Cookie，从而拿到未经字体混淆的明文 `salaryDesc` 字段，而不需要解析被字体反爬加密的 DOM。

## 环境要求

- Node.js（CommonJS）
- 本地已安装 Chromium 或 Chrome（snap chromium / google-chrome 等，候选路径见 `scripts/scraper.js` 的 `CONFIG.browserPaths`）
- 依赖：`ws`（CDP WebSocket 客户端）

## 安装

```bash
npm install
```

## 使用

1. 启动浏览器并登录（只登录，不抓取）：

   ```bash
   node scripts/scraper.js --login
   ```

   会在独立 profile（`~/snap/chromium/common/boss-scraper-profile`）里打开一个浏览器窗口，在其中完成 BOSS 直聘扫码/手机号登录。

2. 检查登录状态（可选，不写任何文件）：

   ```bash
   node scripts/scraper.js --check-login
   ```

3. 开始抓取：

   ```bash
   node scripts/scraper.js --keyword "AI Agent" --city 上海
   ```

   默认 5 页、约 75 条，并抓每条详情页 JD；可用参数调整，见下方「参数」。

4. 查看城市码表 / 抓取历史 / 恢复中断任务：

   ```bash
   node scripts/scraper.js --list-cities 江
   node scripts/scraper.js --list
   node scripts/scraper.js --resume
   ```

5. 关闭浏览器：

   ```bash
   node scripts/scraper.js --close
   ```

## 参数

```
--login         启动浏览器并登录（只登录不抓取）
--check-login   检查登录状态（请求搜索 API，判断是否返回明文薪资）
--close         关闭浏览器
--resume        恢复中断的详情抓取（列表已抓完，详情未完成）
--list          列出所有抓取历史记录
--list-cities   打印支持的城市列表（可选关键词过滤，如 --list-cities 江）
--keyword STR   搜索关键词（默认: AI Agent）
--city STR      城市名或城市码（默认: 上海）
--pages N       抓取页数，每页约 15 条（默认 5，上限 20）
--no-detail     不抓详情，只抓列表（速度快）
--format FMT    输出格式 json 或 csv（默认: json）
```

## 输出

抓取过程中增量写盘（先写临时文件再 rename），进程异常退出也不会丢已抓到的数据；任务状态记录为 `running` / `completed` / `interrupted`。

## 结果处理（合并 / 解析薪资 / 筛选）

`scripts/results.js` 用于处理上面抓到的 `boss_jobs_*.json` / `boss_details_*.json`。可以独立运行，也可以通过 `scraper.js result` 调用，行为一致：

```bash
# 1. 按 job_id 把列表文件(jt)和详情文件(jd)合并
node scripts/scraper.js result merge --jt boss_jobs_xxx.json --jd boss_details_xxx.json --out full.json

# 2. 把 salary 字段解析成结构化的 min/max/unit/年薪估算
node scripts/scraper.js result salary --in full.json --out full.json

# 3. 按薪资区间、城市、公司、标签等条件筛选
node scripts/scraper.js result filter --in full.json --min 20 --max 40 --city 上海 --out result.json

# 也可以不走 scraper.js，直接运行 results.js：
node scripts/results.js filter --in full.json --min 20 --max 40 --format csv --out result.csv
```

完整筛选参数（`--unit`、`--company`、`--tag`、`--has-jd`、`--sort`、`--limit`、`--format`）见 `node scripts/results.js --help`（或 `scraper.js result --help`）。

## 风控与节流

- 翻页 / 抓详情之间使用加权随机延迟：70% 概率 3–8s，30% 概率 8–18s
- 命中风控响应码（`code === 37` 或 `31`）时自动暂停 18s，最多重试 60 次（约 18 分钟），期间可在浏览器里手动完成验证码/滑块
- 非风控的普通失败只重试一次，再失败则跳过该条

## 城市码表

`data/city_codes.json`，内置 374 个城市，支持按中文城市名或城市码查找；该文件缺失时有一个 20 个主要城市的内置兜底表。

## 打包为单文件可执行程序

```bash
npm run build
```

用 `esbuild` 打包 `scraper.js`（包含它委托调用的 `results.js`），再用 Node 内置的单文件可执行程序 (SEA) 能力生成单文件二进制 —— Linux 下是 `dist/boss-scraper`，Windows 下是 `dist/boss-scraper.exe`。打包后的二进制支持和脚本完全相同的参数/子命令：

```bash
./dist/boss-scraper --list-cities 江
./dist/boss-scraper result filter --in full.json --min 20 --max 40
```

## 免责声明

仅供个人学习 / 技术研究使用。抓取行为依赖用户自己登录的真实账号与会话，请遵守 BOSS 直聘用户协议与当地法律法规，不要用于商业转售、批量爬取或其他滥用场景。

## 技术设计思考（Tech Think）

参考了同类项目 [eatmoreduck/boss-zhipin-scraper](https://github.com/eatmoreduck/boss-zhipin-scraper)（Python + CDP 实现）的架构。两者核心思路一致：连接已登录的真实 Chrome/Chromium，通过 CDP 复用登录态和 Cookie，拿到字体反爬加密之前的明文薪资字段，而不是解析渲染后的 DOM。

实现细节上的差异，是在当前 JS 技术栈下可以参考的改进方向：

| 维度 | 本项目（JS） | eatmoreduck（Python） |
|---|---|---|
| 请求发起方式 | 在已打开的真实 tab 里，用 `Runtime.evaluate` 执行 `fetch()` 主动构造 API URL 发请求 | 创建隐藏后台 tab（`Target.createTarget` + `Target.attachToTarget`），真实页面导航 + 模拟滚动触发无限滚动，被动用 `Network.requestWillBeSent` / `loadingFinished` / `getResponseBody` 捕获响应 |
| 行为仿真 | 无滚动 / 鼠标仿真，只有节流延迟 | 随机滚动位移、随机停顿、偶尔回滚，模拟真人浏览轨迹 |
| 后台可见性 | 直接用现有可见 tab，不涉及可见性问题 | 后台 tab 注入 visibility override 脚本，伪装"可见"以防止无限滚动请求被浏览器节流挂起 |
| 速率限制 | 仅加权随机延迟（3–8s / 8–18s），无单次运行总请求数上限 | 额外有单次运行 500 次请求的硬上限，翻页间隔更保守（12–22s） |
| 风控识别 | 仅按 `code === 37 \|\| code === 31` 判断（见 `classifyResponse()`） | 额外按响应 `message` 关键字（如"环境存在异常"）判断，覆盖未知错误码场景 |
| 增量对比 | 无跨轮次新增职位标记，每次都是独立文件 | `is_new` 字段 + 按关键词/城市/公司过滤条件匹配历史基线，标记本轮新增职位 |

