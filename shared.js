// 뷰어와 기록 화면이 함께 쓰는 것들
export const FOCUS_GAP = 180; // 이 초 안에 다시 읽으면 집중이 이어진 것으로 본다

export const BASIC = "기본";

export async function loadAll() {
  const s = await chrome.storage.local.get(null), done = s.records || [], ids = new Set(done.map((r) => r.id));
  const pick = (p) => Object.keys(s).filter((k) => k.startsWith(p)).map((k) => s[k]);
  const live = pick("live:").filter((r) => !ids.has(r.id)); // 읽는 중이거나 탭을 닫아 남은 기록
  return {
    records: [...live, ...done].sort((a, b) => b.at - a.at),
    papers: pick("paper:").sort((a, b) => b.at - a.at),   // 읽던 논문과 멈춘 곳
    list: pick("list:").sort((a, b) => b.at - a.at),      // 읽을 논문
    notes: pick("note:").sort((a, b) => a.page - b.page || a.i - b.i),
    pens: pick("hl:").sort((a, b) => a.page - b.page || a.i - b.i), // 칠해 둔 하이라이트
    cats: s.cats || [BASIC],
  };
}

// 이어 읽은 기록들을 한 덩어리로 묶는다. [{from, to}] 오래된 것부터
export function focusRuns(records) {
  const out = [];
  for (const r of records.map((r) => ({ from: r.at - r.seconds * 1000, to: r.at })).sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && r.from - last.to <= FOCUS_GAP * 1000) last.to = Math.max(last.to, r.to); else out.push(r);
  }
  return out;
}
export const longest = (runs, from, to) => runs.reduce((m, r) => Math.max(m, Math.min(r.to, to) - Math.max(r.from, from)), 0) / 1000;
export const minutes = (s) => (s <= 0 ? "–" : s < 60 ? "1분 미만" : s < 3600 ? `${Math.floor(s / 60)}분` : `${Math.floor(s / 3600)}시간 ${Math.floor(s % 3600 / 60)}분`);
export const progress = (p) => (p.done ? "다 읽음" : `${Math.floor(p.frac * 100)}% 읽음, ${p.page}쪽에서 멈춤`);
export const viewerLink = (p) => "viewer.html?" + (p.url ? "file=" + encodeURIComponent(p.url) : "local=" + encodeURIComponent(p.key));

// ── 내 컴퓨터 파일의 위치 ─────────────────────────────────
// 경로는 알 수 없고 파일을 가리키는 핸들만 받는다. 핸들은 chrome.storage에 못 넣어 IndexedDB에 둔다.
let opening;
const files = async (mode, act) => {
  opening ||= new Promise((ok, fail) => {
    const q = indexedDB.open("files", 1);
    q.onupgradeneeded = () => q.result.createObjectStore("files");
    q.onsuccess = () => ok(q.result);
    q.onerror = () => fail(q.error);
  });
  const store = (await opening).transaction("files", mode).objectStore("files");
  return new Promise((ok, fail) => { const q = act(store); q.onsuccess = () => ok(q.result); q.onerror = () => fail(q.error); });
};
export const saveFile = (key, handle) => files("readwrite", (s) => s.put(handle, key));
export const getFile = (key) => files("readonly", (s) => s.get(key));
export const forgetFile = (key) => files("readwrite", (s) => s.delete(key));
export const savedFiles = async () => new Set(await files("readonly", (s) => s.getAllKeys()).catch(() => []));

// 붙여넣은 글자를 PDF 주소로 바꾼다. arXiv는 번호, 초록, PDF, HTML 주소 모두 된다. 알 수 없으면 null
export function toPdfUrl(text) {
  let u = text.trim().replace(/^arxiv:\s*/i, "");
  if (/^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/.test(u)) u = "https://arxiv.org/pdf/" + u;
  if (!/^(https?|file):/i.test(u)) u = "https://" + u;
  u = u.replace(/^https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf|html)\/([^?#]+).*/i, "https://arxiv.org/pdf/$1");
  return URL.canParse(u) && (u.startsWith("file:") || new URL(u).hostname.includes(".")) ? u : null;
}
// 같은 논문이면 버전(v1, v2)이 달라도 같은 이름표를 쓴다.
export const paperKey = (url) => url.replace(/(arxiv\.org\/pdf\/.+?)(v\d+)?(\.pdf)?$/, "$1");

async function findTitle(url) {
  const id = url.match(/arxiv\.org\/pdf\/(.+?)(?:\.pdf)?$/)?.[1];
  const last = decodeURIComponent(url.split(/[?#]/)[0].split("/").pop() || url);
  if (!id) return last;
  try {
    const html = await (await fetch("https://arxiv.org/abs/" + id)).text();
    const tag = html.match(/<meta[^>]+name="citation_title"[^>]*>/i)?.[0].match(/content="([^"]*)"/i)?.[1];
    const plain = tag?.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
    return plain || "arXiv " + id;
  } catch { return "arXiv " + id; }
}
export async function addToList(url, cat, title) {
  const key = paperKey(url), old = (await chrome.storage.local.get("list:" + key))["list:" + key];
  await chrome.storage.local.set({ ["list:" + key]: { key, url, title: title || old?.title || await findTitle(url), cat, at: old?.at || Date.now() } });
}
export async function addCat(name) {
  const { cats = [BASIC] } = await chrome.storage.local.get("cats");
  if (!cats.includes(name)) await chrome.storage.local.set({ cats: [...cats, name] });
}

// ── 백업 ────────────────────────────────────────────────
const BACKUP = "reading-speed-pdf";
const ITEM = /^(paper|list|note|hl):/, SETTING = ["color", "penColor", "unit", "mode", "arxivAuto", "folded", "ttsRate", "ttsVoice", "ttsTimes"];
export async function exportAll() {
  return JSON.stringify({ app: BACKUP, at: Date.now(), data: await chrome.storage.local.get(null) });
}
// 지금 있는 것에 합친다. 겹치면 나중 것을 남기고, 지금 정해 둔 설정은 바꾸지 않는다. 백업 파일이 아니면 null
export async function importAll(text) {
  let file;
  try { file = JSON.parse(text); } catch { return null; }
  const d = file?.data;
  if (file?.app !== BACKUP || !d || typeof d !== "object") return null;
  const s = await chrome.storage.local.get(null), out = {};
  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  for (const [k, v] of Object.entries(d)) if (ITEM.test(k) && isObj(v) && (!s[k] || v.at > s[k].at)) out[k] = v;
  for (const k of SETTING) if (k in d && !(k in s)) out[k] = d[k];
  const live = Object.keys(d).filter((k) => k.startsWith("live:")).map((k) => d[k]);
  const byId = new Map([...live, ...(Array.isArray(d.records) ? d.records : []), ...(s.records || [])]
    .filter((r) => isObj(r) && r.id && r.at > 0 && r.seconds > 0).map((r) => [r.id, r]));
  out.records = [...byId.values()].sort((a, b) => b.at - a.at).slice(0, 20000);
  out.cats = [...new Set([...(s.cats || [BASIC]), ...(Array.isArray(d.cats) ? d.cats.filter((c) => typeof c === "string") : [])])];
  await chrome.storage.local.set(out);
  const n = (p) => Object.keys(d).filter((k) => k.startsWith(p)).length;
  return { list: n("list:"), papers: n("paper:"), notes: n("note:"), pens: n("hl:") };
}
