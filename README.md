# 课堂录音智能整理 Agent 工作台

面向课堂录音的智能整理工具：上传一段课堂录音，系统自动完成**语音识别（ASR）**，再由大模型提炼为**结构化 Markdown 知识框架**，并支持历史任务回看。

项目采用前后端分离架构，当前已完成「上传 → 异步处理 → 结果展示 → 历史记录」的完整闭环。

## 核心功能

- 拖拽 / 点击多选上传音频，支持 `mp3`、`wav`、`m4a`，单文件最大 1.5GB，上传过程显示真实进度
- 无需填写课程名称，后端根据 PPT 或录音转写自动识别科目，并动态生成对应学科的复习笔记
- 可选上传 `.pptx` 课件，自动提取 PPT 大纲并作为上下文辅助理解录音中的代词与知识点
- 多个音频合并为一个任务，依次完成转码、切片、ASR，最后生成一份完整复习笔记
- 后端异步处理：上传立即返回任务 ID，处理过程不阻塞页面
- 大文件分片并行上传：音频与 PPT 按 4MB 分片、前端 4 路并发，实时显示百分比、速度与分片进度；后端合并文件后立即返回并启动后台音频转码/ASR
- 补充图片：支持一次上传多张 JPG / PNG / WEBP / BMP / GIF，展示缩略图；后端用百炼视觉模型提取图片文字与题目/图表描述，写入 `Task.image_context`，并与 PPT、录音一起注入笔记和分镜 Prompt
- 阿里云百炼 DashScope `paraformer-v2` 离线录音识别（模型名可通过 `ASR_MODEL` 配置，支持切回实时模型）
- 通过 `subprocess` 调用 `backend/bin/ffmpeg.exe`，一步完成转码（16kHz / 单声道 / 16bit）与 5 分钟切片
- DeepSeek `deepseek-chat` 生成层级化 Markdown 知识框架
- 前端每 2 秒轮询任务状态，实时展示真实进度条、百分比与当前处理阶段
- 左右分栏智能工作台：左侧「伴读小助手」多智能体对话，右侧上传、进度与笔记工作区
- 多智能体协同：左侧伴读负责基础答疑与深度判断；遇到没听懂或深层问题，会主动向主讲李老师举手，李老师暂停原进度并重新生成一页补救板书
- 左侧聊天气泡区分「我」「伴读小助手」「主讲李老师」，系统举手中转消息单独居中展示
- 板书收藏：白板上方一键收藏当前 HTML 板书、动画触发器与口播；「我的收藏」弹窗可重新播放当时的板书动态形成过程
- 错题追踪：随堂小测答错会写入数据库；李老师当场用更耐心、更拆解的方式重新生成一页错题板书；下次生成新课件时会读取历史薄弱点，在第一段开场白里自然复习引入
- 右侧为动态板书画布：新分镜直接下发 HTML+CSS 板书，在 sandbox iframe 内渲染；旧分镜继续使用 Mermaid 图表 / 高亮代码块 / 大字要点
- 「先说话，后写字」：每段先播 `speech_intro`，TTS 结束后才通过 `postMessage` 触发 `animation_trigger`，让代码行、箭头和重点依次写出
- 顶部「加载测试数据（免上传）」通过 `/api/mock_task` 直接载入固定分镜，方便快速测试直播间、打断与语速
- 接入阿里云百炼 CosyVoice 真实 TTS（`POST /api/tts`），前端使用 `Audio` 播放；左侧聊天回答会自动语音播报并显示「老师正在语音解答…」小喇叭
- 语速通过后端 CosyVoice 原生 `speech_rate` 合成（慢速 0.8x / 正常 1.0x / 快速 1.2x），不使用 `audio.playbackRate`，音质不失真
- 全局「李老师」人设：所有 DeepSeek 请求共享一套金牌讲师 System Prompt（耐心鼓励、幽默、爱打比方、严禁重复开场白），回复不再像读说明书
- 举手打断升级为右下角常驻按钮：立即停止所有 TTS，语音或文字提问后先做意图识别——「去上厕所 / 等我一下」进入等待，知识性问题正常解答，说「讲慢点 / 讲快点」会在回应后自动切换语速继续
- 语速按钮是双向开关：默认【老师讲慢点】切到原生 0.8x 后立即变为【讲快点吧老师】，再点一下恢复 1.0x；每次切换都会用新语速重播当前这一句
- 直播间所有现场反馈都由大模型即时生成：答题表扬 / 安慰 / 调侃、举手问候、继续确认，均走 `/api/quiz_feedback`、`/api/teacher_cue`、`/api/ask_teacher`，前端只保留状态旁白与兜底文案
- 启发式「步步为营」教学：每个分镜包含 `speech_intro`（口播）与 `html_code`（动态板书），一段讲清一个推导动作，讲完停下等待【听懂了，下一步】或【没听懂，再讲讲】
- 每个分镜讲完弹出「随堂小测」：4 选项作答，答对可选【我真懂了】/【我是蒙的】，答错直接耐心讲解，解析由 TTS 播报后再进入下一段
- 「生成讲解视频」为预留能力（类似 Seedance），当前灰置未启用
- 结果支持一键复制、Markdown 排版与历史任务回看
- 完善的错误提示：文件格式、大小、上传、ASR、LLM 调用失败均有明确反馈
- 前端 ErrorBoundary 防止意外渲染异常导致白屏

