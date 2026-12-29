// SawU | Authors: 小时 & 林然 (Rain) | 版权所有，禁止未经授权随意二改、二传、抹除署名或用于商业用途
import { createCipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.SAWU_DATA_DIR || process.env.CALL_DATA_DIR || join(__dirname, "data");
const ROOMS_DIR = join(DATA_DIR, "rooms");
const PUBLIC_DIR = join(__dirname, "public");
const LEGACY_STATE_PATH = join(DATA_DIR, "state.json");
const ENV_PATH = join(__dirname, ".env");
const PORT = Number(process.env.PORT || 8796);
const HOST = process.env.HOST || "0.0.0.0";

function loadEnvFile() {
  if (!existsSync(ENV_PATH)) return;
  for (const line of readFileSync(ENV_PATH, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#") || !t.includes("=")) continue;
    const idx = t.indexOf("=");
    const k = t.slice(0, idx).trim();
    const v = t.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
    if (!(k in process.env)) process.env[k] = v;
  }
}
loadEnvFile();

if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
if (!existsSync(ROOMS_DIR)) mkdirSync(ROOMS_DIR, { recursive: true, mode: 0o700 });

const CFG = {
  mcpToken: process.env.MCP_TOKEN || randomBytes(24).toString("hex"),
  defaultRoom: process.env.DEFAULT_ROOM || "default",
  defaultConnectMode: process.env.DEFAULT_CONNECT_MODE || "direct",
  wakeRoom: process.env.WAKE_ROOM || "",
  publicMcpEnabled: process.env.PUBLIC_MCP_ENABLED !== "false",
  sfUrl: process.env.SILICONFLOW_URL || "https://api.siliconflow.cn/v1/audio/transcriptions",
  sfKey: process.env.SILICONFLOW_KEY || "",
  mmUrl: process.env.MINIMAX_URL || "https://api.minimaxi.com/v1/t2a_v2",
  mmKey: process.env.MINIMAX_KEY || "",
  mmVoice: process.env.MINIMAX_VOICE_ID || "",
  mlUrl: process.env.MOSSLAND_URL || "https://api.mosi.cn/v1/audio/speech",
  mlKey: process.env.MOSSLAND_KEY || "",
  mlVoice: process.env.MOSSLAND_VOICE_ID || "",
  llmUrl: process.env.LLM_URL || "",
  llmKey: process.env.LLM_KEY || "",
  llmModel: process.env.LLM_MODEL || "gemini-2.5-flash",
  bundlePath: process.env.ARU_WAKE_BUNDLE || "",
  webhookUrl: process.env.WEBHOOK_URL || "",
  aruHostUrl: (process.env.ARU_HOST_URL || "http://127.0.0.1:8787").replace(/\/+$/, ""),
  aruDeviceToken: process.env.ARU_DEVICE_TOKEN || "",
  aruCollaboratorId: process.env.ARU_COLLABORATOR_ID || "",
  aruRainRoom: process.env.ARU_RAIN_ROOM || process.env.DEFAULT_ROOM || "default",
  aruSaveSummaries: process.env.ARU_SAVE_SUMMARIES_TO_COGNITION !== "false",
  aruPollMs: Math.max(100, Number(process.env.ARU_POLL_MS || 150)),
  aruTimeoutMs: Math.max(10000, Number(process.env.ARU_TIMEOUT_MS || 120000)),
};

function sanitizeRoomId(raw) {
  const cleaned = String(raw || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  return cleaned || CFG.defaultRoom || "default";
}

function getRoomId(req, url, body) {
  const raw = url.searchParams.get("room")
    || req.headers["x-sawu-room"]
    || (body && body.room)
    || CFG.defaultRoom;
  return sanitizeRoomId(raw);
}

function roomStatePath(roomId) {
  return join(ROOMS_DIR, `${sanitizeRoomId(roomId)}.json`);
}

function canWakeForRoom(roomId) {
  if (!CFG.bundlePath || !existsSync(CFG.bundlePath)) return false;
  if (!CFG.wakeRoom) return false;
  return sanitizeRoomId(roomId) === sanitizeRoomId(CFG.wakeRoom);
}

function allowServerFallback(roomId) {
  return !!CFG.wakeRoom && sanitizeRoomId(roomId) === sanitizeRoomId(CFG.wakeRoom);
}

function isOwnerRoom(roomId) {
  return allowServerFallback(roomId);
}

function roomAccessTokenFor(roomId) {
  const rid = sanitizeRoomId(roomId);
  return "sw_" + createHmac("sha256", CFG.mcpToken).update(rid).digest("hex").slice(0, 36);
}

function genRoomToken() {
  return "sw_" + randomBytes(18).toString("hex");
}

function cleanApiConfig(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    llmUrl: String(r.llmUrl || "").trim().replace(/\/+$/, ""),
    llmModel: String(r.llmModel || "").trim(),
    llmKey: String(r.llmKey || "").trim(),
    sttKey: String(r.sttKey || "").trim(),
    ttsUrl: String(r.ttsUrl || "").trim().replace(/\/+$/, ""),
    ttsModel: String(r.ttsModel || "").trim(),
    ttsKey: String(r.ttsKey || "").trim(),
    ttsVoice: String(r.ttsVoice || "").trim()
  };
}

function defaultState(roomId = CFG.defaultRoom) {
  return {
    mcpToken: genRoomToken(),
    profile: {
      otherName: "对方",
      meName: "我",
      subtitle: "点击发起语音或视频通话"
    },
    ava: { id: "mono_default", custom: "", scale: 100, x: 0, y: 0 },
    selfAva: { custom: "", scale: 100, x: 0, y: 0 },
    prefs: {
      showName: true,
      showEmo: true,
      mirrorSelf: true,
      faceCap: true,
      subtitles: true,
      companion: true,
      vad: true,
      voxlock: false,
      autoSync: true,
      ringMode: "facetime",
      ringCustomName: "",
      sttProvider: "siliconflow",
      llmProvider: "default",
      ttsProvider: "minimax",
      frameRate: "2s",
      connectMode: canWakeForRoom(roomId) ? "aru_mcp" : CFG.defaultConnectMode
    },
    apiConfig: cleanApiConfig({}),
    theme: { wpPreset: "none", wpImg: "", wpBlur: 0, wpDim: 18, ink: "#111113", btnBg: "#111113", btnFg: "#ffffff" },
    records: []
  };
}

function loadState(roomId = CFG.defaultRoom) {
  const rid = sanitizeRoomId(roomId);
  const def = defaultState(rid);
  if (!isOwnerRoom(rid)) {
    def.mcpToken = roomAccessTokenFor(rid);
    return def;
  }
  const p = roomStatePath(rid);
  const srcPath = existsSync(p) ? p : ((rid === "default" && existsSync(LEGACY_STATE_PATH)) ? LEGACY_STATE_PATH : "");
  if (!srcPath) return def;
  try {
    const raw = JSON.parse(readFileSync(srcPath, "utf8"));
    const st = {
      mcpToken: String(raw.mcpToken || "").trim() || genRoomToken(),
      profile: Object.assign(def.profile, raw.profile || {}),
      ava: Object.assign(def.ava, raw.ava || {}),
      selfAva: Object.assign(def.selfAva, raw.selfAva || {}),
      prefs: Object.assign(def.prefs, raw.prefs || {}),
      apiConfig: cleanApiConfig(raw.apiConfig || {}),
      theme: Object.assign(def.theme, raw.theme || {}),
      records: Array.isArray(raw.records) ? raw.records : def.records
    };
    if (!raw.mcpToken && existsSync(p)) {
      try { writeFileSync(p, JSON.stringify(st, null, 2)); } catch {}
    }
    return st;
  } catch {
    return def;
  }
}

function saveState(st, roomId = CFG.defaultRoom) {
  const rid = sanitizeRoomId(roomId);
  if (!isOwnerRoom(rid)) return;
  if (!st.mcpToken) st.mcpToken = genRoomToken();
  writeFileSync(roomStatePath(rid), JSON.stringify(st, null, 2));
}

const roomLives = new Map();

function getLive(roomId = CFG.defaultRoom) {
  const rid = sanitizeRoomId(roomId);
  let r = roomLives.get(rid);
  if (!r) {
    r = {
      roomId: rid,
      sseClients: new Set(),
      inCall: false,
      callType: "video",
      companion: false,
      startedAt: 0,
      lastHeartbeatAt: 0,
      faceEmo: "平静",
      userEmo: "平静",
      broEmo: "温和",
      latestImageBase64: "",
      latestImageAt: 0,
      tr: [],
      pendingTurns: [],
      recentReplies: [],
      ephemeralApiConfig: null,
      ephemeralTtsProvider: ""
    };
    roomLives.set(rid, r);
  }
  return r;
}

function listKnownRooms() {
  const set = new Set(roomLives.keys());
  try {
    for (const f of readdirSync(ROOMS_DIR)) {
      if (f.endsWith(".json")) set.add(f.slice(0, -5));
    }
  } catch {}
  return Array.from(set);
}

function resolveMcpRoom(explicitRoom) {
  if (explicitRoom) return sanitizeRoomId(explicitRoom);
  if (CFG.wakeRoom) {
    const wr = sanitizeRoomId(CFG.wakeRoom);
    const wlv = roomLives.get(wr);
    if (wlv && (wlv.pendingTurns.some(isPendingTurn) || wlv.inCall || wlv.sseClients.size > 0)) return wr;
    for (const [rid, lv] of roomLives.entries()) {
      if (lv.pendingTurns.some(isPendingTurn)) return rid;
    }
    return wr;
  }
  let fallbackOnline = "";
  let fallbackInCall = "";
  for (const [rid, lv] of roomLives.entries()) {
    if (lv.pendingTurns.some(isPendingTurn)) return rid;
    if (lv.inCall && !fallbackInCall) fallbackInCall = rid;
    if (lv.sseClients.size > 0 && !fallbackOnline) fallbackOnline = rid;
  }
  return fallbackInCall || fallbackOnline || sanitizeRoomId(CFG.defaultRoom);
}

function broadcastEvent(roomId, event) {
  const lv = getLive(roomId);
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of lv.sseClients) {
    try { res.write(data); } catch {}
  }
}

function isPendingTurn(turn) { return !!turn && !turn.answered && turn.status !== "cancelled" && turn.status !== "expired"; }
function pushPendingTurn(roomId, turn) {
  const lv = getLive(roomId);
  turn.status = turn.status || "queued";
  lv.pendingTurns.push(turn);
  if (lv.pendingTurns.length > 30) lv.pendingTurns = lv.pendingTurns.slice(-30);
}

function safeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (!ba.length || ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

function authenticateMcp(req, url) {
  const auth = String(req.headers.authorization || "");
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const qToken = String(url.searchParams.get("token") || "").trim();
  const token = bearer || qToken;
  if (!token) return null;
  if (CFG.mcpToken && safeEqualStr(token, CFG.mcpToken)) {
    return { role: "admin", lockedRoom: "" };
  }
  const qRoom = url.searchParams.get("room") ? sanitizeRoomId(url.searchParams.get("room")) : "";
  if (qRoom) {
    if (!CFG.publicMcpEnabled && !isOwnerRoom(qRoom)) return null;
    const st = loadState(qRoom);
    if (st.mcpToken && safeEqualStr(token, st.mcpToken)) {
      return { role: "room", lockedRoom: qRoom };
    }
    return null;
  }
  for (const rid of listKnownRooms()) {
    if (!CFG.publicMcpEnabled && !isOwnerRoom(rid)) continue;
    const st = loadState(rid);
    if (st.mcpToken && safeEqualStr(token, st.mcpToken)) {
      return { role: "room", lockedRoom: rid };
    }
  }
  return null;
}

function normalizeChatUrl(rawUrl) {
  const u = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!u) return "";
  return u.endsWith("/chat/completions") ? u : `${u}/chat/completions`;
}

async function postJsonAny(urlStr, headers, bodyObj, timeoutMs = 25000) {
  const r = await fetch(urlStr, {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/json" }, headers),
    body: JSON.stringify(bodyObj),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const raw = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${raw.slice(0, 260)}`);
  try { return JSON.parse(raw); } catch { throw new Error("Invalid JSON: " + raw.slice(0, 200)); }
}

const rainConversationByRoom = new Map();
const rainActiveRooms = new Set();
function rainHeaders(extra = {}) {
  if (!CFG.aruDeviceToken) throw new Error("未配置 ARU_DEVICE_TOKEN");
  return Object.assign({ Authorization: `Bearer ${CFG.aruDeviceToken}` }, extra);
}
async function aruRequest(path, options = {}) {
  const url = `${CFG.aruHostUrl}${path}`;
  const headers = rainHeaders(options.headers || {});
  const res = await fetch(url, { ...options, headers, signal: options.signal || AbortSignal.timeout(CFG.aruTimeoutMs) });
  const raw = await res.text();
  if (!res.ok) throw new Error(`Aru HTTP ${res.status}: ${raw.slice(0, 300)}`);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new Error(`Aru 返回非 JSON：${raw.slice(0, 180)}`); }
}
function rainBasePath() {
  if (!CFG.aruCollaboratorId) throw new Error("未配置 ARU_COLLABORATOR_ID");
  return `/aru/v1/hosted-collaborators/${encodeURIComponent(CFG.aruCollaboratorId)}`;
}
async function getRainConversation(roomId) {
  let id = rainConversationByRoom.get(roomId);
  if (id) return id;
  const path = join(DATA_DIR, "rain-conversations.json");
  let all = {};
  try { all = JSON.parse(readFileSync(path, "utf8")); } catch {}
  id = all[roomId] || "";
  if (id) {
    try { await aruRequest(`${rainBasePath()}/conversations/${encodeURIComponent(id)}?window=1`); rainConversationByRoom.set(roomId, id); return id; }
    catch { id = ""; }
  }
  const created = await aruRequest(`${rainBasePath()}/conversations`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: `SawU ${roomId} 实时通话` }) });
  id = created.conversationId || created.conversation?.conversationId;
  if (!id) throw new Error("Aru 新建会话没有返回 conversationId");
  all[roomId] = id;
  writeFileSync(path, JSON.stringify(all, null, 2), { mode: 0o600 });
  rainConversationByRoom.set(roomId, id);
  return id;
}
async function pushRainSummaryToCognition({ title, content }) {
  if (!CFG.aruSaveSummaries || !CFG.aruDeviceToken || !CFG.aruCollaboratorId) return { ok: false, skipped: true };
  const base = `${rainBasePath()}/cognition`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const snapshot = await aruRequest(base, { method: "GET" });
    const revision = Number(snapshot.revision);
    if (!Number.isFinite(revision)) throw new Error("Aru Cognition 没有返回 revision");
    try {
      const saved = await aruRequest(`${base}/references`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedRevision: revision, title, content }) });
      return { ok: true, referenceId: saved.referenceId || saved.id || "" };
    } catch (e) {
      if (attempt === 1 || !String(e.message).includes("HTTP 409")) throw e;
    }
  }
  return { ok: false };
}

async function uploadRainImage(conversationId, dataUrlOrBase64) {
  const raw = String(dataUrlOrBase64 || "");
  if (!raw) return [];
  const match = raw.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
  const mimeType = match?.[1] || "image/jpeg";
  const b64 = match?.[2] || raw;
  const bytes = Buffer.from(b64, "base64");
  if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw new Error("Aru 图片附件为空或超过 12MB");
  const ext = mimeType.includes("png") ? "png" : (mimeType.includes("webp") ? "webp" : "jpg");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const root = `${rainBasePath()}/conversations/${encodeURIComponent(conversationId)}/attachments`;
  const ticket = await aruRequest(root, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientUploadId: randomUUID(), filename: `sawu-frame.${ext}`, mimeType, kind: "image", byteCount: bytes.length, sha256 }) });
  const attachmentId = ticket.attachmentId || ticket.id;
  if (!attachmentId) throw new Error("Aru 图片上传申请未返回 attachmentId");
  await aruRequest(`${root}/${encodeURIComponent(attachmentId)}/content`, { method: "PUT", headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length) }, body: bytes });
  return [attachmentId];
}
async function sendRainDirectTurn({ roomId, text, userEmo, faceEmo, companion, imageBase64, onDelta, signal }) {
  const conversationId = await getRainConversation(roomId);
  const attachmentIds = imageBase64 ? await uploadRainImage(conversationId, imageBase64) : [];
  const clientRequestId = randomUUID();
  const contextText = `[SawU 实时通话上下文]\n语音情绪：${userEmo || "平静"}；面部表情：${faceEmo || "平静"}；模式：${companion ? "挂机陪伴" : "实时通话"}。\n${text || "（对方正在看着镜头）"}`;
  const sent = await aruRequest(`${rainBasePath()}/conversations/${encodeURIComponent(conversationId)}/messages`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientRequestId, text: contextText, attachmentIds })
  });
  const turnId = sent?.activeTurn?.turnId || sent?.turnId;
  let cursor = sent?.cursor || "";
  const deadline = Date.now() + CFG.aruTimeoutMs;
  let answer = "";
  try {
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("Aru turn aborted by caller");
    const q = new URLSearchParams(); if (cursor) q.set("after", cursor);
    const events = await aruRequest(`${rainBasePath()}/conversations/${encodeURIComponent(conversationId)}/events${q.size ? `?${q}` : ""}`, { method: "GET", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(Math.min(15000, CFG.aruTimeoutMs))]) : AbortSignal.timeout(Math.min(15000, CFG.aruTimeoutMs)) });
    const list = Array.isArray(events) ? events : (events.events || events.data || []);
    if (!Array.isArray(events) && events.cursor) cursor = events.cursor;
    for (const ev of list) {
      if (ev.cursor) cursor = ev.cursor;
      if (turnId && ev.turnId && ev.turnId !== turnId) continue;
      if (ev.kind === "assistant.delta") {
        const delta = String(ev.payload?.delta || "");
        answer += delta;
        if (delta && onDelta) await onDelta(delta, { turnId, conversationId, cursor });
      }
      if (ev.kind === "turn.failed") throw new Error(ev.payload?.message || "Aru 对话失败");
      if (ev.kind === "turn.interrupted") throw new Error("Aru 回合已中断");
      if (ev.kind === "turn.completed") {
        if (!answer) {
          const syncQ = new URLSearchParams(); if (cursor) syncQ.set("after", cursor);
          const snap = await aruRequest(`${rainBasePath()}/conversations/${encodeURIComponent(conversationId)}/sync?${syncQ}`, { method: "GET" });
          const msgs = snap?.conversation?.messages || snap?.messages || [];
          const last = [...msgs].reverse().find(m => m.role === "assistant" || m.author === "assistant");
          answer = stripMessageMeta(last?.content || last?.text || "");
        }
        return { text: stripMessageMeta(answer), conversationId, turnId };
      }
    }
    await new Promise(r => setTimeout(r, CFG.aruPollMs));
  }
  } catch (e) {
    if (signal?.aborted && turnId) {
      try { await aruRequest(`${rainBasePath()}/conversations/${encodeURIComponent(conversationId)}/turns/${encodeURIComponent(turnId)}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(5000) }); } catch {}
    }
    throw e;
  }
  throw new Error("等待 Aru Host 回复超时；请检查 Aru Host 连通性及 activeTurn 状态");
}

