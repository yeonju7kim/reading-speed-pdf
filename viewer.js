import * as pdfjsLib from "./lib/pdf.min.mjs";
import { loadAll, focusRuns, longest, minutes, progress, viewerLink, FOCUS_GAP, BASIC, toPdfUrl, paperKey, addToList, addCat, exportAll, importAll, saveFile, getFile, forgetFile, savedFiles } from "./shared.js";
globalThis.pdfjsLib = pdfjsLib;
const { EventBus, PDFViewer, PDFLinkService } = await import("./lib/pdf_viewer.mjs");
// 소리로 듣는 동안 다른 탭을 봐도 다음 쪽이 그려지게 한다. 가려진 탭에서는 원래 멈춘다.
const frame = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (fn) => {
  if (!document.hidden) return frame(fn);
  const c = new MessageChannel();
  c.port1.onmessage = () => { c.port1.close(); fn(performance.now()); };
  c.port2.postMessage(0);
  return 0;
};
const lib = (p) => chrome.runtime.getURL("lib/" + p);
pdfjsLib.GlobalWorkerOptions.workerSrc = lib("pdf.worker.min.mjs");

// ── 기록 기준: 복사하려고 짧게 드래그한 것은 평균에 넣지 않는다 ──
const MIN_SECONDS = 3;
const MIN_WORDS = 10;
const MAX_WPM = 1500;
// 이만큼 넘기지 않으면 쉬는 것으로 보고, 마지막으로 넘긴 곳까지만 저장한다.
const IDLE_SECONDS = 60;
const IDLE_WPM = 50; // 긴 문단은 이 속도로 읽는 시간만큼 더 기다린다

const $ = (id) => document.getElementById(id);
const num = (n) => Math.round(n).toLocaleString("ko-KR");

// ── PDF 뷰어 ─────────────────────────────────────────────
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 });
const viewer = new PDFViewer({ container: $("container"), viewer: $("viewer"), eventBus, linkService, annotationEditorMode: -1 });
linkService.setViewer(viewer);
eventBus.on("pagesinit", () => { viewer.currentScaleValue = "page-width"; });
eventBus.on("pagechanging", (e) => { $("page").value = e.pageNumber; });

let docTitle = "";
let doc = null; // { key, url, pages, words: [쪽별 단어 수], body: 참고문헌 전까지 단어 수 }
let task = null;

function say(message, button, onClick) {
  $("empty").hidden = $("msg").hidden = false;
  $("home").hidden = true;
  $("message").textContent = message;
  $("action").hidden = !button;
  $("action").textContent = button || "";
  $("action").onclick = onClick || null;
}

async function openData(data, name, source = "", handle = null) {
  cancelDrag();
  if (run?.done.length) takeBreak();
  cancelLines();
  closeEditor();
  doc = null;
  const mine = pdfjsLib.getDocument({
    data, cMapUrl: lib("cmaps/"), cMapPacked: true, standardFontDataUrl: lib("standard_fonts/"),
    wasmUrl: lib("wasm/"), iccUrl: lib("iccs/"), isEvalSupported: false,
  });
  const old = task;
  task = mine;
  mine.onPassword = (update, reason) => {
    const pw = prompt(reason === 2 ? "비밀번호가 맞지 않아요. 다시 입력하세요." : "이 PDF의 비밀번호를 입력하세요.");
    if (pw === null) mine.destroy(); else update(pw);
  };
  let pdf;
  try { pdf = await mine.promise; } catch (e) {
    if (task !== mine) return;
    console.error(e);
    viewer.setDocument(null); $("nav").hidden = true; old?.destroy();
    say("이 파일을 PDF로 열 수 없어요. 파일이 손상됐거나 비밀번호가 필요할 수 있어요.");
    return;
  }
  if (task !== mine) return;
  docTitle = name;
  $("title").textContent = document.title = name;
  setOriginal(source);
  showBar(); hideBar(2000); // 막대가 어디 있는지 알 수 있게 잠깐 보여 준다
  viewer.setDocument(pdf);
  linkService.setDocument(pdf);
  old?.destroy();
  $("pages").textContent = `/ ${pdf.numPages}`;
  $("page").value = 1;
  $("nav").hidden = false;
  $("empty").hidden = $("home").hidden = $("resume").hidden = true;
  $("memo").hidden = $("pen").hidden = $("speak").hidden = $("rate").hidden = false;
  idle();
  const url = source || "";
  doc = { key: url ? paperKey(url) : "fp:" + pdf.fingerprints[0], url, pages: pdf.numPages, words: null, body: 0 };
  linkStats(doc);
  if (!url) {
    if (handle) await saveFile(doc.key, handle).catch(console.error);
    if (task !== mine) return;
    // 새로고침하거나 기록 화면에서 돌아와도 이 파일이 열리게 한다.
    history.replaceState(null, "", handle || (await savedFiles()).has(doc.key) ? viewerLink(doc) : "viewer.html");
  }
  render();
  await study(pdf, doc, name, () => task === mine);
}

// 제목, 쪽별 단어 수, 본문이 끝나는 곳(참고문헌)을 알아내고, 지난번에 멈춘 곳이 있으면 거기로 간다.
async function study(pdf, d, name, current) {
  const words = [];
  let all = "", body = 0, bodyEnded = false, sum = 0, big = { h: 0, text: "" };
  for (let n = 1; n <= pdf.numPages; n++) {
    const { items } = await (await pdf.getPage(n)).getTextContent();
    if (!current()) return;
    let text = "";
    for (const t of items) {
      if (t.str === undefined) continue;
      if (n === 1 && Math.abs(t.transform[1]) < 0.01 && t.str.trim()) {
        if (t.height > big.h + 0.5) big = { h: t.height, text: t.str }; else if (Math.abs(t.height - big.h) <= 0.5) big.text += " " + t.str;
      }
      text += t.str + (t.hasEOL ? "\n" : "");
    }
    const ref = !bodyEnded && n > 1 ? text.search(/^\s*(\d+\.?\s*)?(references|bibliography|참고\s*문헌)\s*$/im) : -1;
    if (ref >= 0) { body = sum + count(text.slice(0, ref)).words; bodyEnded = true; }
    words.push(count(text).words);
    if (n <= 3) { all += text; d.lang = langOf(all); fillVoices(); }
    sum += words.at(-1);
    if (n === 5 && !sum) $("state").textContent = "앞쪽에 글자 정보가 없어요. 스캔한 PDF라면 OCR을 거쳐야 잴 수 있어요.";
  }
  if (!sum) { $("state").textContent = "글자 정보가 없는 PDF예요. OCR을 거쳐야 잴 수 있어요."; return; }
  const meta = (await pdf.getMetadata().catch(() => null))?.info?.Title?.trim() || "";
  if (!current()) return;
  const guess = big.text.replace(/\s+/g, " ").trim();
  docTitle = meta.length > 10 && !/\.(docx?|tex|dvi|pdf)$|^untitled|microsoft word/i.test(meta) ? meta : guess.length > 10 && guess.length < 250 ? guess : name;
  $("title").textContent = document.title = docTitle;
  d.words = words;
  d.body = body || sum;
  const key = "paper:" + d.key, saved = (await chrome.storage.local.get(key))[key];
  await viewer.pagesPromise;
  if (!current()) return;
  d.place = saved || null;
  if (!run) { if (saved && !saved.done) await goPlace(); }
  else savePlace(run.cur);
  render();
}

$("urlform").onsubmit = async (e) => {
  e.preventDefault();
  const u = $("url").value.trim() && toPdfUrl($("url").value);
  if (!u) { $("lempty").textContent = "주소를 알아볼 수 없어요. arXiv 번호나 https로 시작하는 PDF 주소를 넣어 주세요."; return; }
  if (e.submitter?.value === "open") { location.href = viewerLink({ url: u }); return; }
  $("url").value = "";
  $("lempty").textContent = "저장하는 중이에요";
  await addToList(u, tab || BASIC);
};