## 技术栈

| 层级 | 技术 |
|---|---|
| 前端 | React 19、Vite 8、TypeScript、Tailwind CSS v4、react-markdown + remark-gfm + remark-math + rehype-katex |
| 后端 | Python 3.13、FastAPI、Uvicorn |
| 数据库 | SQLite + SQLAlchemy 2.x |
| 语音识别 | 阿里云百炼 DashScope `paraformer-v2`（可通过 `ASR_MODEL` 切换）+ ffmpeg 转码切片 |
| 语音合成 | 阿里云百炼 DashScope CosyVoice `cosyvoice-v3-flash` / `longanhuan_v3` |
| PPT 解析 | python-pptx（提取文本框、表格与备注） |
| 大模型 | DeepSeek `deepseek-chat` |
| 文档 / 架构 | Markdown、Mermaid |

## 目录结构

```text
.
├── backend/
│   ├── app/
│   │   ├── api/
│   │   │   ├── __init__.py          # 路由汇总
│   │   │   └── routes/
│   │   │       ├── health.py        # GET /api/health
│   │   │       ├── upload.py        # POST /api/upload
│   │   │       └── task.py          # 任务详情 / 历史列表
│   │   ├── models/
│   │   │   ├── app_meta.py
│   │   │   └── task.py              # Task 表：文件名、路径、状态、结果
│   │   ├── services/
│   │   │   ├── audio_processing.py  # ffmpeg + ASR + DeepSeek 处理逻辑
│   │   │   └── ppt_parser.py        # PPTX 文本提取
│   │   ├── config.py                # 配置、CORS、上传目录
│   │   ├── database.py              # engine / SessionLocal / get_db
│   │   ├── main.py                  # FastAPI 入口、异常处理
│   │   └── uploads/                 # 音频存储目录（内容不入库）
│   ├── requirements.txt
│   └── .env.example
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   ├── ErrorBoundary.tsx    # 全局异常兜底
│   │   │   └── MarkdownView.tsx     # 轻量 Markdown 渲染
│   │   ├── App.tsx                  # 上传、轮询、结果、历史
│   │   ├── index.css
│   │   └── main.tsx
│   ├── .env.example
│   └── package.json
├── docs/
│   ├── system-architecture.md       # 系统架构图（Mermaid）
│   └── task-state-machine.md        # 任务状态流转图（Mermaid）
├── dsh-integration/                 # DSH 插件：把后端封装为 Agent 工具
│   ├── package.json
│   ├── cordis.patch.yml
│   ├── index.js                     # analyze_lecture_audio / ask_ai_teacher
│   ├── lib/backend.js               # FastAPI 适配层
│   └── README.md                    # 加载到 DSH Workspace 的步骤
├── DESIGN.md                        # 架构设计与 DSH Agent Loop 规划
└── README.md
```

## 环境要求

- Windows 10/11（PowerShell）
- Python 3.11+（开发验证版本 3.13）
- Node.js 20+（开发验证版本 24）
- **ffmpeg.exe**（用于音频转码与切片）
- 可访问 DeepSeek 与阿里云百炼的网络环境
- 两个平台的有效 API Key