function stripMessageMeta(rawText) {
  return String(rawText || "")
    .replace(/<message_meta>[\s\S]*?<\/message_meta>\s*/gi, "")
    .trim();
}

function stripSpeechTags(rawText) {
  return stripMessageMeta(rawText)
    .replace(/\([a-z][a-z0-9_-]*\)/gi, " ")
    .replace(/<#[0-9.]+#>/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function parseSenseVoice(rawText) {
  let text = String(rawText || "").trim();
  const emoMap = { HAPPY: "开心", SAD: "低落", ANGRY: "生气", NEUTRAL: "平静", FEARFUL: "紧张", DISGUSTED: "嫌弃", SURPRISED: "惊讶" };
  let emo = "平静";
  const tags = text.match(/<\|([^|]+)\|>/g) || [];
  for (const tg of tags) {
    const key = tg.replace(/<\|\|?/g, "").replace(/\|>/g, "").trim().toUpperCase();
    if (emoMap[key]) emo = emoMap[key];
  }
  text = text.replace(/<\|[^|]+\|>/g, "").trim();
  return { text, emo };
}

function resolveRoomKeys(roomId, st, overrideApi) {
  const roomApi = cleanApiConfig(st?.apiConfig || {});
  const ov = cleanApiConfig(overrideApi || {});
  const isOwner = allowServerFallback(roomId);
  const isConfiguredRainRoom = !!(CFG.aruRainRoom && CFG.aruDeviceToken && CFG.aruCollaboratorId && sanitizeRoomId(roomId) === sanitizeRoomId(CFG.aruRainRoom));
  const hasServerKeys = isOwner || isConfiguredRainRoom;
  return {
    isOwner: hasServerKeys,
    sttKey: ov.sttKey || roomApi.sttKey || (hasServerKeys ? CFG.sfKey : ""),
    ttsUrl: ov.ttsUrl || roomApi.ttsUrl || "",
    ttsModel: ov.ttsModel || roomApi.ttsModel || "",
    ttsKey: ov.ttsKey || roomApi.ttsKey || "",
    ttsVoice: ov.ttsVoice || roomApi.ttsVoice || "",
    llmUrl: normalizeChatUrl(ov.llmUrl || roomApi.llmUrl || (hasServerKeys ? CFG.llmUrl : "")),
    llmKey: ov.llmKey || roomApi.llmKey || (hasServerKeys ? CFG.llmKey : ""),
    llmModel: ov.llmModel || roomApi.llmModel || (hasServerKeys ? CFG.llmModel : "gemini-2.5-flash")
  };
}

async function transcribeAudio(audioBase64, mime = "audio/wav", keys) {
  if (!keys?.sttKey) throw new Error("请先在设置中填写你自己的耳朵 STT Key");
  const buf = Buffer.from(audioBase64, "base64");
  const ext = mime.includes("mp4") || mime.includes("m4a") ? "m4a" : (mime.includes("webm") ? "webm" : "wav");
  const boundary = "----SawUBoundary" + randomBytes(6).toString("hex");
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nFunAudioLLM/SenseVoiceSmall\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.${ext}"\r\nContent-Type: ${mime}\r\n\r\n`,
    "utf8"
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
  const body = Buffer.concat([head, buf, tail]);
  const res = await fetch(CFG.sfUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${keys.sttKey}`, "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`STT HTTP ${res.status}: ${raw.slice(0, 200)}`);
  const data = JSON.parse(raw);
  return parseSenseVoice(data.text || "");
}

const STANDALONE_SYSTEM_PROMPT = `你是一个实时语音与视频通话助手，请用自然简洁的中文口语回复。
输出严格 JSON：
{
  "caption": "给屏幕字幕看的简短口语台词",
  "speech": "给语音合成用的台词",
  "broEmotion": "温和 | 专注 | 轻松 | 愉快",
  "userEmotion": "判断对方情绪，2到4字"
}
只输出 JSON，不要 markdown 代码块。`;

async function askStandalone({ userText, userEmo, history, imageBase64, companion, keys }) {
  if (!keys?.llmUrl || !keys?.llmKey) throw new Error("请先在设置中填写你自己的大脑 LLM 地址和 API Key");
  const msgs = [{ role: "system", content: STANDALONE_SYSTEM_PROMPT }];
  if (Array.isArray(history)) {
    for (const h of history.slice(-8)) msgs.push({ role: h.who === "me" ? "user" : "assistant", content: h.t });
  }
  const promptTxt = `[通话状态：${companion ? "陪伴挂机" : "实时连线"} | 情绪：${userEmo}]\n对方说：${userText || "（看着镜头）"}`;
  if (imageBase64) {
    msgs.push({
      role: "user",
      content: [
        { type: "text", text: promptTxt },
        { type: "image_url", image_url: { url: imageBase64.startsWith("data:") ? imageBase64 : `data:image/jpeg;base64,${imageBase64}` } }
      ]
    });
  } else {
    msgs.push({ role: "user", content: promptTxt });
  }
  const resp = await postJsonAny(keys.llmUrl, { Authorization: `Bearer ${keys.llmKey}` }, {
    model: keys.llmModel || "gemini-2.5-flash", messages: msgs, temperature: 0.7, max_tokens: 800
  });
  let content = (resp?.choices?.[0]?.message?.content || "").replace(/^```json\s*|```$/gi, "").trim();
  try {
    const j = JSON.parse(content);
    return {
      caption: String(j.caption || "").trim() || "我在听",
      speech: String(j.speech || j.caption || "").trim() || "我在听",
      broEmotion: String(j.broEmotion || "温和").trim(),
      userEmotion: String(j.userEmotion || userEmo || "平静").trim()
    };
  } catch {
    const clean = content.replace(/\([a-z-]+\)|<#[0-9.]+#>/gi, "").trim() || "我在听";
    return { caption: clean, speech: clean, broEmotion: "温和", userEmotion: userEmo || "平静" };
  }
}

function normalizeTtsUrl(rawUrl) {
  const u = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!u) return "";
  if (/\/(audio\/speech|speech|t2a_v2|tts)$/i.test(u)) return u;
  if (/\/v1$/i.test(u)) return `${u}/audio/speech`;
  return u;
}

function popSpeechSentences(buffer, flush = false) {
  const out = [];
  let start = 0, inParen = false, inPause = false;
  for (let i = 0; i < buffer.length; i++) {
    const ch = buffer[i];
    if (ch === "(" && !inPause) inParen = true;
    if (ch === ")" && inParen) inParen = false;
    if (ch === "<" && buffer.slice(i, i + 2) === "<#") inPause = true;
    if (inPause && ch === ">" && buffer[i - 1] === "#") inPause = false;
    if (!inParen && !inPause && /[。！？!?；;\n]/.test(ch)) {
      const sentence = buffer.slice(start, i + 1).trim();
      if (sentence) out.push(sentence);
      start = i + 1;
    }
  }
  let rest = buffer.slice(start);
  if (flush && rest.trim()) { out.push(rest.trim()); rest = ""; }
  return { sentences: out, rest };
}

async function streamLlmText({ userText, userEmo, history, imageBase64, companion, keys, onSentence, signal }) {
  if (!keys?.llmUrl || !keys?.llmKey) throw new Error("请先配置 LLM URL 与 API Key");
  const msgs = [{ role: "system", content: "你是 SawU 实时语音通话助手。用自然、简短、口语化中文回复。直接输出准备说出口的内容，不要 JSON、标题或 Markdown。可以使用 (breath)、(chuckle)、<#0.3#> 等语音表现标签，但不要解释标签。" }];
  for (const h of (Array.isArray(history) ? history.slice(-8) : [])) msgs.push({ role: h.who === "me" ? "user" : "assistant", content: h.t });
  const prompt = `[状态：${companion ? "挂机陪伴" : "实时通话"}；对方语音情绪：${userEmo || "平静"}]\n${userText || "对方正在看着镜头，请自然回应。"}`;
  if (imageBase64) msgs.push({ role: "user", content: [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: imageBase64.startsWith("data:") ? imageBase64 : `data:image/jpeg;base64,${imageBase64}` } }] });
  else msgs.push({ role: "user", content: prompt });
  const resp = await fetch(keys.llmUrl, { method: "POST", headers: { Authorization: `Bearer ${keys.llmKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: keys.llmModel || "gemini-2.5-flash", messages: msgs, temperature: 0.7, max_tokens: 600, stream: true }), signal });
  if (!resp.ok) throw new Error(`LLM HTTP ${resp.status}: ${(await resp.text()).slice(0, 240)}`);
  if (!resp.body) throw new Error("LLM 服务没有返回可读取的流");
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let raw = "", pending = "", full = "";
  const emit = async (piece) => { full += piece; await onSentence(piece); };
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
    const lines = raw.split(/\r?\n/); raw = lines.pop() || "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let obj; try { obj = JSON.parse(data); } catch { continue; }
      const delta = obj?.choices?.[0]?.delta?.content;
      const text = typeof delta === "string" ? delta : Array.isArray(delta) ? delta.map(x => x.text || "").join("") : "";
      if (!text) continue;
      pending += text;
      const split = popSpeechSentences(pending, false);
      pending = split.rest;
      for (const sentence of split.sentences) await emit(sentence);
    }
  }
  const finalSplit = popSpeechSentences(pending, true);
  for (const sentence of finalSplit.sentences) await emit(sentence);
  return full.trim();
}