const openFile = async (f, handle) => { if (f) await openData(new Uint8Array(await f.arrayBuffer()), f.name, "", handle?.kind === "file" ? handle : null); };
async function pickFile() {
  if (!window.showOpenFilePicker) { $("file").click(); return; }
  let handle;
  try { [handle] = await showOpenFilePicker({ id: "pdf", types: [{ description: "PDF", accept: { "application/pdf": [".pdf"] } }] }); } catch (e) {
    if (e.name !== "AbortError") $("file").click();
    return;
  }
  await openFile(await handle.getFile(), handle);
}
// 저장해 둔 위치의 PDF를 연다. 크롬이 허락을 다시 물을 수 있는데, 그건 클릭했을 때만 물을 수 있다.
async function openLocal(key, clicked) {
  say("PDF를 불러오는 중이에요.");
  const handle = await getFile(key).catch(() => null);
  if (!handle) return say("이 PDF의 위치가 저장돼 있지 않아요.\n같은 PDF를 한 번 골라 주면 멈춘 곳부터 이어지고, 다음부터는 바로 열려요.", "PDF 고르기", pickFile);
  // AppData 같은 시스템 폴더의 파일이면 크롬이 아예 대답하지 않는다.
  let ok = await Promise.race([handle.queryPermission({ mode: "read" }), new Promise((r) => setTimeout(r, 3000, "blocked"))]);
  if (ok === "blocked") return say(`${handle.name}은(는) 크롬이 다시 열 수 없는 폴더에 있어요.\n문서나 다운로드 폴더로 옮긴 뒤 다시 골라 주세요. 멈춘 곳부터 이어져요.`, "PDF 고르기", pickFile);
  if (ok !== "granted" && clicked) ok = await handle.requestPermission({ mode: "read" }).catch(() => "denied");
  if (ok !== "granted") return say(`${handle.name}을(를) 열려면 파일 접근을 허용해 주세요.\n‘방문할 때마다 허용’을 고르면 다음부터 묻지 않아요.`, "허용하고 열기", () => openLocal(key, true));
  let file;
  try { file = await handle.getFile(); } catch (e) {
    console.warn(e);
    return say(`${handle.name}이(가) 원래 있던 곳에 없어요.\n옮겼거나 이름을 바꿨다면 다시 골라 주세요. 멈춘 곳부터 이어져요.`, "PDF 고르기", pickFile);
  }
  await openFile(file, handle);
}

// file:// 주소는 fetch로 읽을 수 없어 XHR을 쓴다.
// 접속 확인이나 로그인을 거친 사이트에서도 열리게 쿠키를 함께 보낸다. 그래서 막히는 곳은 쿠키 없이 다시 받는다.
const load = (url) => get(url, true).catch((e) => (e.message === "network" ? get(url, false) : Promise.reject(e)));
let landed = ""; // 다른 주소로 넘어갔으면 그 주소
const get = (url, cookies) => new Promise((ok, fail) => {
  const x = new XMLHttpRequest();
  x.open("GET", url);
  x.withCredentials = cookies;
  x.responseType = "arraybuffer";
  x.onload = () => (landed = x.responseURL, x.response?.byteLength && (x.status === 200 || x.status === 0) ? ok(new Uint8Array(x.response)) : fail(new Error("HTTP " + x.status)));
  x.onerror = () => fail(new Error("network"));
  x.send();
});

async function openUrl(url, auto = false) {
  const u = new URL(url);
  setOriginal(url); // 접근 허용을 묻거나 불러오지 못했을 때도 돌아갈 수 있게 먼저 보여 준다.
  let name = u.pathname.split("/").pop() || u.hostname;
  try { name = decodeURIComponent(name); } catch { /* 그대로 쓴다 */ }
  if (u.protocol === "file:") {
    if (!(await chrome.extension.isAllowedFileSchemeAccess())) {
      return say("내 컴퓨터의 PDF를 바로 열려면 확장 프로그램 설정에서 ‘파일 URL에 대한 액세스 허용’을 켜세요.\n켜지 않아도 파일을 여기에 끌어다 놓으면 열려요.",
        "설정 열기", () => chrome.tabs.create({ url: "chrome://extensions/?id=" + chrome.runtime.id }));
    }
  } else {
    const perm = { origins: [`${u.protocol}//${u.hostname}/*`] };
    if (!(await chrome.permissions.contains(perm))) {
      return say(`${u.hostname}의 PDF를 불러오려면 이 사이트 접근을 허용해 주세요.`, "허용하고 열기", async () => {
        if (await chrome.permissions.request(perm)) openUrl(url);
      });
    }
  }
  say("PDF를 불러오는 중이에요.");
  try {
    const data = await load(url);
    if (auto && !new TextDecoder("latin1").decode(data.subarray(0, 1024)).includes("%PDF")) throw new Error("not a PDF"); // 접속 확인 화면 등
    await openData(data, name, url);
    if (auto && doc) history.replaceState(null, "", viewerLink(doc));
  } catch (e) {
    console.error(e);
    // 자동으로 열었는데 사이트가 막으면 원래 화면을 보여 준다. 방금 그랬던 주소면 되풀이하지 않는다.
    if (auto && !(sessionStorage.back === url && Date.now() - sessionStorage.backAt < 15000)) {
      sessionStorage.back = url; sessionStorage.backAt = Date.now();
      return goOriginal(true);
    }
    say("PDF를 불러오지 못했어요. 파일을 내려받아 여기에 끌어다 놓으세요.");
  }
}

// ── 위쪽 막대 ─────────────────────────────────────────────
const bar = document.querySelector("header");
let barTimer = 0;
function hideBar(ms) {
  if (barTimer) return;
  barTimer = setTimeout(() => {
    barTimer = 0;
    if (bar.querySelector("select:open")) return hideBar(300); // 고르는 중에는 기다린다
    if (document.activeElement.matches("header select")) document.activeElement.blur(); // 고르지 않고 닫으면 초점이 남는다
    bar.classList.remove("show");
  }, ms);
}
function showBar() { clearTimeout(barTimer); barTimer = 0; bar.classList.add("show"); }
addEventListener("mousemove", (e) => {
  const shown = bar.classList.contains("show");
  if (e.clientY <= (shown ? bar.offsetHeight + 8 : 16)) { if (shown || !e.buttons) showBar(); } else if (shown) hideBar(300);
});
document.documentElement.addEventListener("mouseleave", () => hideBar(800));

