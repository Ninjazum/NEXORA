// Sidebar navigation: 7 areas → groups → pages. Routes are unchanged (#/route), only how they are found.
// Every page has a plain-language label, an icon and keywords for the Ctrl+K search.
export const AREAS = [
  { n: "1", id: "home", label: "Начало", icon: "◉", hint: "какво става днес", groups: [{ pages: [
    { r: "home", label: "Днес", icon: "◉", desc: "Какво иска внимание и как вървят всички бизнеси", kw: "начало табло dashboard today обзор" },
  ] }] },
  { n: "2", id: "nexora", label: "Nexora", icon: "◈", hint: "AI асистент и агенти", groups: [{ pages: [
    { r: "business", label: "Business Hub", icon: "▦", desc: "Всички бизнеси: бюджети, пари, валидиране на идеи, мисии", kw: "business hub бизнес бизнеси бюджет budget валидиране validation launch engine идея leadpilot saas финанси" },
    { r: "saas", label: "SaaS Manager", icon: "₪", desc: "Планове, абонаменти, плащания, MRR, здраве на клиентите", kw: "saas manager абонаменти subscriptions mrr arr churn планове plans плащания payments stripe клиенти health" },
    { r: "workflows", label: "Процеси", icon: "⇶", desc: "Automation Builder: процеси със стъпки, одобрения, тест, версии", kw: "automation builder процеси workflows webhook тригер стъпки одобрение n8n автоматизация" },
    { r: "leadpilot", label: "LeadPilot клиенти", icon: "✉", desc: "Твоите SaaS клиенти: пространства, потребители, форма, резултати", kw: "leadpilot saas клиенти tenants портал portal форма запитвания inquiries имейл email" },
    { r: "prospects", label: "Lead Intelligence", icon: "◎", desc: "Намери фирми, анализирай сайтовете им, предложения", kw: "lead intelligence leads фирми клиенти prospects website analyzer анализ сайт предложение b2b leadpilot" },
    { r: "decisions", label: "Решения", icon: "❓", desc: "Въпроси, избори и одобрения, които чакат теб", kw: "решения decisions въпроси избор consultation одобрения inbox", badge: "nav-decisions" },
    { r: "commander", label: "Business Commander", icon: "⚑", desc: "Цел с думи → план → одобрение → изпълнение от модулите", kw: "commander мисия цел план mission goal бизнес командир" },
    { r: "assistant", label: "Асистент", icon: "◈", desc: "Говори или пиши на AI — той вижда всичко в NEXORA", kw: "ai chat глас voice nexora асистент" },
    { r: "aigateway", label: "AI Gateway", icon: "⇋", desc: "Кой AI отговаря: Claude / Gemini / Ollama, платено или безплатно, квоти", kw: "ai gateway gemini claude ollama квота quota free безплатно модели доставчик provider" },
    { r: "voice", label: "Глас", icon: "♫", desc: "Гласът на Nexora — ElevenLabs, избор на глас, ефект", kw: "voice глас elevenlabs tts говори" },
    { r: "network", label: "AI агенти", icon: "⬡", desc: "Отделите (трейдинг, магазин, маркетинг…) и какво правят", kw: "agents мрежа отдели playbooks" },
    { r: "deep-research", label: "Проучвания", icon: "⌕", desc: "Интернет търсене и дълбоки проучвания с източници и дати", kw: "research проучване интернет web search търсене deep research източници sources citations google" },
    { r: "skills", label: "Skills", icon: "✧", desc: "Внесени skill пакети: изключени, докато не ги разрешиш; скриптове с одобрение", kw: "skills skill пакети SKILL.md рубрики trading crypto библиотека library скриптове scripts" },
    { r: "factory", label: "Agent Factory", icon: "⚙", desc: "Твои агенти: цел, инструменти, автономия, модел, лимити, график", kw: "agent factory агенти фабрика създай агент autonomy автономия график schedule custom agents" },
    { r: "tasks", label: "Задачи", icon: "☑", desc: "Задачите за днес — твои и на агентите", kw: "tasks todo задачи" },
    { r: "vision", label: "Screen Vision", icon: "👁", desc: "Покажи на Nexora екрана си — само когато ти решиш; снимката не се пази", kw: "screen vision екран снимка screenshot виж погледни зрение образ анализ картина ocr грешка" },
    { r: "galaxy", label: "Knowledge Galaxy", icon: "✺", desc: "Знанието като 3D галактика: Time Machine, полет до източника, Total Recall, HOLO с ръце", kw: "knowledge galaxy галактика граф graph знание 3d time machine машина на времето total recall история holo жестове ръце hands камера" },
    { r: "memory", label: "Памет", icon: "✎", desc: "Факти, решения, процедури, опит и правила — с източник и увереност", kw: "memory памет знания факти решения процедури опит правила rules knowledge brain" },
    { r: "brain", label: "Бележки", icon: "✍", desc: "Свободни Markdown бележки (business, people, ideas…)", kw: "brain мозък бележки notes markdown" },
    { r: "automations", label: "Автоматизации", icon: "⟳", desc: "Кои автоматизации работят и кога", kw: "automations графици" },
  ] }] },
  { n: "3", id: "trading", label: "Трейдинг", icon: "⌁", hint: "пазари, стратегии, сметка", groups: [
    { label: "Пазари", pages: [
      { r: "watch", label: "Market Watch", icon: "◉", desc: "Nexora следи пазарите, новините и лимитите — сигнали, глас и брифинг", kw: "watch наблюдение nexora новини сигнали alerts брифинг market watch", badge: "nav-watch" },
      { r: "finintel", label: "Финансов анализ", icon: "Σ", desc: "/trade и /crypto: оценки A+…F от данни с източници, 10 агента, доклади", kw: "financial intelligence финансов анализ trade crypto акции stocks токени оценка grade fundamental technical sentiment portfolio options earnings sector screen" },
      { r: "market", label: "Пазари и анализ", icon: "▤", desc: "Графики, индикатори и AI анализ на пазар", kw: "market chart графика анализ" },
      { r: "scanner", label: "Скенер", icon: "⌕", desc: "Тренд/диапазон на 1h–1d и сигнали сега", kw: "scanner режим тренд adx" },
      { r: "calendar", label: "Новини", icon: "◷", desc: "Икономически календар и блокиране около новини", kw: "calendar календар новини nfp forexfactory" },
    ] },
    { label: "Стратегии", pages: [
      { r: "discovery", label: "Откриване", icon: "✧", desc: "Автоматично изследване: генерира, тества на скрит holdout, класира", kw: "discovery откриване изследване research нови стратегии ai генериране holdout" },
      { r: "backtest", label: "Конструктор и бектест", icon: "⚙", desc: "Създай правила и ги тествай върху историята", kw: "backtest стратегия правила builder" },
      { r: "lab", label: "Лаборатория", icon: "⚗", desc: "Валидиране: out-of-sample, walk-forward, Monte Carlo", kw: "lab validation walk forward monte carlo оптимизация" },
      { r: "portfolio", label: "Портфейл", icon: "◔", desc: "Дял от риска, здраве и корелации на работещите стратегии", kw: "portfolio портфейл здраве health корелация correlation разпределение allocation качество данни data quality" },
      { r: "runner", label: "Работещи стратегии", icon: "▶", desc: "Стратегиите, които търгуват сами (paper/демо)", kw: "runner forward deploy автономна" },
      { r: "bots", label: "TradingView сигнали", icon: "⇢", desc: "Ботове и alert шаблони за TradingView", kw: "bots tradingview webhook alert" },
    ] },
    { label: "Сметка", pages: [
      { r: "risk", label: "Риск и правила", icon: "⛨", desc: "Лимити, размер на позиция, kill switch", kw: "risk риск лимити prop ftmo" },
      { r: "journal", label: "Дневник", icon: "☰", desc: "Сделки, статистика, equity крива", kw: "journal дневник сделки статистика" },
      { r: "mt5", label: "MetaTrader 5", icon: "⎔", desc: "Мостът към MT5 демо акаунта", kw: "mt5 metatrader ea bridge мост", badge: "nav-mt5" },
    ] },
  ] },
  { n: "4", id: "shop", label: "Магазин", icon: "⌂", hint: "продукти и продажби", groups: [
    { label: "Продукти", pages: [
      { r: "launch", label: "Пускане на продукт", icon: "🚀", desc: "Launch Engine: от продукт до измерен рекламен тест — стъпка по стъпка", kw: "launch пускане старт тест реклама launch engine автоматично" },
      { r: "pipeline", label: "Pipeline", icon: "⇉", desc: "Пътят на продукта: от идея до winner + Product Hunter", kw: "pipeline hunter етапи продукти" },
      { r: "research", label: "Проучване", icon: "⌕", desc: "Оценка на идеи, калкулатор на печалба", kw: "research продукти оценка score калкулатор" },
      { r: "suppliers", label: "Доставчици", icon: "⛟", desc: "CJ Dropshipping: търсене, цена, доставка", kw: "suppliers cj доставчик" },
      { r: "competitors", label: "Конкуренти", icon: "◎", desc: "Каталози, цени и трендове на други магазини", kw: "competitors конкуренти трендове" },
    ] },
    { label: "Продажби", pages: [
      { r: "stores", label: "Shopify магазини", icon: "⌂", desc: "Свързване, продукти, публикуване като чернова", kw: "shopify stores магазин" },
      { r: "pricing", label: "Цени", icon: "€", desc: "Цени по целеви марж и конкуренти", kw: "pricing цени марж" },
      { r: "marketing", label: "AI текстове", icon: "✦", desc: "Продуктови страници и рекламни текстове от AI", kw: "marketing copy текстове" },
      { r: "commerce-analytics", label: "Печалба", icon: "▥", desc: "Реална печалба: оборот − себестойност − такси − реклама", kw: "analytics печалба profit roas" },
    ] },
  ] },
  { n: "5", id: "orders", label: "Поръчки", icon: "▣", hint: "изпълнение и клиенти", badge: "orders-badge", groups: [{ pages: [
    { r: "orders", label: "Поръчки", icon: "▣", desc: "Поръчки от Shopify → CJ, статус, tracking", kw: "orders поръчки cj fulfil" },
    { r: "fulfillment", label: "Изпълнение", icon: "⇄", desc: "Сверка с доставчика, tracking, Shopify webhooks", kw: "fulfillment webhooks tracking сверка" },
    { r: "support", label: "Запитвания", icon: "✉", desc: "Входящи въпроси от клиенти и чернови на отговори", kw: "support inbox запитвания клиенти" },
    { r: "returns", label: "Връщания", icon: "↺", desc: "Връщания и възстановяване на пари", kw: "returns refund връщане" },
    { r: "clients", label: "Клиенти (CRM)", icon: "☺", desc: "Клиенти за AI услуги — етапи на сделките", kw: "crm клиенти leads" },
  ] }] },
  { n: "6", id: "ads", label: "Реклама", icon: "✺", hint: "Meta и TikTok", groups: [{ pages: [
    { r: "ads", label: "Кампании", icon: "✺", desc: "Разход, ROAS и реална печалба по кампания", kw: "ads кампании meta tiktok roas" },
    { r: "creative", label: "Creative Studio", icon: "🎨", desc: "Рекламни снимки, видео с глас, продуктови страници и Brand Kit", kw: "creative studio снимки видео глас озвучаване landing страница brand kit марка дизайн" },
    { r: "ads-creatives", label: "Криейтиви", icon: "✎", desc: "AI варианти, проверка за политика, нова кампания", kw: "creatives криейтиви текстове" },
    { r: "ads-ab", label: "A/B тестове", icon: "⚖", desc: "Кой вариант печели — статистически", kw: "ab test експеримент" },
    { r: "ads-accounts", label: "Акаунти и правила", icon: "⚿", desc: "Meta/TikTok достъп и правила по печалба", kw: "accounts meta tiktok token правила" },
  ] }] },
  { n: "7", id: "control", label: "Контрол", icon: "⛭", hint: "Autopilot, пари, защита", badge: "appr-badge", groups: [
    { label: "Autopilot", pages: [
      { r: "autopilot", label: "Autopilot", icon: "⛭", desc: "Режими, бюджети, лимити, графици, Emergency Stop", kw: "autopilot режим бюджет emergency stop" },
      { r: "approvals", label: "Одобрения", icon: "✋", desc: "Какво чака твоето решение + журнал на действията", kw: "approvals одобрения журнал log", badge: "appr-badge" },
    ] },
    { label: "Пари", pages: [
      { r: "finance", label: "Финанси", icon: "€", desc: "Приходи, разходи и печалба на всички бизнеси", kw: "finance финанси" },
      { r: "billing", label: "Абонаменти", icon: "▦", desc: "AI разход и абонаменти", kw: "billing абонаменти разходи" },
    ] },
    { label: "Система", pages: [
      { r: "netguard", label: "Мрежа и офлайн", icon: "⊘", desc: "Всяка връзка към интернет, строго офлайн за целия NEXORA, офлайн тренировка", kw: "network мрежа офлайн offline интернет връзки hosts монитор monitor drill тренировка privacy поверителност" },
      { r: "mcp", label: "MCP сървъри", icon: "⇌", desc: "Външни инструменти за AI — всичко изключено, одобрение при всяко извикване", kw: "mcp model context protocol инструменти tools сървъри интеграции integrations" },
      { r: "modules", label: "Модули и плъгини", icon: "⧉", desc: "Способностите на всеки модул; плъгини с права", kw: "modules модули plugins плъгини capabilities способности registry" },
      { r: "validation", label: "Готовност", icon: "✔", desc: "Production Validation: истинските акаунти, машината, backup-ите и защитата — готово ли е за реална работа", kw: "validation готовност production проверка readiness health акаунти spend cap" },
      { r: "security", label: "Защита", icon: "⛨", desc: "2FA, сесии, backups, одит", kw: "security защита 2fa backup парола", badge: "sec-badge" },
      { r: "integrations", label: "Интеграции", icon: "⚯", desc: "Какво е свързано: AI, Discord, MT5, Shopify…", kw: "integrations интеграции" },
      { r: "notifications", label: "Известия", icon: "♪", desc: "Всички събития и известия", kw: "notifications известия", badge: "notif-badge" },
      { r: "settings", label: "Настройки", icon: "⚙", desc: "AI модел, език, звук, ЕФИР режим", kw: "settings настройки" },
    ] },
  ] },
];