### ffmpeg 放置方式（任选其一）

1. **推荐**：把 `ffmpeg.exe` 放到 `backend/bin/ffmpeg.exe`，无需配置环境变量，也不需要 `ffprobe`。
2. 或安装 ffmpeg 并加入系统 PATH：

```powershell
winget install --id Gyan.FFmpeg -e
# 或使用 Chocolatey
choco install ffmpeg
```

验证（项目内置方式）：

```powershell
cd C:\Users\zhuoshen\Documents\Trae-CN\temp_20261104_01\backend
.\bin\ffmpeg.exe -version
```

> 后端通过 `subprocess` 直接调用 ffmpeg 的 `segment` 复用器，不使用 pydub，因此不依赖 ffprobe。找不到 ffmpeg 时任务会 `failed` 并提示应放置的路径。

## 快速开始

### 1. 配置后端环境变量

```powershell
cd C:\Users\zhuoshen\Documents\Trae-CN\temp_20261104_01\backend
Copy-Item .env.example .env
notepad .env
```

填写：

```dotenv
DEEPSEEK_API_KEY=sk-你的DeepSeek密钥
DASHSCOPE_API_KEY=sk-你的阿里云百炼密钥
# 可选：覆盖默认视觉模型（默认 qwen3-vl-plus）
# VISION_MODEL=qwen-vl-plus
```

> `.env` 已被 `.gitignore` 忽略，请勿提交到版本库。

### 2. 启动后端（8080 端口）

```powershell
cd C:\Users\zhuoshen\Documents\Trae-CN\temp_20261104_01\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8080
```

若 PowerShell 禁止执行激活脚本，可改用：

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
```

或直接使用虚拟环境内的解释器：

```powershell
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8080
```

启动后可访问：

- 健康检查：<http://127.0.0.1:8080/api/health>
- 接口文档：<http://127.0.0.1:8080/docs>

### 3. 启动前端（5173 端口）

```powershell
cd C:\Users\zhuoshen\Documents\Trae-CN\temp_20261104_01\frontend
npm install
npm run dev
```

打开 <http://localhost:5173> 即可使用工作台。

### 4. 前端自定义后端地址（可选）

前端默认请求 `http://127.0.0.1:8080`。如需修改，在 `frontend/.env` 中写入：

```dotenv
VITE_API_BASE_URL=http://127.0.0.1:8080
```

修改后需重启 Vite。后端 CORS 默认只允许 `http://localhost:4000` / `http://127.0.0.1:4000` 与 `http://localhost:8080` / `http://127.0.0.1:8080`（单端口同源托管无需跨源）；若另行指定前端端口或域名，请通过 `CORS_ORIGINS` 环境变量追加。

## 零服务器公网部署（Render 免费 Docker + 外部免费 PostgreSQL）

仓库根目录已提供多阶段 `Dockerfile`、`.dockerignore`、`render.yaml`（Render Blueprint 一键部署）与本地验证用 `docker-compose.yml`。后端单端口同源托管前端构建产物（`frontend/dist`）与全部 `/api/*` 接口，并通过 `GET /api/health` 提供健康检查，内置可选的 `ACCESS_TOKEN` 公网访问门禁（HMAC-SHA256 派生 `HttpOnly` 会话 Cookie + `Bearer` 兼容 + 单 IP 60 秒防爆破限流）。

### Render 上云与公网安全演示 5 步检查表