$("open").onclick = pickFile;
let original = "";
function setOriginal(url) { original = /^http/.test(url) ? url : ""; $("original").hidden = !original; }
async function goOriginal(replace) {
  // 자동으로 여는 규칙이 다시 여기로 돌려보내지 않게, 이 탭에서는 이 논문을 그대로 둔다.
  const { id: tab } = await chrome.tabs.getCurrent(), dnr = chrome.declarativeNetRequest;
  const arxiv = paperKey(original).match(/arxiv\.org(\/pdf\/.+)/)?.[1];
  const filters = arxiv ? [arxiv] : [...new Set([original, landed || original])].map((u) => u.replace(/^https?:|#.*/g, "") + "|");
  const rules = await dnr.getSessionRules(), last = Math.max(0, ...rules.map((r) => r.id));
  await dnr.updateSessionRules({
    removeRuleIds: rules.filter((r) => r.condition.tabIds?.includes(tab)).map((r) => r.id),
    addRules: filters.map((urlFilter, i) => ({ id: last + 1 + i, priority: 2, action: { type: "allow" },
      condition: { urlFilter, ...(arxiv && { requestDomains: ["arxiv.org"] }), tabIds: [tab], resourceTypes: ["main_frame"] } })),
  });
  if (replace) location.replace(original); else location.href = original;
}
$("original").onclick = () => goOriginal(false);
$("file").onchange = (e) => { openFile(e.target.files[0]); e.target.value = ""; };
$("in").onclick = () => viewer.increaseScale();
$("out").onclick = () => viewer.decreaseScale();
$("fit").onclick = () => { viewer.currentScaleValue = "page-width"; };
$("page").onchange = (e) => {
  const n = parseInt(e.target.value, 10);
  if (n >= 1 && n <= viewer.pagesCount) viewer.currentPageNumber = n; else e.target.value = viewer.currentPageNumber;
};
addEventListener("resize", () => { if (viewer.currentScaleValue === "page-width") viewer.currentScaleValue = "page-width"; });
addEventListener("dragover", (e) => { e.preventDefault(); $("stage").classList.add("drop"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("stage").classList.remove("drop"); });
addEventListener("drop", async (e) => { e.preventDefault(); $("stage").classList.remove("drop");
  // 핸들은 이벤트가 끝나기 전에 달라고 해야 한다.
  const f = e.dataTransfer.files[0], asked = [...e.dataTransfer.items].find((t) => t.kind === "file")?.getAsFileSystemHandle?.();
  openFile(f, await asked?.catch(() => null));
});

// ── 드래그 측정 ──────────────────────────────────────────
// 선택 영역에서 PDF 글자만 모은다. 줄바꿈은 <br>로 들어 있다.
function selectedText() {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return "";
  const range = sel.getRangeAt(0);
  let out = "";
  for (const layer of $("viewer").querySelectorAll(".textLayer")) {
    if (!range.intersectsNode(layer)) continue;
    const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let n; (n = walk.nextNode());) {
      if (n.nodeName === "BR") { if (range.intersectsNode(n)) out += "\n"; continue; }
      if (n.nodeType !== Node.TEXT_NODE || !range.intersectsNode(n)) continue;
      out += n.data.slice(n === range.startContainer ? range.startOffset : 0, n === range.endContainer ? range.endOffset : undefined);
    }
    out += "\n";
  }
  return out;
}

function count(text) {
  const joined = text.replace(/([A-Za-z])[-\u00ad]\s*\n\s*(?=[a-z])/g, "$1"); // 줄 끝에서 잘린 영어 단어
  const words = joined.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  const chars = joined.replace(/\s/g, "").length;
  const lines = text.split("\n").filter((l) => /[\p{L}\p{N}]/u.test(l)).length;
  return { words, chars, lines };
}

let drag = null; // { start, last, words, chars }

function show(r, seconds) {
  const ready = r && seconds >= 1;
  $("wpm").textContent = ready ? num(r.words / seconds * 60) : "–";
  $("cpm").textContent = ready ? num(r.chars / seconds * 60) : "–";
  $("detail").textContent = r ? `${num(r.words)}단어, ${num(r.chars)}글자를 ${seconds.toFixed(1)}초에` : "";
}

function cancelDrag() {
  if (!drag) return;
  drag = null;
  document.body.classList.remove("reading");
  show(null);
  idle();
}

function measure() {
  const c = count(selectedText());
  if (c.words !== drag.words || c.chars !== drag.chars) Object.assign(drag, c, { last: performance.now() });
}

$("viewer").addEventListener("pointerdown", (e) => {
  if (mode !== "drag" || e.button !== 0 || e.shiftKey || e.detail > 1 || !e.target.closest(".textLayer")) return;
  $("pill").hidden = true;
  drag = { start: performance.now(), last: 0, words: 0, chars: 0, lines: 0 };
}, true);

document.addEventListener("selectionchange", () => {
  if (!drag) return;
  measure();
  if (drag.chars) { document.body.classList.add("reading"); $("state").textContent = "읽는 중"; }
});

// 읽는 동안 숫자가 계속 깜빡이지 않도록 0.5초마다만 갱신한다.
setInterval(() => { if (drag?.chars) show(drag, (drag.last - drag.start) / 1000); }, 500);

addEventListener("pointerup", (e) => {
  if (!drag) return;
  measure();
  const r = drag;
  drag = null;
  document.body.classList.remove("reading");
  if (!r.chars) return;
  // 끝까지 긁은 뒤 버튼을 누르고 있던 시간은 빼고, 마지막으로 선택이 늘어난 때까지 잰다.
  finish(r, (r.last - r.start) / 1000, e.clientX + 12, e.clientY + 16);
  const at = !$("pill").hidden && lineAt(e);
  if (at) savePlace({ page: at.page, i: at.i + 1 });
});
addEventListener("pointercancel", cancelDrag);
addEventListener("blur", cancelDrag);
addEventListener("keydown", (e) => { if (e.key === "Escape") { cancelDrag(); getSelection().empty(); } });

const skipReason = (r, seconds) => {
  if (seconds < MIN_SECONDS || r.words < MIN_WORDS) return "너무 짧아서 기록하지 않았어요";
  return r.words / seconds * 60 > MAX_WPM ? "너무 빨라서 기록하지 않았어요" : "";
};
const entry = (id, at, r, seconds, tts) => ({ ...(tts && { tts: true }), id, at, title: docTitle, words: r.words, chars: r.chars, lines: r.lines, seconds, paper: doc?.key, url: doc?.url });

function finish(r, seconds, x, y, id = crypto.randomUUID(), at = Date.now(), tts = false) {
  show(r, seconds);
  const wpm = r.words / seconds * 60;
  const skip = skipReason(r, seconds);
  $("state").textContent = skip || "기록했어요";
  if (skip) { chrome.storage.local.remove("live:" + id); return; }
  save(entry(id, at, r, seconds, tts));
  const pill = $("pill");
  pill.textContent = `${num(wpm)} 단어/분`;
  pill.hidden = false;
  pill.style.left = Math.max(8, Math.min(x, innerWidth - pill.offsetWidth - 8)) + "px";
  pill.style.top = Math.max(8, Math.min(y, innerHeight - pill.offsetHeight - 8)) + "px";
  clearTimeout(pill.timer);
  pill.timer = setTimeout(() => { pill.hidden = true; }, 3000);
}

// ── 줄 클릭 측정 ─────────────────────────────────────────
let mode = (await chrome.storage.local.get({ mode: "line" })).mode;
let run = null; // { id, start, last, lastAt, done: [묶음], cur: 묶음, pausedAt }  묶음 = { page, i, end, text }
let rest = null; // 쉬는 동안 표시해 두는 묶음
let unit = (await chrome.storage.local.get({ unit: "3" })).unit;
let busy = false;

function idle() { $("state").textContent = mode === "line" ? "읽을 첫 줄을 클릭하면 시작" : "드래그하면 시작"; }
function setMode(m) {
  cancelDrag(); cancelLines();
  getSelection().empty();
  mode = m;
  document.body.classList.toggle("line", m === "line");
  $("mLine").setAttribute("aria-pressed", m === "line");
  $("mDrag").setAttribute("aria-pressed", m === "drag");
  chrome.storage.local.set({ mode: m });
  idle();
}
$("mLine").onclick = () => setMode("line");
$("mDrag").onclick = () => setMode("drag");

const pageDiv = (n) => $("viewer").querySelector(`.page[data-page-number="${n}"]`);
const cache = new WeakMap();

// 글자 조각들을 눈에 보이는 줄로 묶는다. 좌표는 쪽 크기에 대한 비율이라 확대해도 그대로 쓴다.
// PDF 안의 글 순서를 따르므로 2단 논문은 왼쪽 단을 다 읽고 오른쪽 단으로 간다.
function linesOf(n) {
  const page = pageDiv(n);
  const layer = page?.querySelector(".textLayer");
  if (!layer || !layer.querySelector(".endOfContent")) return null; // 아직 그리는 중
  if (cache.has(layer)) return cache.get(layer);
  const P = layer.getBoundingClientRect();
  const lines = [];
  for (const span of layer.querySelectorAll("span")) {
    if (span.firstElementChild || !span.textContent) continue;
    const text = span.textContent;
    if (!text.trim()) { if (lines.length) lines.at(-1).text += " "; continue; }
    const r = span.getBoundingClientRect();
    if (r.height > r.width * 2 && text.trim().length > 2) continue; // 세로로 적힌 arXiv 표시 등
    const mid = (r.top + r.bottom) / 2;
    const line = lines.slice(-12).reverse().find((l) =>
      Math.abs(mid - l.mid) < 0.5 * Math.max(r.height, l.h) && r.left > l.x1 - 2.5 * l.h && r.left < l.x1 + 6 * l.h);
    if (line) {
      if (r.left - line.x1 > 0.15 * line.h) line.text += " ";
      line.text += text;
      if (r.height > line.h) { line.h = r.height; line.mid = mid; }
      line.x1 = Math.max(line.x1, r.right); line.y0 = Math.min(line.y0, r.top); line.y1 = Math.max(line.y1, r.bottom);
    } else lines.push({ text, h: r.height, mid, x0: r.left, x1: r.right, y0: r.top, y1: r.bottom });
  }
  const out = lines.filter((l) => (l.text.match(/\p{L}/gu) || []).length >= 3) // 쪽 번호, 수식 조각은 건너뛴다
    .map((l) => ({ text: l.text, x0: (l.x0 - P.left) / P.width, x1: (l.x1 - P.left) / P.width, y0: (l.y0 - P.top) / P.height, y1: (l.y1 - P.top) / P.height, mid: (l.mid - P.top) / P.height }));
  cache.set(layer, out);
  return out;
}

async function waitLines(n) {
  for (let t = 0; t < 100; t++) {
    const l = linesOf(n);
    if (l) return l;
    if (t === 0) viewer.scrollPageIntoView({ pageNumber: n });
    if (document.hidden) viewer.update(); // 가려진 탭에서는 스크롤 이벤트가 오지 않는다
    await new Promise((r) => { eventBus.on("textlayerrendered", r, { once: true }); setTimeout(r, 100); });
  }
  return [];
}

function lineAt(e) {
  const page = e.target.closest?.(".page");
  if (!page) return null;
  const n = +page.dataset.pageNumber;
  const P = (page.querySelector(".textLayer") || page).getBoundingClientRect();
  const x = (e.clientX - P.left) / P.width, y = (e.clientY - P.top) / P.height;
  let best = null, dist = 0.012; // 줄 사이 빈틈을 눌러도 가까운 줄을 고른다
  (linesOf(n) || []).forEach((l, i) => {
    if (x < l.x0 - 0.02 || x > l.x1 + 0.02) return;
    const d = Math.max(l.y0 - y, y - l.y1, 0) + Math.abs((l.y0 + l.y1) / 2 - y) * 0.01;
    if (d < dist) { dist = d; best = { page: n, i }; }
  });
  return best;
}

function mark(el, at) {
  const l = at && linesOf(at.page)?.[at.i];
  if (!l) return el.remove();
  const px = 0.004, py = 0.001;
  Object.assign(el.style, { left: (l.x0 - px) * 100 + "%", top: (l.y0 - py) * 100 + "%", width: (l.x1 - l.x0 + 2 * px) * 100 + "%", height: (l.y1 - l.y0 + 2 * py) * 100 + "%" });
  const page = pageDiv(at.page);
  if (el.parentNode !== page) page.append(el);
}
let marks = [];
function clearMarks() { for (const m of marks) m.remove(); marks = []; }
function markGroup(g, resting) {
  clearMarks();
  for (let i = g.i; i <= g.end; i++) {
    const el = Object.assign(document.createElement("div"), { className: resting ? "mark rest" : "mark" });
    mark(el, { page: g.page, i });
    marks.push(el);
  }
  if (!resting) paintVoice();
}

// 같은 단에서 바로 아래로 이어지는 줄인가
const follows = (a, b) => b.mid > a.mid && b.x0 < a.x1 && b.x1 > a.x0;

// at에서 시작해 한 번에 읽을 줄들을 묶는다. 단이나 쪽을 넘어가면 끊는다.
function groupAt({ page, i }) {
  const ls = linesOf(page), by = speaking ? "p" : unit; // 소리는 문단씩 읽어야 말이 끊기지 않는다
  const pitches = ls.slice(1).map((l, k) => (follows(ls[k], l) ? l.mid - ls[k].mid : 0)).filter(Boolean).sort((a, b) => a - b);
  const pitch = pitches[pitches.length >> 1] || 1;
  let end = i, right = ls[i].x1;
  while (end + 1 < ls.length) {
    const a = ls[end], b = ls[end + 1];
    if (!follows(a, b)) break;
    if (by !== "p") { if (end - i + 1 >= +by) break; } else {
      const wide = right - a.x0;
      if (b.mid - a.mid > pitch * 1.35) break;            // 문단 사이 간격, 제목
      if (end > i && b.x0 - a.x0 > 0.012 && b.x0 - a.x0 < 0.06) break; // 첫 줄 들여쓰기
      if (a.x1 < right - 0.25 * wide) break;              // 짧게 끝난 마지막 줄
    }
    right = Math.max(right, b.x1);
    end++;
  }
  return { page, i, end, text: ls.slice(i, end + 1).map((l) => l.text).join("\n") };
}
const hoverEl = Object.assign(document.createElement("div"), { className: "mark hover" });
const remark = () => { const g = run?.cur || rest; if (g && linesOf(g.page)) markGroup(g, !run); };
eventBus.on("textlayerrendered", (e) => { remark(); pinNotes(e.pageNumber); });
eventBus.on("pagerendered", (e) => { remark(); pinNotes(e.pageNumber); });

// ── 멈춘 곳 ─────────────────────────────────────────────
// at부터는 아직 안 읽은 줄이다. 진행률은 참고문헌을 뺀 본문 단어 수로 잰다.
function savePlace(at) {
  if (!doc?.words) return;
  const ls = linesOf(at.page) || [];
  let { page, i } = at;
  const read = doc.words.slice(0, page - 1).reduce((a, b) => a + b, 0) + count(ls.slice(0, i).map((l) => l.text).join("\n")).words;
  const finished = !!doc.place?.finished; // 직접 다 읽었다고 한 논문은 다시 펼쳐 봐도 그대로 둔다
  let ended = finished || read >= doc.body;
  if (i >= ls.length) { if (page < doc.pages) { page++; i = 0; } else { ended = true; i = Math.max(0, ls.length - 1); } }
  doc.place = { key: doc.key, url: doc.url, title: docTitle, page, i, pages: doc.pages, frac: Math.min(1, read / doc.body), left: Math.max(0, doc.body - read), done: ended, finished, at: Date.now() };
  chrome.storage.local.set({ ["paper:" + doc.key]: doc.place });
}

// 부록이 남아 있어도 다 읽은 것으로 하거나, 그 표시를 푼다.
async function setDone(p, on) {
  const next = { ...p, done: on, finished: on, at: Date.now() };
  if (doc?.key === p.key) doc.place = next;
  await chrome.storage.local.set({ ["paper:" + p.key]: next });
}
$("markdone").onclick = () => {
  if (run) endLines(); // 읽던 줄까지 기록하고 끝낸다
  if (!doc.place) savePlace({ page: viewer.currentPageNumber, i: 0 });
  if (doc.place) setDone(doc.place, $("markdone").value === "on");
};

async function goPlace() {
  closeHome();
  const p = doc?.place;
  if (!p || run) return;
  const mine = doc;
  if (mode !== "line") { viewer.scrollPageIntoView({ pageNumber: p.page }); return; }
  const ls = await waitLines(p.page);
  if (doc !== mine || run || !ls.length) return;
  rest = groupAt({ page: p.page, i: Math.min(p.i, ls.length - 1) });
  rest.free = true; // 다른 줄을 클릭하면 거기서 시작한다
  markGroup(rest, true);
  reveal(true);
  $("state").textContent = "지난번에 멈춘 곳이에요. Space를 누르면 이어서 읽어요";
}
$("goto").onclick = goPlace;

function total(list) {
  return count(list.map((a) => a.text).join("\n"));
}

function paint() {
  markGroup(run.cur);
  reveal();
  // 읽는 중인 줄은 빼고, 다 읽은 줄까지만 계산해서 보여준다.
  if (run.done.length) show(total(run.done), (run.last - run.start) / 1000); else show(null);
}

function reveal(force) {
  const box = $("container"), b = box.getBoundingClientRect(), on = marks.filter((el) => !el.classList.contains("rest")), look = on.length ? on : marks, m = look[0].getBoundingClientRect();
  const y = (m.top - b.top) / b.height, bottom = (look.at(-1).getBoundingClientRect().bottom - b.top) / b.height;
  if (force || y < 0.08 || y > 0.65 || (bottom > 0.95 && y > 0.3)) box.scrollBy({ top: m.top - b.top - b.height * 0.3, behavior: document.hidden ? "auto" : "smooth" });
}

function startLines(at) {
  $("pill").hidden = true;
  rest = null;
  const t = performance.now();
  run = { id: crypto.randomUUID(), start: t, last: t, lastAt: Date.now(), done: [], tts: speaking, cur: at.end === undefined ? groupAt(at) : at };
  hoverEl.remove();
  document.body.classList.add("reading");
  $("state").textContent = "읽는 중";
  $("finish").hidden = $("keys").hidden = false;
  paint();
  savePlace(run.cur);
  speakCur();
}

async function step(to) {
  if (busy || !run) return;
  const mine = run, now = performance.now();
  busy = true;
  try {
    let next = to;
    for (let p = run.cur.page, i = run.cur.end + 1; !next && p <= viewer.pagesCount; p++, i = 0) {
      if (i < (await waitLines(p)).length) next = { page: p, i };
    }
    if (run !== mine) return;
    if (!next) return endLines(now); // 문서 끝
    run.done.push(run.cur);
    run.last = now;
    run.lastAt = Date.now();
    run.cur = groupAt(next);
    paint();
    checkpoint();
    const before = doc.place?.done;
    savePlace(run.cur);
    if (speaking && before === false && doc.place.done) { takeBreak(); $("state").textContent = "본문을 다 들었어요. 참고문헌 앞에서 멈췄어요"; return; }
    speakCur();
  } finally { busy = false; }
}

async function back() {
  if (busy || !run?.done.length) return;
  const mine = run;
  busy = true;
  try {
    await waitLines(run.done.at(-1).page);
    if (run !== mine) return;
    run.cur = run.done.pop();
    run.last = performance.now(); // 다시 읽는 중이므로 쉬는 시간으로 세지 않는다
    paint();
    checkpoint();
    savePlace(run.cur);
    speakCur();
  } finally { busy = false; }
}

function stopLines() {
  quiet();
  run = null;
  clearMarks();
  document.body.classList.remove("reading");
  $("finish").hidden = $("keys").hidden = true;
}
function cancelLines() {
  hoverEl.remove();
  rest = null;
  clearMarks();
  if (!run) return;
  chrome.storage.local.remove("live:" + run.id);
  stopLines(); show(null); idle();
}
function endLines(now = performance.now()) {
  if (!run) return;
  const m = marks.at(-1).getBoundingClientRect(), { id } = run;
  const r = total([...run.done, run.cur]);
  const seconds = (now - run.start) / 1000;
  const { cur, tts } = run;
  stopLines();
  savePlace({ page: cur.page, i: cur.end + 1 });
  finish(r, seconds, m.left, m.bottom + 8, id, Date.now(), tts);
}

// 넘길 때마다 저장해 두어, 탭을 그냥 닫아도 마지막으로 넘긴 곳까지 남는다.
function checkpoint() {
  const key = "live:" + run.id, r = total(run.done), seconds = (run.last - run.start) / 1000;
  if (skipReason(r, seconds)) chrome.storage.local.remove(key);
  else chrome.storage.local.set({ [key]: entry(run.id, run.lastAt, r, seconds, run.tts) });
}

// 마지막으로 넘긴 곳까지 저장하고 쉰다. Space나 클릭으로 같은 자리에서 다시 시작한다.
function takeBreak() {
  const { id, cur, lastAt, done, tts } = run, r = total(done), seconds = (run.last - run.start) / 1000;
  const m = marks.at(-1).getBoundingClientRect();
  stopLines();
  if (done.length) finish(r, seconds, m.left, m.bottom + 8, id, lastAt, tts); else show(null);
  $("state").textContent = done.length && !skipReason(r, seconds) ? "쉬는 중이라 여기까지 저장했어요. Space를 누르면 이어서 읽어요" : "쉬는 중이에요. Space를 누르면 이어서 읽어요";
  rest = cur;
  markGroup(cur, true);
}
const idleLimit = () => Math.max(IDLE_SECONDS, count(run.cur.text).words / IDLE_WPM * 60) * 1000;
setInterval(() => { if (run && !busy && !run.pausedAt && performance.now() - run.last > idleLimit()) takeBreak(); }, 1000);

$("unit").value = unit;
$("unit").onchange = (e) => {
  unit = e.target.value;
  chrome.storage.local.set({ unit });
  e.target.blur();
  if (run) { run.cur = groupAt(run.cur); paint(); } else if (rest) { rest = groupAt(rest); markGroup(rest, true); }
};

$("container").addEventListener("click", (e) => {
  if (mode !== "line" || !$("empty").hidden) return;
  const at = lineAt(e);
  if (!run) {
    const onRest = rest && at && at.page === rest.page && at.i >= rest.i && at.i <= rest.end;
    if (rest && (onRest || !rest.free || !at)) startLines(rest); else if (at) startLines(at);
  } else if (e.shiftKey) { if (at) step(at); } else step();
});
$("container").addEventListener("pointermove", (e) => { if (mode === "line" && !run && (!rest || rest.free)) mark(hoverEl, lineAt(e)); });
$("finish").onclick = (e) => { e.currentTarget.blur(); endLines(); };
addEventListener("keydown", (e) => {
  if (e.target.closest("input, button, select, textarea") || e.isComposing) return;
  if (doc && !$("empty").hidden) { if (e.key === "Escape") { e.preventDefault(); if ($("home").hidden) $("empty").hidden = true; else closeHome(); } return; }
  // 한글 자판이어도 되도록 글자 대신 키 위치로 확인한다.
  if (e.code === "KeyM" && !e.ctrlKey && !e.metaKey && !e.altKey && doc) { e.preventDefault(); memo(); return; }
  if (e.code === "KeyH" && !e.ctrlKey && !e.metaKey && !e.altKey && doc) { e.preventDefault(); if (!e.repeat) togglePen(); return; }
  if (e.code === "KeyS" && !e.ctrlKey && !e.metaKey && !e.altKey && doc) { e.preventDefault(); if (!e.repeat) toggleSpeech(currentLines()); return; }
  if ((e.code === "Comma" || e.code === "Period") && !e.ctrlKey && !e.metaKey && !e.altKey && doc) {
    e.preventDefault();
    setRate(RATES[RATES.indexOf(ttsRate) + (e.code === "Period" ? 1 : -1)]);
    return;
  }
  if (!run && rest) {
    if (e.key === "Escape") { cancelLines(); idle(); }
    if (e.key === " " || e.key === "ArrowDown") { e.preventDefault(); if (!e.repeat) startLines(rest); }
    return;
  }
  if (!run) return;
  const act = { " ": step, ArrowDown: step, ArrowRight: step, ArrowUp: back, ArrowLeft: back, Enter: endLines, Escape: cancelLines }[e.key];
  if (!act) return;
  e.preventDefault();
  if (!e.repeat) act();
}, true);
// 다른 창을 보는 동안은 시간을 멈춘다.
const pause = () => { if (run && !run.pausedAt) run.pausedAt = performance.now(); };
function unpause() {
  if (!run?.pausedAt || editing) return;
  const gap = performance.now() - run.pausedAt;
  run.start += gap; run.last += gap; run.pausedAt = 0;
  // 오래 자리를 비웠으면 기록을 나누어, 시간별 기록에 실제 읽은 시간대로 남게 한다.
  if (gap > IDLE_SECONDS * 1000 && run.done.length) { const { cur } = run, on = speaking; takeBreak(); speaking = on; speechButton(); startLines(cur); }
}
addEventListener("blur", () => { if (!speaking) pause(); }); // 소리로 들을 때는 다른 창을 봐도 이어진다
addEventListener("focus", unpause);

// ── 소리로 듣기 ─────────────────────────────────────────
// 문단을 다 읽으면 다음 문단으로 넘긴다. Space로 건너뛰고 ↑로 되돌아간다.
let speaking = false, turn = 0, partNow = 0;
let voiced = null; // 지금 말하고 있는 줄들 { page, i, end }
let { ttsRate, ttsVoice } = await chrome.storage.local.get({ ttsRate: "1", ttsVoice: {} }); // ttsVoice = { 언어: 목소리 이름 }
const synth = window.speechSynthesis;
const langOf = (text) => ((text.match(/[가-힣]/g) || []).length > (text.match(/\p{L}/gu) || []).length * 0.2 ? "ko" : "en");
const voicesFor = (lang) => synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith(lang));
// 온라인 목소리는 글이 외부로 나가므로 직접 골랐을 때만 쓴다.
function voiceFor(lang) {
  const vs = voicesFor(lang);
  return vs.find((v) => v.name === ttsVoice[lang]) || vs.find((v) => v.localService && v.lang.replace("_", "-") === "en-US") || vs.find((v) => v.localService);
}
function fillVoices() {
  const lang = doc?.lang || "en", vs = voicesFor(lang), now = voiceFor(lang);
  $("voice").replaceChildren(...(now ? [] : [new Option(vs.length ? "목소리 고르기" : "목소리 없음", "")]), ...vs.map((v) => new Option(v.name.replace(/^Microsoft /, "") + (v.localService ? "" : " (온라인)"), v.name)));
  $("voice").value = now?.name || "";
  $("voice").title = "온라인 목소리를 고르면 읽는 글이 그 음성 서비스로 전송돼요";
}
synth.addEventListener("voiceschanged", fillVoices);
fillVoices();
const RATES = ["0.6", "0.8", "1", "1.2", "1.4", "1.6", "1.8", "2", "2.5", "3"];
$("rate").append(...RATES.map((r) => new Option(r + "배속", r)));
$("rate").value = ttsRate;
function setRate(r) {
  if (!r || r === ttsRate) return;
  $("rate").value = ttsRate = r;
  chrome.storage.local.set({ ttsRate });
  speakCur(partNow); // 말하던 문장부터 새 속도로
}
$("rate").onchange = (e) => { setRate(e.target.value); e.target.blur(); };
$("voice").onchange = (e) => {
  if (e.target.value) { ttsVoice = { ...ttsVoice, [doc?.lang || "en"]: e.target.value }; chrome.storage.local.set({ ttsVoice }); }
  e.target.blur(); fillVoices(); speakCur(partNow);
};

// 인용 번호는 빼고, 긴 글은 중간에 끊기는 목소리가 있어 문장 단위로 나눈다.
function spoken(text) {
  const t = text.replace(/([A-Za-z])[-\u00ad]\s*\n\s*(?=[a-z])/g, "$1").replace(/\s*\[\d+(\s*[,–-]\s*\d+)*\]/g, "").replace(/\s+/g, " ").trim();
  return (t.match(/.{1,220}?[.!?](?=\s+[^a-z\s])|.{1,220}(?=\s|$)|.{1,220}/g) || []).map((s) => s.trim()).filter(Boolean);
}
// 구글 온라인 목소리는 속도가 제곱으로 먹히고(2를 주면 약 4배) 2를 넘기면 멈춰서, 제곱근을 준다.
const rateFor = (v) => (v && !v.localService && /^Google/.test(v.name) ? Math.sqrt(+ttsRate) : +ttsRate);
const hush = () => { turn++; synth.cancel(); };
function speechButton() { $("speak").setAttribute("aria-pressed", speaking); $("speak").textContent = speaking ? "소리 멈추기 (S)" : "소리로 듣기 (S)"; }
function quiet() {
  if (!speaking) return;
  speaking = false;
  voiced = null;
  hush();
  speechButton();
}
// 문단 안에서 지금 말하는 줄만 진하게, 나머지는 흐리게 칠한다.
function paintVoice() {
  if (!speaking || !voiced || !run) return;
  marks.forEach((el, k) => el.classList.toggle("rest", run.cur.i + k < voiced.i || run.cur.i + k > voiced.end));
}
const letters = (s) => (s.match(/\p{L}/gu) || []).length;
// 문단에서 from번째 글자부터 to번째 글자까지가 있는 줄을 칠한다. 빼고 읽는 인용 번호와 줄 끝 하이픈은 글자로 세지 않아 어긋나지 않는다.
function follow(from, to) {
  const { page, i } = run.cur, ends = [];
  for (const line of run.cur.text.split("\n")) ends.push((ends.at(-1) || 0) + letters(line));
  const at = (n) => { const k = ends.findIndex((e) => n < e); return k < 0 ? ends.length - 1 : k; };
  const next = { page, i: i + at(from), end: i + at(Math.max(from, to - 1)) };
  if (voiced && voiced.page === page && voiced.i === next.i && voiced.end === next.end) return;
  voiced = next;
  paintVoice();
  reveal();
}
function speakCur(first = 0) {
  if (!speaking || !run || editing) return;
  hush();
  voiced = null;
  const mine = turn, lang = langOf(run.cur.text), voice = voiceFor(lang) || voiceFor(doc.lang), parts = spoken(run.cur.text);
  const starts = parts.map((_, k) => letters(parts.slice(0, k).join("")));
  const begin = (k) => { partNow = k; follow(starts[k], starts[k] + letters(parts[k])); };
  begin(Math.min(first, parts.length - 1));
  parts.forEach((part, k) => {
    if (k < first) return;
    const u = new SpeechSynthesisUtterance(part);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = rateFor(voice);
    u.onstart = () => { if (mine === turn) begin(k); };
    // 낱말 위치를 알려 주는 목소리면 한 줄씩 정확히 따라간다.
    u.onboundary = (e) => { if (mine === turn && e.name === "word") { const n = starts[k] + letters(part.slice(0, e.charIndex)); follow(n, n + 1); } };
    if (k === parts.length - 1) u.onend = () => { if (mine === turn && speaking) step(); };
    u.onerror = (e) => {
      if (mine !== turn || !speaking) return;
      console.error(e.error);
      takeBreak();
      $("state").textContent = "소리를 낼 수 없어요. 오른쪽 패널에서 다른 목소리를 골라 보세요";
    };
    synth.speak(u);
  });
}
async function toggleSpeech(at) {
  if (speaking) { takeBreak(); $("state").textContent = "소리를 멈췄어요. S를 누르면 이어서 들어요"; return; }
  if (busy || !doc || !$("empty").hidden) return;
  const lang = doc.lang || "en", name = lang === "ko" ? "한국어" : "영어";
  if (!voiceFor(lang)) {
    const vs = voicesFor(lang), online = vs.find((v) => v.lang === "en-US") || vs[0];
    if (!online || !confirm(`이 컴퓨터에는 ${name} 목소리가 없어요. 온라인 목소리(${online.name})를 쓸까요?\n\n소리로 듣는 부분의 글이 그 음성 서비스로 전송돼요. 공개하면 안 되는 문서라면 취소하세요.`)) {
      $("state").textContent = `윈도우 설정의 ‘음성’에서 ${name} 음성을 추가하면 인터넷 없이 들을 수 있어요`;
      return;
    }
    ttsVoice = { ...ttsVoice, [lang]: online.name };
    chrome.storage.local.set({ ttsVoice });
    fillVoices();
  }
  const mine = doc;
  if (mode !== "line") setMode("line");
  at ||= { page: viewer.currentPageNumber, i: 0 };
  if (!(await waitLines(at.page))[at.i] || doc !== mine || speaking) return;
  if (run) takeBreak(); // 눈으로 읽은 기록과 섞이지 않게 나눈다
  speaking = true;
  speechButton();
  startLines({ page: at.page, i: at.i });
}
// 단추로 가는 동안 마우스가 지나간 줄은 쓰지 않는다.
$("speak").onclick = () => toggleSpeech(run?.cur || rest);
addEventListener("pagehide", () => synth.cancel());

// ── 메모 ────────────────────────────────────────────────
let notes = [];      // 지금 논문의 메모
let editing = null;  // 쓰고 있는 메모
let hovered = null;  // 마우스가 가리키는 줄
$("container").addEventListener("pointermove", (e) => { hovered = doc ? lineAt(e) : null; });

function rectOf(n) {
  const l = linesOf(n.page)?.[n.i], P = pageDiv(n.page)?.querySelector(".textLayer")?.getBoundingClientRect();
  return l && P ? { left: P.left + l.x0 * P.width, top: P.top + l.y0 * P.height, bottom: P.top + l.y1 * P.height } : null;
}

// 읽는 중이면 지금 읽는 줄, 아니면 마우스가 가리키는 줄. 소리로 듣는 중이면 지금 말하는 줄. 메모와 하이라이트가 함께 쓴다.
function currentLines() {
  if (!$("empty").hidden) return null;
  const at = (speaking && voiced) || run?.cur || (rest?.free && hovered) || rest || hovered;
  return at && linesOf(at.page)?.[at.i] ? { page: at.page, i: at.i, end: at.end ?? at.i } : null;
}
const quoteOf = ({ page, i, end }) => linesOf(page).slice(i, end + 1).map((l) => l.text.trim()).join("\n").replace(/([A-Za-z])-\n(?=[a-z])/g, "$1").replace(/\s+/g, " ");

// 쓰는 동안 시간은 멈춘다.
function memo() {
  const at = currentLines();
  if (!at) { $("state").textContent = "메모할 줄에 마우스를 올리고 M을 누르세요"; return; }
  const { end } = at;
  openEditor(notes.find((n) => n.page === at.page && n.i >= at.i && n.i <= end) || {
    id: crypto.randomUUID(), key: doc.key, url: doc.url, title: docTitle, page: at.page, i: at.i, end,
    quote: quoteOf(at), text: "",
  });
}
function openEditor(n) {
  editing = n;
  hush();
  pause();
  $("quote").textContent = n.quote;
  $("text").value = n.text;
  $("delnote").hidden = !n.text;
  const box = $("editor"), r = rectOf(n);
  box.hidden = false;
  const below = r ? r.bottom + 90 : 100;
  box.style.left = Math.max(8, Math.min(r ? r.left : 100, innerWidth - box.offsetWidth - 8)) + "px";
  box.style.top = (below + box.offsetHeight < innerHeight ? below : Math.max(56, (r ? r.top : 300) - box.offsetHeight - 12)) + "px";
  $("text").focus();
}
function closeEditor() {
  if (!editing) return;
  editing = null;
  $("editor").hidden = true;
  $("text").blur();
  if (!speaking && !document.hasFocus()) return;
  const { id } = run || {};
  unpause();
  if (run?.id === id) speakCur(); // 메모를 쓰느라 멈춘 문단을 처음부터 다시 읽는다
}
$("editor").onsubmit = async (e) => {
  e.preventDefault();
  const n = editing, text = $("text").value.trim();
  closeEditor();
  if (!n) return;
  if (text) await chrome.storage.local.set({ ["note:" + n.id]: { ...n, title: docTitle, text, at: n.at || Date.now() } });
  else await chrome.storage.local.remove("note:" + n.id);
};
$("text").onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("editor").requestSubmit(); }
  if (e.key === "Escape") { e.stopPropagation(); closeEditor(); }
};
$("delnote").onclick = () => { const { id } = editing; closeEditor(); chrome.storage.local.remove("note:" + id); };
$("memo").onclick = memo;
async function copyAll(button, items) {
  await navigator.clipboard.writeText([docTitle, doc.url, ...items].filter(Boolean).join("\n"));
  button.textContent = "복사했어요";
  setTimeout(() => { button.textContent = "모두 복사"; }, 1500);
}
$("copynotes").onclick = () => copyAll($("copynotes"), notes.map((n) => `\n[${n.page}쪽] ${n.quote}\n→ ${n.text}`));