export const ALL_PAGES = AREAS.flatMap((a) => a.groups.flatMap((g) => g.pages.map((p) => ({ ...p, area: a, group: g.label || null }))));
// pages that exist but are not in the menu (reachable by search)
ALL_PAGES.push({ r: "overview", label: "Детайлен обзор", icon: "▦", desc: "Старият обзор с графики", kw: "overview обзор", area: AREAS[0], group: null, hidden: true });
export const pageOf = (route) => ALL_PAGES.find((p) => p.r === route) || ALL_PAGES[0];
export const areaOf = (route) => pageOf(route).area;

const collapsedKey = "nx.sidebar.collapsed";
export function renderTabs() {
  const nav = document.getElementById("sidenav");
  // one area = one line with its number and colour; its pages are the stations (an area with a single page has none)
  nav.innerHTML = AREAS.map((a) => {
    const pages = a.groups.flatMap((g) => g.pages);
    return `<div class="nav-area" data-area="${a.id}" data-line="${a.n}">
      <a class="nav-area-head" href="#/${pages[0].r}" title="${a.label} — ${a.hint}">
        <span class="bullet">${a.n}</span><span class="nav-label">${a.label}</span>
        ${a.badge ? `<span class="badge" id="${a.badge}" hidden>0</span>` : ""}
      </a>
      ${pages.length < 2 ? "" : `<div class="nav-pages">${a.groups
        .map((g) => `${g.label ? `<div class="nav-group">${g.label}</div>` : ""}${g.pages.map((p) => `<a href="#/${p.r}" data-route="${p.r}" title="${p.desc}"><span class="nav-label">${p.label}</span>${p.badge && p.badge !== a.badge ? `<span class="${p.badge === "nav-mt5" ? "soon" : "badge"}" id="${p.badge}"${p.badge === "nav-mt5" ? "" : " hidden"}>${p.badge === "nav-mt5" ? "—" : "0"}</span>` : ""}</a>`).join("")}`)
        .join("")}</div>`}
    </div>`;
  }).join("");
  document.body.classList.toggle("nav-collapsed", localStorage.getItem(collapsedKey) === "1");
  document.getElementById("nav-toggle")?.addEventListener("click", () => {
    const on = !document.body.classList.contains("nav-collapsed");
    document.body.classList.toggle("nav-collapsed", on);
    localStorage.setItem(collapsedKey, on ? "1" : "0");
  });
  const drawer = (on) => document.body.classList.toggle("nav-open", on);
  document.getElementById("nav-open")?.addEventListener("click", () => drawer(true));
  document.getElementById("nav-scrim")?.addEventListener("click", () => drawer(false));
  document.addEventListener("keydown", (e) => e.key === "Escape" && drawer(false));
}

export function highlight(route) {
  const page = pageOf(route);
  document.body.dataset.line = page.area.n; // the whole page takes the colour of its line
  document.body.classList.remove("nav-open");
  document.querySelectorAll(".nav-area").forEach((el) => el.classList.toggle("open", el.dataset.area === page.area.id));
  document.querySelectorAll("#sidenav a[data-route]").forEach((a) => a.classList.toggle("active", a.dataset.route === route));
  document.querySelector("#sidenav a.active")?.scrollIntoView({ block: "nearest" });
  const crumbs = document.getElementById("crumbs");
  if (crumbs) crumbs.innerHTML = `<span class="bullet">${page.area.n}</span>${page.area.groups.length + page.area.groups[0].pages.length > 2 ? `<span class="crumb-mid">${page.area.label}</span><span class="crumb-sep">/</span>` : ""}${page.group ? `<span class="crumb-mid">${page.group}</span><span class="crumb-sep">/</span>` : ""}<b>${page.label}</b>`;
  document.title = `${page.label} · NEXORA`;
}