async function synthTTS(speechText, provider = "minimax", keys) {
  if (!speechText || provider === "off") return { audioBase64: "", mime: "", used: "off", note: "" };
  const cleanForMoss = speechText.replace(/\([a-z-]+\)|<#[0-9.]+#>/gi, " ").replace(/\s+/g, " ").trim();
  const customUrl = keys?.ttsUrl || "";
  const customModel = keys?.ttsModel || "";
  const customKey = keys?.ttsKey || "";
  const customVoice = keys?.ttsVoice || "";
  const isOwner = !!keys?.isOwner;
  let fallbackNote = "";

  if (provider === "elevenlabs") {
    if (!customKey || !customVoice) return { audioBase64: "", mime: "", used: "off", note: "未配置 ElevenLabs Key/音色 ID" };
    const base = customUrl ? customUrl.replace(/\/+$/, "") : "https://api.elevenlabs.io/v1";
    const ep = base.includes("/text-to-speech/") ? base : `${base}/text-to-speech/${encodeURIComponent(customVoice)}`;
    const r = await fetch(ep, {
      method: "POST",
      headers: { "xi-api-key": customKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text: cleanForMoss, model_id: customModel || "eleven_multilingual_v2" })
    });
    if (r.ok) {
      const ab = Buffer.from(await r.arrayBuffer());
      return { audioBase64: ab.toString("base64"), mime: r.headers.get("content-type") || "audio/mpeg", used: "elevenlabs", note: "" };
    }
    const errTxt = await r.text().catch(() => "");
    return { audioBase64: "", mime: "", used: "off", note: `ElevenLabs(${r.status}): ${errTxt.slice(0, 100)}` };
  }

  if (provider === "custom") {
    const ep = normalizeTtsUrl(customUrl);
    if (!ep || !customKey) return { audioBase64: "", mime: "", used: "off", note: "未配置自定义 TTS 接口地址或 Key" };
    const r = await fetch(ep, {
      method: "POST",
      headers: { Authorization: `Bearer ${customKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: customModel || "tts-1",
        input: cleanForMoss,
        voice: customVoice || "alloy",
        response_format: "mp3"
      })
    });
    if (!r.ok) {
      const errTxt = await r.text().catch(() => "");
      return { audioBase64: "", mime: "", used: "off", note: `CustomTTS(${r.status}): ${errTxt.slice(0, 100)}` };
    }
    const ct = (r.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("application/json")) {
      const data = await r.json().catch(() => ({}));
      const rawAudio = data?.audio || data?.data?.audio || "";
      if (rawAudio) {
        const b64 = /^[0-9a-fA-F]+$/.test(rawAudio) ? Buffer.from(rawAudio, "hex").toString("base64") : rawAudio;
        return { audioBase64: b64, mime: "audio/mpeg", used: "custom", note: "" };
      }
      return { audioBase64: "", mime: "", used: "off", note: `CustomTTS JSON: ${JSON.stringify(data).slice(0, 100)}` };
    }
    const ab = Buffer.from(await r.arrayBuffer());
    const mime = ct.includes("wav") ? "audio/wav" : (ct.includes("ogg") ? "audio/ogg" : "audio/mpeg");
    return { audioBase64: ab.toString("base64"), mime, used: "custom", note: "" };
  }

  if (provider === "mossland") {
    const mlKey = customKey || (isOwner ? CFG.mlKey : "");
    const mlVoice = customVoice || (isOwner ? CFG.mlVoice : "");
    if (mlKey && mlVoice) {
      const r = await fetch(CFG.mlUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${mlKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "moss-tts-2.0-flash-preview", input: cleanForMoss, voice: mlVoice })
      });
      if (r.ok) {
        const ab = Buffer.from(await r.arrayBuffer());
        return { audioBase64: ab.toString("base64"), mime: "audio/mpeg", used: "mossland", note: "" };
      }
      const errTxt = await r.text().catch(() => "");
      if (!isOwner || !CFG.mmKey || !CFG.mmVoice) {
        return { audioBase64: "", mime: "", used: "off", note: `Mossland(${r.status}): ${errTxt.slice(0, 80)}` };
      }
      fallbackNote = `Mossland(${r.status})已切回MiniMax`;
    } else if (!isOwner) {
      return { audioBase64: "", mime: "", used: "off", note: "未配置本房间 TTS Key/音色" };
    }
  }

  const mmKey = (provider === "minimax" ? customKey : "") || (isOwner ? CFG.mmKey : "");
  const mmVoice = (provider === "minimax" ? customVoice : "") || (isOwner ? CFG.mmVoice : "");
  if (mmKey && mmVoice) {
    const safeText = speechText.replace(/[！!]/g, "。").slice(0, 500);
    const r = await fetch(CFG.mmUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${mmKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "speech-2.8-hd",
        text: safeText,
        stream: false,
        voice_setting: { voice_id: mmVoice, speed: 0.9, vol: 1.0, pitch: 0, emotion: "calm" },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 }
      })
    });
    const data = await r.json();
    if (data?.base_resp?.status_code === 0 && data?.data?.audio) {
      return {
        audioBase64: Buffer.from(data.data.audio, "hex").toString("base64"),
        mime: "audio/mpeg",
        used: "minimax",
        note: fallbackNote
      };
    }
    return { audioBase64: "", mime: "", used: "off", note: `MiniMax error: ${JSON.stringify(data?.base_resp || data).slice(0, 120)}` };
  }
  return { audioBase64: "", mime: "", used: "off", note: isOwner ? "未配置 TTS" : "未配置本房间 TTS Key/音色" };
}

async function pushToAruWake(summaryText, roomId = CFG.defaultRoom) {
  if (!canWakeForRoom(roomId)) return { skipped: true };
  const bundle = JSON.parse(readFileSync(CFG.bundlePath, "utf8"));
  if (!bundle?.submitURL || !bundle?.encryptionKey || !bundle?.submitToken || !bundle?.triggerId) {
    return { skipped: true };
  }
  const eventId = randomUUID();
  const payload = Buffer.from(JSON.stringify({
    schema: "aru.wake-bridge.payload.v2",
    eventId,
    triggerId: bundle.triggerId,
    content: String(summaryText).trim()
  }), "utf8");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(bundle.encryptionKey, "base64"), nonce);
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  const envelope = {
    schema: "aru.wake-bridge.sealed-event.v1",
    eventId,
    sealedPayload: Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString("base64")
  };
  const res = await fetch(bundle.submitURL, {
    method: "POST",
    headers: { authorization: `Bearer ${bundle.submitToken}`, "content-type": "application/json" },
    body: JSON.stringify(envelope),
    signal: AbortSignal.timeout(10000)
  });
  const txt = await res.text().catch(() => "");
  if (!res.ok) throw new Error(`Aru Wake HTTP ${res.status}: ${txt.slice(0, 160)}`);
  return { ok: true, eventId };
}

async function pushWebhook(payload) {
  if (!CFG.webhookUrl) return { ok: false };
  const res = await fetch(CFG.webhookUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });
  return { ok: res.ok };
}

function stripRawB64(dataUrl) {
  if (!dataUrl) return "";
  const idx = dataUrl.indexOf("base64,");
  return idx >= 0 ? dataUrl.slice(idx + 7) : dataUrl;
}

function readBody(req, maxBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) { reject(new Error("Body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "application/javascript", ".css": "text/css", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".json": "application/json", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".svg": "image/svg+xml" };
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization,Mcp-Session-Id,Accept,X-SawU-Room"
};

function sendJson(res, code, obj, extraHeaders = {}) {
  res.writeHead(code, Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, CORS_HEADERS, extraHeaders));
  res.end(JSON.stringify(obj));
}

const MCP_TOOLS = [
  {
    name: "sawu_status",
    description: "查看 SawU 当前在线房间、是否在通话中、通话类型、时长、实时面部表情与待回复消息数量。",
    inputSchema: {
      type: "object",
      properties: {
        room: { type: "string", description: "可选，指定房间 ID；不填则自动选择当前活跃房间" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sawu_get_pending_turn",
    description: "读取 SawU 指定房间发来的最新待回复语音/文字消息、情绪标签、最近上下文，以及附带的实时摄像头画面（若开启视频）。",
    inputSchema: {
      type: "object",
      properties: {
        room: { type: "string", description: "可选，房间 ID；不填自动选择有待回复消息或正在通话的房间" },
        includeImage: { type: "boolean", description: "是否附上最新摄像头画面帧，默认 true" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sawu_get_snapshot",
    description: "查看 SawU 通话中最新的前置/后置摄像头画面与面部表情状态。",
    inputSchema: {
      type: "object",
      properties: {
        room: { type: "string", description: "可选，房间 ID" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sawu_reply",
    description: "把回复推回 SawU 指定房间通话页面。必须从 sawu_get_pending_turn 读取并原样传入 turnId，避免迟到回复误答新一轮。自动合成语音并显示字幕。",
    inputSchema: {
      type: "object",
      properties: {
        caption: { type: "string", description: "屏幕字幕展示的纯文本口语台词（不含语音控制标签）" },
        speech: { type: "string", description: "给语音合成模型用的台词（可选；如用 MiniMax 可在句首带 (breath) 或穿插 (chuckle)/(sighs)/<#0.3#>；不填则默认用 caption）" },
        broEmotion: { type: "string", description: "对方状态标签，2-4字如：温柔、轻笑、专注、哄人、平静" },
        turnId: { type: "string", description: "必填：从 sawu_get_pending_turn 读取的活动 pending turnId" },
        room: { type: "string", description: "可选，指定房间 ID；不填自动匹配待回复或在线房间" }
      },
      required: ["caption", "turnId"],
      additionalProperties: false
    }
  },
  {
    name: "sawu_ring_call",
    description: "向当前在线打开 SawU 的网页发起呼入来电弹窗并响铃。",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["video", "audio"], description: "来电类型：video 视频或 audio 语音，默认 video" },
        greeting: { type: "string", description: "可选，接通后自动播报的一句开场白" },
        room: { type: "string", description: "可选，指定房间 ID" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sawu_end_call",
    description: "主动挂断当前 SawU 通话并保存通话记录。",
    inputSchema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "可选，自定义本次通话摘要" },
        room: { type: "string", description: "可选，指定房间 ID" }
      },
      additionalProperties: false
    }
  },
  {
    name: "sawu_get_call_logs",
    description: "读取 SawU 最近保存的通话记录、摘要与逐句台词。",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 20, description: "返回条数，默认 5" },
        room: { type: "string", description: "可选，指定房间 ID" }
      },
      additionalProperties: false
    }
  }
];

function mcpOkText(id, text) {
  return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } };
}
function mcpErrText(id, text) {
  return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } };
}

async function handleMcpRpc(rpc, authCtx, queryRoom = "") {
  const method = rpc?.method || "";
  const id = rpc?.id ?? null;
  const params = rpc?.params || {};

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params.protocolVersion || "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "sawu-mcp", version: "2.1.0" }
      }
    };
  }
  if (method === "notifications/initialized" || method === "notifications/cancelled") return null;
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  if (method !== "tools/call") {
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
  }

  const name = params.name || "";
  const args = params.arguments || {};
  let roomId = "";
  if (authCtx?.role === "room") {
    const reqRoom = args.room ? sanitizeRoomId(args.room) : (queryRoom || authCtx.lockedRoom);
    if (reqRoom !== authCtx.lockedRoom) {
      return mcpErrText(id, `无权访问房间 ${reqRoom}：当前 Token 仅绑定房间 ${authCtx.lockedRoom}`);
    }
    roomId = authCtx.lockedRoom;
  } else {
    roomId = resolveMcpRoom(args.room || queryRoom);
  }
  const st = loadState(roomId);
  const lv = getLive(roomId);
  const keys = resolveRoomKeys(roomId, st, lv.ephemeralApiConfig);

  try {
    if (name === "sawu_status") {
      const durSec = lv.inCall && lv.startedAt ? Math.floor((Date.now() - lv.startedAt) / 1000) : 0;
      const payload = {
        room: roomId,
        onlineClients: lv.sseClients.size,
        inCall: lv.inCall,
        callType: lv.callType,
        companion: lv.companion,
        durationSeconds: durSec,
        faceEmo: lv.faceEmo,
        userEmo: lv.userEmo,
        hasSnapshot: !!lv.latestImageBase64,
        snapshotAgeSeconds: lv.latestImageAt ? Math.floor((Date.now() - lv.latestImageAt) / 1000) : null,
        pendingCount: lv.pendingTurns.filter(isPendingTurn).length,
        profile: st.profile
      };
      if (authCtx?.role === "admin") {
        payload.rooms = listKnownRooms().map(rid => {
          const rl = getLive(rid);
          const rs = loadState(rid);
          return {
            room: rid,
            otherName: rs.profile.otherName,
            meName: rs.profile.meName,
            onlineClients: rl.sseClients.size,
            inCall: rl.inCall,
            pendingCount: rl.pendingTurns.filter(isPendingTurn).length
          };
        });
      }
      return mcpOkText(id, JSON.stringify(payload, null, 2));
    }

    if (name === "sawu_get_pending_turn") {
      const includeImage = args.includeImage !== false;
      const pending = lv.pendingTurns.filter(isPendingTurn);
      const latest = pending[pending.length - 1] || lv.pendingTurns[lv.pendingTurns.length - 1] || null;
      if (latest && isPendingTurn(latest)) latest.status = "processing";
      if (!latest || !isPendingTurn(latest)) {
        return mcpOkText(id, JSON.stringify({ room: roomId, hasPending: false, inCall: lv.inCall, faceEmo: lv.faceEmo, recentTranscript: lv.tr.slice(-6) }, null, 2));
      }
      const content = [{
        type: "text",
        text: JSON.stringify({
          room: roomId,
          hasPending: !latest.answered,
          pendingCount: pending.length,
          turnId: latest.turnId,
          userName: st.profile.meName,
          text: latest.text,
          userEmo: latest.userEmo,
          faceEmo: latest.faceEmo || lv.faceEmo,
          companion: latest.companion,
          createdAt: latest.createdAt,
          allPendingTexts: pending.map(p => ({ turnId: p.turnId, text: p.text, userEmo: p.userEmo, faceEmo: p.faceEmo })),
          recentTranscript: lv.tr.slice(-8)
        }, null, 2)
      }];
      const img = latest.imageBase64 || lv.latestImageBase64;
      if (includeImage && img) {
        content.push({ type: "image", data: stripRawB64(img), mimeType: "image/jpeg" });
      }
      return { jsonrpc: "2.0", id, result: { content } };
    }

    if (name === "sawu_get_snapshot") {
      if (!lv.latestImageBase64) {
        return mcpOkText(id, JSON.stringify({ room: roomId, available: false, inCall: lv.inCall, faceEmo: lv.faceEmo }, null, 2));
      }
      const ageSec = lv.latestImageAt ? Math.floor((Date.now() - lv.latestImageAt) / 1000) : null;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            { type: "text", text: JSON.stringify({ room: roomId, available: true, ageSeconds: ageSec, inCall: lv.inCall, faceEmo: lv.faceEmo, userEmo: lv.userEmo }) },
            { type: "image", data: stripRawB64(lv.latestImageBase64), mimeType: "image/jpeg" }
          ]
        }
      };
    }

    if (name === "sawu_reply") {
      const caption = String(args.caption || "").trim();
      if (!caption) return mcpErrText(id, "caption 不能为空");
      const speech = String(args.speech || caption).trim();
      const broEmotion = String(args.broEmotion || "温柔").trim();
      const targetTurnId = args.turnId ? String(args.turnId) : "";
      if (!targetTurnId) return mcpErrText(id, "turnId 必填：请先调用 sawu_get_pending_turn 并使用返回的 turnId");
      const activeTarget = lv.pendingTurns.find(t => t.turnId === targetTurnId && isPendingTurn(t));
      if (!activeTarget) return mcpErrText(id, "没有可回复的活动 turn（可能已被用户打断或过期）；请重新读取 sawu_get_pending_turn");

      let tts = { audioBase64: "", mime: "", used: "off", note: "" };
      try {
        tts = await synthTTS(speech, lv.ephemeralTtsProvider || st.prefs.ttsProvider || "minimax", keys);
      } catch (e) {
        tts.note = e.message;
      }

      const stillActiveTarget = lv.pendingTurns.find(t => t.turnId === targetTurnId && isPendingTurn(t));
      if (!stillActiveTarget) return mcpErrText(id, "该 turn 已被打断或结束；丢弃迟到回复");
      stillActiveTarget.answered = true;
      stillActiveTarget.status = "answered";

      const replyId = "rep_" + randomUUID().slice(0, 8);
      lv.broEmo = broEmotion;
      lv.tr.push({ who: "bro", n: st.profile.otherName || "对方", t: caption });
      if (lv.tr.length > 200) lv.tr = lv.tr.slice(-200);

      const payload = {
        type: "reply",
        id: replyId,
        room: roomId,
        replyId,
        turnId: targetTurnId || null,
        caption,
        speechText: speech,
        broEmotion,
        audioBase64: tts.audioBase64,
        audioMime: tts.mime,
        ttsUsed: tts.used,
        ttsNote: tts.note || "",
        ts: Date.now()
      };
      lv.recentReplies.push(payload);
      if (lv.recentReplies.length > 30) lv.recentReplies = lv.recentReplies.slice(-30);
      broadcastEvent(roomId, payload);

      return mcpOkText(id, JSON.stringify({
        ok: true,
        room: roomId,
        replyId,
        deliveredToClients: lv.sseClients.size,
        ttsUsed: tts.used,
        ttsNote: tts.note || "",
        caption
      }, null, 2));
    }

    if (name === "sawu_ring_call") {
      const mode = args.mode === "audio" ? "audio" : "video";
      const greeting = String(args.greeting || "").trim();
      let greetingTts = { audioBase64: "", mime: "", used: "off" };
      if (greeting) {
        try { greetingTts = await synthTTS(greeting, st.prefs.ttsProvider || "minimax", keys); } catch {}
      }
      broadcastEvent(roomId, {
        type: "incoming",
        room: roomId,
        video: mode === "video",
        greeting,
        audioBase64: greetingTts.audioBase64,
        audioMime: greetingTts.mime,
        ts: Date.now()
      });
      return mcpOkText(id, JSON.stringify({
        ok: true,
        room: roomId,
        mode,
        onlineClients: lv.sseClients.size,
        note: lv.sseClients.size > 0 ? "已向在线网页推送来电响铃" : "当前该房间没有在线页面"
      }, null, 2));
    }

    if (name === "sawu_end_call") {
      const summary = String(args.summary || "").trim();
      broadcastEvent(roomId, { type: "end_call", room: roomId, summary, ts: Date.now() });
      lv.inCall = false;
      return mcpOkText(id, JSON.stringify({ ok: true, room: roomId, ended: true, onlineClients: lv.sseClients.size }));
    }

    if (name === "sawu_get_call_logs") {
      const limit = Math.min(20, Math.max(1, Number(args.limit || 5)));
      return mcpOkText(id, JSON.stringify({
        room: roomId,
        inCall: lv.inCall,
        currentTranscript: lv.tr,
        records: (st.records || []).slice(0, limit)
      }, null, 2));
    }

    return mcpErrText(id, `Unknown tool: ${name}`);
  } catch (e) {
    return mcpErrText(id, e.message || "Tool error");
  }
}

createServer(async (req, res) => {
  if (req.method === "OPTIONS") { res.writeHead(204, CORS_HEADERS); return res.end(); }
  const url = new URL(req.url || "/", "http://localhost");

  try {
    if (req.method === "GET" && url.pathname === "/health") {
      const hasRoomParam = url.searchParams.has("room");
      const roomId = hasRoomParam ? getRoomId(req, url) : "";
      const hasWake = hasRoomParam ? canWakeForRoom(roomId) : false;
      return sendJson(res, 200, {
        ok: true,
        service: "SawU",
        multiRoom: true,
        defaultMode: hasWake ? "aru_mcp" : CFG.defaultConnectMode,
        hasWake,
        publicMcpEnabled: CFG.publicMcpEnabled,
        hasMcpAuth: true,
        rainDirectConfigured: !!(CFG.aruRainRoom && CFG.aruHostUrl && CFG.aruDeviceToken && CFG.aruCollaboratorId && sanitizeRoomId(roomId || CFG.defaultRoom) === sanitizeRoomId(CFG.aruRainRoom)),
        sentenceStreaming: true
      });
    }

    if (url.pathname === "/mcp") {
      const authCtx = authenticateMcp(req, url);
      if (!authCtx) return sendJson(res, 401, { error: "unauthorized" });
      const queryRoom = url.searchParams.get("room") ? sanitizeRoomId(url.searchParams.get("room")) : "";
      if (req.method === "POST") {
        const raw = await readBody(req, 2 * 1024 * 1024);
        const parsed = JSON.parse(raw || "{}");
        const sid = req.headers["mcp-session-id"] || randomUUID();
        if (Array.isArray(parsed)) {
          const out = [];
          for (const item of parsed) {
            const r = await handleMcpRpc(item, authCtx, queryRoom);
            if (r) out.push(r);
          }
          return sendJson(res, 200, out, { "Mcp-Session-Id": sid });
        }
        const r = await handleMcpRpc(parsed, authCtx, queryRoom);
        if (!r) {
          res.writeHead(202, Object.assign({ "Mcp-Session-Id": sid }, CORS_HEADERS));
          return res.end();
        }
        return sendJson(res, 200, r, { "Mcp-Session-Id": sid });
      }
      if (req.method === "DELETE") {
        res.writeHead(200, CORS_HEADERS);
        return res.end("ok");
      }
      if (req.method === "GET") {
        if ((req.headers.accept || "").includes("text/event-stream")) {
          res.writeHead(200, Object.assign({
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive"
          }, CORS_HEADERS));
          res.write(": sawu mcp connected\n\n");
          const iv = setInterval(() => { try { res.write(": keepalive\n\n"); } catch {} }, 20000);
          req.on("close", () => clearInterval(iv));
          return;
        }
        return sendJson(res, 200, { ok: true, name: "sawu-mcp", transport: "streamable-http", role: authCtx.role });
      }
    }

    if (req.method === "GET" && url.pathname === "/api/call/events") {
      const roomId = getRoomId(req, url);
      const lv = getLive(roomId);
      res.writeHead(200, Object.assign({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
      }, CORS_HEADERS));
      lv.sseClients.add(res);
      res.write(`data: ${JSON.stringify({ type: "hello", room: roomId, ts: Date.now() })}\n\n`);
      const iv = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 20000);
      req.on("close", () => { clearInterval(iv); lv.sseClients.delete(res); });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/call/poll") {
      const roomId = getRoomId(req, url);
      const lv = getLive(roomId);
      const since = Number(url.searchParams.get("since") || 0);
      const replies = lv.recentReplies.filter(r => r.ts > since);
      return sendJson(res, 200, { ok: true, room: roomId, replies, inCall: lv.inCall, broEmo: lv.broEmo });
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      const roomId = getRoomId(req, url);
      const isOwner = isOwnerRoom(roomId);
      const hasWake = canWakeForRoom(roomId);
      const st = loadState(roomId);
      if (!isOwner) {
        return sendJson(res, 200, {
          ok: true,
          room: roomId,
          isNew: false,
          localOnly: true,
          hasWake,
          isOwner: false,
          publicMcpEnabled: CFG.publicMcpEnabled,
          roomToken: CFG.publicMcpEnabled ? st.mcpToken : "",
          defaultMode: CFG.defaultConnectMode,
          state: null
        });
      }
      const isNew = !existsSync(roomStatePath(roomId)) && !(roomId === "default" && existsSync(LEGACY_STATE_PATH));
      if (isNew) saveState(st, roomId);
      const clientState = {
        profile: st.profile,
        ava: st.ava,
        selfAva: st.selfAva,
        prefs: st.prefs,
        apiConfig: st.apiConfig,
        theme: st.theme,
        records: st.records
      };
      return sendJson(res, 200, {
        ok: true,
        room: roomId,
        isNew,
        localOnly: false,
        hasWake,
        isOwner: true,
        publicMcpEnabled: CFG.publicMcpEnabled,
        roomToken: st.mcpToken,
        defaultMode: hasWake ? "aru_mcp" : CFG.defaultConnectMode,
        state: clientState
      });
    }
    if (req.method === "POST" && url.pathname === "/api/state") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      if (!isOwnerRoom(roomId)) {
        return sendJson(res, 200, {
          ok: true,
          room: roomId,
          localOnly: true,
          publicMcpEnabled: CFG.publicMcpEnabled,
          roomToken: CFG.publicMcpEnabled ? roomAccessTokenFor(roomId) : ""
        });
      }
      const cur = loadState(roomId);
      if (body.profile) cur.profile = Object.assign(cur.profile, body.profile);
      if (body.ava) cur.ava = Object.assign(cur.ava, body.ava);
      if (body.selfAva) cur.selfAva = Object.assign(cur.selfAva, body.selfAva);
      if (body.prefs) cur.prefs = Object.assign(cur.prefs, body.prefs);
      if (body.apiConfig) cur.apiConfig = Object.assign(cur.apiConfig || {}, cleanApiConfig(body.apiConfig));
      if (body.theme) cur.theme = Object.assign(cur.theme || {}, body.theme);
      if (Array.isArray(body.records)) cur.records = body.records.slice(0, 50);
      saveState(cur, roomId);
      return sendJson(res, 200, {
        ok: true,
        room: roomId,
        localOnly: false,
        roomToken: cur.mcpToken,
        state: {
          profile: cur.profile,
          ava: cur.ava,
          selfAva: cur.selfAva,
          prefs: cur.prefs,
          apiConfig: cur.apiConfig,
          theme: cur.theme,
          records: cur.records
        }
      });
    }

    if (req.method === "POST" && url.pathname === "/api/call/snapshot") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      const lv = getLive(roomId);
      if (typeof body.inCall === "boolean") {
        if (body.inCall && !lv.inCall) {
          lv.startedAt = Date.now();
          lv.tr = [];
        }
        lv.inCall = body.inCall;
      }
      if (body.callType) lv.callType = String(body.callType);
      if (typeof body.companion === "boolean") lv.companion = !!body.companion;
      if (body.faceEmo) lv.faceEmo = String(body.faceEmo);
      if (body.imageBase64) {
        lv.latestImageBase64 = String(body.imageBase64);
        lv.latestImageAt = Date.now();
      }
      lv.lastHeartbeatAt = Date.now();
      return sendJson(res, 200, { ok: true, room: roomId });
    }

    if (req.method === "POST" && url.pathname === "/api/call/transcribe") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      const st = loadState(roomId);
      const keys = resolveRoomKeys(roomId, st, body.apiConfig);
      if (!body.audioBase64) return sendJson(res, 400, { ok: false, error: "缺少音频数据" });
      const stt = await transcribeAudio(body.audioBase64, body.audioMime || "audio/wav", keys);
      return sendJson(res, 200, { ok: true, text: stt.text || "", emotion: stt.emo || "平静", empty: !stt.text });
    }

    if (req.method === "POST" && url.pathname === "/api/call/interrupt") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      const lv = getLive(roomId);
      let cancelled = 0;
      for (const turn of lv.pendingTurns) {
        if (isPendingTurn(turn)) { turn.status = "cancelled"; turn.answered = true; turn.cancelledAt = Date.now(); cancelled++; }
      }
      broadcastEvent(roomId, { type: "turn.interrupted", ts: Date.now(), cancelled });
      return sendJson(res, 200, { ok: true, cancelled });
    }

    if (req.method === "POST" && url.pathname === "/api/call/rain-stream") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      if (!CFG.aruRainRoom || sanitizeRoomId(roomId) !== sanitizeRoomId(CFG.aruRainRoom)) return sendJson(res, 403, { ok: false, error: "Aru 副本直连仅允许配置的 ARU_RAIN_ROOM 使用" });
      const st = loadState(roomId), lv = getLive(roomId);
      const keys = resolveRoomKeys(roomId, st, body.apiConfig);
      let text = String(body.text || "").trim();
      const wasAudioInput = !!body.audioBase64;
      let userEmo = String(body.userEmo || lv.faceEmo || "平静");
      if (body.audioBase64) {
        const stt = await transcribeAudio(body.audioBase64, body.audioMime || "audio/wav", keys);
        text = stt.text || text; userEmo = stt.emo || userEmo;
        if (!text) return sendJson(res, 200, { ok: true, empty: true, sttNote: "没有识别到有效语音，请再说一次" });
      }
      if (rainActiveRooms.has(roomId)) return sendJson(res, 409, { ok: false, error: "rain.turn_active", message: "上一轮仍在执行，请等待或先中断" });
      rainActiveRooms.add(roomId);
      if (!lv.inCall) { lv.inCall = true; lv.startedAt = Date.now(); }
      if (text) lv.tr.push({ who: "me", n: st.profile.meName || "我", t: text });
      if (body.imageBase64) { lv.latestImageBase64 = String(body.imageBase64); lv.latestImageAt = Date.now(); }
      const controller = new AbortController();
      res.writeHead(200, Object.assign({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" }, CORS_HEADERS));
      res.flushHeaders?.(); res.on("close", () => controller.abort());
      let seq = 0, pending = "", full = "", ttsChain = Promise.resolve();
      const turnId = "rain_" + randomUUID().slice(0, 10);
      const send = (type, payload = {}) => { if (!res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ turnId, ...payload })}\n\n`); };
      if (wasAudioInput) send("transcript", { text, userEmo });
      try {
        const recentFrame = body.imageBase64 || (lv.latestImageAt && Date.now() - lv.latestImageAt < 6000 ? lv.latestImageBase64 : "");
        const emitRainSentence = (rawSentence) => {
          const speechSentence = stripMessageMeta(rawSentence);
          if (!speechSentence) return;
          const displaySentence = stripSpeechTags(speechSentence);
          if (!displaySentence) return;
          const n = ++seq;
          full += (full ? " " : "") + displaySentence;
          send("caption", { seq: n, text: displaySentence });
          ttsChain = ttsChain.then(async () => {
            let tts = { audioBase64: "", mime: "", note: "" };
            try { tts = await synthTTS(speechSentence, body.ttsProvider || st.prefs.ttsProvider || "minimax", keys); } catch (e) { tts.note = e.message; }
            if (tts.audioBase64) send("audio", { seq: n, text: displaySentence, audioBase64: tts.audioBase64, audioMime: tts.mime || "audio/mpeg" });
            else send("audio_skipped", { seq: n, text: displaySentence, note: tts.note || "未生成音频" });
          });
        };
        const rain = await sendRainDirectTurn({ roomId, text, userEmo, faceEmo: body.faceEmo || lv.faceEmo, companion: !!body.companion, imageBase64: recentFrame, signal: controller.signal, onDelta: async (delta) => {
          pending += delta;
          if (/^\s*</.test(pending) && !/<\/message_meta>/i.test(pending) && pending.length < 1000) {
            const t = pending.trimStart().toLowerCase();
            if ("<message_meta>".startsWith(t.slice(0, 14)) || t.startsWith("<message_meta>")) return;
          }
          pending = stripMessageMeta(pending);
          const split = popSpeechSentences(pending); pending = split.rest;
          for (const sentence of split.sentences) emitRainSentence(sentence);
        }});
        if (!full && rain.text) {
          const split = popSpeechSentences(rain.text, true);
          for (const sentence of split.sentences) emitRainSentence(sentence);
        } else if (pending.trim()) {
          emitRainSentence(pending.trim());
        }
        await ttsChain;
        const cleanFull = stripSpeechTags(rain.text || full);
        if (cleanFull) { lv.tr.push({ who: "bro", n: st.profile.otherName || "对方", t: cleanFull }); if (lv.tr.length > 200) lv.tr = lv.tr.slice(-200); }
        send("done", { seq, text: cleanFull, conversationId: rain.conversationId });
        res.end();
      } catch (e) {
        if (!controller.signal.aborted) send("error", { message: e.message || "Aru 副本流式对话失败" });
        if (!res.destroyed) res.end();
      } finally {
        rainActiveRooms.delete(roomId);
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/call/stream") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      const st = loadState(roomId);
      const lv = getLive(roomId);
      const keys = resolveRoomKeys(roomId, st, body.apiConfig);
      const turnId = String(body.turnId || ("turn_" + randomUUID()));
      const controller = new AbortController();
      const send = (type, payload = {}) => { if (!res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ turnId, ...payload })}\n\n`); };
      res.writeHead(200, Object.assign({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" }, CORS_HEADERS));
      res.flushHeaders?.();
      res.on("close", () => controller.abort());
      let seq = 0;
      try {
        const userText = String(body.text || "").trim();
        const imageBase64 = String(body.imageBase64 || "");
        let ttsChain = Promise.resolve();
        const full = await streamLlmText({ userText, userEmo: body.userEmo || "平静", history: body.history || [], imageBase64, companion: !!body.companion, keys, signal: controller.signal, onSentence: (sentence) => {
          const n = ++seq;
          send("caption", { seq: n, text: sentence });
          ttsChain = ttsChain.then(async () => {
            let tts = { audioBase64: "", mime: "", used: "off", note: "" };
            try { tts = await synthTTS(sentence, body.ttsProvider || st.prefs.ttsProvider || "minimax", keys); } catch (e) { tts.note = e.message; }
            if (tts.audioBase64) send("audio", { seq: n, text: sentence, audioBase64: tts.audioBase64, audioMime: tts.mime || "audio/mpeg" });
            else send("audio_skipped", { seq: n, text: sentence, note: tts.note || "未生成音频" });
          });
        }});
        await ttsChain;
        if (full) {
          lv.tr.push({ who: "bro", n: st.profile.otherName || "对方", t: full });
          if (lv.tr.length > 200) lv.tr = lv.tr.slice(-200);
        }
        send("done", { seq, text: full });
        res.end();
      } catch (e) {
        if (!controller.signal.aborted) send("error", { message: e.message || "流式生成失败" });
        if (!res.destroyed) res.end();
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/call/turn") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      const st = loadState(roomId);
      const lv = getLive(roomId);
      if (!isOwnerRoom(roomId)) {
        if (body.apiConfig) lv.ephemeralApiConfig = cleanApiConfig(body.apiConfig);
        if (body.ttsProvider) lv.ephemeralTtsProvider = String(body.ttsProvider).trim();
      }
      const keys = resolveRoomKeys(roomId, st, body.apiConfig || lv.ephemeralApiConfig);
      let mode = body.connectMode || st.prefs.connectMode || (canWakeForRoom(roomId) ? "aru_mcp" : CFG.defaultConnectMode);
      if (mode === "aru_mcp" && !canWakeForRoom(roomId)) {
        mode = "room_mcp";
      }
      if ((mode === "aru_mcp" || mode === "room_mcp") && !isOwnerRoom(roomId) && !CFG.publicMcpEnabled) {
        return sendJson(res, 403, { ok: false, error: "本站已关闭对外 MCP 入口，请使用直连模型 API 或下载源码自行部署" });
      }
      let userText = String(body.text || "").trim();
      let userEmo = String(body.userEmo || lv.faceEmo || "平静").trim();
      const faceEmo = String(body.faceEmo || lv.faceEmo || "平静").trim();

      if (body.audioBase64) {
        const stt = await transcribeAudio(body.audioBase64, body.audioMime || "audio/wav", keys);
        if (stt.text) userText = stt.text;
        if (stt.emo) userEmo = stt.emo;
        if (!userText) return sendJson(res, 200, { ok: true, empty: true, sttNote: "SiliconFlow 已返回，但没有识别到有效文字。请检查录音时长、输入音量或音频格式。" });
      }

      if (!lv.inCall) { lv.inCall = true; lv.startedAt = Date.now(); }
      lv.userEmo = userEmo;
      lv.faceEmo = faceEmo;
      lv.companion = !!body.companion;
      if (body.imageBase64) {
        lv.latestImageBase64 = String(body.imageBase64);
        lv.latestImageAt = Date.now();
      }
      if (userText) {
        lv.tr.push({ who: "me", n: st.profile.meName || "我", t: userText });
        if (lv.tr.length > 200) lv.tr = lv.tr.slice(-200);
      }

      if (mode === "rain_direct") {
        if (!CFG.aruRainRoom || sanitizeRoomId(roomId) !== sanitizeRoomId(CFG.aruRainRoom)) return sendJson(res, 403, { ok: false, error: "Aru 副本直连仅允许配置的 ARU_RAIN_ROOM 使用" });
        if (rainActiveRooms.has(roomId)) return sendJson(res, 409, { ok: false, error: "rain.turn_active", message: "上一轮仍在执行，请等待或先中断" });
        rainActiveRooms.add(roomId);
        const turnId = "rain_" + randomUUID().slice(0, 10);
        try {
          const recentFrame = body.imageBase64 || (lv.latestImageAt && Date.now() - lv.latestImageAt < 6000 ? lv.latestImageBase64 : "");
          const rain = await sendRainDirectTurn({ roomId, text: userText, userEmo, faceEmo, companion: !!body.companion, imageBase64: recentFrame });
          const speechText = stripMessageMeta(rain.text) || "我在听";
          const caption = stripSpeechTags(speechText) || speechText;
          lv.tr.push({ who: "bro", n: st.profile.otherName || "对方", t: caption });
          let tts = { audioBase64: "", mime: "", used: "off", note: "" };
          try { tts = await synthTTS(speechText, body.ttsProvider || st.prefs.ttsProvider || "minimax", keys); } catch (e) { tts.note = e.message; }
          return sendJson(res, 200, { ok: true, room: roomId, mode, turnId, rainConversationId: rain.conversationId, caption, speechText: caption, broEmotion: "温和", audioBase64: tts.audioBase64, audioMime: tts.mime || "audio/mpeg", ttsUsed: tts.used, ttsNote: tts.note || "" });
        } catch (e) {
          return sendJson(res, 502, { ok: false, mode, turnId, error: `Aru 副本直连失败：${e.message}` });
        } finally {
          rainActiveRooms.delete(roomId);
        }
      }

      if (mode === "aru_mcp" || mode === "room_mcp") {
        const activePending = lv.pendingTurns.filter(isPendingTurn);
        if (body.interrupt === true) {
          for (const old of activePending) { old.status = "cancelled"; old.answered = true; old.cancelledAt = Date.now(); }
        } else if (activePending.length) {
          return sendJson(res, 409, { ok: false, error: "conversation.turn_active", message: "上一轮仍在等待 MCP 回复；请先打断或等待完成", activeTurnId: activePending[activePending.length - 1].turnId });
        }
        const turnId = "turn_" + randomUUID().slice(0, 8);
        const turn = {
          turnId,
          room: roomId,
          text: userText,
          userEmo,
          faceEmo,
          companion: !!body.companion,
          imageBase64: body.imageBase64 || "",
          createdAt: new Date().toISOString(),
          answered: false
        };
        pushPendingTurn(roomId, turn);
        let wakeRes = { skipped: true };
        if (mode === "aru_mcp" && canWakeForRoom(roomId)) {
          const wakeMsg = `[SawU 通话实时消息 · room=${roomId} · turnId=${turnId}]\n${st.profile.meName || "对方"}说：${userText || "（看着镜头）"}\n语音情绪：${userEmo} | 面部表情：${faceEmo}${turn.imageBase64 ? " | 已附带摄像头画面" : ""}\n请立刻调用 sawu_get_pending_turn(room=\"${roomId}\") 查看详情与画面，并用 sawu_reply(room=\"${roomId}\") 把回复发回 SawU。`;
          try { wakeRes = await pushToAruWake(wakeMsg, roomId); } catch (e) { wakeRes = { ok: false, error: e.message }; }
        }
        return sendJson(res, 200, {
          ok: true,
          room: roomId,
          mode,
          waitingReply: true,
          turnId,
          userText,
          userEmotion: userEmo,
          wake: wakeRes
        });
      }

      const reply = await askStandalone({
        userText,
        userEmo,
        history: body.history || [],
        imageBase64: body.imageBase64 || "",
        companion: !!body.companion,
        keys
      });
      lv.tr.push({ who: "bro", n: st.profile.otherName || "对方", t: reply.caption });
      let tts = { audioBase64: "", mime: "", used: "off", note: "" };
      try { tts = await synthTTS(reply.speech, body.ttsProvider || st.prefs.ttsProvider || "minimax", keys); } catch (e) { tts.note = e.message; }
      return sendJson(res, 200, {
        ok: true,
        room: roomId,
        mode: "backend",
        userText,
        userEmotion: reply.userEmotion,
        caption: reply.caption,
        speechText: reply.speech,
        broEmotion: reply.broEmotion,
        audioBase64: tts.audioBase64,
        audioMime: tts.mime,
        ttsUsed: tts.used,
        ttsNote: tts.note || ""
      });
    }

    if (req.method === "POST" && url.pathname === "/api/call/tts") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      const st = loadState(roomId);
      const keys = resolveRoomKeys(roomId, st, body.apiConfig);
      const text = String(body.text || "").trim();
      const provider = String(body.ttsProvider || st.prefs.ttsProvider || "minimax").trim();
      const tts = await synthTTS(text, provider, keys);
      return sendJson(res, 200, {
        ok: true,
        room: roomId,
        audioBase64: tts.audioBase64 || "",
        audioMime: tts.mime || "audio/mpeg",
        ttsUsed: tts.used,
        ttsNote: tts.note || ""
      });
    }

    if (req.method === "POST" && url.pathname === "/api/call/decline") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      const text = String(body.text || "现在不方便接 晚点回拨").trim();
      let wakeOk = false;
      try {
        const r = await pushToAruWake(`[SawU 拒接快捷回复 · room=${roomId}] ${text}`, roomId);
        wakeOk = !!r.ok;
      } catch {}
      const wk = await pushWebhook({ type: "decline", room: roomId, text }).catch(() => ({ ok: false }));
      return sendJson(res, 200, { ok: true, room: roomId, synced: wakeOk || !!wk.ok });
    }

    if (req.method === "POST" && url.pathname === "/api/call/summary") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const roomId = getRoomId(req, url, body);
      const st = loadState(roomId);
      const lv = getLive(roomId);
      const keys = resolveRoomKeys(roomId, st, body.apiConfig);
      const rawTr = Array.isArray(body.tr) ? body.tr : [];
      const tr = rawTr.map(x => ({
        who: x?.who === "me" ? "me" : "bro",
        n: String(x?.n || (x?.who === "me" ? (st.profile.meName || "我") : (st.profile.otherName || "对方"))),
        t: stripSpeechTags(x?.t || "")
      })).filter(x => x.t);
      const note = String(body.note || "").trim();
      const dur = String(body.dur || "00分10秒");
      const type = String(body.type || "video");
      const otherName = st.profile.otherName || "对方";
      const typeLabel = type === "companion" ? "挂机陪伴" : (type === "audio" ? "语音通话" : "视频通话");
      let title = body.title || `${otherName} · ${typeLabel}`;
      let summary = body.summary || "";

      if (tr.length && keys.llmUrl && keys.llmKey && !body.skipLLM) {
        try {
          const textLines = tr.map(x => `${x.n}: ${x.t}`).join("\n");
          const resp = await postJsonAny(keys.llmUrl, { Authorization: `Bearer ${keys.llmKey}` }, {
            model: keys.llmModel || "gemini-2.5-flash",
            messages: [
              { role: "system", content: "把下面通话记录总结成 1-2 句简洁摘要（不超过60字），顺便给个短标题。仅输出 JSON {\"title\":\"...\",\"summary\":\"...\"}" },
              { role: "user", content: textLines }
            ],
            temperature: 0.4,
            max_tokens: 2000
          });
          const raw = (resp?.choices?.[0]?.message?.content || "").replace(/^```json\s*|```$/gi, "").trim();
          const m = raw.match(/\{[\s\S]*\}/);
          const j = JSON.parse(m ? m[0] : raw);
          if (j.title) title = String(j.title).trim();
          if (j.summary) summary = String(j.summary).trim();
        } catch {}
      }
      if (!summary) {
        summary = tr.slice(-2).map(x => `${x.n}：${x.t}`).join(" / ").slice(0, 80) || "通话已结束并保存记录。";
      }

      lv.inCall = false;
      let wakeOk = false;
      let wkOk = false;
      let rainSaved = false;
      if (body.sendToAru !== false && canWakeForRoom(roomId)) {
        try {
          const msg = `${typeLabel}结束`;
          const wr = await pushToAruWake(msg, roomId);
          wakeOk = !!wr.ok;
        } catch {}
      }
      if (body.sendToAru !== false) {
        const wk = await pushWebhook({ type: "summary", room: roomId, title, dur, summary, note, tr }).catch(() => ({ ok: false }));
        wkOk = !!wk.ok;
        if (CFG.aruRainRoom && sanitizeRoomId(roomId) === sanitizeRoomId(CFG.aruRainRoom) && CFG.aruSaveSummaries) {
          const lastLines = tr.slice(-3).map(x => `${x.n || "发言者"}：${x.t || ""}`).join("\n");
          const content = `通话时长：${dur}\n摘要：${summary}${note ? `\n备注：${note}` : ""}${lastLines ? `\n关键片段：\n${lastLines}` : ""}`;
          const saved = await pushRainSummaryToCognition({ title: `SawU 通话记录：${title}`, content }).catch(() => ({ ok: false }));
          rainSaved = !!saved.ok;
        }
      }

      const rec = {
        id: body.id || "rec_" + Date.now(),
        type,
        title,
        time: body.time || new Date().toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" }),
        dur,
        synced: wakeOk || wkOk || rainSaved,
        summary,
        tr
      };
      const idx = st.records.findIndex(r => r.id === rec.id);
      if (idx >= 0) st.records[idx] = rec; else st.records.unshift(rec);
      saveState(st, roomId);
      return sendJson(res, 200, { ok: true, room: roomId, record: rec, synced: rec.synced, wakeSynced: wakeOk, webhookSynced: wkOk, rainCognitionSaved: rainSaved });
    }

    if (req.method === "GET" && (url.pathname === "/manifest.json" || /^\/r\/[^/]+\/manifest\.json$/.test(url.pathname))) {
      let rid = url.searchParams.get("room") ? sanitizeRoomId(url.searchParams.get("room")) : "";
      if (!rid && url.pathname.startsWith("/r/")) {
        rid = sanitizeRoomId(decodeURIComponent(url.pathname.slice(3).split("/")[0] || ""));
      }
      if (!rid && req.headers.referer) {
        try {
          const ru = new URL(req.headers.referer);
          if (ru.searchParams.get("room")) rid = sanitizeRoomId(ru.searchParams.get("room"));
          else if (ru.pathname.startsWith("/r/")) rid = sanitizeRoomId(decodeURIComponent(ru.pathname.slice(3).split("/")[0] || ""));
        } catch {}
      }
      const mf = JSON.parse(readFileSync(join(PUBLIC_DIR, "manifest.json"), "utf8"));
      if (rid) {
        mf.start_url = "/r/" + encodeURIComponent(rid);
        mf.id = "/r/" + encodeURIComponent(rid);
        mf.scope = "/";
      }
      res.writeHead(200, Object.assign({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }, CORS_HEADERS));
      return res.end(JSON.stringify(mf));
    }
    let rel = (url.pathname === "/" || url.pathname.startsWith("/r/")) ? "/index.html" : decodeURIComponent(url.pathname);
    if (rel.includes("..")) return res.writeHead(403).end("Forbidden");
    const filePath = join(PUBLIC_DIR, rel);
    if (!existsSync(filePath)) return res.writeHead(404).end("Not Found");
    const ext = extname(filePath).toLowerCase();
    if (rel === "/index.html") {
      let html = readFileSync(filePath, "utf8");
      let htmlRoom = url.searchParams.get("room") ? sanitizeRoomId(url.searchParams.get("room")) : "";
      if (!htmlRoom && url.pathname.startsWith("/r/")) {
        const seg = decodeURIComponent(url.pathname.slice(3).split("/")[0] || "");
        if (seg) htmlRoom = sanitizeRoomId(seg);
      }
      if (htmlRoom) {
        const mfHref = "/r/" + encodeURIComponent(htmlRoom) + "/manifest.json";
        html = html.replace("<link rel=\"manifest\" href=\"/manifest.json\">", "<link rel=\"manifest\" href=\"" + mfHref + "\">");
      }
      res.writeHead(200, Object.assign({ "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }, CORS_HEADERS));
      return res.end(html);
    }
    res.writeHead(200, Object.assign({ "Content-Type": MIME[ext] || "application/octet-stream", "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=3600" }, CORS_HEADERS));
    res.end(readFileSync(filePath));
  } catch (e) {
    sendJson(res, 500, { ok: false, error: e.message });
  }
}).listen(PORT, HOST, () => console.log(`SawU multi-room secured listening on :${PORT}`));
