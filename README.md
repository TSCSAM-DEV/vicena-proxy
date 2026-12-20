# Vicena Bridge

<p align="center">
  <a href="https://t.me/tscsam">Telegram Channel: @tscsam</a> ·
  <a href="https://youtube.com/@tscsam">YouTube Channel: @tscsam</a>
</p>

<p align="center">
  <b>برای حمایت از ما و اطلاع از پروژه‌های جدید، بروزرسانی‌ها و مدل‌های رایگان، در کانال‌های بالا عضو شوید.</b>
</p>

---

## فارسی

پروکسی محلی و پرسرعت Vicena هسته‌ای که حساب Vicena را به یک API استاندارد سازگار با OpenAI و Anthropic تبدیل می‌کند. هر هارنس یا کلاینتی مانند ZCode، Claude Code، Cursor، Cline، Roo Code، OpenCode، Aider، Codex CLI یا Open WebUI می‌تواند بدون هیچ تنظیم خاصی از آن استفاده کند.

### پیش‌نیازها

- Node.js نسخه ۲۰ یا بالاتر
- بدون نیاز به نصب بسته اضافی، بدون بیلد فرانت‌اند
- سازگار با ویندوز ۱۰ و ۱۱، لینوکس و macOS

### اجرای سریع

#### لینوکس

روی فایل زیر کلیک راست کنید و «اجرای در ترمینال» را بزنید، یا در ترمینال دستور زیر را اجرا کنید

```bash
./Start-Linux.sh
```

#### ویندوز

روی فایل زیر دوبار کلیک کنید

```
Start-Windows.bat
```

#### اجرای دستی

در پوشه اصلی پروژه دستور زیر را اجرا کنید

```bash
node src/server.js
```

سپس پنل مدیریت را در مرورگر باز کنید

```
http://127.0.0.1:8788
```

در برگه Accounts اکانت Vicena خود را اضافه کنید. اطلاعات اکانت به صورت خودکار بارگذاری می‌شود.

### اتصال هارنس‌ها

آدرس پایه OpenAI

```
http://127.0.0.1:8788/v1
```

آدرس پایه Anthropic

```
http://127.0.0.1:8788
```

کلید خروجی پروکسی را از برگه API Tokens بردارید و در سرویس مورد نظر قرار دهید.

اختصاص متغیرهای محیطی برای ZCode

```bash
export OPENAI_BASE_URL=http://127.0.0.1:8788/v1
export OPENAI_API_KEY=vp_xxxxxxxx
export OPENAI_MODEL=openai/gpt-6.3-astra
```