1. **建免费持久化 PostgreSQL**：在 Supabase（务必选 **5432 端口 Supavisor Session Pooler**，IPv4 + `?sslmode=require`）或 Neon（原生 IPv4 + `?sslmode=require`）创建免费实例，复制连接串备用。
2. **在 Render 填敏感环境变量与强 `ACCESS_TOKEN`**：进入 Render → **New + → Blueprint** 关联本仓库（自动识别 `render.yaml`），在控制台手动填入全部 `sync: false` 变量：`DATABASE_URL`、`GEMINI_API_KEY`、`DEEPSEEK_API_KEY`、`DASHSCOPE_API_KEY`，并务必配置高强度随机 `ACCESS_TOKEN`（建议 ≥24 位，启用后未授权请求连一次大模型/语音调用都无法触发）。
3. **等待部署绿灯与探活通过**：等待 Docker 构建完成，Render 自动探测 `GET /api/health`（公开白名单）返回 `200 OK` 即上线；访问根路径 `/` 应先看到深色石墨「访问口令」门禁页。
4. **手机输入公网 HTTPS + 口令并“添加到主屏幕”**：在手机浏览器（Safari / Chrome）打开 `https://<你的服务名>.onrender.com`，输入 `ACCESS_TOKEN` 解锁进入工作台，点击浏览器「分享 → 添加到主屏幕」即可像原生 PWA 一样全屏使用（所有 `/api/*` 走 `NetworkOnly` 隔离且自动携带 `HttpOnly; Secure; SameSite=Lax` 会话 Cookie）。
5. **演示后安全收口**：演示完毕可随时点击顶栏或移动端操控区「锁定/退出」清除本机 Cookie；若需吊销全部设备会话，在 Render 控制台轮换 `ACCESS_TOKEN` 环境变量即可令旧会话立即失效（使用本地临时隧道时请按 `Ctrl+C` 关闭隧道）。

### 第 1 步：准备外部免费持久化 PostgreSQL

Render 免费 Docker 容器在休眠或重新部署时会清空本地临时磁盘，因此**必须**绑定外部持久化 PostgreSQL（不可依赖容器内 SQLite）。

- **方案 A：Supabase PostgreSQL（必看避坑）**
  - 在 Supabase 项目进入 **Connect → Connection Pooler**，**务必复制 Supavisor Session Pooler（端口 `5432`，IPv4，附带 `?sslmode=require`）** 连接串，形如：
    ```text
    postgresql://postgres.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require
    ```
  - **为什么不能用 Direct Connection（直连）？** Render 免费容器当前**不支持出站 IPv6**，而 Supabase 默认直连域名仅解析 IPv6，会直接报错 `Network is unreachable`。
  - **为什么不能用端口 `6543`（Transaction Pooler）？** `6543` 事务池模式不支持预编译语句与会话级状态，会与 SQLAlchemy 连接池冲突；**必须使用 `5432` Session Pooler**。