// ── 하이라이트 ───────────────────────────────────────────
let pens = [];       // 지금 논문에 칠해 둔 하이라이트
let penColor = "";

// 지금 줄이 모두 칠해져 있으면 지우고, 아니면 칠한다. 읽는 시간은 멈추지 않는다.
async function togglePen() {
  const at = currentLines();
  if (!at) { $("state").textContent = "하이라이트할 줄에 마우스를 올리고 H를 누르세요"; return; }
  const near = pens.filter((p) => p.page === at.page && p.i <= at.end && p.end >= at.i);
  let full = true;
  for (let i = at.i; i <= at.end; i++) full &&= near.some((p) => p.i <= i && p.end >= i);
  // 칠할 때는 새 하이라이트에 완전히 덮이는 것만 치운다.
  const gone = full ? near : near.filter((p) => p.i >= at.i && p.end <= at.end);
  const added = full ? null : { id: crypto.randomUUID(), key: doc.key, url: doc.url, title: docTitle, ...at, quote: quoteOf(at), color: penColor, at: Date.now() };
  pens = pens.filter((p) => !gone.includes(p));
  if (added) pens.push(added);
  drawPens(at.page);
  if (added) await chrome.storage.local.set({ ["hl:" + added.id]: added });
  if (gone.length) await chrome.storage.local.remove(gone.map((p) => "hl:" + p.id));
}
function drawPens(page) {
  const div = pageDiv(page), ls = linesOf(page);
  if (!div || !ls) return;
  for (const el of div.querySelectorAll(".pen")) el.remove();
  const colors = new Map(); // 겹친 줄은 나중에 칠한 색으로 한 번만 그린다
  for (const p of pens.filter((p) => p.page === page).sort((a, b) => a.at - b.at)) {
    for (let i = p.i; i <= Math.min(p.end, ls.length - 1); i++) colors.set(i, p.color);
  }
  for (const [i, color] of colors) {
    const el = Object.assign(document.createElement("div"), { className: "pen" });
    el.style.background = color;
    mark(el, { page, i });
  }
}
$("pen").onclick = togglePen;
$("copypens").onclick = () => copyAll($("copypens"), pens.map((p) => `\n[${p.page}쪽] ${p.quote}`));