اختصاص متغیرهای محیطی برای Claude Code

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8788
export ANTHROPIC_API_KEY=vp_xxxxxxxx
export ANTHROPIC_MODEL=anthropic/claude-opus-5.5
claude
```

در پنل، برگه Connect همه کدهای اتصال را با انتخاب مدل و توکن به صورت خودکار تولید می‌کند و دکمه کپی دارد.

### اندپوینت‌ها

| متد | مسیر | توضیح |
|---|---|---|
| POST | `/v1/chat/completions` | OpenAI Chat Completions، استریم و غیراستریم |
| POST | `/v1/messages` | Anthropic Messages، چرخه کامل SSE |
| POST | `/v1/messages/count_tokens` | شمارش توکن ورودی |
| POST | `/v1/responses` | OpenAI Responses API |
| GET | `/v1/models` | لیست مدل‌ها همراه با وضعیت دسترسی |
| GET | `/health` | سلامت سرویس و آمار |

### قابلیت‌ها

- موتور چنداکانتی با فالبک خودکار در صورت لیمیت، اتمام ظرفیت یا مسدود شدن
- نمایش اعتبار و طرح هر اکانت و بروزرسانی خودکار هر پنج دقیقه
- اعمال قفل مدل بر اساس طرح اکانت تا مدل‌های غیرمجاز تست نشوند
- مدیریت توکن خروجی با ساخت، چرخش، غیرفعال‌سازی و حذف
- پشتیبانی از Tools، Thinking، Vision، فشرده‌سازی کانتکست و ساب‌ایجنت‌ها
- پنل وب سبک با تم روشن و امکان تغییر به تم تیره

### تنظیمات محیطی

| نام | پیش‌فرض | توضیح |
|---|---|---|
| `VICENA_PORT` | `8788` | پورت سرور |
| `VICENA_HOST` | `127.0.0.1` | آدرس شنود |
| `VICENA_DATA_DIR` | `~/.vicena-bridge` | مسیر ذخیره داده |
| `VICENA_LOOPBACK_AUTH` | `0` | الزام کلید حتی روی لوکال‌هاست |
| `REASONING_FORMAT` | `field` | حالت خروجی استدلال |
| `VICENA_ACCOUNT_REFRESH_MS` | `300000` | بازه بروزرسانی اکانت‌ها |

### ماتریس قابلیت

جزئیات کشف شده از سایت مبدا در مسیر زیر آمده است

```
docs/capability-matrix.md
```

---

## English

Vicena Bridge is a local, high-performance bridge that turns a Vicena account into a standard OpenAI and Anthropic compatible API. Any harness such as ZCode, Claude Code, Cursor, Cline, Roo Code, OpenCode, Aider, Codex CLI or Open WebUI can use it without any special configuration.

### Prerequisites

- Node.js 20 or newer
- No extra packages, no frontend build step
- Works on Windows 10/11, Linux and macOS

### Quick start

#### Linux

Run the launcher

```bash
./Start-Linux.sh
```

#### Windows

Double click

```
Start-Windows.bat
```

#### Manual

Run from the project root

```bash
node src/server.js
```

Then open the panel

```
http://127.0.0.1:8788
```

Add your Vicena account in the Accounts tab. Its details load automatically.

### Connect a harness

OpenAI base URL

```
http://127.0.0.1:8788/v1
```

Anthropic base URL

```
http://127.0.0.1:8788
```

Get a proxy key from the API Tokens tab and set it in your tool.

ZCode environment

```bash
export OPENAI_BASE_URL=http://127.0.0.1:8788/v1
export OPENAI_API_KEY=vp_xxxxxxxx
export OPENAI_MODEL=openai/gpt-6.3-astra
```

Claude Code environment

```bash
export ANTHROPIC_BASE_URL=http://127.0.0.1:8788
export ANTHROPIC_API_KEY=vp_xxxxxxxx
export ANTHROPIC_MODEL=anthropic/claude-opus-5.5
claude
```

The Connect tab in the panel generates every snippet with the selected model and token, with one-click copy.

### Endpoints

| Method | Path | Description |
|---|---|---|
| POST | `/v1/chat/completions` | OpenAI Chat Completions, stream and non-stream |
| POST | `/v1/messages` | Anthropic Messages, full SSE cycle |
| POST | `/v1/messages/count_tokens` | Input token counting |
| POST | `/v1/responses` | OpenAI Responses API |
| GET | `/v1/models` | Model list with access status |
| GET | `/health` | Health and stats |

### Features

- Multi-account engine with automatic failover on rate limit, exhaustion or block
- Account credits and plan shown per account, refreshed every five minutes
- Plan gating so locked models are never tested by mistake
- Outbound token manager with create, rotate, disable and delete
- Tools, Thinking, Vision, context compaction and parallel sub-agents
- Lightweight web panel with light theme and dark toggle

### Environment

| Name | Default | Description |
|---|---|---|
| `VICENA_PORT` | `8788` | Server port |
| `VICENA_HOST` | `127.0.0.1` | Bind address |
| `VICENA_DATA_DIR` | `~/.vicena-bridge` | Data directory |
| `VICENA_LOOPBACK_AUTH` | `0` | Require key on localhost too |
| `REASONING_FORMAT` | `field` | Reasoning output format |
| `VICENA_ACCOUNT_REFRESH_MS` | `300000` | Account refresh interval |

### Capability matrix

Discovered upstream facts are in

```
docs/capability-matrix.md
```

## License

MIT