- **方案 B：Neon PostgreSQL（零坑备选）**
  - 注册 [Neon](https://neon.tech) 免费实例，默认提供 IPv4 公网连接串且自带 `?sslmode=require`，复制即可直接使用，无需额外切换端口：
    ```text
    postgresql://<user>:<password>@<endpoint>.neon.tech/<dbname>?sslmode=require
    ```

> 后端 `backend/app/config.py` 会自动将 `postgres://` 与 `postgresql://` 规范化为 `postgresql+psycopg2://`，并 100% 原样保留 `?sslmode=require` 等查询参数。

### 第 2 步：在 Render 使用 Blueprint 一键部署

1. 将代码推送到 GitHub / GitLab 仓库。
2. 登录 [Render](https://render.com) → 点击 **New + → Blueprint** → 关联本仓库，Render 会自动读取根目录 [`render.yaml`](./render.yaml)。
3. 在创建页面手动填入标记为 `sync: false` 的敏感环境变量（绝不要写入仓库文件）：
   - `DATABASE_URL`：第 1 步获取的外部 PostgreSQL 连接串（必须包含 `?sslmode=require`）
   - `GEMINI_API_KEY`：Google Gemini API Key（占位填写你自己的真实 Key）
   - `DEEPSEEK_API_KEY`：DeepSeek API Key
   - `DASHSCOPE_API_KEY`：阿里云百炼 DashScope API Key（用于 ASR / TTS / 视觉兜底）
   - `ACCESS_TOKEN`：公网访问门禁口令（强烈建议设置 ≥24 位随机高强度口令；留空则免密开放，仅限本地开发）
   - `CORS_ORIGINS`（可选）：单端口同源访问可留空；若前后端分离部署再填写前端完整域名
4. `render.yaml` 与 `Dockerfile` 已内置 512 MB 免费容器防 OOM 护栏，无需手动调整：
   - 镜像启动命令锁死单进程 `--workers 1`，动态绑定 `$PORT`；
   - `ASR_MAX_WORKERS=2` 限制长音频并发转写内存峰值；
   - `MAX_UPLOAD_MB=85` 限制单次非分片请求体积（安全低于云代理 100 MB 红线），页面上传默认走 4 MB 分片流式落盘；
   - `healthCheckPath: /api/health` 自动完成存活探活。
5. 构建完成后访问 `https://<你的服务名>.onrender.com/api/health` 返回 `{"status":"ok",...}`，访问根路径 `/` 即可打开完整前端工作台。

### 第 3 步：本地 Docker 模拟验证（可选）

若本机已安装并启动 Docker Desktop，可在仓库根目录用 512 MB 内存上限本地模拟 Render 容器环境：

```powershell
# 如需经宿主机代理访问外部模型，先在当前 PowerShell 窗口设置代理变量（不写入仓库）
# $env:HTTP_PROXY="http://host.docker.internal:7890"
# $env:HTTPS_PROXY="http://host.docker.internal:7890"
# $env:NO_PROXY="localhost,127.0.0.1,.aliyuncs.com"

docker compose up --build
```

启动后访问 `http://127.0.0.1:8080` 与 `http://127.0.0.1:8080/api/health` 即可验证。

### 临时备选：Cloudflare Tunnel 本机公网穿透

若仅需临时在手机或外部设备访问本机运行的工作台，可先构建前端并在本机单端口启动后端：

```powershell
cd frontend
npm.cmd run build
cd ..\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8080
```

随后在另一终端使用已安装的 `cloudflared` 建立临时隧道：

```powershell
cloudflared tunnel --url http://127.0.0.1:8080
```

> **安全提示**：使用 Cloudflare Tunnel 暴露本机端口前，请先在当前终端设置高强度 `$env:ACCESS_TOKEN="你的高强度口令"` 再启动 Uvicorn，避免未授权访问消耗付费 API 额度；临时演示结束后请立即按 `Ctrl+C` 关闭隧道，或点击界面「锁定」并轮换 `ACCESS_TOKEN`。

## API 一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查（始终公开，供 Render 探活），返回 `{"status":"ok",...}` |
| GET | `/api/auth/status` | 查询是否启用 `ACCESS_TOKEN` 门禁及当前会话是否已认证 |
| POST | `/api/auth/login` | 校验 `ACCESS_TOKEN` 并签发 `HMAC-SHA256` 派生 `HttpOnly` 会话 Cookie（单 IP 60 秒连错 >10 次返 429） |
| POST | `/api/auth/logout` | 清除会话 Cookie，立即锁定工作台 |
| POST | `/api/upload_ppt` | 上传 `.pptx`，提取文字并创建任务，返回 `task_id` |
| POST | `/api/upload` | 上传一个或多个音频，字段 `files`、可选 `subject`、可选 `task_id`，返回合并任务 |
| POST | `/api/upload/chunk/init` | 初始化分片上传会话，返回 `upload_id`、服务端分片大小与总分片数 |
| POST | `/api/upload/chunk/{upload_id}/part/{index}` | 接收单个二进制分片，支持覆盖重试 |
| POST | `/api/upload/chunk/{upload_id}/complete` | 校验分片完整性并合并为最终文件 |
| POST | `/api/upload/finalize` | 用已完成的分片会话创建音频任务，立即返回并启动后台预处理 |
| POST | `/api/upload_ppt/finalize` | 用已完成的分片会话解析 PPT 并创建占位任务 |
| POST | `/api/upload_images/finalize` | 用已完成的分片会话调用视觉模型，生成 `image_context` 并关联到任务 |
| POST | `/api/chat` | 智能助手对话；接收 `message`、`subject`、可选 `note_context`，返回 `reply` |
| POST | `/api/companion_chat` | 伴读小助手：接收问题、当前讲解上下文与历史，返回 `action`（`answer` / `escalate`）、`reply`、`focus` |
| POST | `/api/teacher_remedial` | 主讲补救讲解：伴读举手后按学生问题与薄弱点生成新的 `speech_intro`、`html_code`、`animation_trigger` |
| POST | `/api/quiz_remedial` | 错题补救讲解：答错后由主讲老师用更耐心、更拆解的方式生成新的动态板书 |
| GET | `/api/favorites` | 返回全部板书收藏快照，供「我的收藏」回放 |
| POST | `/api/tasks/{task_id}/favorites` | 收藏当前板书 HTML、动画触发器与口播；`task_id=0` 兼容演示数据 |
| DELETE | `/api/favorites/{favorite_id}` | 删除一条板书收藏 |
| POST | `/api/tasks/{task_id}/wrong_questions` | 记录一道错题，供后续课件生成时注入个性化薄弱点 |
| POST | `/api/ask_teacher` | 举手打断答疑；接收 `user_question`、`context`、`subject`，返回 `intent`（`pause` / `slow_down` / `question`）与现场生成的口语 `answer` |
| POST | `/api/explain_again` | 没听懂重讲；接收 `board_content`、`step_speech`、`subject`，返回换过比喻的 `explanation` |
| POST | `/api/quiz_feedback` | 随堂小测反馈；接收题目、选项、正确答案、学生选择与 `kind`（`correct` / `wrong` / `guess`），返回即兴点评 `reply` |
| POST | `/api/teacher_cue` | 现场串场语；接收 `event`（`interrupt` / `resume`）、`context`、`subject`，返回每次不同的短句 `text` |
| POST | `/api/tts` | CosyVoice 语音合成，接收 `text`、可选 `voice`、可选 `speed`（0.5~2.0，映射为原生 `speech_rate`），返回 `audio/wav` 音频流 |
| GET | `/api/tts/info` | 返回当前 TTS 模型、音色与显示名 |
| GET | `/api/mock_task` | 免上传测试数据，直接返回 `mock_data.json` 且状态为 `completed` |
| GET | `/api/task/{task_id}` | 查询单个任务，包含 `status`、`progress`、`status_message`、`result` 与 `storyboard` |
| GET | `/api/tasks?limit=20` | 按时间倒序返回最近任务，供历史记录使用 |

提交顺序：

```text
可选：POST /api/upload_ppt（返回 task_id）
  → POST /api/upload（files + 可选 task_id）
  → 后端自动识别科目并异步处理
```

上传成功响应示例：

```json
{
  "task_id": 7,
  "filename": "lecture.mp3 等 2 个文件",
  "status": "pending",
  "file_count": 2
}
```

任务完成响应示例：

```json
{
  "task_id": 7,
  "filename": "lecture.mp3 等 2 个文件",
  "status": "completed",
  "result": "# 微积分核心概念\n\n## 一、导数\n- ..."
}
```

## 处理流程

```text
可选：上传 .pptx，python-pptx 提取文字并创建任务，返回 task_id
  → 上传一个或多个音频（files + 可选 task_id）
  → 逐个校验格式与大小
  → 时间戳 + 序号重命名并保存到 app/uploads
  → 写入/更新单条 Task(status=pending)，保存 filepaths、ppt_context
  → 立即返回 task_id
  → BackgroundTasks 执行合并处理
       → 依次处理每个音频：subprocess 调用 ffmpeg.exe 转码并切片
       → 输出 16kHz / 单声道 / 16bit 的 chunk_000.wav、chunk_001.wav ...
       → ThreadPoolExecutor 并发（默认 8）调用 paraformer-v2 离线识别
       → 单个音频/切片失败时记录日志并跳过
       → 按上传顺序拼接为 final_transcribed_text
       → DeepSeek 自动识别课程科目
       → 按 subject + ppt_context + 录音文本动态拼接 Prompt
       → DeepSeek 一次性生成 Markdown 学科复习笔记
       → DeepSeek 生成「讲概念 → 出例题 → 分步推导」分镜脚本
       → 每段输出 speech_intro + html_code + animation_trigger
       → 写入 Task.status/result
  → 前端每 2 秒轮询任务状态
  → completed 展示结果；failed 展示红色错误
```

详细设计见 [DESIGN.md](./DESIGN.md)，图示见 [docs/system-architecture.md](./docs/system-architecture.md) 与 [docs/task-state-machine.md](./docs/task-state-machine.md)。

## 已知限制

- 课程名称由后端自动识别（PPT 优先，其次录音转写），失败时回退为「通用课程」；不同学科会生成不同口吻与结构侧重的笔记。
- PPT 仅支持 `.pptx`，只提取文本框、表格与备注中的文字，不解析图片内容。
- PPT 上传会先创建一条 `pending` 任务；若之后未继续上传音频，该任务会停留在历史列表中。
- 一次可上传多个音频，后端只创建一条 Task 记录，按上传顺序合并处理与结果。
- 单个音频或切片识别失败会被跳过并记录日志；只有所有音频都无有效文本时才判定任务失败。
- ASR 并发数由 `ASR_MAX_WORKERS` 控制，默认 4；过高可能触发 DashScope 限流。
- 大于 500MB 的非 MP3 文件会提示先转 MP3，因为 WAV / M4A 解码与切片更慢。
- 长音频由 ffmpeg 按 5 分钟切片；切片保存在临时目录，任务结束后自动清理。
- 后端不使用 pydub，也不需要 ffprobe；只需 `backend/bin/ffmpeg.exe`（或 PATH 中的 ffmpeg）。
- 后台任务使用 FastAPI `BackgroundTasks`，服务重启会中断正在处理的任务，任务状态可能停留在 `pending`。
- 直播讲解使用 CosyVoice 真实合成，依赖 `DASHSCOPE_API_KEY` 与对应音色权限；模型与音色在代码中固定为 `cosyvoice-v3-flash` / `longanhuan_v3`，请求里传入其他音色会被忽略。
- 服务不会再回退到 `cosyvoice-v2` / `longxiaochun_v2`，避免模型与音色不匹配触发 418。
- 合成前会经 `clean_text_for_tts()` 清洗：剔除 `$$...$$` / `$...$` LaTeX、代码块、Markdown 标记，并丢弃纯 `--`、纯符号和清洗后无文字的行；如果清洗后为空或极短，后端返回 `204`，前端直接显示文字、不再调用 TTS，避免 418 中断课堂。
- 前端使用 react-markdown + remark-gfm + remark-math + rehype-katex 渲染正文与板书，`$...$` / `$$...$$` 会显示为数学公式，GFM 表格会渲染为真正的 HTML 表格。
- 举手打断依赖浏览器 `webkitSpeechRecognition`，需在 `localhost` 或 HTTPS 环境运行并允许麦克风权限，Chrome / Edge 体验最佳。
- 「生成讲解视频」按钮为 Seedance 类接口预留位，当前禁用。
- 默认本地开发（`ACCESS_TOKEN` 留空）免密直通；公网部署请务必配置高强度 `ACCESS_TOKEN` 启用单人访问口令门禁与防爆破限流。
- SQLite 适合单机演示；多实例部署需改用 PostgreSQL 等数据库。
- 历史记录接口保留最近任务，默认 20 条，可通过 `limit` 调整（最大 100）。

## 故障排查

| 现象 | 排查方向 |
|---|---|
| 页面提示「后端服务连接失败」 | 确认后端已启动在 8080，且前端 API 基址一致 |
| 浏览器控制台出现 CORS 错误 | 检查 `backend/app/config.py` 中 `CORS_ORIGINS` 是否包含当前前端地址 |
| 任务状态为 `failed` | 查看红色错误详情，并在后端日志中检索 `[AUDIO]` / `[ASR]` / `[TASK` / `处理失败` |
| 大文件上传返回 413 | 后端默认单文件上限 1.5GB，可用 `MAX_UPLOAD_SIZE_MB` 调整；若经过 Nginx，需同步设置 `client_max_body_size` |
| 提示「未找到 ffmpeg.exe」 | 将 ffmpeg.exe 放到 `backend/bin/ffmpeg.exe`，或把 ffmpeg 加入 PATH 后重启后端 |
| 修改 `.env` 后未生效 | `dotenv` 在启动时加载，需要重启后端 |
| 端口被占用 | 更换 `--port` 或关闭占用进程，并同步修改前端 API 基址 |

## 文档索引

- [DESIGN.md](./DESIGN.md) — 架构选型、技术决策与 DSH Agent Loop 演进方案
- [dsh-integration/README.md](./dsh-integration/README.md) — DSH 插件安装与工具调用说明
- [docs/system-architecture.md](./docs/system-architecture.md) — 系统架构图
- [docs/task-state-machine.md](./docs/task-state-machine.md) — 任务状态流转图
