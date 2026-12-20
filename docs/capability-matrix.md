# Vicena capability matrix — discovered 2026-12-20

Discovered by fetching the live SvelteKit bundles at `https://vicena.ai/agent` and by sending short authorized probe requests to the account API.

## Upstream protocol facts

- API base: `https://vicena.ai/api`
- Login: `POST /auth/login` with `{ email, password }` → JWT ( bearer, long lifetime )
- Model list: `GET /models` ( public, 4 models at discovery time )
- Credits: `GET /computation/credits` ( protected reserve, debt, cycle start, EUR balance )
- Chat: `POST /chats` → chat id; `POST /chats/{id}/prompts` → `{ admitted }`
- Stream: `GET /chats/{id}/events?after=N` → SSE frames `data: {json}`
- Event types observed: `opened`, `running_sessions`, `appended`, `live`, `ended`
- Live delta kinds: `text`, `tool_input`; activity kinds: `thinking`, `writing`, `tool`
- Usage arrives in an `appended` event of type `response` with real input/output/cached/reasoning tokens and `cost_usd`
- Every request runs in a temporary chat; `continue_when_done` can keep generating, and the bridge cancels the chat at the end
- Cleanup: `DELETE /chats/{id}` and `POST /chats/{id}/stop`
- Files: `POST /computer/files/upload?dir=...` ( multipart ) for vision input

## Capability matrix

| Capability | Upstream | Bridge |
|---|---|---|
| Model catalogue | Native | Pass through with capability metadata |
| Token auth | Native JWT login | Per-account auto login and refresh |
| Credits and quota | Native | Accounts panel, KPI, progress bar |
| Rate limit and reset | Native cooldown state | Per-account and per-model cooldown, failover |
| SSE text streaming | Native, token deltas | OpenAI / Anthropic / Responses SSE |
| Reasoning effort | Native selection | `reasoning_effort` / Anthropic `thinking` mapped |
| Reasoning text deltas | Not exposed ( activity markers only ) | Emulated `<<THINK>>` tag parser, field or tag output |
| Tools / tool_choice | Native as request params | Schema preserved; instruction wrapper added |
| Parallel tool calls | Native via Code Mode | Emulated via `<<TOOL>>` tags with stable ids |
| Tool results | Native via prompts | `role: tool` / `tool_result` flattened into prompt |
| Vision | Native via file upload | `image_url` / Anthropic `image` blocks accepted |
| Usage | Native on `response` event | Real when present, local estimate otherwise |
| Stateless requests | Not native ( chat threads ) | Temporary chat per request, deleted afterwards |
| `count_tokens` | No endpoint found | Local estimate |
| Prompt cache | Not native | Parsed and ignored |
| `response_format` | Native | Pass through |
| `stream: false` | Not native ( SSE only ) | Buffered into standard JSON response |

## Native vs emulated summary

**Native:** model list, JWT login, credits, real usage, SSE text deltas, reasoning selection, tools as request parameters, file/vision input, response format, seed.

**Emulated:** stateless isolation, standard tool call events, reasoning text, `stream: false`, `count_tokens`, usage fallback.

**Not supported natively:** Anthropic prompt caching, exact token counting for arbitrary payloads, direct user-visible reasoning text.
