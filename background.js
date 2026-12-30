import { addToList, toPdfUrl, BASIC } from "./shared.js";

// 아이콘 클릭: 웹이나 내 컴퓨터의 PDF 탭이면 그 PDF를, 아니면 빈 뷰어를 연다.
chrome.action.onClicked.addListener(async (tab) => {
  // arXiv 초록 페이지에서 누르면 그 논문의 PDF를 연다.
  const url = (tab.url || "").replace(/^(https:\/\/(?:www\.)?arxiv\.org)\/abs\/([^?#]+).*/, "$1/pdf/$2").replace(/(arxiv\.org\/pdf\/[^?#]+).*/, "$1");
  const viewer = chrome.runtime.getURL("viewer.html");
  let isPdf = /^(https?|file):/i.test(url) && /\.pdf($|[?#])|^https?:\/\/(www\.)?arxiv\.org\/pdf\//i.test(url);
  if (!isPdf && /^https?:/i.test(url)) {
    // 주소에 .pdf가 없는 PDF(arxiv 등)도 알아낸다.
    try {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, func: () => document.contentType,
      });
      isPdf = r?.result === "application/pdf";
    } catch { /* 접근할 수 없는 페이지 */ }
  }
  chrome.tabs.create({
    url: isPdf ? `${viewer}?file=${encodeURIComponent(url)}` : viewer,
    index: tab.index + 1,
  });
});

// arXiv 말고 PDF를 자동으로 여는 사이트. 접근 권한(manifest.json)도 있어야 한다.
const PDF_SITES = ["aclanthology.org", "neurips.cc", "papers.nips.cc", "openreview.net", "proceedings.iclr.cc", "proceedings.mlr.press", "openaccess.thecvf.com", "ecva.net", "jmlr.org", "ijcai.org", "isca-archive.org", "biorxiv.org"];
// auto=1: 불러오지 못하면 뷰어가 원래 화면으로 돌려보낸다.
const auto = (id, regexFilter, requestDomains) => ({
  id,
  action: { type: "redirect", redirect: { regexSubstitution: chrome.runtime.getURL("viewer.html") + "?auto=1&file=\\1" } },
  condition: { regexFilter, requestDomains, excludedRequestMethods: ["post"], resourceTypes: ["main_frame"] },
});
const SITE_RULES = [
  auto(2, "^(https://[^?#&]+\\.pdf)$", PDF_SITES),
  auto(3, "^(https://openreview\\.net/pdf\\?id=[^&#]+)$", ["openreview.net"]),
  auto(4, "^(https://[^/]+/mlresearch/[^?#&]+\\.pdf)$", ["raw.githubusercontent.com"]),
  auto(5, "^(https://ojs\\.aaai\\.org/index\\.php/[^/]+/article/download/[0-9]+/[0-9]+)$", ["ojs.aaai.org"]),
];

// arXiv PDF 주소로 가면 뷰어로 바로 연다. 뷰어의 ‘원래 PDF로’로 간 탭은 그 논문만 그대로 둔다(viewer.js).
async function applyArxiv() {
  const { arxivAuto } = await chrome.storage.local.get({ arxivAuto: true });
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1, 2, 3, 4, 5],
    addRules: arxivAuto ? [{
      id: 1,
      action: { type: "redirect", redirect: { regexSubstitution: chrome.runtime.getURL("viewer.html") + "?file=\\1" } },
      condition: { regexFilter: "^(https://(?:www\\.)?arxiv\\.org/pdf/[^?#]+)$", excludedRequestMethods: ["post"], resourceTypes: ["main_frame"] },
    }, ...SITE_RULES] : [],
  });
}
chrome.runtime.onInstalled.addListener(applyArxiv);
chrome.runtime.onStartup.addListener(applyArxiv);
chrome.storage.onChanged.addListener((c) => { if (c.arxivAuto) applyArxiv(); });

// 오른쪽 클릭 메뉴: arXiv 페이지나 링크를 카테고리에 담는다.
const ARXIV = ["https://arxiv.org/abs/*", "https://arxiv.org/pdf/*", "https://arxiv.org/html/*", "http://arxiv.org/abs/*", "http://arxiv.org/pdf/*", "https://www.arxiv.org/abs/*", "https://www.arxiv.org/pdf/*"];
let building = Promise.resolve();
function buildMenu() {
  building = building.then(async () => {
    const { cats = [BASIC] } = await chrome.storage.local.get("cats");
    await chrome.contextMenus.removeAll();
    for (const [ctx, extra] of [["link", { targetUrlPatterns: ARXIV }], ["page", { documentUrlPatterns: ARXIV }]]) {
      chrome.contextMenus.create({ id: ctx, title: "읽을 논문에 저장", contexts: [ctx], ...extra });
      cats.forEach((c, i) => chrome.contextMenus.create({ id: `${ctx}:${i}`, parentId: ctx, title: c.replace(/&/g, "&&"), contexts: [ctx], ...extra }));
    }
  });
}
chrome.runtime.onInstalled.addListener(buildMenu);
chrome.runtime.onStartup.addListener(buildMenu);
chrome.storage.onChanged.addListener((c) => { if (c.cats) buildMenu(); });
chrome.contextMenus.onClicked.addListener(async (info) => {
  const [ctx, i] = String(info.menuItemId).split(":");
  const { cats = [BASIC] } = await chrome.storage.local.get("cats");
  const url = toPdfUrl(ctx === "link" ? info.linkUrl : info.pageUrl);
  if (!url) return;
  await addToList(url, cats[i] || BASIC);
  await chrome.action.setBadgeBackgroundColor({ color: "#0b6b5d" });
  await chrome.action.setBadgeText({ text: "저장" });
  setTimeout(() => chrome.action.setBadgeText({ text: "" }), 2500);
});