function pinNotes(page) {
  drawPens(page);
  const div = pageDiv(page), ls = linesOf(page);
  if (!div || !ls) return;
  for (const el of div.querySelectorAll(".noted, .pin")) el.remove();
  for (const n of notes.filter((n) => n.page === page && ls[n.i])) {
    for (let i = n.i; i <= Math.min(n.end, ls.length - 1); i++) mark(Object.assign(document.createElement("div"), { className: "noted" }), { page, i });
    const pin = Object.assign(document.createElement("button"), { className: "pin", title: n.text });
    pin.setAttribute("aria-label", "메모: " + n.text);
    pin.style.left = `calc(${ls[n.i].x0 * 100}% - 21px)`;
    pin.style.top = ls[n.i].y0 * 100 + "%";
    pin.onclick = (e) => { e.stopPropagation(); openEditor(n); };
    div.append(pin);
  }
}
async function goNote(n) {
  closeHome();
  await waitLines(n.page);
  const r = rectOf(n), b = $("container").getBoundingClientRect();
  if (r) $("container").scrollBy({ top: r.top - b.top - b.height * 0.3, behavior: "smooth" });
}

setMode(mode);

// ── 기록 ────────────────────────────────────────────────
async function put(list) { // 저장 도중 끊겨도 잃지 않게 본 기록을 먼저 쓰고 임시 기록을 지운다
  await chrome.storage.local.set({ records: list.slice(0, 20000) });
  await chrome.storage.local.remove(list.gone);
}
async function save(r) {
  const { records: done = [] } = await chrome.storage.local.get("records");
  await put(Object.assign([r, ...done.filter((o) => o.id !== r.id)], { gone: ["live:" + r.id] }));
}
async function erase(id) { // id가 없으면 모두 지운다
  const s = await chrome.storage.local.get(null);
  await put(Object.assign(id ? (s.records || []).filter((o) => o.id !== id) : [], { gone: Object.keys(s).filter((k) => (id ? k === "live:" + id : k.startsWith("live:"))) }));
}

