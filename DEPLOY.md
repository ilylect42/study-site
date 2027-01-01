# 星光学习站 · 部署指南

> 一个给高一期末学习激励用的多用户网站：每日任务与积分、积分商城、知识库、习题库、
> 个人中心、灵异抽奖、自动排版器与内容转换器。
> 技术栈：Node.js + Express + SQLite（better-sqlite3），前端原生 JS（无需构建）。

## 一、账号

| 账号 | 密码 | 角色 | 权限 |
|---|---|---|---|
| 语文 / 数学 / 英语 / 物理 / 化学 / 生物 | `ilyparadise42` | 学科老师 | 浏览全部；发布/修改每日任务；修改知识库、习题库 |
| `ilyparadise` | `yh.ilyparadise` | 管理员 | 全部权限 |
| `ai_admin` | `AI@study2026#7x` | 管理员（AI 自建） | 全部权限，供 AI 远程录入数据 |
| 游客（登录页按钮） | 无 | 游客 | 只读浏览 |

> 登录界面底部固定显示：`该网站由ilyparadise个人制作，最终解释权归ilyparadise所有。`
> `习题库部分内容版权归三河市一衡高级中学所有`（两行提示 + 一小行版权提示）。

首次启动会自动创建上述账号与 35 厉鬼 / 20 灵异道具 / 15 拼图的抽奖池。
默认还有 10 位示例同学（同学1~同学10）和 6 科默认任务。

## 二、本机运行

```bash
cd study-site
npm install                 # 安装依赖（若 better-sqlite3 无预编译包会自动编译）
npm run seed                # 首次：植入知识库 + 习题库种子内容（可多次执行，已存在则跳过）
PORT=3000 npm start         # 启动
```

浏览器打开 <http://127.0.0.1:3000>。

## 三、临时公开访问

```bash
# 临时隧道（loca.lt）
npm install localtunnel
node tunnel.js              # 打印 PUBLIC_URL=https://xxx.loca.lt
```

本机当前运行中的临时站点：<https://xingguang-study-2026.loca.lt>

> loca.lt 首次打开会出一个“访问确认”页（需要点击确认按钮）。该隧道是临时的，
> 本机重启后断掉；想长期访问请按下一节部署到 Render。

## 四、部署到 Render（免费，推荐）

1. 把 `study-site` 文件夹推送到 GitHub 仓库：
   ```bash
   git init && git add . && git commit -m "星光学习站"
   git branch -M main
   git remote add origin https://github.com/你的用户名/study-site.git
   git push -u origin main
   ```
   （`data/`、`uploads/` 不进仓库：目录里已放 `.gitignore`）
2. 打开 <https://render.com> → New → **Blueprint**（读取仓库里的 `render.yaml`），或者 New → **Web Service** 手工填：
   - Environment: Node
   - Build Command: `npm install`
   - Start Command: `node server/index.js`
   - 环境变量（Environment）：
     - `JWT_SECRET` = 一串你自己随便打的随机字符串（必须改，别用默认值）
     - `DATA_DIR` = `/var/data`
3. 在 Render 的 **Disks** 里添加一个 Persistent Disk，Mount Path 填 `/var/data`，
   这样 SQLite 数据和上传的图片/视频在重启后不会丢。
4. 部署完成，得到 `https://xxx.onrender.com`。
5. **重要**：Render 免费实例会休眠且磁盘不保存；正式上线建议升级 Disk/实例，或者
   换 VPS 用 `pm2` 常驻。

### 国内服务器 / VPS 备选

```bash
npm install -g pm2
pm2 start server/index.js --name study-site
pm2 save && pm2 startup
```

`render.yaml` 已随仓库提供，适合一键 Blueprint 部署。

## 五、数据说明

- `data/app.db`：SQLite 数据库（账号、任务、完成情况、积分流水、知识库、习题库、抽奖记录…）。
  复制该文件即可备份；`data/*.db-wal`、`.db-shm` 是运行时缓存。
- `uploads/`：上传的图片、视频、音频。
- 每日任务规则：每科每天 1 个任务；完成 1 科 = 1 积分（按当日倍率计算）；
  结束当日时完成最多（最多 6 科）的同学额外 +1 分；
  重复勾选/补录按“当日该科首次记录”为准，不会重复刷分；
  「结束当日」后老师不能改，管理员可通过「补录」调整（留痕，可在「撤回记录」撤回）。
- 抽奖：第 n 次价格 = 50 × 2^(n-1)（50/100/200/400…）；鬼眼全盛状态 5 倍、CD 30 天。
- 撤回记录：记录任务、完成、商城、知识库、习题库、同学、账号等操作的「改前/改后」，
  编辑类账号可在「撤回记录」页一键撤回。

## 六、AI 修改内容（可选）

`ai_admin` 账号用于之后由 AI 直接调用接口录入/修改数据，账号 `ai_admin`，密码 `AI@study2026#7x`。
接口示例：

```bash
# 登录
curl -X POST https://你的域名/api/auth/login -H 'Content-Type: application/json' \
  -d '{"username":"ai_admin","password":"AI@study2026#7x"}'
# 新增知识库条目（带 Authorization: Bearer <token>）
curl -X POST https://你的域名/api/knowledge -H "Authorization: Bearer <token>" -H 'Content-Type: application/json' \
  -d '{"section":"knowledge","subject":"物理","title":"…","content":"markdown…"}'
```

## 七、常见问题

- **无法上传大文件**：接口单文件上限 60MB（`server/routes/assets.js` 里可调）。
- **reset 数据**：停服务 → 删除 `data/app.db*` → 重新 `npm run seed` → 重启。
- **修改主题/背景/班级/同学/账号**：管理员登录 → 设置页。
- **修改每日任务**：任意老师账号登录 → 每日任务 → 发布/修改任务。


## 八、Koyeb 部署（免绑卡，推荐）

1. 注册 Koyeb：<https://app.koyeb.com/auth/signup>（GitHub 或邮箱，免费、不需要银行卡）
2. 登录后点 **Create Service**
3. **Source** 选 **GitHub** → 授权 → 选仓库 `ilylect42/study-site`
4. Builder 选 **Dockerfile**（项目根目录已有，Koyeb 会自动识别），分支 `main`
5. 端口（Port）填 **8000**（Dockerfile 里已暴露）
6. **Environment variables** 加：
   - `JWT_SECRET` = 一串随机长字符串
   - `DATA_DIR` = `/var/data`
7. Instance 选 **Free**
8. 点 **Deploy**，等 1~2 分钟拿到 `https://xxx.koyeb.app` 的地址

> 注意：Koyeb 免费实例没有持久磁盘，实例重启/重新部署后数据会回到初始状态（10 位同学、知识库、习题库都会自动重新植入）。
> 要长期保留数据需升级到付费卷（或换有持久卷的平台）。