const average = (all) => {
  const rs = all.filter((r) => !r.tts); // 소리로 들은 것은 내 읽기 속도가 아니다
  const s = rs.reduce((a, r) => a + r.seconds, 0);
  return s ? `${num(rs.reduce((a, r) => a + r.words, 0) / s * 60)} 단어/분` : "–";
};

async function render() {
  const { records: rs, papers, list, notes: allNotes, pens: allPens, cats } = await loadAll(), saved = await savedFiles();
  const runs = focusRuns(rs), t0 = new Date().setHours(0, 0, 0, 0), cur = runs.at(-1);
  $("streak").textContent = cur && (run || Date.now() - cur.to < FOCUS_GAP * 1000) && Date.now() - cur.to < 6e5 ? minutes((cur.to - cur.from) / 1000) : "–";
  $("longest").textContent = minutes(longest(runs, t0, Date.now()));
  const p = doc?.place;
  $("doc").hidden = !doc;
  $("left").textContent = "";
  $("fillbar").style.width = 0;
  const inList = doc && list.find((l) => l.key === doc.key);
  $("savecat").hidden = !doc?.url;
  $("savecat").replaceChildren(new Option(inList ? "목록에서 빼기" : "읽을 논문에 저장", ""), ...cats.map((c) => new Option(c, "=" + c)), new Option("+ 새 카테고리", "+"));
  $("savecat").value = inList ? "=" + inList.cat : "";
  notes = doc ? allNotes.filter((n) => n.key === doc.key) : [];
  pens = doc ? allPens.filter((p) => p.key === doc.key) : [];
  for (const div of $("viewer").querySelectorAll(".page")) pinNotes(+div.dataset.pageNumber);
  $("notes").hidden = !notes.length;
  $("nlist").replaceChildren(...notes.map((n) => {
    const li = document.createElement("li"), b = document.createElement("button"), s = document.createElement("small");
    s.textContent = n.page + "쪽";
    b.append(s, n.text);
    b.onclick = () => goNote(n);
    li.append(b);
    return li;
  }));
  $("pens").hidden = !pens.length;
  $("hlist").replaceChildren(...pens.map((p) => {
    const li = document.createElement("li"), b = document.createElement("button"), c = document.createElement("i"), s = document.createElement("small");
    c.className = "swatch";
    c.style.background = p.color;
    s.textContent = p.page + "쪽";
    b.append(c, s, p.quote.length > 90 ? p.quote.slice(0, 90) + "…" : p.quote);
    b.title = p.quote;
    b.onclick = () => goNote(p);
    li.append(b);
    return li;
  }));
  $("markdone").hidden = !doc?.words;
  $("markdone").value = p?.done ? "off" : "on";
  $("markdone").textContent = p?.done ? "다 읽음 표시 풀기" : "이 논문 다 읽음";
  const next = doc && nextPaper(list, papers, inList);
  $("next").disabled = !next;
  $("next").classList.toggle("ready", !!next && !!p?.done);
  $("next").title = next?.title || "";
  $("nexttitle").textContent = next?.title || "읽을 논문이 더 없어요";
  $("next").onclick = () => { location.href = viewerLink(next); };
  $("goto").hidden = !p || !!run;
  if (p) {
    const own = rs.filter((r) => !r.tts), s = own.reduce((a, r) => a + r.seconds, 0), speed = s >= 60 ? own.reduce((a, r) => a + r.words, 0) / s * 60 : 200;
    $("goto").textContent = `멈춘 곳으로 (${p.page}쪽)`;
    $("fillbar").style.width = (p.done ? 100 : p.frac * 100) + "%";
    $("left").textContent = p.done ? "본문을 다 읽었어요" : `본문 ${Math.floor(p.frac * 100)}%, 약 ${Math.max(1, Math.round(p.left / speed))}분 남음`;
  }
  renderHome(papers, list, allNotes, cats, saved);
  const day = new Date().toDateString();
  $("today").textContent = average(rs.filter((r) => new Date(r.at).toDateString() === day));
  $("all").textContent = average(rs);
  const now = rs.filter((r) => new Date(r.at).toDateString() === day);
  const sum = (k) => num(now.reduce((a, r) => a + (r[k] || 0), 0));
  $("amount").textContent = now.length ? `오늘 ${sum("lines")}줄, ${sum("words")}단어, ${sum("chars")}글자` : "오늘은 아직 읽은 기록이 없어요";
  $("clear").hidden = !rs.length;
  $("list").replaceChildren(...rs.slice(0, 50).map((r) => {
    const li = document.createElement("li");
    const b = document.createElement("b");
    b.textContent = num(r.words / r.seconds * 60);
    const t = document.createElement("span");
    t.className = "t";
    t.textContent = `${new Date(r.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })} ${r.tts ? "[소리] " : ""}${r.title}`;
    t.title = `${r.title}\n${r.words}단어, ${r.chars}글자, ${r.seconds.toFixed(1)}초`;
    const x = document.createElement("button");
    x.textContent = "×";
    x.setAttribute("aria-label", "이 기록 지우기");
    x.onclick = () => erase(r.id);
    li.append(b, t, x);
    return li;
  }));
}
// ── 논문 목록 ────────────────────────────────────────────
let tab = (await chrome.storage.local.get({ tab: "" })).tab; // 보고 있는 카테고리, ""이면 전체
function paperRow(p, info, onRemove) {
  const li = document.createElement("li"), a = document.createElement("a"), b = document.createElement("b"), s = document.createElement("small"), x = document.createElement("button");
  a.href = viewerLink(p);
  if (!p.url) a.onclick = (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    if (doc?.key === p.key) closeHome(); else openLocal(p.key, true);
  };
  b.textContent = b.title = p.title;
  s.textContent = info;
  x.textContent = "×";
  x.setAttribute("aria-label", "목록에서 지우기");
  x.onclick = onRemove;
  a.append(b, s); li.append(a, x);
  return li;
}
function renderHome(papers, list, notes, cats, saved) {
  if (!cats.includes(tab)) tab = "";
  const memoCount = (key) => { const n = notes.filter((o) => o.key === key).length; return n ? `, 메모 ${n}개` : ""; };
  const now = papers.filter((p) => !p.done).slice(0, 5);
  $("papers").hidden = !now.length;
  $("plist").replaceChildren(...now.map((p) => {
    const li = paperRow(p, progress(p) + memoCount(p.key) + (p.url || saved.has(p.key) ? "" : ". 같은 PDF를 한 번 골라 주면 다음부터 바로 열려요"), () => { if (doc?.key !== p.key) forgetFile(p.key); chrome.storage.local.remove("paper:" + p.key); });
    const b = document.createElement("button");
    b.className = "donebtn";
    b.textContent = "다 읽음";
    b.onclick = () => setDone(p, true);
    li.insertBefore(b, li.lastChild);
    return li;
  }));
  const chip = (name, value) => {
    const b = document.createElement("button"), n = list.filter((l) => !value || l.cat === value).length;
    b.textContent = n ? `${name} ${n}` : name;
    b.setAttribute("aria-pressed", tab === value);
    b.onclick = () => { tab = value; chrome.storage.local.set({ tab }); render(); };
    return b;
  };
  const plain = (name, fn) => { const b = document.createElement("button"); b.className = "plain"; b.textContent = name; b.onclick = fn; return b; };
  $("cats").replaceChildren(chip("전체", ""), ...cats.map((c) => chip(c, c)), plain("+ 새 카테고리", async () => { const c = await askCat(); if (c) { tab = c; render(); } }));
  if (tab && tab !== BASIC) $("cats").append(plain("이름 바꾸기", () => changeCat(tab, true)), plain("카테고리 지우기", () => changeCat(tab, false)));
  const shown = list.filter((l) => !tab || l.cat === tab);
  $("llist").replaceChildren(...shown.map((l) => {
    const p = papers.find((o) => o.key === l.key);
    const li = paperRow(l, (p ? progress(p) : "아직 안 읽음") + memoCount(l.key), () => chrome.storage.local.remove("list:" + l.key));
    const s = document.createElement("select");
    s.setAttribute("aria-label", "카테고리");
    s.append(...cats.map((c) => new Option(c, c)));
    s.value = l.cat;
    s.onchange = () => addToList(l.url, s.value, l.title);
    li.insertBefore(s, li.lastChild);
    return li;
  }));
  $("lempty").textContent = shown.length ? "" : "아직 저장한 논문이 없어요.";
}
// 논문을 읽다가 목록을 보면 논문은 그대로 두고 그 위에 띄운다. 뒤로 가기로도 돌아온다.
function showHome(on) {
  if (on) {
    cancelDrag();
    closeEditor();
    if (run) takeBreak();
    hoverEl.remove();
    $("msg").hidden = true;
  }
  $("resume").hidden = !on;
  $("empty").hidden = $("home").hidden = !on;
}
function closeHome() {
  if (!doc || $("home").hidden) return;
  showHome(false);
  if (history.state?.home) history.back();
}
for (const a of document.querySelectorAll('a[href="viewer.html"]')) a.addEventListener("click", (e) => {
  if (!doc || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  a.blur();
  if (!$("home").hidden) return;
  history.pushState({ home: true }, "");
  showHome(true);
});
$("resume").onclick = closeHome;
addEventListener("popstate", (e) => { if (doc) showHome(!!e.state?.home); });

$("export").onclick = async () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([await exportAll()], { type: "application/json" }));
  a.download = `읽기기록-백업-${new Date().toLocaleDateString("sv-SE")}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  $("backupmsg").textContent = "백업 파일을 내려받았어요. 새로 설치한 뒤 ‘백업 불러오기’로 고르세요.";
};
$("import").onclick = () => $("importfile").click();
$("importfile").onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const n = await importAll(await f.text()).catch((err) => { console.error(err); return null; });
  e.target.value = "";
  if (n && doc) doc.place = (await chrome.storage.local.get("paper:" + doc.key))["paper:" + doc.key] || doc.place;
  $("backupmsg").textContent = n ? `불러왔어요. 읽을 논문 ${n.list}편, 읽던 논문 ${n.papers}편, 메모 ${n.notes}개, 하이라이트 ${n.pens}개` : "이 확장에서 만든 백업 파일이 아니에요.";
  render();
};

// 기록 화면에서 이 탭으로 돌아올 수 있게 이름표를 넘긴다.
const viewerId = crypto.randomUUID();
function linkStats(d) { $("stats").href = "stats.html?" + new URLSearchParams({ from: viewerId, file: d?.url || "", local: d && !d.url ? d.key : "" }); }
linkStats(null);
chrome.runtime.onMessage.addListener((m, _, reply) => {
  if (m?.focusViewer !== viewerId) return;
  (async () => {
    const me = await chrome.tabs.getCurrent();
    await chrome.tabs.update(me.id, { active: true });
    await chrome.windows.update(me.windowId, { focused: true });
    reply(true);
  })().catch(() => reply(false));
  return true;
});

// 목록에서 지금 논문 다음에 있는, 아직 다 읽지 않은 논문. 같은 카테고리를 먼저 보고 끝까지 가면 처음으로 돌아간다.
function nextPaper(list, papers, cur) {
  const done = new Set(papers.filter((p) => p.done).map((p) => p.key)), cat = cur ? cur.cat : tab;
  const at = list.indexOf(cur) + 1;
  const left = [...list.slice(at), ...list.slice(0, at)].filter((l) => l.key !== doc.key && !done.has(l.key));
  return left.find((l) => l.cat === cat) || left[0];
}
async function askCat(old = "") {
  const name = prompt(old ? "카테고리의 새 이름" : "새 카테고리 이름", old)?.trim().slice(0, 40);
  if (!name) return "";
  if (!old) await addCat(name);
  return name;
}
async function changeCat(cat, rename) {
  const to = rename ? await askCat(cat) : BASIC;
  if (!to || to === cat) return;
  const { list, cats } = await loadAll();
  const moved = list.filter((l) => l.cat === cat);
  if (!rename && !confirm(`‘${cat}’ 카테고리를 지울까요?` + (moved.length ? ` 논문 ${moved.length}편은 ‘${BASIC}’으로 옮겨요.` : ""))) return;
  tab = to;
  const next = rename && !cats.includes(to) ? cats.map((c) => (c === cat ? to : c)) : cats.filter((c) => c !== cat);
  await chrome.storage.local.set({ cats: next, tab, ...Object.fromEntries(moved.map((l) => ["list:" + l.key, { ...l, cat: to }])) });
}
$("savecat").onchange = async (e) => {
  const val = e.target.value;
  e.target.blur();
  if (!val) { await chrome.storage.local.remove("list:" + doc.key); return; }
  const cat = val === "+" ? await askCat() : val.slice(1);
  if (cat) await addToList(doc.url, cat, docTitle); else render();
};

$("clear").onclick = () => { if (confirm("기록을 모두 지울까요? 되돌릴 수 없어요.")) erase(); };
chrome.storage.onChanged.addListener((c) => { if (Object.keys(c).some((k) => /^(records$|cats$|live:|paper:|list:|note:|hl:)/.test(k))) render(); });
setInterval(render, 30000);
await render();

function fold(on) {
  document.body.classList.toggle("folded", on);
  $("panel").textContent = on ? "패널 펴기" : "패널 접기";
  $("panel").setAttribute("aria-expanded", !on);
  if (viewer.currentScaleValue === "page-width") viewer.currentScaleValue = "page-width";
  if (run) requestAnimationFrame(() => { if (run) paint(); });
}
fold((await chrome.storage.local.get({ folded: false })).folded);
$("panel").onclick = () => {
  const on = !document.body.classList.contains("folded");
  fold(on);
  chrome.storage.local.set({ folded: on });
};

const COLORS = { "노랑": "#ffe27a", "연두": "#c9efa6", "하늘": "#b5e0ff", "분홍": "#ffcade", "살구": "#ffd3a8" };
// 색 단추를 만들고 저장해 둔 색을 고른다.
async function palette(id, key, fallback, apply) {
  const pick = (c) => {
    apply(c);
    for (const b of $(id).querySelectorAll("button")) b.setAttribute("aria-pressed", b.value === c);
  };
  for (const [name, c] of Object.entries(COLORS)) {
    const b = document.createElement("button");
    b.value = c; b.title = name; b.style.background = c;
    b.setAttribute("aria-label", name);
    b.onclick = () => { pick(c); chrome.storage.local.set({ [key]: c }); };
    $(id).append(b);
  }
  pick((await chrome.storage.local.get({ [key]: fallback }))[key]);
}
await palette("colors", "color", COLORS["노랑"], (c) => document.documentElement.style.setProperty("--hl", c));
await palette("pencolors", "penColor", COLORS["분홍"], (c) => { penColor = c; });

$("auto").checked = (await chrome.storage.local.get({ arxivAuto: true })).arxivAuto;
$("auto").onchange = (e) => chrome.storage.local.set({ arxivAuto: e.target.checked });

const target = new URLSearchParams(location.search).get("file");
const local = new URLSearchParams(location.search).get("local");
if (target && /^(https?|file):/i.test(target)) openUrl(target, new URLSearchParams(location.search).has("auto"));
else if (local) openLocal(local);
else $("home").hidden = false;

// 마우스로 버튼을 누른 뒤에는 포커스를 풀어, Space가 버튼 대신 다음 줄로 가게 한다.
document.addEventListener("click", (e) => { if (e.detail > 0) e.target.closest("button")?.blur(); });
