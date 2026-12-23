
let cardDatabase = [];
let cardDatabaseOrder = new Map();
let regulationCardIndex = new Map();
let mainDeck = [];
let extraDeck = [];
// 最後に取り込みが成功した時点のカード名・採用枚数。編集内容とは独立して保存する。
let importedDeckBaseline = null;

function snapshotRecipeCards(deck) {
    return deck.map(({name, quantity}) => ({name, quantity}));
}

function snapshotImportedDeck(main, extra) {
    return {main: snapshotRecipeCards(main), extra: snapshotRecipeCards(extra)};
}

function restoreImportedBaseline(value) {
    const valid = entries => Array.isArray(entries) && entries.every(card =>
        card && typeof card.name === "string" && card.name.trim() &&
        Number.isSafeInteger(card.quantity) && card.quantity > 0);
    if (!value || !valid(value.main) || !valid(value.extra) ||
        value.main.length + value.extra.length === 0) return null;
    return snapshotImportedDeck(value.main, value.extra);
}

let themeTier = new Map();
let themeTierLoaded = false;
// 旧レギュレーションのTier評価は固定し、スタンダードの能力評価とは分離する。
let themeDebuff = new Map();
let standardLegacyThemeDebuff = new Map();
let themeAbilityFactors = new Map();
let themeAbilityMode = "legacy";
let themeDebuffLoaded = false;
let cardDatabaseLoaded = false;
let banlist = new Map();
let standardBanlist = new Map();
let banlistLoaded = false;
let regulationMode = "standard";
let regulationLoadId = 0;
let regulationError = "";
let regulationCatalogError = "";
let hasReleaseDateColumn = false;
let hasStarterColumns = false;
const regulationCache = new Map();
const regulationCatalog = new Map([
    ["standard", {label: "スタンダード", file: "banlist.csv"}],
    ["unlimited", {label: "アンリミテッド", file: "banlist.csv"}]
]);
const REGULATION_STORAGE_KEY = "deck-power-checker:regulation-mode:v1";

function getRegulation() {
    return regulationCatalog.get(regulationMode);
}

function isHistoricalRegulation() {
    return Boolean(getRegulation()?.cutoff);
}

function isStandardRegulation() {
    return regulationMode === "standard";
}

// 初出日が不明なカードを、過去環境で使用可能だと誤認しない。
function getReleaseAvailability(card) {
    if (!isHistoricalRegulation()) return "available";
    if (!card?.releaseDate) return "unknown";
    return card.releaseDate > getRegulation().cutoff ? "future" : "available";
}

function evaluationDataReady() {
    return cardDatabaseLoaded && banlistLoaded &&
        (!isHistoricalRegulation() || hasReleaseDateColumn) &&
        themeTierLoaded && themeDebuffLoaded &&
        (isStandardRegulation() || themeDebuff.size > 0);
}

// 同名で異なる種類のカードは、過去環境では当時存在する方を優先する。
function findCardForImport(name) {
    const candidates = cardDatabase.filter(item => normalizeSearch(item.name) === normalizeSearch(name));
    return candidates.find(item => getReleaseAvailability(item) === "available") || candidates[0];
}

async function initializeRegulationPreference() {
    const select = document.getElementById("regulation-mode");
    select.disabled = true;
    try {
        const response = await fetch("./data/regulations.csv");
        if (!response.ok) throw new Error("レギュレーション設定取得失敗");
        const rows = (await response.text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/).slice(1);
        for (const row of rows) {
            const [date, cutoff, file, period, latestPack] = row.split(",").map(value => value.trim());
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}-\d{2}$/.test(cutoff || "") ||
                file !== "banlist_" + date + ".csv" || !/^\d+$/.test(period || "") || !latestPack) continue;
            regulationCatalog.set(date, {label: date + "（" + period + "期）", cutoff, file, latestPack});
            const option = document.createElement("option");
            option.value = date;
            option.textContent = regulationCatalog.get(date).label;
            select.appendChild(option);
        }
        if (regulationCatalog.size === 2) throw new Error("過去レギュレーション設定がありません");
    } catch (error) {
        regulationCatalogError = "過去レギュレーション設定を読み込めませんでした。data/regulations.csv を確認してください。";
        console.error(error);
    }
    try {
        const saved = localStorage.getItem(REGULATION_STORAGE_KEY);
        if (regulationCatalog.has(saved)) regulationMode = saved;
    } catch (error) {
        console.warn("レギュレーション設定を読み込めませんでした", error);
    }
    select.value = regulationMode;
    updateRegulationResultUI();
    select.disabled = false;
    select.addEventListener("change", async () => {
        regulationMode = regulationCatalog.has(select.value) ? select.value : "standard";
        try {
            localStorage.setItem(REGULATION_STORAGE_KEY, regulationMode);
        } catch (error) {
            console.warn("レギュレーション設定を保存できませんでした", error);
        }
        // デッキ・入力済みの検索ワードは保存したまま規制だけ切り替える。
        banlistLoaded = false;
        regulationError = "";
        banlist = new Map();
        commitDeckChanges();
        searchCards();
        await loadBanlist();
    });
    initializeRegulationDialog();
}

function updateRegulationResultUI() {
    const standard = isStandardRegulation();
    document.getElementById("power-label").textContent = "DECK POWER";
    document.getElementById("calculate-button").textContent = "デッキパワーを計算";
    document.getElementById("score-breakdown").hidden = false;
    document.getElementById("result-generic-count").hidden = false;
    document.getElementById("rating-criteria").hidden = false;
    document.getElementById("standard-rank-criteria").hidden = !standard;
    const historicalCriteria = document.getElementById("historical-strength-criteria");
    historicalCriteria.hidden = !isHistoricalRegulation();
    const config = HISTORICAL_POWER_CONFIG[regulationMode];
    document.getElementById("historical-strength-criteria-text").textContent = config
        ? "弱め：75 pt以下 ／ 適正：75 pt超～100 pt未満 ／ 強め：100 pt以上"
        : "このレギュレーションの強弱基準は未設定です。ポイントのみ表示します。";
}

function initializeRegulationDialog() {
    const dialog = document.getElementById("regulation-dialog");
    const search = document.getElementById("regulation-card-search");
    const trigger = document.getElementById("regulation-view-button");
    trigger.addEventListener("click", () => {
        search.value = "";
        renderRegulationDialog({ resetSections: true });
        dialog.showModal();
    });
    document.getElementById("regulation-dialog-close").addEventListener("click", () => dialog.close());
    const searchNote = document.createElement("p");
    searchNote.id = "regulation-search-note";
    searchNote.className = "regulation-search-note";
    searchNote.textContent = "※選択中のレギュレーションの禁止・制限・準制限カードを検索できます。旧レギュレーションでは、当時未発売のカードもカード名の完全一致で検索すると確認できます。検索結果にないことは使用可能であることを保証するものではありません。";
    searchNote.style.fontSize = "0.85em";
    searchNote.style.margin = "0.4em 0";
    search.insertAdjacentElement("afterend", searchNote);
    search.setAttribute("aria-describedby", [search.getAttribute("aria-describedby"), searchNote.id].filter(Boolean).join(" "));
    search.addEventListener("input", renderRegulationSearch);
    dialog.addEventListener("click", event => {
        if (event.target !== dialog) return;
        const r = dialog.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
    });
    dialog.addEventListener("close", () => trigger.focus());
}

// 規制確認画面でもカード枠の既存配色を使用する。
const regulationLimitLabels = new Map([[0, "禁止"], [1, "制限"], [2, "準制限"]]);

function getRegulationCard(name) {
    const candidates = regulationCardIndex.get(normalizeSearch(name)) || [];
    return candidates.find(card => getReleaseAvailability(card) === "available") || candidates[0];
}

function getRegulationEntries() {
    const entries = [];
    for (const [limit] of regulationLimitLabels) {
        for (const [name, n] of banlist) {
            if (n === limit) entries.push({ name, limit, card: getRegulationCard(name) });
        }
    }
    return entries;
}

function createRegulationCardRow(entry, showLabel = false) {
    const row = document.createElement("li");
    row.className = "regulation-card-row";
    if (entry.card) applyCardPalette(row, entry.card);
    const name = document.createElement("span");
    name.className = "regulation-card-name";
    name.textContent = entry.name;
    row.appendChild(name);
    if (showLabel) {
        const label = document.createElement("span");
        label.className = "card-limit-label regulation-result-label";
        label.textContent = entry.future ? "禁止（当時未実装）" : regulationLimitLabels.get(entry.limit);
        label.dataset.limit = String(entry.limit);
        label.style.color = entry.limit === 0 ? "red" : "darkorange";
        row.appendChild(label);
    }
    return row;
}

// 検索結果は通常一覧と独立。入力しても一覧の内容・件数・開閉状態は変更しない。
function renderRegulationSearch() {
    const results = document.getElementById("regulation-search-results");
    const status = document.getElementById("regulation-list-status");
    const keyword = normalizeSearch(document.getElementById("regulation-card-search").value);
    results.replaceChildren();
    results.hidden = true;
    if (!banlistLoaded || regulationError) return;
    const entries = getRegulationEntries();
    if (!keyword) {
        status.textContent = entries.length + "件";
        return;
    }
    status.textContent = "";
    const matches = entries.filter(entry => normalizeSearch(entry.name).includes(keyword));

    // 発売日による禁止は完全一致で明示的に探したときのみ表示する。
    // 同名の別種カードが当時存在していれば、カード名全体を未実装とは判定しない。
    if (isHistoricalRegulation() && hasReleaseDateColumn) {
        const candidates = regulationCardIndex.get(keyword) || [];
        if (candidates.length && candidates.every(card => getReleaseAvailability(card) === "future")) {
            const [card] = candidates;
            const existing = matches.findIndex(entry => normalizeSearch(entry.name) === keyword);
            const futureEntry = { name: card.name, limit: 0, card, future: true };
            if (existing >= 0) matches[existing] = futureEntry;
            else matches.unshift(futureEntry);
        }
    }
    const count = document.createElement("p");
    count.className = "regulation-search-count";
    count.setAttribute("role", "status");
    count.textContent = matches.length + "件見つかりました";
    results.appendChild(count);
    if (matches.length) {
        const ul = document.createElement("ul");
        for (const entry of matches) ul.appendChild(createRegulationCardRow(entry, true));
        results.appendChild(ul);
    } else {
        const empty = document.createElement("p");
        empty.className = "regulation-search-empty";
        empty.textContent = "該当する規制カードはありません。";
        results.appendChild(empty);
    }
    results.hidden = false;
}

function renderRegulationDialog({ resetSections = false } = {}) {
    const config = getRegulation();
    const meta = document.getElementById("regulation-dialog-meta");
    const list = document.getElementById("regulation-list");
    const status = document.getElementById("regulation-list-status");
    const controls = document.getElementById("regulation-list-controls");
    const results = document.getElementById("regulation-search-results");
    const expanded = new Set(resetSections ? [] : Array.from(list.children)
        .filter(section => section.open).map(section => section.dataset.limit));
    document.getElementById("regulation-dialog-title").textContent = config.label;
    meta.replaceChildren();
    list.replaceChildren();
    results.replaceChildren();
    results.hidden = true;
    const addMeta = text => {
        const p = document.createElement("p");
        p.textContent = text;
        meta.appendChild(p);
    };
    if (config.cutoff) {
        addMeta("OCG最新弾：" + config.latestPack + " まで");
        addMeta("カードプール終点：" + config.cutoff + "（当日含む）");
        if (cardDatabaseLoaded && !hasReleaseDateColumn) addMeta("初出日付きの card_power.csv が必要です。");
    } else if (regulationMode === "unlimited") {
        addMeta("禁止・制限・準制限なし（同名カードは3枚まで）。");
        addMeta("以下は現行スタンダードの規制一覧（参考）です。");
    } else {
        addMeta("現行マスターデュエルの禁止・制限・準制限カード");
    }
    if (regulationCatalogError) addMeta(regulationCatalogError);
    controls.hidden = !banlistLoaded || Boolean(regulationError);
    status.textContent = regulationError || (banlistLoaded ? "" : "規制情報を読み込み中…");
    if (!banlistLoaded || regulationError) return;
    const entries = getRegulationEntries();
    for (const [limit, label] of regulationLimitLabels) {
        const cards = entries.filter(entry => entry.limit === limit);
        const section = document.createElement("details");
        section.className = "regulation-category";
        section.dataset.limit = String(limit);
        section.open = expanded.has(String(limit));
        const heading = document.createElement("summary");
        heading.dataset.limit = String(limit);
        heading.textContent = label + "カード（" + cards.length + "件）";
        section.appendChild(heading);
        const ul = document.createElement("ul");
        if (!cards.length) {
            const li = document.createElement("li");
            li.textContent = "該当なし";
            ul.appendChild(li);
        }
        for (const entry of cards) ul.appendChild(createRegulationCardRow(entry));
        section.appendChild(ul);
        list.appendChild(section);
    }
    renderRegulationSearch();
}

// 同じブラウザでページを更新・再訪しても編集中のデッキを保持する。
// 評価点などは保存せず、復元時に最新のCSVを参照する。
const DECK_STORAGE_KEY = "deck-power-checker:deck-state:v1";
let deckWasCalculated = false;

// 表示設定はデッキ本体とは独立して保存。リセットや評価計算では変更しない。
const CARD_DETAILS_STORAGE_KEY = "deck-power-checker:show-card-details:v1";
const CARD_FLAG_LABELS = ["", "手札誘発", "汎用カード", "オーバーパワーカード", "汎用EX"];

function initializeCardDetailsPreference() {
    const toggle = document.getElementById("show-card-details");
    let enabled = false;
    try {
        enabled = localStorage.getItem(CARD_DETAILS_STORAGE_KEY) === "1";
    } catch (error) {
        console.warn("カード情報の表示設定を読み込めませんでした", error);
    }
    toggle.checked = enabled;
    document.body.classList.toggle("show-card-details", enabled);
    toggle.addEventListener("change", () => {
        // CSSで表示だけを切り替える。デッキ再描画や評価のリセットは行わない。
        document.body.classList.toggle("show-card-details", toggle.checked);
        try {
            localStorage.setItem(CARD_DETAILS_STORAGE_KEY, toggle.checked ? "1" : "0");
        } catch (error) {
            console.warn("カード情報の表示設定を保存できませんでした", error);
        }
    });
}

function createCardFlagLabel(card) {
    const flag = card.evaluationFlag;
    if (card.unknown || !Number.isInteger(flag) || flag < 1 || flag > 4) return null;
    const label = document.createElement("span");
    label.className = "card-evaluation-flag";
    label.dataset.flag = String(flag);
    label.textContent = CARD_FLAG_LABELS[flag];
    return label;
}

function createCardScoreLabel(card) {
    const score = document.createElement("span");
    score.className = "card-evaluation-score";
    if (!card.unknown && Number.isFinite(card.score)) {
        // CSVに登録された補正前の評価点。採用枚数・デッキ補正は反映しない。
        score.textContent = `${card.score} pt`;
        score.title = "カード単体の基礎評価点（補正前）";
        score.setAttribute("aria-label", `基礎評価点 ${card.score}点`);
    } else {
        score.textContent = "—";
        score.title = "未評価";
        score.setAttribute("aria-label", "未評価");
    }
    return score;
}

function saveDeckState() {
    const snapshotDeck = deck => deck.map(card => ({
        name: card.name,
        type: card.type,
        quantity: card.quantity,
        invalidQuantity: Boolean(card.invalidQuantity)
    }));
    try {
        localStorage.setItem(DECK_STORAGE_KEY, JSON.stringify({
            main: snapshotDeck(mainDeck),
            extra: snapshotDeck(extraDeck),
            importedBaseline: importedDeckBaseline,
            name: document.getElementById("deck-name").value,
            draft: document.getElementById("deck-import").value,
            search: document.getElementById("card-search").value,
            evaluated: deckWasCalculated,
            mobilePage: document.querySelector(".workspace").dataset.mobilePage,
            deckView: document.getElementById("tab-deck").dataset.deckView
        }));
    } catch (error) {
        // 保存が制限されたブラウザでも評価や編集は続けられる。
        console.warn("デッキの端末内保存ができませんでした", error);
    }
}

function restoreDeckState() {
    let state;
    try {
        const raw = localStorage.getItem(DECK_STORAGE_KEY);
        if (!raw) return;
        state = JSON.parse(raw);
    } catch (error) {
        console.warn("保存済みデッキを復元できませんでした", error);
        return;
    }
    if (!state || typeof state !== "object") return;
    const restoreEntries = entries => Array.isArray(entries)
        ? entries.filter(card => card && typeof card.name === "string" &&
            card.name.trim() && Number.isSafeInteger(card.quantity) && card.quantity > 0)
            .map(card => ({
                name: card.name, quantity: card.quantity,
                invalidQuantity: Boolean(card.invalidQuantity),
                unknown: true, type: typeof card.type === "string" ? card.type : "", score: null,
                handTrap: false, evaluationFlag: 0, modern: false, theme: ""
            }))
        : [];
    mainDeck = restoreEntries(state.main);
    extraDeck = restoreEntries(state.extra);
    importedDeckBaseline = restoreImportedBaseline(state.importedBaseline);
    for (const [id, value] of [
        ["deck-name", state.name], ["deck-import", state.draft], ["card-search", state.search]
    ]) {
        if (typeof value === "string") document.getElementById(id).value = value;
    }
    deckWasCalculated = state.evaluated === true;

    const page = ["import", "deck", "result"].includes(state.mobilePage) ? state.mobilePage : "deck";
    document.querySelector(".workspace").dataset.mobilePage = page;
    document.querySelectorAll(".mobile-tabs [data-tab]").forEach(button => {
        const selected = button.dataset.tab === page;
        button.classList.toggle("active", selected);
        button.setAttribute("aria-pressed", String(selected));
    });
    const view = state.deckView === "extra" ? "extra" : "main";
    document.getElementById("tab-deck").dataset.deckView = view;
    document.querySelectorAll(".mobile-deck-tabs button").forEach(button => {
        button.setAttribute("aria-pressed", String(button.dataset.deckView === view));
    });
}

// カード名・枚数を保持し、カード情報・規制・評価は最新版のデータを使う。
function refreshRestoredCards() {
    if (!cardDatabaseLoaded) return;
    const exact = new Map(cardDatabase.map(card => [card.name, card]));
    const normalized = new Map();
    for (const card of cardDatabase) {
        const key = normalizeSearch(card.name);
        if (!normalized.has(key)) normalized.set(key, card);
    }
    const nextMain = [];
    const nextExtra = [];
    for (const [deck, wasExtra] of [[mainDeck, false], [extraDeck, true]]) {
        for (const saved of deck) {
            const sameType = saved.type && cardDatabase.find(card => card.name === saved.name && card.type === saved.type);
            const current = sameType || (isHistoricalRegulation() ? findCardForImport(saved.name) : exact.get(saved.name)) || normalized.get(normalizeSearch(saved.name));
            const target = (current ? isExtraDeckCard(current) : wasExtra) ? nextExtra : nextMain;
            const name = current ? current.name : saved.name;
            const existing = target.find(card => card.name === name);
            if (existing) {
                existing.quantity += saved.quantity;
                existing.invalidQuantity = Boolean(existing.invalidQuantity || saved.invalidQuantity);
            } else {
                target.push({
                    ...(current || saved),
                    quantity: saved.quantity,
                    invalidQuantity: Boolean(saved.invalidQuantity)
                });
            }
        }
    }
    mainDeck = nextMain;
    extraDeck = nextExtra;
}

function commitDeckChanges() {
    deckWasCalculated = false;
    renderDecks();
    saveDeckState();
}

async function initializeDeckState() {
    // 入力内容は通信待ちの前に復元する。空の初期デッキで上書きしない。
    restoreDeckState();
    renderDecks();
    for (const id of ["deck-name", "deck-import", "card-search"]) {
        document.getElementById(id).addEventListener("input", saveDeckState);
    }
    window.addEventListener("pagehide", saveDeckState);
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") saveDeckState();
    });

    await Promise.all([loadCardData(), loadBanlist(), loadThemeTier(), loadThemeDebuff()]);
    refreshRestoredCards();
    renderDecks();
    searchCards();

    // 前回評価済みだった場合のみ、現行のCSVと計算式で評価を再表示。
    if (deckWasCalculated && evaluationDataReady()) {
        const valid = getDeckCount(mainDeck) >= 40 && getDeckCount(mainDeck) <= 60 &&
            getDeckCount(extraDeck) <= 15 && getDeckErrors().length === 0 &&
            [...mainDeck, ...extraDeck].every(card => Number.isFinite(card.score));
        if (valid) calculateDeckPower();
        else {
            deckWasCalculated = false;
            saveDeckState();
        }
    }
}


// 評価ランクとマシンパワー。SVGとPNGで同一の自作ベクター形状を使用する。
const RANK_CONFIG = [
    { rank: "SS", min: 120, name: "環境トップデッキ", machine: "ジェット機", color: "#E9CA74", silhouette: "#987035", shape: "<path d=\"M55 12 Q60 0 65 12 L69 43 111 76 111 86 70 69 69 94 84 106 84 112 60 104 36 112 36 106 51 94 50 69 9 86 9 76 51 43Z\"/>" },
    { rank: "S", min: 100, name: "競技向けデッキ", machine: "F1マシン", color: "#C9A449", silhouette: "#88632D", shape: "<g transform=\"translate(60 60) rotate(29) scale(.92) translate(-60 -60)\"><rect x=\"25\" y=\"11\" width=\"70\" height=\"11\" rx=\"2\"/><rect x=\"38\" y=\"19\" width=\"7\" height=\"12\"/><rect x=\"75\" y=\"19\" width=\"7\" height=\"12\"/><rect x=\"19\" y=\"26\" width=\"22\" height=\"24\" rx=\"5\"/><rect x=\"79\" y=\"26\" width=\"22\" height=\"24\" rx=\"5\"/><rect x=\"21\" y=\"76\" width=\"21\" height=\"23\" rx=\"5\"/><rect x=\"78\" y=\"76\" width=\"21\" height=\"23\" rx=\"5\"/><path d=\"M51 25 L69 25 74 38 86 45 83 67 72 70 66 90 68 105 52 105 54 90 48 70 37 67 34 45 46 38Z M54 36 Q60 27 66 36 L66 51 Q60 58 54 51Z\" fill-rule=\"evenodd\"/><path d=\"M39 80 L81 80 81 85 39 85Z M22 104 L48 98 53 103 67 103 72 98 98 104 98 114 22 114Z\"/></g>" },
    { rank: "A", min: 80, name: "現代テーマデッキ・高パワーデッキ", machine: "スポーツカー", color: "#B95050", silhouette: "#7D3030", shape: "<g transform=\"translate(0 25)\"><path d=\"M5 55 Q19 46 39 43 L52 33 Q63 24 78 29 Q92 32 100 43 L105 43 105 35 116 33 117 38 110 41 110 47 116 51 116 67 108 67 A13 13 0 0 0 82 67 L39 67 A13 13 0 0 0 13 67 L6 67 Q2 62 5 55Z M42 43 L55 35 Q61 31 69 32 L68 43Z M74 32 Q87 34 94 43 L74 43Z\" fill-rule=\"evenodd\"/><circle cx=\"26\" cy=\"67\" r=\"10\"/><circle cx=\"95\" cy=\"67\" r=\"10\"/></g>" },
    { rank: "B", min: 60, name: "現代カジュアルデッキ", machine: "普通乗用車", color: "#426D9E", silhouette: "#294665", shape: "<g transform=\"translate(0 29)\"><path d=\"M5 33 L26 30 40 14 Q44 10 52 10 L78 10 Q84 11 88 17 L99 30 113 35 117 47 113 52 103 52 A12 12 0 0 0 79 52 L41 52 A12 12 0 0 0 17 52 L5 52Z M34 29 L45 15 58 15 58 29Z M64 15 L78 15 Q82 16 84 20 L91 29 64 29Z\" fill-rule=\"evenodd\"/><circle cx=\"29\" cy=\"51\" r=\"10\"/><circle cx=\"91\" cy=\"51\" r=\"10\"/></g>" },
    { rank: "C", min: 45, name: "低パワーカジュアルデッキ", machine: "原付バイク", color: "#40866B", silhouette: "#245844", shape: "<g transform=\"translate(120 25) scale(-1 1)\"><path d=\"M12 31 Q18 24 30 24 L47 24 Q52 29 54 40 L77 40 81 18 96 18 100 33 93 43 79 48 19 48 9 42Z\"/><path d=\"M16 20 Q16 17 21 17 L47 17 Q52 17 52 22 L16 22Z M85 22 L82 8 94 8 94 13 87 13 90 22Z M98 33 Q111 36 111 44 L99 44 91 38Z\"/><path d=\"M39 50 A12 12 0 1 0 15 50 A12 12 0 1 0 39 50Z M33 50 A6 6 0 1 1 21 50 A6 6 0 1 1 33 50Z M111 50 A12 12 0 1 0 87 50 A12 12 0 1 0 111 50Z M105 50 A6 6 0 1 1 93 50 A6 6 0 1 1 105 50Z\" fill-rule=\"evenodd\"/></g>" },
    { rank: "D", min: 30, name: "旧世代相当デッキ", machine: "自転車", color: "#319BBA", silhouette: "#17657D", shape: "<g transform=\"translate(120 26) scale(-1 1)\"><circle cx=\"24\" cy=\"43\" r=\"17\" fill=\"none\" stroke=\"#17657D\" stroke-width=\"5\"/><circle cx=\"96\" cy=\"43\" r=\"17\" fill=\"none\" stroke=\"#17657D\" stroke-width=\"5\"/><path d=\"M22 42 L43 20 38 10 42 8 49 19 78 19 74 8 81 4 91 4 91 8 82 8 98 43 94 45 82 21 66 46 62 47 23 46Z M28 42 L59 42 45 24Z M50 23 L64 39 76 23Z\" fill-rule=\"evenodd\"/><path d=\"M33 7 L49 7 49 12 33 12Z\"/><circle cx=\"61\" cy=\"44\" r=\"6\"/></g>" },
    { rank: "E", min: -Infinity, name: "初期世代相当デッキ", machine: "三輪車", color: "#B66DAD", silhouette: "#783E71", shape: "<g transform=\"translate(12 12) scale(.8)\" stroke=\"#783E71\" stroke-linecap=\"round\" stroke-linejoin=\"round\"><ellipse cx=\"68\" cy=\"80\" rx=\"12\" ry=\"15\"/><ellipse cx=\"103\" cy=\"92\" rx=\"12\" ry=\"16\"/><ellipse cx=\"30\" cy=\"89\" rx=\"17\" ry=\"22\"/><path d=\"M30 89 L45 29 Q47 19 38 19 L24 18 M45 29 Q46 18 57 18 L73 18 M43 45 L66 45 M39 58 Q75 64 78 88 L101 92 M69 85 L46 79\" fill=\"none\" stroke-width=\"7\"/><path d=\"M55 48 Q70 48 77 43 L78 55 Q72 60 56 55Z\" stroke-width=\"2\"/><path d=\"M29 86 L37 98 52 100 M29 86 L20 78 7 79\" fill=\"none\" stroke-width=\"5\"/><rect x=\"42\" y=\"95\" width=\"17\" height=\"7\" rx=\"2\" stroke=\"none\"/><rect x=\"2\" y=\"76\" width=\"15\" height=\"7\" rx=\"2\" stroke=\"none\"/><rect x=\"16\" y=\"15\" width=\"17\" height=\"7\" rx=\"3\" stroke=\"none\"/><rect x=\"67\" y=\"15\" width=\"17\" height=\"7\" rx=\"3\" stroke=\"none\"/></g>" }
];

function getRankForPower(power) {
    // 画面上の小数第2位までの評価点とランクの境界を一致させる。
    const displayedPower = Number(power.toFixed(2));
    return RANK_CONFIG.find(item => displayedPower >= item.min);
}

// 旧レギュレーション専用の評価設定。mainWeight=null は全カード合算平均。
const HISTORICAL_POWER_CONFIG = Object.freeze({
    "2002-05-01": { base: 60, mainWeight: null, bonus: 0, penalty: false, extraFill: false },
    "2004-09-01": { base: 50, mainWeight: null, bonus: 0, penalty: false, extraFill: false },
    "2006-09-01": { base: 60, mainWeight: null, bonus: 1, penalty: false, extraFill: false },
    "2008-09-01": { base: 59, mainWeight: 0.75, bonus: 1, penalty: false, extraFill: true },
    "2011-03-01": { base: 60, mainWeight: 0.35, bonus: 2, penalty: true, extraFill: false },
    "2012-09-01": { base: 62, mainWeight: 0.30, bonus: 2, penalty: true, extraFill: false },
    "2014-04-01": { base: 62, mainWeight: 0.50, bonus: 2, penalty: true, extraFill: false }
});

function getHistoricalStrength(power) {
    if (!HISTORICAL_POWER_CONFIG[regulationMode]) return "";
    const displayedPower = Number(power.toFixed(2));
    return displayedPower >= 100 ? "強め" : displayedPower > 75 ? "適正" : "弱め";
}

// 承認済みの専用バッジ。4桁だけ文字サイズ・位置を調整。
function getSpecialRank() {
    if (regulationMode === "unlimited") {
        return {
            rank: "X", name: "アンリミテッドデッキ", machine: "UFOデッキ",
            color: "#7865A6", silhouette: "#49396F",
            shape: '<path d="M44 88 Q60 94 76 88 L93 120 H27Z"/><path d="M33 53 Q35 27 60 25 Q85 27 87 53Z"/><ellipse cx="60" cy="61" rx="55" ry="19"/><path d="M22 70 Q60 100 98 70Z"/>' +
                [20,40,60,80,100].map(x => '<circle cx="' + x + '" cy="62" r="3.5" fill="#7865A6"/>').join("")
        };
    }
    return {
        rank: regulationMode.slice(2,4) + regulationMode.slice(5,7),
        name: "旧レギュレーションデッキ", machine: "レトロデッキ",
        color: "#AC8A60", silhouette: "#705235", fontSize: 46, textY: 76,
        shape: '<path d="M58 12 H62 V22 L76 34 H44 L58 22Z M41 38 H79 L88 49 H32Z M29 53 H91 L102 65 H18Z M9 69 H111 L103 80 H17Z M22 84 H98 L83 95 H37Z M42 99 H78 L60 111Z"/><rect x="52" y="39" width="16" height="12" rx="5" fill="#AC8A60"/><rect x="36" y="55" width="9" height="11" rx="3" fill="#AC8A60"/><rect x="75" y="55" width="9" height="11" rx="3" fill="#AC8A60"/>'
    };
}

// 承認済みバッジを画面とPNGで共通使用。外部画像・画像生成は不使用。
function rankBadgeSvg(info) {
    const gradient = info.rank === "SS"
        ? '<defs><linearGradient id="rank-gold-ss" x1="0%" y1="0%" x2="90%" y2="100%"><stop offset="0%" stop-color="#F1DB98"/><stop offset="45%" stop-color="#E9CA74"/><stop offset="100%" stop-color="#BC953A"/></linearGradient></defs>'
        : "";
    const background = info.rank === "SS" ? "url(#rank-gold-ss)" : info.color;
    const fontSize = info.fontSize ?? (info.rank === "SS" ? 72 : 78);
    const textY = info.textY ?? 85;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120" role="img" aria-label="ランク ' + info.rank + '">' +
        gradient +
        '<rect width="120" height="120" rx="8" fill="' + background + '"/>' +
        '<g fill="' + info.silhouette + '">' + info.shape + '</g>' +
         '<text x="60" y="' + textY + '" font-family="Arial, sans-serif" font-size="' + fontSize + '" font-weight="500" text-anchor="middle" fill="#FFFFFF">' + info.rank + '</text></svg>';
}

// 同一SVGをCanvasへ描画し、画面のバッジとPNGを一致させる。
async function loadRankBadgeImage(info) {
    const img = new Image();
    const loaded = new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = () => reject(new Error("ランクバッジを描画できません"));
    });
    // 高解像度のPNG保存用にも十分な大きさでSVGを読み込む。
    const svg = rankBadgeSvg(info).replace('width="120" height="120" viewBox', 'width="360" height="360" viewBox');
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await loaded;
    return img;
}

// CSVの読み込み
async function loadCardData() {
    const status = document.getElementById("data-status");

    try {
        const response = await fetch("./data/card_power.csv", {cache: "no-cache"});

        if (!response.ok) {
            throw new Error("CSV取得失敗");
        }

        const csvText = await response.text();

        const rows = csvText
            .replace(/^\uFEFF/, "")
            .trim()
            .split(/\r?\n/)
            .filter(row => row.trim() !== "");

        const headers = rows[0].split(",").map(value => value.trim());
        const releaseDateIndex = headers.indexOf("初出日");
        const starterFlagIndex = headers.indexOf("初動フラグ");
        const starterTagsIndex = headers.indexOf("サーチ対象タグ");
        hasReleaseDateColumn = releaseDateIndex >= 0;
        hasStarterColumns = starterFlagIndex >= 0 && starterTagsIndex >= 0;
        cardDatabase = rows.slice(1).map(row => {
            const columns = row.split(",");

            return {
                name: columns[0]?.trim() || "",
                type: columns[1]?.trim() || "",
                score: columns[2]?.trim()
                    ? Number(columns[2])
                    : null,
                evaluationFlag: Number(columns[3]?.trim() || 0),
                handTrap: columns[3]?.trim() === "1",
                theme: columns[4]?.trim() || "",
                starterFlag: /^[0-5]$/.test(columns[starterFlagIndex]?.trim() || "")
                    ? Number(columns[starterFlagIndex].trim()) : null,
                starterTags: parseStarterTags(columns[starterTagsIndex]),
                modern: columns[5]?.trim() === "1",
                releaseDate: /^\d{4}-\d{2}-\d{2}$/.test(columns[releaseDateIndex]?.trim() || "") ? columns[releaseDateIndex].trim() : ""
            };
        }).filter(card => card.name !== "");
        cardDatabaseOrder = new Map(cardDatabase.map((card, index) => [card.name, index]));
        regulationCardIndex = new Map();
        for (const card of cardDatabase) {
            const key = normalizeSearch(card.name);
            if (!regulationCardIndex.has(key)) regulationCardIndex.set(key, []);
            regulationCardIndex.get(key).push(card);
        }
        cardDatabaseLoaded = true;

        status.textContent =
            `カードデータ読み込み成功：${cardDatabase.length}件`;

        status.style.color = "green";

        searchCards();
        if (document.getElementById("regulation-dialog").open) renderRegulationDialog();

    } catch (error) {
        cardDatabaseLoaded = false;
        status.textContent =
            "カードデータの読み込みに失敗しました";

        status.style.color = "red";
        console.error(error);
    }
}

// 検索用の文字列を統一
function normalizeSearch(text) {
    return text
        .normalize("NFKC")
        .toLowerCase()
        .replace(/[\u30A1-\u30F6]/g, char =>
            String.fromCharCode(char.charCodeAt(0) - 0x60)
        )
        .trim();
}
// カード枠の配色（画面・PNG共通）
function getCardPalette(card) {
    const type = (card.type || "").normalize("NFKC");
    const colors = {
        "通常": ["#C9A45F", "#231C10"],
        "効果": ["#B77B42", "#21160D"],
        "儀式": ["#547CB0", "#101A29"],
        "融合": ["#8863A5", "#FFFFFF"],
        "シンクロ": ["#DFE4EA", "#26374D"],
        "エクシーズ": ["#25272D", "#FFFFFF"],
        "リンク": ["#305A9C", "#FFFFFF"],
        "魔法": ["#328F83", "#101F1D"],
        "罠": ["#AA5083", "#FFFFFF"]
    };
    if (card.unknown) return null;
    const pendulum = type.includes("ペンデュラム");
    const kind = ["融合", "シンクロ", "エクシーズ", "リンク", "儀式", "通常", "効果", "魔法", "罠"].find(k => type.includes(k)) || (pendulum ? "効果" : "");
    if (!colors[kind]) return null;
    const [top, text] = colors[kind];
    return { top, bottom: pendulum ? colors["魔法"][0] : top, text: pendulum ? "#FFFFFF" : text, pendulum };
}

function applyCardPalette(element, card) {
    const palette = getCardPalette(card);
    if (!palette) return;
    element.classList.add("card-frame-colored");
    if (palette.pendulum) element.classList.add("card-frame-pendulum");
    element.style.setProperty("--card-frame-background", palette.pendulum
        ? `linear-gradient(to bottom, ${palette.top} 30%, ${palette.bottom} 70%)`
        : palette.top);
    element.style.setProperty("--card-frame-text", palette.text);
}

// 検索結果の並び順：カード枠の種類ごと。同じ種類ではCSVの順序を維持。
const searchTypeOrder = ["通常", "効果", "儀式", "融合", "シンクロ", "エクシーズ", "リンク", "魔法", "罠"];
function getSearchTypeOrder(card) {
    const type = (card.type || "").normalize("NFKC");
    const index = searchTypeOrder.findIndex(kind => type.includes(kind));
    if (index === -1) return searchTypeOrder.length * 2;
    // ペンデュラムは対応する種類の通常カードの直後にまとめる。
    return index * 2 + (type.includes("ペンデュラム") ? 1 : 0);
}

// カード検索
function searchCards() {
   const keyword = normalizeSearch(
    document.getElementById("card-search").value
);

    const results = document.getElementById("search-results");
    const count = document.getElementById("search-count");

    results.replaceChildren();

    if (keyword === "") {
        count.textContent = "";
        return;
    }

    // 分類名はフラグ、数字だけの入力は基礎評価点、それ以外はカード名の部分一致。
    const flagByKeyword = new Map([
        [normalizeSearch("手札誘発"), 1],
        [normalizeSearch("汎用カード"), 2],
        [normalizeSearch("オーバーパワーカード"), 3],
        [normalizeSearch("汎用EX"), 4]
    ]);
    const flag = flagByKeyword.get(keyword);
    const isScoreSearch = /^\d+$/.test(keyword);
    const targetScore = isScoreSearch ? Number(keyword) : null;
    if (isHistoricalRegulation() && !hasReleaseDateColumn) {
        count.textContent = cardDatabaseLoaded ? "初出日付きのカードデータが必要です" : "カードデータを読み込み中…";
        return;
    }
    const matchedCards = cardDatabase.filter(card => {
        if (getReleaseAvailability(card) !== "available") return false;
        if (flag !== undefined) return card.evaluationFlag === flag;
        if (isScoreSearch) return Number.isFinite(card.score) && card.score === targetScore;
        return normalizeSearch(card.name).includes(keyword);
    }).sort((a, b) => getSearchTypeOrder(a) - getSearchTypeOrder(b));

    count.textContent =
        `${matchedCards.length}件見つかりました`;

    matchedCards.forEach(card => {
        const item = document.createElement("p");
        applyCardPalette(item, card);

        const button = document.createElement("button");
        button.textContent = "追加";

        button.addEventListener("click", () => {
            addCard(card);
        });

  const limitLabel = getLimitLabel(card.name, card);
const cardLimit = getCardLimit(card.name, card);
const currentQuantity = getCardQuantity(card.name);

button.disabled =
    !banlistLoaded || currentQuantity >= cardLimit;

const identity = document.createElement("span");
identity.className = "search-card-identity";
identity.append(`${card.name} `);


if (limitLabel) {
    const label = document.createElement("span");

    label.className = "card-limit-label";
    label.textContent = `【${limitLabel}】 `;
    label.style.color = limitLabel === "禁止"
        ? "red"
        : "darkorange";

    identity.appendChild(label);
}

const flagLabel = createCardFlagLabel(card);
if (flagLabel) identity.appendChild(flagLabel);
item.append(identity, createCardScoreLabel(card), button);

        results.appendChild(item);
    });
}

// EXデッキのカードか判定
function isExtraDeckCard(card) {
    const extraTypes = [
        "融合",
        "シンクロ",
        "エクシーズ",
        "リンク"
    ];

    return extraTypes.some(type =>
        card.type.includes(type)
    );
}

// デッキの合計枚数
function getDeckCount(deck) {
    return deck.reduce(
        (total, card) => total + card.quantity, 0
    );
}


// カードを追加
function addCard(card) {

    if (!banlistLoaded) {
        alert("規制情報が読み込まれていません");
        return;
    }

    const cardLimit = getCardLimit(card.name, card);
    const currentQuantity = getCardQuantity(card.name);

    // 禁止カードの判定
    if (cardLimit === 0) {
        alert("このカードは禁止カードです");
        return;
    }

    // 採用可能枚数の判定
    if (currentQuantity >= cardLimit) {
        alert(`このカードは${cardLimit}枚までです`);
        return;
    }

    const isExtra = isExtraDeckCard(card);
const deck = isExtra ? extraDeck : mainDeck;

    const existing = deck.find(
        item => item.name === card.name
    );

    if (existing) {
        existing.quantity++;
    } else {
        deck.push({
            ...card,
            quantity: 1
        });
    }

    commitDeckChanges();
    searchCards();
}


// カードを1枚削除
function removeCard(deck, cardName) {
    const index = deck.findIndex(
        card => card.name === cardName
    );

    if (index === -1) return;

    deck[index].quantity--;

    if (deck[index].quantity === 0) {
        deck.splice(index, 1);
    }

    commitDeckChanges();
    searchCards();
}


// デッキも検索結果と同じ種類順・DB内の順序で表示する。
function getSortedDeck(deck) {
    return [...deck].sort((a, b) => {
        if (Boolean(a.unknown) !== Boolean(b.unknown)) return a.unknown ? 1 : -1;
        const typeOrder = getSearchTypeOrder(a) - getSearchTypeOrder(b);
        if (typeOrder !== 0) return typeOrder;
        return (cardDatabaseOrder.get(a.name) ?? Number.MAX_SAFE_INTEGER)
            - (cardDatabaseOrder.get(b.name) ?? Number.MAX_SAFE_INTEGER);
    });
}

// デッキの表示
function renderDeck(deck, containerId) {

    const container =
        document.getElementById(containerId);

    container.replaceChildren();

    getSortedDeck(deck).forEach(card => {

        const item = document.createElement("div");
        applyCardPalette(item, card);
        
        // カード名と枚数
        const name = document.createElement("span");

    name.textContent = card.name;
name.className = "deck-card-name";

        if (card.unknown) {
            name.style.color = "red";
            name.style.fontWeight = "bold";
        }

        // 削除ボタン
        const minus = document.createElement("button");
        minus.textContent = "－";

        minus.addEventListener("click", () => {
            removeCard(deck, card.name);
        });

        // 追加ボタン
        const plus = document.createElement("button");
        plus.textContent = "＋";

        plus.disabled =
            card.unknown ||
            !banlistLoaded ||
            getCardQuantity(card.name) >=
                getCardLimit(card.name, card);

        plus.addEventListener("click", () => {
            addCard(card);
        });

      const cardRow = document.createElement("div");
cardRow.className = "deck-card-row";

const controls = document.createElement("div");
controls.className = "deck-card-controls";

const quantity = document.createElement("span");
quantity.className = "deck-card-quantity";
quantity.textContent = card.quantity;

controls.append(minus, quantity, plus);

const identity = document.createElement("div");
identity.className = "deck-card-identity";
identity.appendChild(name);
const flagLabel = createCardFlagLabel(card);
if (flagLabel) identity.appendChild(flagLabel);
cardRow.append(identity, createCardScoreLabel(card), controls);
item.appendChild(cardRow);

        // カード名の修正ボタン
        if (card.unknown) {

            const edit = document.createElement("button");

            edit.textContent = "修正";

            edit.addEventListener("click", () => {
                editUnknownCard(deck, card);
            });

            item.append(" ", edit);
        }

        // 枚数の修正ボタン
        if (card.invalidQuantity) {

            const editQuantity =
                document.createElement("button");

            editQuantity.textContent = "枚数修正";

            editQuantity.addEventListener("click", () => {

                const input = prompt(
                    "正しい採用枚数を入力してください",
                    card.quantity
                );

                if (input === null) return;

                const quantity = Number(input);

                if (!Number.isSafeInteger(quantity)
                    || quantity < 1) {
                    alert("正しい枚数を入力してください");
                    return;
                }

                card.quantity = quantity;
                card.invalidQuantity = false;

                commitDeckChanges();
                searchCards();
            });

            item.append(" ", editQuantity);
        }

        // エラー文の表示
        getCardErrors(card).forEach(error => {

            const message = document.createElement("div");

            message.className = "card-error-message";
            message.textContent = error;
            message.style.color = "red";
            message.style.fontSize = "13px";

            item.appendChild(message);
        });

        container.appendChild(item);
    });
}




// デッキ全体の表示更新
function renderDecks() {

    updateRegulationResultUI();
    renderDeck(mainDeck, "main-deck");
    renderDeck(extraDeck, "extra-deck");

    const mainCount = getDeckCount(mainDeck);
    const extraCount = getDeckCount(extraDeck);

    document.getElementById("mobile-main-count").textContent = `${mainCount}/60`;
    document.getElementById("mobile-extra-count").textContent = `${extraCount}/15`;

    const mainLabel =
        document.getElementById("main-count");

    const extraLabel =
        document.getElementById("extra-count");

    // メインデッキの枚数表示
    mainLabel.textContent =
        `${mainCount} / 60 枚` +
        (mainCount < 40
            ? `【あと${40 - mainCount}枚必要】`
            : mainCount > 60
                ? `【${mainCount - 60}枚超過】`
                : "");

    // EXデッキの枚数表示
    extraLabel.textContent =
        `${extraCount} / 15 枚` +
        (extraCount > 15
            ? `【${extraCount - 15}枚超過】`
            : "");

    mainLabel.style.color =
        mainCount < 40 || mainCount > 60
            ? "red" : "";

    extraLabel.style.color =
        extraCount > 15 ? "red" : "";

    // デッキ枚数の判定
    const validDeckSize =
        mainCount >= 40 &&
        mainCount <= 60 &&
        extraCount <= 15;

    // デッキ内のエラーを取得
    const errors = getDeckErrors();

    // 評価ボタンを取得
    const calculateButton =
        document.getElementById("calculate-button");

    // 評価ボタンの有効・無効を切り替える
    calculateButton.disabled =
        !evaluationDataReady() ||
        !validDeckSize || errors.length > 0;

    // 評価結果の表示
    const powerResult =
        document.getElementById("power-result");

    if (regulationError && !banlistLoaded) {
        powerResult.textContent = regulationError;
        powerResult.style.color = "red";
    } else if (isHistoricalRegulation() && cardDatabaseLoaded && !hasReleaseDateColumn) {
        powerResult.textContent = "初出日付きのカードデータが必要です。";
        powerResult.style.color = "red";
    } else if (!validDeckSize) {

        powerResult.textContent = "規定枚数になるまでデッキパワーを判定できません。";

        powerResult.style.color = "red";

    } else if (errors.length > 0) {

        powerResult.textContent =
            `デッキにエラーが${errors.length}件あります。修正してください。`;

        powerResult.style.color = "red";

    } else {

    powerResult.textContent = "未計算";

        powerResult.style.color = "";
    }

    // ランク表示をリセット

document.getElementById("rank-display")
    .hidden = true;

document.getElementById("rank-letter")
    .replaceChildren();

document.getElementById("rank-letter")
    .removeAttribute("data-rank");

document.getElementById("rank-result")
    .textContent = "";

document.getElementById("machine-name").textContent = "";
document.getElementById("historical-strength").textContent = "";
document.getElementById("historical-strength").hidden = true;

powerResult.classList.remove("calculated");



// 評価結果の詳細を非表示にする
document.getElementById("unlimited-verification").hidden = true;
document.getElementById("power-details")
    .hidden = true;

// PNG画像保存ボタンを無効化
document.getElementById("download-image-button")
    .disabled = true;

// デッキにカードがあればレシピをコピー可能
document.getElementById("copy-recipe-button")
    .disabled = mainCount + extraCount === 0;

    updateRecipeDiffButton();

// コピー結果のメッセージを初期化
document.getElementById("export-status")
    .textContent = "";


    // 古い取り込みメッセージを消す
    document.getElementById("import-result")
        .textContent = "";
}



// 検索欄の入力を監視
document.getElementById("card-search")
    .addEventListener("input", searchCards);

// 起動処理は全イベント登録後にまとめて実行。


// テーマ名の表記ゆれ（全角英数字・空白・ハイフン）を吸収
function normalizeTheme(text) {
    return (text || "").normalize("NFKC").toLowerCase()
        .replace(/\s+/g, "")
        .replace(/[−‐‑–―—－]/g, "-")
        .replace(/[〜～]/g, "~");
}

// EM（エンタメイト）とEm（エンタメイジ）は別テーマ。
// 従来のTier名処理は変更せず、10段階表だけ大文字・小文字の区別を維持する。
function normalizeThemeAbility(text) {
    const value = (text || "").normalize("NFKC").replace(/\s+/g, "");
    if (value === "EM" || value === "Em") return value;
    return normalizeTheme(value);
}

// 総合1点＝85%、10点＝100%の線形補正。テーマ能力では加点しない。
function getThemeAbilityFactor(score) {
    return 0.85 + 0.15 * (Math.min(10, Math.max(1, score)) - 1) / 9;
}

function getCardThemeFactor(card) {
    const theme = normalizeTheme(card.theme);
    // 従来除外していた罠モンスターの広域分類は引き続き補正対象外。
    if (!theme || theme === normalizeTheme("罠モンスター")) return 1;
    if (isStandardRegulation() && themeAbilityMode === "rating") {
        // 未登録・削除した補助テーマには補正を掛けない。
        return themeAbilityFactors.get(normalizeThemeAbility(card.theme)) ?? 1;
    }
    const debuffFactors = { 1: 1, 2: 0.95, 3: 0.9, 4: 0.85 };
    const tiers = isStandardRegulation() ? standardLegacyThemeDebuff : themeDebuff;
    return debuffFactors[tiers.get(theme)] ?? 1;
}

// カード単位の補正。フラグ0の0.9倍はCSVに反映済みなので、ここでは掛けない。
function getCardScoreBeforeTheme(card) {
    return card.score * (card.modern ? 1 : 0.95);
}

function getAdjustedCardScore(card) {
    return getCardScoreBeforeTheme(card) * getCardThemeFactor(card);
}

function getAverageBeforeTheme(deck) {
    const count = getDeckCount(deck);
    return count ? deck.reduce((sum, card) =>
        sum + getCardScoreBeforeTheme(card) * card.quantity, 0) / count : 0;
}

function getAverageScore(deck) {
    const count = getDeckCount(deck);
    if (count === 0) return 0;
    return deck.reduce((sum, card) =>
        sum + getAdjustedCardScore(card) * card.quantity, 0) / count;
}

// 今後の禁止カード補正の検証用。総合評価の対象は変更しない。
// 禁止は全枚数、制限・準制限は上限を超えた枚数だけを除外する。
function getRegulationVerification(main, extra) {
    const quantities = new Map();
    for (const card of [...main, ...extra]) {
        quantities.set(card.name, (quantities.get(card.name) || 0) + card.quantity);
    }
    let violationCount = 0;
    for (const [name, quantity] of quantities) {
        violationCount += Math.max(0, quantity - getStandardCardLimit(name));
    }
    const remaining = new Map();
    const compliantMain = [];
    for (const card of main) {
        const available = remaining.has(card.name)
            ? remaining.get(card.name) : getStandardCardLimit(card.name);
        const quantity = Math.min(card.quantity, available);
        remaining.set(card.name, available - quantity);
        if (quantity > 0) compliantMain.push({ ...card, quantity });
    }
    const count = getDeckCount(compliantMain);
    return {
        violationCount,
        mainAverage: count ? getAverageScore(compliantMain) : null
    };
}

// サーチ対象タグは「対象を取るカード名[:経由時の初動フラグ]」のセミコロン区切り。
// 経由フラグ省略時は対象の初動フラグを引き継ぐ。
function parseStarterTags(raw) {
    return String(raw || "").split(";").map(value => value.trim()).filter(Boolean).map(value => {
        const match = value.match(/^(.*):([123])$/);
        return match ? { source: match[1].trim(), flag: Number(match[2]) }
            : { source: value, flag: null };
    });
}

// 先攻初手5枚で、指定の初動カードを少なくとも1枚引く推定確率。
function chanceOfStarter(total, count, handSize = 5) {
    if (total <= 0 || count <= 0) return 0;
    count = Math.min(count, total);
    let miss = 1;
    for (let i = 0; i < Math.min(handSize, total); i++) {
        if (total - count - i <= 0) return 1;
        miss *= (total - count - i) / (total - i);
    }
    return 1 - miss;
}

// 召喚権を消費する初動は信頼度85%、条件付き初動は42.5%として扱う暫定設定。
// 条件付き初動は実際の手札の組合せの成立を判定するものではない。
const NORMAL_SUMMON_STARTER_RELIABILITY = 0.85;
const CONDITIONAL_STARTER_RELIABILITY = 0.425;

function estimateStarterRate(deck) {
    const total = getDeckCount(deck);
    const access = new Map();
    for (const target of deck) {
        for (const tag of target.starterTags || []) {
            if (tag.source === target.name) continue;
            if (!access.has(tag.source)) access.set(tag.source, []);
            access.get(tag.source).push({target, override: tag.flag});
        }
    }
    // 検索先がさらにサーチ札の場合も、実際の初動まで到達できる時だけ数える。
    // 同一名の再訪問を防ぎ、サーチだけの循環を初動として扱わない。
    function resolve(card, visiting = new Set()) {
        const flag = card.starterFlag || 0;
        if (flag === 1 || flag === 2 || flag === 3) return flag;
        if ((flag !== 4 && flag !== 5) || visiting.has(card.name)) return 0;
        const path = new Set(visiting);
        path.add(card.name);
        let best = 0;
        for (const {target, override} of access.get(card.name) || []) {
            if (path.has(target.name)) continue;
            const targetFlag = resolve(target, path);
            // 多段サーチの場合は、経由先自身も実際につながることが必要。
            if ([4, 5].includes(target.starterFlag) && !targetFlag) continue;
            const effective = override ?? targetFlag;
            if (effective === 1) return 1;
            if (effective === 2 || (effective === 3 && !best)) best = effective;
        }
        return best;
    }
    let free = 0;
    let normal = 0;
    let conditional = 0;
    let unreviewed = 0;
    for (const card of deck) {
        if (card.starterFlag == null) unreviewed += card.quantity;
        const resolved = resolve(card);
        if (resolved === 1) free += card.quantity;
        if (resolved === 2) normal += card.quantity;
        if (resolved === 3) conditional += card.quantity;
    }
    const freeRate = chanceOfStarter(total, free);
    const singleRate = chanceOfStarter(total, free + normal);
    const allRate = chanceOfStarter(total, free + normal + conditional);
    // 一枚初動を引けず条件付き初動を引いた場合の寄与だけを加算し、二重計上を防ぐ。
    const conditionalContribution = CONDITIONAL_STARTER_RELIABILITY * (allRate - singleRate);
    const anyRate = singleRate + conditionalContribution;
    const reliabilityRate = freeRate + NORMAL_SUMMON_STARTER_RELIABILITY * (singleRate - freeRate)
        + conditionalContribution;
    return {free, normal, conditional, unreviewed, anyRate, reliabilityRate};
}

// 手札誘発の採用率が50%を超える場合のみ、推定初動の不足に応じて
// 最終評価点を最大80%減点。通常の構築は現行の加点・評価を維持する。
function calculateHandTrapExcess(handTrapCount, mainCount, reliabilityRate) {
    if (!mainCount) return 1;
    const handTrapRatio = Math.min(1, Math.max(0, handTrapCount / mainCount));
    const excess = Math.max(0, (handTrapRatio - 0.5) / 0.5);
    const reliability = Math.max(0, Math.min(1, reliabilityRate));
    return 1 - 0.8 * excess * (1 - reliability);
}

// 初動率の不足による通常補正（暫定）。補正用初動率80%以上なら減点なし。
// 条件付き初動や未判定カードがあるため、0%でも最大15%に限定する。
const STARTER_RATE_THRESHOLD = 0.8;
const MAX_STARTER_RATE_PENALTY = 0.15;

function calculateStarterRateMultiplier(reliabilityRate) {
    const progress = Math.max(0, Math.min(1, reliabilityRate / STARTER_RATE_THRESHOLD));
    return 1 - MAX_STARTER_RATE_PENALTY * (1 - progress);
}

// 同名オーバーパワーカードは1枚目+6、2枚目+2、3枚目+1。
// 別名カードは別枠で加点するが、総加点は最大18点とする。
function calculateOverpowerBonus(cards) {
    const counts = new Map();
    for (const card of cards) {
        if (card.evaluationFlag !== 3 || card.quantity <= 0) continue;
        counts.set(card.name, (counts.get(card.name) || 0) + card.quantity);
    }
    let bonus = 0;
    let count = 0;
    for (const quantity of counts.values()) {
        count += quantity;
        bonus += 6 + (quantity >= 2 ? 2 : 0) + (quantity >= 3 ? 1 : 0);
    }
    return {bonus, count, kindCount: counts.size};
}

// スタンダードの極端な低評価EX構成はメイン平均を基準に判定する。
const EXTRA_MAIN_ONLY_THRESHOLD = 0.65;

// 検証時と同じ計算式。加点や減点を個別に返す。
function evaluateDeckPower(main, extra) {
    const mainCount = getDeckCount(main);
    const extraCount = getDeckCount(extra);
    const mainAverage = getAverageScore(main);
    const extraAverage = getAverageScore(extra);
    const historical = HISTORICAL_POWER_CONFIG[regulationMode];
    // カード単位の補正後の平均を比較し、閾値を下回る場合は基本評価の比重のみ切り替える。
    // EXに含まれる強力なカードへの個別加点は維持する。
    const extraMainOnly = isStandardRegulation() && mainCount > 0 && extraCount > 0
        && extraAverage + 1e-9 < mainAverage * EXTRA_MAIN_ONLY_THRESHOLD;
    const mainOnly = extraCount === 0 || extraMainOnly;
    const mainWeight = mainOnly ? 1 : historical?.mainWeight === null
        ? mainCount / (mainCount + extraCount) : (historical?.mainWeight ?? 0.35);
    const extraWeight = mainOnly ? 0 : historical ? 1 - mainWeight : 0.65;
    const mainPower = mainAverage * mainWeight;
    const extraPower = extraAverage * extraWeight;
    const useThemeAbility = isStandardRegulation() && themeAbilityMode === "rating";
    const mainPowerBeforeTheme = useThemeAbility ? getAverageBeforeTheme(main) * mainWeight : mainPower;
    const extraPowerBeforeTheme = useThemeAbility ? getAverageBeforeTheme(extra) * extraWeight : extraPower;
    const themeAbilityPenalty = useThemeAbility
        ? Math.max(0, mainPowerBeforeTheme + extraPowerBeforeTheme - mainPower - extraPower) : 0;
    const handTrapCount = main.reduce((sum, card) =>
        sum + (card.evaluationFlag === 1 ? card.quantity : 0), 0);
    const genericCount = main.reduce((sum, card) =>
        sum + ([1, 2].includes(card.evaluationFlag) ? card.quantity : 0), 0);
    const handTrapBonus = (!historical || historical.penalty) && handTrapCount === 0 ? -5 : 0;
    const bonusCount = historical?.bonus === 0 ? 0 : historical?.bonus === 1 ? handTrapCount : genericCount;
    const genericBonus = mainCount ? Math.min(15, 40 * bonusCount / mainCount) : 0;
    const themeBonus = historical ? 0 : calculateThemeBonus(main);

    const allCards = [...main, ...extra];
    const themeCounts = new Map();
    allCards.forEach(card => {
        const theme = normalizeTheme(card.theme);
        if (theme) themeCounts.set(theme, (themeCounts.get(theme) || 0) + card.quantity);
    });
    const overpower = calculateOverpowerBonus(allCards);
    const lockCount = overpower.count;
    const lockKindCount = overpower.kindCount;
    const lockBonus = historical ? 0 : isStandardRegulation()
        ? Math.min(18, overpower.bonus) : Math.min(18, 6 * lockCount);
    const genericExNames = new Set(extra.filter(card => {
        if (card.evaluationFlag !== 4) return false;
        const theme = normalizeTheme(card.theme);
        return !theme || (themeCounts.get(theme) || 0) < 7;
    }).map(card => card.name));
    const genericExCount = genericExNames.size;
    const genericExBonus = historical ? 0 : Math.min(12, 4 * genericExCount);

    const extraFillBonus = historical?.extraFill ? Math.min(15, extraCount) * 0.3 : 0;
    const rawPower = mainPower + extraPower + handTrapBonus + genericBonus
        + themeBonus + lockBonus + genericExBonus + extraFillBonus;
    const starter = isStandardRegulation() ? estimateStarterRate(main) : null;
    // 旧形式のDBが一時的に残っていても通常評価は可能。
    // ただし誘発100%は初動登録の有無によらず判定可能な場合として減点する。
    const canApplyExcess = starter && (hasStarterColumns || handTrapCount === mainCount);
    const handTrapExcessMultiplier = canApplyExcess
        ? calculateHandTrapExcess(handTrapCount, mainCount, starter.reliabilityRate) : 1;
    const starterRateMultiplier = starter && hasStarterColumns
        ? calculateStarterRateMultiplier(starter.reliabilityRate) : 1;
    // 初動の不足を同じ原因で二重に減点しない。二つの最終倍率のうち低い方を適用。
    // 先に従来の過剰採用デバフを計上し、通常初動率補正は不足分だけ追加する。
    const finalReliabilityMultiplier = Math.min(handTrapExcessMultiplier, starterRateMultiplier);
    const handTrapExcessPenalty = Math.max(0, rawPower) * (1 - handTrapExcessMultiplier);
    const starterRatePenalty = Math.max(0, rawPower) * (handTrapExcessMultiplier - finalReliabilityMultiplier);
    const power = historical ? rawPower * 100 / historical.base
        : rawPower - handTrapExcessPenalty - starterRatePenalty;
    return { mainCount, extraCount, mainAverage, extraAverage, mainPower, extraPower, extraMainOnly,
        handTrapCount, genericCount, handTrapBonus, genericBonus, themeBonus,
        lockCount, lockKindCount, lockBonus, genericExCount, genericExBonus, power, rawPower, mainWeight, extraWeight, extraFillBonus, historical, handTrapCountForDisplay: handTrapCount, starter, handTrapExcessMultiplier, handTrapExcessPenalty, starterRateMultiplier, starterRatePenalty,
        finalReliabilityMultiplier, useThemeAbility, mainPowerBeforeTheme, extraPowerBeforeTheme, themeAbilityPenalty };
}

// 内訳の割合は残存倍率でなく、実際の減点が補正前評価点に占める割合を表示する。
function formatPenaltyDetail(penalty, rawPower) {
    const percent = rawPower > 0 ? penalty / rawPower * 100 : 0;
    return `-${penalty.toFixed(2)} pt（${percent.toFixed(1)}％減）`;
}

// デッキパワーの計算
function calculateDeckPower() {

    const mainCount = getDeckCount(mainDeck);
    const extraCount = getDeckCount(extraDeck);

    // デッキ枚数の最終チェック
    if (
        mainCount < 40 ||
        mainCount > 60 ||
        extraCount > 15
    ) {
        alert(
            "規定枚数になるまで判定できません。\n" +
            "メインデッキ：40～60枚\n" +
            "EXデッキ：0～15枚"
        );
        return;
    }

    // データの読み込み確認
    if (!evaluationDataReady()) {
        alert("評価に必要なデータが読み込まれていません");
        return;
    }

    // デッキ内のエラー確認
    const errors = getDeckErrors();

    if (errors.length > 0) {
        alert("デッキにエラーがあります。修正してください");
        return;
    }

    // 未評価カードの確認
    const hasUnratedCard = [...mainDeck, ...extraDeck]
        .some(card => !Number.isFinite(card.score));

    if (hasUnratedCard) {
        alert("未評価のカードが含まれています");
        return;
    }

    const {
        mainPower, extraPower, extraMainOnly, genericCount, handTrapBonus,
        genericBonus, themeBonus, lockCount, lockKindCount, lockBonus, genericExCount,
        genericExBonus, power, rawPower, mainWeight, extraWeight, extraFillBonus, historical, handTrapCountForDisplay,
        starter, handTrapExcessMultiplier, handTrapExcessPenalty, starterRateMultiplier, starterRatePenalty,
        useThemeAbility, mainPowerBeforeTheme, extraPowerBeforeTheme, themeAbilityPenalty
    } = evaluateDeckPower(mainDeck, extraDeck);

    // ランク判定
    const rankInfo = isStandardRegulation() ? getRankForPower(power) : getSpecialRank();
    const rank = rankInfo.rank;

// 総合評価点の表示
const powerResult =
    document.getElementById("power-result");

powerResult.replaceChildren();

const scoreNumber = document.createElement("span");
scoreNumber.className = "score-number";
scoreNumber.textContent = power.toFixed(2);

const scoreUnit = document.createElement("span");
scoreUnit.className = "score-unit";
scoreUnit.textContent = " pt";

powerResult.append(scoreNumber, scoreUnit);

powerResult.style.color = "";
powerResult.classList.add("calculated");

// ランクの表示
const rankLetter =
    document.getElementById("rank-letter");

rankLetter.innerHTML = rankBadgeSvg(rankInfo);
rankLetter.dataset.rank = rank;

document.getElementById("rank-result")
    .textContent = `（${rankInfo.name}）`;

document.getElementById("machine-name").textContent = isStandardRegulation()
    ? `${rankInfo.machine}レベル` : rankInfo.machine;

const strength = getHistoricalStrength(power);
const strengthDisplay = document.getElementById("historical-strength");
strengthDisplay.textContent = strength;
strengthDisplay.hidden = !strength;

document.getElementById("rank-display")
    .hidden = false;



// 評価点の内訳を表示する共通処理
function setDetail(id, label, value) {

    const element = document.getElementById(id);

    const labelSpan = document.createElement("span");
    labelSpan.className = "detail-label";
    labelSpan.textContent = label + "：";

    const valueSpan = document.createElement("span");
    valueSpan.className = "detail-value";
    valueSpan.textContent = value;

    element.replaceChildren(labelSpan, valueSpan);
}

// メインデッキ評価点
setDetail(
    "main-power-result",
    "メインデッキ評価点",
    `${mainPowerBeforeTheme.toFixed(2)} pt` +
    (historical?.mainWeight === null ? "（合算平均への寄与）" : `（${Math.round(mainWeight * 100)}％）`)
);

// EXデッキ評価点
setDetail(
    "extra-power-result",
    "EXデッキ評価点",
    `${extraPowerBeforeTheme.toFixed(2)} pt` +
    (extraCount === 0 ? "（採用なし）" : historical?.mainWeight === null ? "（合算平均への寄与）" : `（${Math.round(extraWeight * 100)}％）`)
);

// 現行のテーマ能力補正は素点の加重平均に対する減点を独立表示。
// main/extraの表示を補正前の値にしたため、内訳の合計は総合点と一致する。
setDetail("theme-ability-power-result", "テーマ能力補正",
    `-${themeAbilityPenalty.toFixed(2)} pt`);
document.getElementById("theme-ability-power-result").style.color =
    themeAbilityPenalty > 0 ? "red" : "";

// EX構成への対策（適用時のみ表示）。切替基準の割合は表示しない。
setDetail("extra-composition-result", "EX構成補正", "適用");

// 手札誘発補正
setDetail(
    "handtrap-power-result",
    "手札誘発なし補正",
    `${handTrapBonus >= 0 ? "+" : ""}${handTrapBonus.toFixed(2)} pt`
);

document.getElementById("handtrap-power-result")
    .style.color = handTrapBonus < 0 ? "red" : "";

// 手札誘発・汎用カードの採用割合補正
setDetail("generic-power-result", historical?.bonus === 1 ? "手札誘発補正" : "手札誘発・汎用補正",
    `+${genericBonus.toFixed(2)} pt`);

// テーマTier補正
setDetail(
    "theme-power-result",
    "テーマTier補正",
    `+${themeBonus.toFixed(2)} pt`
);

// フラグ3・4補正
setDetail("lock-power-result", historical ? "EX充実度補正" : "オーバーパワーカード補正",
    historical ? `+${extraFillBonus.toFixed(2)} pt` : `+${lockBonus.toFixed(2)} pt（${lockCount}枚${isStandardRegulation() ? "・" + lockKindCount + "種" : ""}）`);
setDetail("generic-ex-power-result", historical ? "100点換算" : "汎用EX補正",
    historical ? `${rawPower.toFixed(2)} × 100 / ${historical.base}` : `+${genericExBonus.toFixed(2)} pt（${genericExCount}種）`);

// 過剰採用のデバフは全加点後の点数に対して適用する。
const excessDetail = document.getElementById("handtrap-excess-power-result");
const showExcess = isStandardRegulation() && handTrapExcessMultiplier < 1;
setDetail("handtrap-excess-power-result", "手札誘発過剰補正",
    formatPenaltyDetail(handTrapExcessPenalty, rawPower));
excessDetail.style.color = "red";
excessDetail.title = `手札誘発：${handTrapCountForDisplay}枚（${(handTrapCountForDisplay / mainCount * 100).toFixed(1)}％）／補正用初動率：${((starter?.reliabilityRate || 0) * 100).toFixed(1)}％`;

const starterRateDetail = document.getElementById("starter-rate-power-result");
setDetail("starter-rate-power-result", "初動率補正",
    formatPenaltyDetail(starterRatePenalty, rawPower));
starterRateDetail.style.color = "red";
starterRateDetail.title = `通常初動率の減点率：${((1 - starterRateMultiplier) * 100).toFixed(1)}％。内訳には過剰採用補正と重複しない減点のみ表示します。`;

// 使用しない補正は非表示。レギュレーション切替時には再表示する。
for (const [id, visible] of [
    ["theme-power-result", !historical],
    ["theme-ability-power-result", useThemeAbility],
    ["extra-composition-result", extraMainOnly],
    ["starter-rate-power-result", isStandardRegulation() && starterRatePenalty > 1e-8],
    ["lock-power-result", !historical || historical.extraFill],
    ["handtrap-excess-power-result", showExcess]
]) {
    const detail = document.getElementById(id);
    detail.hidden = !visible;
    detail.style.display = visible ? "" : "none";
}

// 総合評価点
setDetail(
    "total-power-result",
    "総合評価点",
    `${power.toFixed(2)} pt`
);


    // デッキ構成
    document.getElementById("result-main-count")
        .textContent =
        `メインデッキ：${mainCount}枚`;

    document.getElementById("result-extra-count")
        .textContent =
        `EXデッキ：${extraCount}枚`;

    document.getElementById("result-generic-count").textContent =
        historical?.bonus === 1
            ? `手札誘発：${handTrapCountForDisplay}枚（${(handTrapCountForDisplay / mainCount * 100).toFixed(1)}％）`
            : `手札誘発＋汎用：${genericCount}枚（${(genericCount / mainCount * 100).toFixed(1)}％）`;

    const starterResult = document.getElementById("result-starter-rate");
    starterResult.hidden = !starter;
    if (starter) {
        starterResult.textContent = hasStarterColumns
            ? `推定初動率：${(starter.anyRate * 100).toFixed(1)}％（${starter.free + starter.normal + starter.conditional}枚）`
            : "推定初動率：初動DB未読込";
        starterResult.title = hasStarterColumns
            ? `召喚権不要：${starter.free}枚／召喚権消費：${starter.normal}枚／条件付き：${starter.conditional}枚／補正用初動率：${(starter.reliabilityRate * 100).toFixed(1)}％。特定の手札の組合せは未検証。`
            : "初動フラグ・サーチ対象タグ付きのカードDBが必要です。";
    }
    const themeModeNotice = document.getElementById("theme-rating-mode-notice");
    const showThemeNotice = isStandardRegulation() && !useThemeAbility;
    themeModeNotice.hidden = !showThemeNotice;
    themeModeNotice.textContent = showThemeNotice ? "テーマ能力：旧Tier形式（10段階CSVに更新してください）" : "";

    // アンリミテッドの従来の検証用情報。現行規制の超過も総合評価には含む。
    const verification = document.getElementById("unlimited-verification");
    verification.hidden = regulationMode !== "unlimited" || Boolean(regulationError);
    if (!verification.hidden) {
        const stats = getRegulationVerification(mainDeck, extraDeck);
        document.getElementById("regulation-violation-result").textContent =
            `現行規制の超過：${stats.violationCount}枚（総合評価に含む）`;
        document.getElementById("compliant-main-average").textContent =
            "違反分を除くメイン平均：" +
            (stats.mainAverage === null ? "算出不可" : `${stats.mainAverage.toFixed(2)} pt`);
    }

 // 評価結果の詳細を表示
document.getElementById("power-details")
    .hidden = false;

// PNG画像保存ボタンを有効化
document.getElementById("download-image-button")
    .disabled = false;

    deckWasCalculated = true;
    saveDeckState();
}


// 計算ボタンの処理
document.getElementById("calculate-button")
    .addEventListener("click", calculateDeckPower);


// テーマTierデータの読み込み
async function loadThemeTier() {
    try {
        const response = await fetch("./data/theme_tier.csv");

        if (!response.ok) {
            throw new Error("テーマTier取得失敗");
        }

        const csvText = await response.text();

        const rows = csvText
            .replace(/^\uFEFF/, "")
            .trim()
            .split(/\r?\n/)
            .filter(row => row.trim() !== "");

        themeTier.clear();

        rows.slice(1).forEach(row => {
            const columns = row.split(",");
            const theme = columns[0]?.trim();
            const tier = Number(columns[1]);

            if (theme && Number.isInteger(tier)
                && tier >= 1 && tier <= 5) {
                themeTier.set(normalizeTheme(theme), tier);
            }
        });

        themeTierLoaded = true;

        console.log(
            `テーマTier読み込み成功：${themeTier.size}件`
        );

    } catch (error) {
        themeTierLoaded = false;
        console.error(error);
        alert("テーマTierの読み込みに失敗しました");
    }
}



// Excelから出力したCSVも読み込めるよう、引用符・カンマ・改行を処理する。
function parseThemeCsvRows(text) {
    text = String(text || "").replace(/^\uFEFF/, "");
    const rows = [];
    let row = [], value = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"') {
                if (text[i + 1] === '"') { value += '"'; i++; }
                else quoted = false;
            } else value += c;
        } else if (c === '"' && value.length === 0) quoted = true;
        else if (c === ",") { row.push(value.trim()); value = ""; }
        else if (c === "\r" || c === "\n") {
            if (c === "\r" && text[i + 1] === "\n") i++;
            row.push(value.trim()); rows.push(row); row = []; value = "";
        } else value += c;
    }
    if (value.length || row.length) { row.push(value.trim()); rows.push(row); }
    return rows;
}

function parseThemeDebuffCsv(text) {
    const rows = parseThemeCsvRows(text);
    const normalizeHeader = value => normalizeTheme(value || "").replace(/[()（）]/g, "");
    const aliases = {
        name: ["テーマ名","所属テーマ","テーマ","theme","name"],
        tier: ["旧tier","tier","旧ティア","ティア"],
        score: ["総合点","総合点/10","総合点10段階","総合点10点満点","総合評価","総合評価点","総合","総合点数","10段階評価","テーマ総合点","score","rating"],
        factor: ["補正倍率","補正倍率参考","補正係数","倍率","factor","multiplier"],
        development: ["展開力"],
        resilience: ["貫通力","妨害貫通力"],
        stamina: ["継戦能力","継戦力"],
        second: ["後攻性能","後攻力"],
        category: ["評価区分","区分"]
    };
    const findIndex = (row, key) => row.findIndex(v => aliases[key].includes(normalizeHeader(v)));
    const headerRow = rows.findIndex(row => findIndex(row, "name") >= 0 &&
        ["tier","score","factor","development"].some(key => findIndex(row,key) >= 0));
    if (headerRow < 0) throw new Error("テーマ名・総合点のヘッダーが見つかりません");
    const header = rows[headerRow];
    const indices = Object.fromEntries(Object.keys(aliases).map(key => [key, findIndex(header, key)]));
    const componentKeys = ["development","resilience","stamina","second"];
    const hasComponents = componentKeys.every(k => indices[k] >= 0);
    const mode = indices.score >= 0 || indices.factor >= 0 || hasComponents ? "rating" : "legacy";
    const tiers = new Map(), ratings = new Map();
    const number = (raw, min, max) => {
        if (raw == null || raw.trim() === "") return null;
        const v = Number(raw.normalize("NFKC"));
        return Number.isFinite(v) && v >= min && v <= max ? v : null;
    };
    for (const row of rows.slice(headerRow + 1)) {
        const key = normalizeTheme(row[indices.name]);
        if (!key) continue;
        const tier = number(row[indices.tier], 1, 4);
        if (tier !== null && Number.isInteger(tier)) tiers.set(key, tier);
        if (mode !== "rating") continue;
        // 補助群・汎用群・広域群などは、ユーザーが削除する予定の参考評価。
        // 評価区分列が存在する場合も、削除・編集した行をそのまま尊重する。
        const scoreFromTotal = number(row[indices.score], 1, 10);
        const values = componentKeys.map(k => number(row[indices[k]], 1, 10));
        const componentScore = hasComponents && values.every(v => v !== null)
            ? values[0]*0.35 + values[1]*0.30 + values[2]*0.20 + values[3]*0.15 : null;
        const score = scoreFromTotal ?? componentScore;
        // 総合点を優先。倍率だけの表にも対応。85%のような百分率表記も許容する。
        const factorRaw = (row[indices.factor] || "").normalize("NFKC").trim();
        let factor = factorRaw.endsWith("%")
            ? number(factorRaw.slice(0,-1),85,100)
            : number(factorRaw,0.85,1);
        if (factor !== null && factorRaw.endsWith("%")) factor /= 100;
        const abilityKey = normalizeThemeAbility(row[indices.name]);
        if (score !== null) ratings.set(abilityKey, getThemeAbilityFactor(score));
        else if (factor !== null) ratings.set(abilityKey, factor);
    }
    if (mode === "rating" ? !ratings.size : !tiers.size)
        throw new Error("有効なテーマ評価データがありません");
    return {mode, tiers, ratings};
}

// スタンダードのテーマ能力表。旧環境は従来のTierを別ファイルから維持。
async function loadThemeDebuff() {
    try {
        const response = await fetch("./data/theme_debuff.csv", {cache: "no-cache"});
        if (!response.ok) throw new Error("テーマ評価取得失敗");
        const parsed = parseThemeDebuffCsv(await response.text());
        themeAbilityMode = parsed.mode;
        themeAbilityFactors = parsed.ratings;
        standardLegacyThemeDebuff = parsed.tiers;
        // 既存の旧レギュレーションの評価を保つため、別の固定Tier表を利用。
        // 旧版から移行中の場合は新表内の旧Tier列または従来表で代用する。
        themeDebuff = parsed.tiers;
        try {
            const legacyResponse = await fetch("./data/theme_debuff_legacy.csv", {cache: "no-cache"});
            if (legacyResponse.ok) {
                const legacy = parseThemeDebuffCsv(await legacyResponse.text());
                if (legacy.tiers.size) themeDebuff = legacy.tiers;
            }
        } catch (error) {
            console.warn("旧レギュレーション用Tier表が未読込。旧Tier列で代用します", error);
        }
        themeDebuffLoaded = true;
        console.log(themeAbilityMode === "rating"
            ? `10段階テーマ評価読み込み成功：${themeAbilityFactors.size}件`
            : `旧Tier表読み込み成功：${standardLegacyThemeDebuff.size}件（10段階表未反映）`);
    } catch (error) {
        themeDebuffLoaded = false;
        console.error(error);
        alert("テーマ評価の読み込みに失敗しました。theme_debuff.csvのテーマ名・総合点等を確認してください。");
    }
}


// 環境Tierによる加点（全テーマTierのデバフとは別）
function calculateThemeBonus(deck = mainDeck) {
    const tierPoints = { 1: 15, 2: 12.5, 3: 10, 4: 7.5, 5: 5 };
    const themeCounts = new Map();
    let nonHandTrapCount = 0;

    deck.forEach(card => {
        if (card.evaluationFlag === 1) return;
        nonHandTrapCount += card.quantity;
        const theme = normalizeTheme(card.theme);
        if (theme) themeCounts.set(theme, (themeCounts.get(theme) || 0) + card.quantity);
    });
    if (nonHandTrapCount === 0) return 0;

    const bonuses = [];
    themeCounts.forEach((quantity, theme) => {
        const tier = themeTier.get(theme);
        if (!tierPoints[tier]) return;
        const ratio = quantity / nonHandTrapCount;
        // 現行スタンダードでは少数の出張ギミックによる環境Tierの重複加点を抑える。
        // 10%以下は0、30%以上は従来どおり最大。間は線形補間する。
        const rate = isStandardRegulation()
            ? (ratio <= 0.10 ? 0 : ratio >= 0.30 ? 1 : (ratio - 0.10) / 0.20)
            : Math.min(1, ratio / 0.30);
        const bonus = tierPoints[tier] * rate;
        // 0点の上位Tierが主軸扱いされて、他の有効なテーマを3分の1にしない。
        if (bonus <= 0) return;
        bonuses.push({ tier, bonus });
    });
    // 強いTierを優先。同Tierなら実際の加点が大きいテーマを優先。
    bonuses.sort((a, b) => a.tier - b.tier || b.bonus - a.bonus);
    return Math.min(20, bonuses.reduce((sum, entry, index) =>
        sum + (index === 0 ? entry.bonus : entry.bonus / 3), 0));
}

// ファイルごとにキャッシュし、切替中の古い通信結果は無視する。
async function loadBanlist() {
    const requestId = ++regulationLoadId;
    const config = getRegulation();
    const mode = regulationMode;
    banlistLoaded = false;
    regulationError = "";
    try {
        let list = regulationCache.get(config.file);
        if (!list) {
            const response = await fetch("./data/" + config.file);
            if (!response.ok) throw new Error("規制情報取得失敗");
            const rows = (await response.text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/);
            if (!rows[0]?.includes(",")) throw new Error("規制CSVの形式が不正です");
            list = new Map();
            rows.slice(1).filter(row => row.trim()).forEach(row => {
                const [name, raw] = row.split(",").map(value => value.trim());
                const limit = Number(raw);
                if (!name || !raw || !Number.isInteger(limit) || limit < 0 || limit > 3) {
                    // 現行データの既存の読み込み仕様（無効行をスキップ）を維持。
                    if (config.file === "banlist.csv") return;
                    throw new Error("規制CSVの行が不正です");
                }
                list.set(name, limit);
            });
            regulationCache.set(config.file, list);
        }
        if (requestId !== regulationLoadId || mode !== regulationMode) return;
        if (config.file === "banlist.csv") standardBanlist = list;
        banlist = list;
        banlistLoaded = true;
    } catch (error) {
        if (requestId !== regulationLoadId || mode !== regulationMode) return;
        banlist = new Map();
        // アンリミテッドそのものに規制リストは不要。現行リストは参考表示のみ。
        banlistLoaded = mode === "unlimited";
        regulationError = mode === "unlimited"
            ? "現行規制一覧（参考）の読み込みに失敗しました。"
            : "規制情報の読み込みに失敗しました：" + config.file;
        console.error(error);
    }
    searchCards();
    renderDecks();
    if (document.getElementById("regulation-dialog").open) renderRegulationDialog();
}

function getStandardCardLimit(cardName) {
    return standardBanlist.get(cardName) ?? 3;
}

function getCardLimit(cardName, card) {
    if (regulationMode === "unlimited") return 3;
    if (isHistoricalRegulation()) {
        if (getReleaseAvailability(card || findCardForImport(cardName)) !== "available") return 0;
        return banlist.get(cardName) ?? 3;
    }
    return getStandardCardLimit(cardName);
}

// アンリミテッドでも現行規制を参考表示。それ以外は選択中の規制を表示。
function getLimitLabel(cardName, card) {
    const limit = regulationMode === "unlimited" ? getStandardCardLimit(cardName) : getCardLimit(cardName, card);
    return limit === 0 ? "禁止" : limit === 1 ? "制限" : limit === 2 ? "準制限" : "";
}

// 現在の採用枚数を取得
function getCardQuantity(cardName) {
    return [...mainDeck, ...extraDeck]
        .filter(card => card.name === cardName)
        .reduce((sum, card) => sum + card.quantity, 0);
}






// 取り込み・旧バージョンからの差分比較元の復元で同一の解析処理を使用する。
function parseRecipeInput(input) {
    const rows = input
        .split(/\r?\n/)
        .filter(row => row.trim() !== "");

    const newMainDeck = [];
    const newExtraDeck = [];

    // デッキ区分
    let currentSection = null;

    rows.forEach(row => {

        row = row.trim();

        // メインデッキの見出し
        if (row === "[メインデッキ]") {
            currentSection = "main";
            return;
        }

        // EXデッキの見出し
        if (row === "[EXデッキ]") {
            currentSection = "extra";
            return;
        }

        const separator = row.lastIndexOf(",");

        const name = separator === -1
            ? row.trim()
            : row.slice(0, separator).trim();

        const rawQuantity = separator === -1
            ? NaN
            : Number(row.slice(separator + 1).trim());

        const invalidQuantity =
            !Number.isSafeInteger(rawQuantity) ||
            rawQuantity < 1;

        const quantity = invalidQuantity
            ? 1
            : rawQuantity;

        const card = findCardForImport(name);

        // 未登録カードも仮登録する
        const importedCard = card
            ? { ...card }
            : {
                name: name || "名称不明",
                type: "",
                score: null,
                handTrap: false,
                evaluationFlag: 0,
                modern: false,
                theme: "",
                unknown: true
            };

        // 登録済みカードはカード種類で判定
        // 未登録カードは見出しの区分を利用
        const isExtra = card
            ? isExtraDeckCard(card)
            : currentSection === "extra";

        const deck = isExtra
            ? newExtraDeck
            : newMainDeck;

        const existing = deck.find(
            item => item.name === importedCard.name
        );

        if (existing) {

            existing.quantity += quantity;

            existing.invalidQuantity =
                existing.invalidQuantity ||
                invalidQuantity;

        } else {

            deck.push({
                ...importedCard,
                quantity: quantity,
                invalidQuantity: invalidQuantity
            });
        }
    });

    return {main: newMainDeck, extra: newExtraDeck};
}

// デッキレシピの一括取り込み
async function importDeck() {

    const input = document
        .getElementById("deck-import").value.trim();

    const result = document
        .getElementById("import-result");

    function showImportError(message) {
        result.textContent = message;
        result.style.color = "red";
    }

    if (!banlistLoaded || cardDatabase.length === 0) {
        showImportError("データの読み込みが完了していません");
        return;
    }

    if (!input) {
        showImportError("デッキレシピを入力してください");
        return;
    }

    const {main: newMainDeck, extra: newExtraDeck} = parseRecipeInput(input);

    if (
        newMainDeck.length === 0 &&
        newExtraDeck.length === 0
    ) {
        showImportError("取り込めるカードがありません");
        return;
    }

    // 既存デッキの上書き確認
    if (mainDeck.length > 0 || extraDeck.length > 0) {

        if (!await showCheckerModal({
            title: "デッキの上書き",
            message: "現在のデッキを取り込みレシピで上書きしますか？",
            confirmLabel: "上書きする",
            cancelLabel: "キャンセル",
            destructive: true
        })) return;
    }

    mainDeck = newMainDeck;
    extraDeck = newExtraDeck;
    importedDeckBaseline = snapshotImportedDeck(mainDeck, extraDeck);

    commitDeckChanges();
    searchCards();

    const errors = getDeckErrors();

    result.textContent =
        `取り込み完了：メイン${getDeckCount(mainDeck)}枚 / EX${getDeckCount(extraDeck)}枚`;

    if (errors.length > 0) {

        result.textContent +=
            `（エラー${errors.length}件）`;
    }

    result.style.color =
        errors.length > 0 ? "red" : "green";
}



// 取り込みボタンの処理
document.getElementById("import-button")
    .addEventListener("click", importDeck);



// カードごとのエラーを取得
function getCardErrors(card) {

    const errors = [];

    if (card.unknown) {
        errors.push(
            "未登録カード・カード名を確認してください"
        );
    }

    if (card.invalidQuantity) {
        errors.push(
            "枚数の入力エラー：枚数を修正してください"
        );
    }

    if (!card.unknown && banlistLoaded) {

        const limit = getCardLimit(card.name, card);

        if (limit === 0) {
            const availability = getReleaseAvailability(card);
            errors.push(availability === "future" ? "禁止カードです（この時代には未実装）"
                : availability === "unknown" ? "使用不可（OCG初出日不明）" : "禁止カードです");

        } else if (getCardQuantity(card.name) > limit) {
            errors.push(
                `採用枚数違反：${limit}枚まで採用可能です`
            );
        }
    }

    return errors;
}

// デッキ全体のエラーを取得
function getDeckErrors() {

    const errors = [];

    [...mainDeck, ...extraDeck].forEach(card => {

        getCardErrors(card).forEach(error => {
            errors.push(`${card.name}：${error}`);
        });
    });

    if (getDeckCount(mainDeck) > 60) {
        errors.push("メインデッキが60枚を超えています");
    }

    if (getDeckCount(extraDeck) > 15) {
        errors.push("EXデッキが15枚を超えています");
    }

    return errors;
}



// 未登録カードの名称修正
function editUnknownCard(deck, card) {

    const correctedName = prompt(
        "正しいカード名を入力してください",
        card.name
    );

    if (correctedName === null) return;

    const correctedCard = findCardForImport(correctedName);

    if (!correctedCard) {
        alert("該当するカードが見つかりません");
        return;
    }

    const quantity = card.quantity;
    const invalidQuantity = card.invalidQuantity;

    // 修正前のカードを削除
    const index = deck.indexOf(card);
    deck.splice(index, 1);

    // 正しいデッキ区分に振り分ける
    const targetDeck = isExtraDeckCard(correctedCard)
        ? extraDeck
        : mainDeck;

    const existing = targetDeck.find(
        item => item.name === correctedCard.name
    );

    if (existing) {
        existing.quantity += quantity;

        existing.invalidQuantity =
            existing.invalidQuantity || invalidQuantity;

    } else {
        targetDeck.push({
            ...correctedCard,
            quantity: quantity,
            invalidQuantity: invalidQuantity
        });
    }

    commitDeckChanges();
    searchCards();
}





// ニューロンのPDFは2ページ目以降で表の開始位置・行数が変わる。
// 各ページの見出しと合計行を基準に、カード行だけを取り出す。
function extractNeuronPdfPage(items, pageNumber) {
    const getTextAt = (x, y) => items
        .filter(item => Math.abs(item.x - x) < 1.5 &&
            Math.abs(item.y - y) < 1.5)
        .map(item => item.text).join("").trim();

    // PDF.jsのテキスト分割にも対応。表の各列内で同じ高さの文字を結合する。
    function findLabel(label, nameX, countX) {
        for (const item of items) {
            if (item.x < nameX - 1 || item.x >= countX - 8) continue;
            const text = items.filter(part =>
                part.x >= nameX - 1 && part.x < countX - 8 &&
                Math.abs(part.y - item.y) < 1.5
            ).sort((a, b) => a.x - b.x).map(part => part.text).join("")
                .normalize("NFKC").replace(/\s/g, "");
            if (text === label) return item.y;
        }
        return null;
    }

    function extractColumn(label, nameX, countX, totalX, maxRows) {
        const headerY = findLabel(label, nameX, countX);
        const footerY = findLabel(label + "合計>>>", nameX, countX);
        const rowCount = Math.round((headerY - footerY) / 14) - 1;
        if (headerY === null || footerY === null || rowCount < 0 || rowCount > maxRows ||
            Math.abs(headerY - footerY - (rowCount + 1) * 14) >= 1.5) {
            throw new Error(`${pageNumber}ページ目の${label}の表を認識できませんでした`);
        }

        const cards = [];
        for (let row = 0; row < rowCount; row++) {
            const y = headerY - (row + 1) * 14;
            const name = items.filter(item =>
                item.x >= nameX - 1 && item.x < countX - 5 &&
                Math.abs(item.y - (y + 3.69)) < 1.5
            ).sort((a, b) => a.x - b.x).map(item => item.text).join("").trim();
            const quantity = getTextAt(countX, y);
            if (!name && !quantity) continue;
            cards.push({
                name: name || `名称不明_${label}_${pageNumber}_${row + 1}`,
                quantity: /^[1-3]$/.test(quantity) ? Number(quantity) : "不明"
            });
        }
        return {cards, total: getTextAt(totalX, footerY)};
    }

    const mainTotalY = findLabel("メインデッキ合計>>>", 70, 222.78);
    if (mainTotalY === null) {
        throw new Error(`${pageNumber}ページ目は対応していないPDF形式です`);
    }
    return {
        expectedMain: getTextAt(220.55, mainTotalY),
        monsters: extractColumn("モンスターカード", 70, 222.78, 220.55, 30),
        spells: extractColumn("魔法カード", 240, 392.78, 392.78, 30),
        traps: extractColumn("罠カード", 410, 562.78, 562.78, 30),
        extra: extractColumn("エクストラデッキ", 70, 222.78, 220.55, 15)
        // サイドデッキ列は本ツールの評価対象外。
    };
}

function totalPdfCards(cards) {
    return cards.reduce((sum, card) =>
        sum + (typeof card.quantity === "number" ? card.quantity : 0), 0);
}

async function extractNeuronPdfDeck(pdf, onProgress = () => {}) {
    const sections = {monsters: [], spells: [], traps: [], extra: []};
    const expectedMain = [];
    let totalsMatch = true;
    // 記載されている途中ページの各区分合計は累積枚数。
    // EXがまだ掲載されていないページでは合計欄が空白になる場合がある。
    const cumulativeMatches = (printed, cards) => printed === ""
        ? totalPdfCards(cards) === 0
        : /^\d+$/.test(printed) && Number(printed) === totalPdfCards(cards);

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        onProgress(pageNumber, pdf.numPages);
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({scale: 1});
        if (Math.abs(viewport.width - 595) > 2 ||
            Math.abs(viewport.height - 842) > 2 || page.rotate !== 0) {
            throw new Error(`${pageNumber}ページ目は対応していないページ形式です`);
        }
        const content = await page.getTextContent();
        const items = content.items.filter(item => item.str && item.str.trim())
            .map(item => ({text: item.str, x: item.transform[4], y: item.transform[5]}));
        const parsed = extractNeuronPdfPage(items, pageNumber);
        expectedMain.push(parsed.expectedMain);
        for (const key of Object.keys(sections)) {
            sections[key].push(...parsed[key].cards);
            if (!cumulativeMatches(parsed[key].total, sections[key])) totalsMatch = false;
        }
    }
    const main = [...sections.monsters, ...sections.spells, ...sections.traps];
    const extra = sections.extra;
    const all = [...main, ...extra];
    if (!all.length) throw new Error("カード情報を抽出できませんでした");

    const mainTotal = totalPdfCards(main);
    const extraTotal = totalPdfCards(extra);
    totalsMatch = totalsMatch && expectedMain.every(value =>
        /^\d+$/.test(value) && Number(value) === mainTotal);
    const hasUnknown = all.some(card =>
        card.name.startsWith("名称不明_") || card.quantity === "不明");
    return {main, extra, mainTotal, extraTotal, totalsMatch, hasUnknown};
}

// PDFからデッキレシピを読み取る
async function readDeckPdf() {
    if (imageImportBusy || pdfImportBusy) return;

    const file = document
        .getElementById("pdf-file").files[0];

    const result = document
        .getElementById("pdf-result");

    if (!file) {
        alert("PDFファイルを選択してください");
        return;
    }

    pdfImportBusy = true;
    document.getElementById("pdf-import-button").disabled = true;
    document.getElementById("image-import-button").disabled = true;
    document.getElementById("import-button").disabled = true;
    result.textContent = "PDFを解析中...";
    result.style.color = "";

    let pdf = null;

    try {

        if (typeof pdfjsLib === "undefined") {
            throw new Error("PDF.jsが読み込まれていません");
        }

        pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.mjs";

        const buffer = await file.arrayBuffer();

        pdf = await pdfjsLib.getDocument({
            data: buffer,
            isEvalSupported: false,
            cMapUrl:
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/cmaps/",
            cMapPacked: true,
            standardFontDataUrl:
    "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/standard_fonts/"
        }).promise;

        const {main, extra, mainTotal, extraTotal, totalsMatch, hasUnknown} =
            await extractNeuronPdfDeck(pdf, (page, total) => {
                result.textContent = `PDFを解析中...（${page}/${total}ページ）`;
            });

        // テキスト取り込み用の形式に変換
        const recipe = [
            "[メインデッキ]",
            ...main.map(card =>
                `${card.name},${card.quantity}`
            ),
            "[EXデッキ]",
            ...extra.map(card =>
                `${card.name},${card.quantity}`
            )
        ].join("\n");

        // テキスト入力欄に反映
        document.getElementById("deck-import")
            .value = recipe;
        saveDeckState();

        result.textContent =
            `PDF抽出完了（${pdf.numPages}ページ）：メイン${mainTotal}枚 / EX${extraTotal}枚`;

        if (hasUnknown || !totalsMatch) {

            result.textContent +=
                "（読み取り結果を確認してください）";

            result.style.color = "red";

        } else {

            result.textContent +=
                "（合計枚数一致）";

            result.style.color = "green";
        }

    } catch (error) {

        result.textContent =
            `PDF読み込み失敗：${error.message}`;

        result.style.color = "red";

        console.error(error);

    } finally {

        try {
            if (pdf) await pdf.loadingTask.destroy();
        } finally {
            pdfImportBusy = false;
            document.getElementById("pdf-import-button").disabled = false;
            document.getElementById("image-import-button").disabled = false;
            document.getElementById("import-button").disabled = false;
        }
    }
}

// PDF読み込みボタンの処理
document.getElementById("pdf-import-button")
    .addEventListener("click", readDeckPdf);



// JPG/PNG: ニューロン「リスト保存」の印刷用1ページレイアウト専用。
// 日本語OCRはブラウザ内のWeb Workerで実行する。画像のアップロードは行わない。
const OCR_SCRIPT_URL = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js";
let ocrLibraryPromise = null;
let imageImportBusy = false;
let pdfImportBusy = false;

function loadOcrLibrary() {
    if (window.Tesseract?.createWorker) return Promise.resolve(window.Tesseract);
    if (!ocrLibraryPromise) {
        ocrLibraryPromise = new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = OCR_SCRIPT_URL;
            script.async = true;
            const timer = setTimeout(() => {
                script.remove();
                reject(new Error("OCRの読み込みがタイムアウトしました。通信環境を確認してください"));
            }, 45000);
            script.onload = () => {
                clearTimeout(timer);
                if (window.Tesseract?.createWorker) resolve(window.Tesseract);
                else reject(new Error("OCRライブラリを初期化できませんでした"));
            };
            script.onerror = () => {
                clearTimeout(timer);
                script.remove();
                reject(new Error("OCRライブラリを読み込めませんでした"));
            };
            document.head.appendChild(script);
        }).catch(error => { ocrLibraryPromise = null; throw error; });
    }
    return ocrLibraryPromise;
}

async function readImageCanvas(file) {
    const url = URL.createObjectURL(file);
    try {
        const img = new Image();
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = () => reject(new Error("画像を開けませんでした。JPGまたはPNGを選択してください"));
            img.src = url;
        });
        const w = img.naturalWidth, h = img.naturalHeight;
        if (!w || !h || Math.abs(w / h - 595 / 842) > 0.065) {
            throw new Error("ニューロンの「リスト保存」で保存した縦長の1ページ画像を選択してください");
        }
        if (w < 700 || h < 1000) throw new Error("画像が小さすぎます。縮小していない保存画像を使用してください");
        const scale = Math.min(1, 1600 / w);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) throw new Error("画像処理を開始できません");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return canvas;
    } finally {
        URL.revokeObjectURL(url);
    }
}

// 明度データから表の罫線を検出。想定位置の近傍で実際の線を探す。
function extractNeuronImageRows(imageData) {
    const {width: w, height: h, data} = imageData;
    const gray = new Uint8Array(w * h);
    for (let j = 0, i = 0; i < gray.length; i++, j += 4) {
        gray[i] = Math.round((data[j] * 299 + data[j+1] * 587 + data[j+2] * 114) / 1000);
    }
    function lineScore(axis, pos, lo, hi) {
        let count = 0;
        for (let t = lo; t < hi; t += 2) {
            if (gray[axis === "x" ? t * w + pos : pos * w + t] < (axis === "x" ? 205 : 110)) count++;
        }
        return count / Math.ceil((hi - lo) / 2);
    }
    function findLine(axis, expected, radius, lo, hi, minScore) {
        const length = axis === "x" ? w : h;
        const estimate = Math.round(expected);
        const left = Math.max(0, estimate - radius);
        const right = Math.min(length - 1, estimate + radius);
        let best = estimate, score = -1;
        for (let p = left; p <= right; p++) {
            const value = lineScore(axis, p, lo, hi);
            if (value > score || (value === score && Math.abs(p-estimate) < Math.abs(best-estimate))) {
                score = value; best = p;
            }
        }
        if (score < minScore) throw new Error("ニューロンのカード一覧表を認識できません。切り抜きや加工をしていない画像を使用してください");
        // 幅のある罫線は中心に揃える。
        let a = best, b = best;
        while (a > left && lineScore(axis, a-1, lo, hi) >= Math.max(minScore, score * 0.94)) a--;
        while (b < right && lineScore(axis, b+1, lo, hi) >= Math.max(minScore, score * 0.94)) b++;
        return Math.round((a+b) / 2);
    }
    const xRadius = Math.max(5, Math.round(w * .012));
    const yRadius = Math.max(5, Math.round(h * .006));
    const mainYStart = Math.round(h * .18), mainYEnd = Math.round(h * .65);
    const xs = [.114, .356, .4, .642, .686, .928, .972].map(frac =>
        findLine("x", w * frac, xRadius, mainYStart, mainYEnd, .74));
    if (xs.some((x, i) => i && x <= xs[i-1])) throw new Error("カード一覧表の列を判別できません");
    const left = xs[0]+4, right = xs[6]-4, extraRight = xs[2]-4;
    const mainTop = findLine("y", h * .164, yRadius, left, right, .8);
    const mainBottom = findLine("y", h * .663, yRadius, left, right, .8);
    const extraTop = findLine("y", h * .709, yRadius, left, extraRight, .8);
    const extraBottom = findLine("y", h * .958, yRadius, left, extraRight, .8);
    // 行の間隔が標準フォーマットから大幅にずれる場合は誤抽出を避ける。
    const pitch = (mainBottom-mainTop)/30;
    const epitch = (extraBottom-extraTop)/15;
    if (Math.abs(pitch/h - 14/842) > .0015 || Math.abs(epitch/h - 14/842) > .0015) {
        throw new Error("対応していないカード一覧表の行間隔です");
    }

    function cropInk(x1, y1, x2, y2) {
        x1 = Math.max(0, Math.round(x1)); x2 = Math.min(w, Math.round(x2));
        y1 = Math.max(0, Math.round(y1)); y2 = Math.min(h, Math.round(y2));
        let minX=x2, minY=y2, maxX=-1, maxY=-1, ink=0;
        for (let y=y1; y<y2; y++) {
            // 薄い罫線が文字領域へ入った場合も、行全体の黒線を除去する。
            let dark = 0;
            for (let x=x1; x<x2; x++) if (gray[y*w+x] < 155) dark++;
            if (dark > (x2-x1)*.7) continue;
            for (let x=x1; x<x2; x++) {
                if (gray[y*w+x] < 145) {
                    minX=Math.min(minX,x); minY=Math.min(minY,y);
                    maxX=Math.max(maxX,x); maxY=Math.max(maxY,y); ink++;
                }
            }
        }
        if (ink < Math.max(5, Math.round(h/2048*8)) || maxY-minY < 2 || maxX-minX < 1) return null;
        return {x:minX, y:minY, width:maxX-minX+1, height:maxY-minY+1};
    }

    function rowsFor(column, category, top, bottom, count) {
        const rows = [];
        const step = (bottom-top)/count;
        const mx = Math.max(2, Math.round(w/1447*3));
        const my = Math.max(1, Math.round(h/2048*1.5));
        const a=xs[column*2], b=xs[column*2+1], c=xs[column*2+2];
        for (let n=0; n<count; n++) {
            const y1 = Math.round(top+n*step)+my, y2 = Math.round(top+(n+1)*step)-my;
            const nameBox = cropInk(a+mx,y1,b-mx,y2);
            const countBox = cropInk(b+mx,y1,c-mx,y2);
            if (nameBox || countBox) {
                const topEdge=Math.round(top+n*step),bottomEdge=Math.round(top+(n+1)*step);
                const vx=a+Math.max(2,Math.round(w/1447*2));
                const vy=topEdge-1;
                rows.push({category,row:n+1,nameBox,countBox,
                    nameCell:{x:vx,y:vy,width:b-vx-Math.max(2,Math.round(w/1447*2)),height:bottomEdge-2-vy}});
            }
        }
        return rows;
    }
    const main = [
        ...rowsFor(0,"monster",mainTop,mainBottom,30),
        ...rowsFor(1,"spell",mainTop,mainBottom,30),
        ...rowsFor(2,"trap",mainTop,mainBottom,30)
    ];
    const extra = rowsFor(0,"extra",extraTop,extraBottom,15);
    // 合計欄（メイン合計とEX合計）も独立して読み取り、実際の枚数と照合。
    const margin = Math.max(2, Math.round(w/1447*3));
    const totals = [
        {category:"mainTotal", countBox:cropInk(xs[1]+margin, h*.130+3, xs[2]-margin, h*.146-2)},
        {category:"extraTotal", countBox:cropInk(xs[1]+margin, extraBottom+3, xs[2]-margin, Math.round(extraBottom+epitch)-3)}
    ];
    return {main,extra,totals};
}

// 文字部分だけを余白付きの横書き行に並べ直す。小さな文字を拡大してOCRへ渡す。
function makeOcrStrip(canvas, entries, boxKey, digitsOnly) {
    const rowHeight = digitsOnly ? 68 : 76;
    const targetHeight = digitsOnly ? 36 : 40;
    const widths = entries.map(row => {
        const b=row[boxKey];
        return b ? Math.round(b.width * targetHeight / b.height) : 0;
    });
    const width = digitsOnly ? 200 : Math.min(2200, Math.max(240, ...widths) + 34);
    const strip = document.createElement("canvas");
    strip.width = width;
    strip.height = Math.max(rowHeight, entries.length * rowHeight);
    const ctx = strip.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, strip.width, strip.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    entries.forEach((row, i) => {
        const b = row[boxKey];
        if (!b) return;
        const scale=Math.min(targetHeight/b.height, (width-36)/b.width);
        const dw=Math.max(1,Math.round(b.width*scale)), dh=Math.max(1,Math.round(b.height*scale));
        ctx.drawImage(canvas,b.x,b.y,b.width,b.height,digitsOnly ? Math.round((width-dw)/2) : 16,
            Math.round(i*rowHeight+(rowHeight-dh)/2),dw,dh);
    });
    return {strip,rowHeight};
}

// Tesseract TSVの単語座標を元の行番号へ対応させる。認識できない行も空欄のまま保持。
function parseOcrTsv(tsv, rowHeight, rowCount) {
    const rows=Array.from({length:rowCount},()=>[]);
    String(tsv || "").split(/\r?\n/).forEach(line=>{
        const fields=line.split("\t");
        if (fields.length<12 || fields[0]!=="5") return;
        const [left,top,width,height,confidence]=fields.slice(6,11).map(Number);
        const word=fields.slice(11).join("\t").trim();
        if (!word || !Number.isFinite(top+height+left)) return;
        const index=Math.floor((top+height/2)/rowHeight);
        if (index>=0 && index<rowCount) rows[index].push({word,left,confidence});
    });
    return rows.map(words=>{
        words.sort((a,b)=>a.left-b.left);
        return {text:words.map(w=>w.word).join(""),confidence:words.length ? words.reduce((s,w)=>s+(Number.isFinite(w.confidence)?w.confidence:0),0)/words.length : 0};
    });
}

function imageOcrNameKey(value) {
    return normalizeSearch(String(value || ""))
        .replace(/[\s\u200B\uFEFF]/g,"")
        .replace(/[‐‑‒–—―−]/g,"-")
        .replace(/[･·•]/g,"・");
}

function imageCardCategory(card) {
    if (isExtraDeckCard(card)) return "extra";
    if (card.type.includes("魔法")) return "spell";
    if (card.type.includes("罠")) return "trap";
    return "monster";
}

function imageEditDistance(a,b) {
    const aa=Array.from(a), bb=Array.from(b);
    let prev=Array.from({length:bb.length+1},(_,i)=>i);
    for (let i=0;i<aa.length;i++) {
        const next=[i+1];
        for(let j=0;j<bb.length;j++) next.push(Math.min(next[j]+1,prev[j+1]+1,prev[j]+(aa[i]===bb[j]?0:1)));
        prev=next;
    }
    return prev[bb.length];
}

// 完全一致・表記ゆれ一致だけは正式名へ変換する。曖昧な候補を勝手にカードに置き換えない。
function createImageCardMatcher(database) {
    const buckets=new Map();
    database.forEach(card=>{
        const cat=imageCardCategory(card);
        if(!buckets.has(cat)) buckets.set(cat,[]);
        buckets.get(cat).push({name:card.name,key:imageOcrNameKey(card.name)});
    });
    // 同じ区分のDB全体から、文字数と編集距離で類似した名前を検索。
    // 確定済みの名前についても類似名を調べ、形状照合の上位だけに依存しない。
    const similarCache=new Map();
    function rankNear(key,category,excludeName="") {
        if(!key) return [];
        const threshold=key.length>=10?3:key.length>=5?2:1;
        const near=[];
        for(const c of buckets.get(category)||[]) {
            if(c.name===excludeName || Math.abs(c.key.length-key.length)>threshold) continue;
            const dist=imageEditDistance(key,c.key);
            if(dist<=threshold && dist/Math.max(c.key.length,key.length)<=.34) near.push({...c,dist});
        }
        near.sort((a,b)=>a.dist-b.dist || Math.abs(a.key.length-key.length)-Math.abs(b.key.length-key.length));
        return [...new Set(near.map(c=>c.name))];
    }
    function match(raw, category) {
        const key=imageOcrNameKey(raw);
        if(!key) return {name:"",known:false,suggestions:[]};
        const candidates=buckets.get(category)||[];
        const exact=[...new Set(candidates.filter(c=>c.key===key).map(c=>c.name))];
        const literal=exact.find(name=>name===String(raw).trim());
        if(literal || exact.length===1) return {name:literal||exact[0],known:true,suggestions:[]};
        // 表記が曖昧な場合は、正式名の候補だけを返す。
        const near=rankNear(key,category);
        return {name:String(raw).trim(),known:false,suggestions:near.slice(0,5)};
    }
    match.getSimilarNames = (name,category)=>{
        if(!name) return [];
        const cacheKey=category+"\0"+name;
        if(!similarCache.has(cacheKey)) {
            similarCache.set(cacheKey,rankNear(imageOcrNameKey(name),category,name).slice(0,4));
        }
        return similarCache.get(cacheKey);
    };
    match.hasName = (name,category)=>(buckets.get(category)||[]).some(card=>card.name===name);
    return match;
}

// カード名の文字画像をDBの正式名と直接照合する（文字認識の補助）。
// フォントはニューロンの表に近いゴシック体を同梱し、端末間のフォント差を抑える。
let imageMatchFontPromise = null;
let imageVisualIndex = null;
const MATCH_SIG_W=96, MATCH_SIG_H=20;

function loadImageMatchFont() {
    if (!imageMatchFontPromise) {
        imageMatchFontPromise = (async()=>{
            if (!window.FontFace || !document.fonts) throw new Error("文字形状照合用フォントに対応していません");
            const font=new FontFace("Deck Match Gothic", "url(./assets/deck-match.woff)", {weight:"700"});
            await font.load();
            document.fonts.add(font);
        })().catch(error=>{imageMatchFontPromise=null;throw error;});
    }
    return imageMatchFontPromise;
}

function imageInkBounds(pixels,w,h,threshold=90) {
    let x1=w,y1=h,x2=-1,y2=-1;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
        if(pixels[y*w+x]<=threshold) continue;
        if(x<x1)x1=x;if(x>x2)x2=x;
        if(y<y1)y1=y;if(y>y2)y2=y;
    }
    return x2>=x1 && y2>=y1 ? {x:x1,y:y1,width:x2-x1+1,height:y2-y1+1} : null;
}

function makeVisualSignature(pixels,w,h,source,signatureContext,threshold=90) {
    const b=imageInkBounds(pixels,w,h,threshold);
    if(!b || b.height<3 || b.width<2)return null;
    const src=source.getContext("2d",{willReadFrequently:true});
    const data=src.createImageData(b.width,b.height);
    for(let y=0,i=0;y<b.height;y++)for(let x=0;x<b.width;x++,i+=4) {
        const gray=255-pixels[(b.y+y)*w+b.x+x];
        data.data[i]=data.data[i+1]=data.data[i+2]=gray;
        data.data[i+3]=255;
    }
    src.putImageData(data,0,0);
    signatureContext.fillStyle="#fff";
    signatureContext.fillRect(0,0,MATCH_SIG_W,MATCH_SIG_H);
    signatureContext.imageSmoothingEnabled=true;
    signatureContext.imageSmoothingQuality="high";
    signatureContext.drawImage(source,0,0,b.width,b.height,0,0,MATCH_SIG_W,MATCH_SIG_H);
    const rgba=signatureContext.getImageData(0,0,MATCH_SIG_W,MATCH_SIG_H).data;
    const ink=new Uint8Array(MATCH_SIG_W*MATCH_SIG_H);
    for(let n=0;n<ink.length;n++) ink[n]=255-rgba[4*n];
    return {ink,ratio:b.width/b.height};
}

// 罫線が文字の上端に重なることがあるため、行内の明るい背景色を差し引く。
// 横罫線ごと削除すると漢字・カタカナの上端も欠けるため、暗い文字を残す。
function cleanImageNameCell(canvas,box) {
    if(!box)return null;
    const {x,y,width:w,height:h}=box;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    const rgba=ctx.getImageData(x,y,w,h).data;
    const pixels=new Uint8Array(w*h);
    const hist=new Uint16Array(256);
    for(let row=0;row<h;row++){
        hist.fill(0);
        for(let col=0;col<w;col++){
            const i=4*(row*w+col);
            const gray=Math.round((rgba[i]*299+rgba[i+1]*587+rgba[i+2]*114)/1000);
            pixels[row*w+col]=gray;hist[gray]++;
        }
        let baseline=255,acc=0;
        // 85パーセンタイル：横罫線の濃度を推定。
        for(let g=0;g<256;g++){acc+=hist[g];if(acc>=w*.85){baseline=g;break;}}
        for(let col=0;col<w;col++){
            const k=row*w+col;
            const v=baseline<80 ? 0 : Math.round(Math.max(0,baseline-pixels[k])*255/baseline);
            pixels[k]=v<45?0:v;
        }
    }
    return {pixels,w,h};
}

function createImageVisualTools() {
    const canvas=document.createElement("canvas");canvas.width=1200;canvas.height=80;
    const textContext=canvas.getContext("2d",{willReadFrequently:true});
    const source=document.createElement("canvas");source.width=1200;source.height=80;
    const sigCanvas=document.createElement("canvas");sigCanvas.width=MATCH_SIG_W;sigCanvas.height=MATCH_SIG_H;
    const sigContext=sigCanvas.getContext("2d",{willReadFrequently:true});
    function fromName(name,size) {
        textContext.font='700 '+size+'px "Deck Match Gothic", "Yu Gothic", sans-serif';
        textContext.textAlign="left";textContext.textBaseline="top";
        const width=Math.min(canvas.width,Math.max(8,Math.ceil(textContext.measureText(name).width)+12));
        const height=Math.min(canvas.height,Math.ceil(size*2.5)+8);
        textContext.fillStyle="#fff";textContext.fillRect(0,0,width,height);
        textContext.fillStyle="#000";textContext.fillText(name,6,3);
        const rgba=textContext.getImageData(0,0,width,height).data;
        const ink=new Uint8Array(width*height);
        for(let i=0;i<ink.length;i++)ink[i]=255-rgba[i*4];
        return makeVisualSignature(ink,width,height,source,sigContext,80);
    }
    function fromCell(canvas,box) {
        const clean=cleanImageNameCell(canvas,box);
        return clean?makeVisualSignature(clean.pixels,clean.w,clean.h,source,sigContext):null;
    }
    return {fromName,fromCell};
}

async function buildImageVisualIndex(database,size,onProgress) {
    if(imageVisualIndex && imageVisualIndex.database===database && imageVisualIndex.size===size)return imageVisualIndex;
    await loadImageMatchFont();
    const visual=createImageVisualTools();
    const buckets=new Map();
    for(let i=0;i<database.length;i++){
        const card=database[i],category=imageCardCategory(card);
        const sig=visual.fromName(card.name,size);
        if(sig){
            if(!buckets.has(category))buckets.set(category,[]);
            buckets.get(category).push({name:card.name,key:imageOcrNameKey(card.name),...sig});
        }
        if(i%150===149){
            if(onProgress)onProgress(i+1,database.length);
            await new Promise(resolve=>setTimeout(resolve,0));
        }
    }
    imageVisualIndex={database,size,buckets,visual};
    return imageVisualIndex;
}

function imageSignatureDistance(query,candidate) {
    const widthPenalty=.17*Math.abs(Math.log(candidate.ratio/query.ratio));
    let sum=0;
    for(let i=0;i<query.ink.length;i++)sum+=Math.abs(query.ink[i]-candidate.ink[i]);
    return sum/(query.ink.length*255)+widthPenalty;
}

function rankImageVisualName(query,candidates,visual=null,size=15) {
    if(!query || !candidates?.length)return [];
    const best=[];
    for(const c of candidates){
        const widthPenalty=.17*Math.abs(Math.log(c.ratio/query.ratio));
        if(widthPenalty>.12 || (best.length>=3 && widthPenalty>=best[2].distance))continue;
        const distance=imageSignatureDistance(query,c);
        if(best.length<3||distance<best[2].distance){
            best.push({name:c.name,key:c.key,distance});
            best.sort((a,b)=>a.distance-b.distance);
            if(best.length>3)best.pop();
        }
    }
    // 同じような名前は文字のわずかな描画サイズ差に影響される。
    // 上位候補に限って別サイズでも照合し、より近い距離で再順位付け。
    if(visual && best.length && (best[0].distance>.20 || (best[1] && best[1].distance-best[0].distance<.045))){
        for(const item of best){
            const variant=visual.fromName(item.name,size+1);
            if(variant)item.distance=Math.min(item.distance,imageSignatureDistance(query,variant));
        }
        best.sort((a,b)=>a.distance-b.distance);
    }
    return best;
}

// 同じ接尾語を持ち、文字形状の自動照合だけでは取り違えられるカード。
const IMAGE_NAME_REVIEW_GROUPS = [
    ["奇跡の魔導剣士", "覚醒の魔導剣士"]
];

function getImageNameReviewGroup(names) {
    const keys = new Set(names.filter(Boolean).map(imageOcrNameKey));
    return IMAGE_NAME_REVIEW_GROUPS.find(group => group.some(name => keys.has(imageOcrNameKey(name)))) || null;
}

function shouldRunImageNameOCR(visual,match,category) {
    const [first,second] = visual || [];
    // 形状照合が十分強くても、同区分のDBに類似名があれば必ずOCRで再確認。
    if(!first||first.distance>.205||(second&&second.distance-first.distance<.025)) return true;
    if(getImageNameReviewGroup((visual||[]).map(candidate=>candidate.name))) return true;
    return Boolean(match?.getSimilarNames(first.name,category).length);
}

function chooseImageName(raw,visual,match,category) {
    const ocr=match(raw?.text||"",category);
    const confidence=Number(raw?.confidence||0);
    const rawText=String(raw?.text||"").trim();
    const [first,second]=visual||[];
    const gap=second?second.distance-first.distance:1;
    const plausible=Boolean(first&&first.distance<=.235);
    const strongVisual=Boolean(first&&first.distance<=.205&&gap>=.025);
    const visualNames=plausible
        ? visual.filter(candidate=>candidate.distance<=.235&&candidate.distance-first.distance<=.06).map(candidate=>candidate.name)
        : [];
    const group=getImageNameReviewGroup([ocr.known?ocr.name:"",first?.name])||[];
    const ocrSimilar=ocr.known?match.getSimilarNames(ocr.name,category):[];
    const visualSimilar=plausible?match.getSimilarNames(first.name,category):[];
    const similar=[...new Set([...group,...ocrSimilar,...visualSimilar])]
        .filter(name=>match.hasName(name,category));
    const hasSimilar=Boolean(ocrSimilar.length||visualSimilar.length||
        group.some(name=>match.hasName(name,category)&&name!==(ocr.known?ocr.name:first?.name)));

    // 文字認識が正式名と完全一致し、形状照合も同一なら確定。
    if(ocr.known&&confidence>=65&&plausible&&ocr.name===first.name) {
        return {...ocr,lowConfidence:false,source:"ocr"};
    }
    // 形状が利用できなくても、類似名のない高信頼の完全一致なら確定。
    if(ocr.known&&confidence>=65&&!plausible&&!hasSimilar) {
        return {...ocr,lowConfidence:false,source:"ocr"};
    }
    // 類似名がなく、形状が十分明瞭でOCRとの矛盾もない場合だけ従来通り自動補完。
    if(!ocr.known&&strongVisual&&!hasSimilar&&
        (!rawText||(ocr.suggestions.length===1&&ocr.suggestions[0]===first.name))) {
        return {name:first.name,known:true,lowConfidence:false,suggestions:[],source:"visual",original:rawText};
    }

    // すべてのカードを対象に、曖昧なら既知カードを勝手に確定しない。
    // OCRの完全一致、形状の最上位、過去の取り違え例、DB・OCRの類似候補を優先。
    const suggestions=[...new Set([
        ...(ocr.known?[ocr.name]:[]),...(plausible?[first.name]:[]),
        ...group,...ocr.suggestions,...similar,...visualNames
    ])].filter(name=>match.hasName(name,category)).slice(0,5);
    if(suggestions.length) {
        return {name:"",known:false,lowConfidence:true,suggestions,requiresChoice:true,
            source:"review",original:rawText};
    }
    // 読み取れない、または未登録と思われる名前は既知カードへ置換しない。
    return {...ocr,known:false,lowConfidence:true,suggestions:[],original:rawText};
}

function formatImageOcrRecipe(layout, matches, counts) {
    const all=[...layout.main,...layout.extra];
    const labels={monster:"モンスター",spell:"魔法",trap:"罠",extra:"EX"};
    let unrecognized=0, unknownQuantity=0, uncertain=0, visualCorrected=0;
    const warnings=[];
    const reviewChoices=[];
    const recipe={main:[],extra:[]};
    const sums={main:0,extra:0};
    all.forEach((r,i)=>{
        const m=matches[i];
        const count=String(counts[i]?.text || "").trim();
        const quantity=/^[1-3]$/.test(count)?Number(count):"不明";
        const name=m.name || `名称不明_${labels[r.category]}_${r.row}`;
        const section=r.category==="extra"?"extra":"main";
        const line=`${name.replace(/[\r\n,]/g," ")},${quantity}`;
        recipe[section].push(line);
        if(m.requiresChoice && m.suggestions.length) {
            const lineIndex=section==="main"?recipe.main.length:layout.main.length+1+recipe.extra.length;
            reviewChoices.push({lineIndex,expectedLine:line,quantity,label:`${labels[r.category]}${r.row}行目`,
                suggestions:m.suggestions,original:m.original||""});
        }
        if(typeof quantity==="number") sums[section]+=quantity;
        else unknownQuantity++;
        if(!m.known) {
            if(m.requiresChoice && m.suggestions.length) {
                uncertain++;
            } else {
                unrecognized++;
                warnings.push(`${labels[r.category]}${r.row}行目：${name}${m.suggestions.length ? " ／候補："+m.suggestions.join("、") : ""}`);
            }
        }
        if(quantity==="不明") warnings.push(`${labels[r.category]}${r.row}行目：枚数を確認してください。`);
        if(m.source==="visual") visualCorrected++;
        if (m.lowConfidence && m.known) {
            uncertain++;
            warnings.push(`${labels[r.category]}${r.row}行目：${name}（要確認）${m.suggestions.length?" ／候補："+m.suggestions.join("、"):""}`);
        }
    });
    const totalResults=counts.slice(all.length).map(c=>/^\d{1,2}$/.test(c?.text || "")?Number(c.text):null);
    const totalsMatch=totalResults.length===2 && totalResults.every(n=>n!==null) && totalResults[0]===sums.main && totalResults[1]===sums.extra;
    return {text:["[メインデッキ]",...recipe.main,"[EXデッキ]",...recipe.extra].join("\n"),sums,
        unrecognized,unknownQuantity,uncertain,visualCorrected,totalsMatch,expected:totalResults,warnings,reviewChoices};
}

// 未確定行を利用者が選択した正式名に置換。すでに手動編集された行は上書きしない。
function replaceImageReviewLine(text,review,name) {
    if(!review.suggestions.includes(name))return null;
    const lines=text.split(/\r?\n/);
    if(lines[review.lineIndex]!==review.expectedLine)return null;
    lines[review.lineIndex]=`${name},${review.quantity}`;
    return lines.join("\n");
}

async function readDeckImage() {
    if (imageImportBusy || pdfImportBusy) return;
    const file=document.getElementById("image-file").files[0];
    const status=document.getElementById("image-result");
    const button=document.getElementById("image-import-button");
    const progress=document.getElementById("image-progress");
    const notes=document.getElementById("image-notes");
    const noteList=document.getElementById("image-note-list");
    const pdfButton=document.getElementById("pdf-import-button");
    const applyButton=document.getElementById("import-button");
    if(!file) { alert("JPGまたはPNGの画像ファイルを選択してください"); return; }
    if(!cardDatabaseLoaded || !cardDatabase.length) { alert("カードデータの読み込みが完了していません"); return; }
    if(file.size>20*1024*1024) { status.textContent="画像は20MB以下のJPGまたはPNGを選択してください。"; status.style.color="red"; return; }
    imageImportBusy=true;
    button.disabled=pdfButton.disabled=applyButton.disabled=true;
    status.style.color=""; status.textContent="画像の表を確認中...";
    progress.hidden=false; progress.removeAttribute("value");
    notes.hidden=true; notes.open=false; noteList.replaceChildren();
    let worker=null;
    try {
        const canvas=await readImageCanvas(file);
        const ctx=canvas.getContext("2d");
        const layout=extractNeuronImageRows(ctx.getImageData(0,0,canvas.width,canvas.height));
        const all=[...layout.main,...layout.extra];
        if(!all.length) throw new Error("カード名・枚数の欄から文字を検出できませんでした");
        let visualRanks=all.map(()=>[]);
        let visualUnavailable=false;
        try {
            status.textContent="カード名の照合用データを準備中...";
            const index=await buildImageVisualIndex(cardDatabase,Math.max(10,Math.round(canvas.width/1447*15)),(loaded,total)=>{
                progress.value=loaded/total*32;
                status.textContent=`カード名の照合用データを準備中：${loaded}/${total}`;
            });
            status.textContent="画像とカード名を照合中...";
            for(let i=0;i<all.length;i++){
                const row=all[i];
                visualRanks[i]=rankImageVisualName(index.visual.fromCell(canvas,row.nameCell),index.buckets.get(row.category),index.visual,index.size);
                if(i%8===7)await new Promise(resolve=>setTimeout(resolve,0));
            }
        } catch(error) {
            visualUnavailable=true;
            console.warn("文字形状照合を利用できないためOCRへ切り替えます",error);
        }
        const match=createImageCardMatcher(cardDatabase);
        const ocrRows=all.map((row,i)=>({...row,originalIndex:i})).filter(row=>
            shouldRunImageNameOCR(visualRanks[row.originalIndex],match,row.category));
        status.textContent="OCRの準備中（初回は読み込みに時間がかかります）...";
        const engine=await loadOcrLibrary();
        let done=0;
        const batchSize=18;
        const total=ocrRows.length+Math.ceil((all.length+layout.totals.length)/batchSize);
        worker=await engine.createWorker(["jpn","eng"],1,{
            logger:m=>{
                if(m.status==="recognizing text" && Number.isFinite(m.progress)) progress.value=Math.min(99,32+(done+m.progress)/total*67);
            },
            // 日本語と英語の学習データを取得するが、デッキ画像は端末内で処理する。
        });
        const recognition={names:all.map(()=>({text:"",confidence:0})),counts:[]};
        async function runBatches(entries,boxKey,digitsOnly,destination) {
            await worker.setParameters({tessedit_pageseg_mode:"6",tessedit_char_whitelist:digitsOnly?"0123456789":"",preserve_interword_spaces:"0",user_defined_dpi:"300"});
            for(let start=0;start<entries.length;start+=batchSize) {
                const batch=entries.slice(start,start+batchSize);
                const {strip,rowHeight}=makeOcrStrip(canvas,batch,boxKey,digitsOnly);
                status.textContent=(digitsOnly?"枚数":"カード名")+"を認識中："+Math.min(start+batch.length,entries.length)+"/"+entries.length+"行";
                const response=await worker.recognize(strip,{}, {tsv:true});
                const parsed=parseOcrTsv(response.data.tsv,rowHeight,batch.length);
                destination.push(...parsed.map((value,i)=>batch[i][boxKey]?value:{text:"",confidence:0}));
                strip.width=strip.height=1; // メモリ開放
                done++;
                progress.value=Math.min(99,32+done/total*67);
            }
        }
        // 文字形状で確定しにくい行だけ、1行ずつOCRで再確認する。
        await worker.setParameters({tessedit_pageseg_mode:"7",tessedit_char_whitelist:"",preserve_interword_spaces:"0",user_defined_dpi:"300"});
        for(let i=0;i<ocrRows.length;i++){
            const row=ocrRows[i];
            status.textContent=`カード名を再確認中：${i+1}/${ocrRows.length}行`;
            const clean=cleanImageNameCell(canvas,row.nameCell);
            if(clean){
                const b=imageInkBounds(clean.pixels,clean.w,clean.h,80);
                if(b){
                    const source=document.createElement("canvas");source.width=b.width;source.height=b.height;
                    const c=source.getContext("2d");
                    const id=c.createImageData(b.width,b.height);
                    for(let y=0,j=0;y<b.height;y++) for(let x=0;x<b.width;x++,j+=4){
                        const v=255-clean.pixels[(b.y+y)*clean.w+b.x+x];
                        id.data[j]=id.data[j+1]=id.data[j+2]=v;id.data[j+3]=255;
                    }
                    c.putImageData(id,0,0);
                    const {strip}=makeOcrStrip(source,[{nameBox:{x:0,y:0,width:b.width,height:b.height}}],"nameBox",false);
                    try {
                        const response=await worker.recognize(strip);
                        recognition.names[row.originalIndex]={text:String(response.data.text||"").trim(),confidence:response.data.confidence||0};
                    } finally { strip.width=strip.height=source.width=source.height=1; }
                }
            }
            done++;
            progress.value=Math.min(99,32+done/total*67);
        }
        await runBatches([...all,...layout.totals],"countBox",true,recognition.counts);
        const matches=recognition.names.map((item,i)=>chooseImageName(item,visualRanks[i],match,all[i].category));
        const result=formatImageOcrRecipe(layout,matches,recognition.counts);
        document.getElementById("deck-import").value=result.text;
        saveDeckState();
        updateRecipeDiffButton();
        let resolvedReviewCount=0;
        function updateImageResultStatus() {
            const unrecognized=result.unrecognized;
            const uncertain=Math.max(0,result.uncertain-resolvedReviewCount);
            const problems=unrecognized||result.unknownQuantity||uncertain||!result.totalsMatch||visualUnavailable;
            status.textContent=`画像抽出完了：メイン${result.sums.main}枚 / EX${result.sums.extra}枚（未確定の枚数を除く）`;
            if(problems) {
                status.style.color=unrecognized||result.unknownQuantity||!result.totalsMatch||visualUnavailable?"var(--error)":"#FFD09A";
                status.textContent+=`／未認識${unrecognized}件・候補要確認${uncertain}件・枚数要確認${result.unknownQuantity}件。読み取り結果を確認してください。`;
            } else {
                status.style.color="green";
                status.textContent+="（合計枚数一致。カード名も必ず確認してください）";
            }
            return Boolean(problems);
        }
        const problems=updateImageResultStatus();
        const report=[`画像の合計欄：メイン${result.expected[0]??"不明"}枚 / EX${result.expected[1]??"不明"}枚`, `カード名の文字形状による補完：${result.visualCorrected}件（元画像と必ず照合してください）`];
        if(visualUnavailable) report.push("文字形状照合用フォントを読み込めませんでした。assets/deck-match.woff が正しい場所にあるか確認してください。");
        if(!result.totalsMatch) report.push("合計欄と抽出した枚数が一致しない、または合計欄を認識できませんでした。");
        if(result.reviewChoices.length) report.push("候補が表示されたカードは元画像と照合し、正しいカードを選択してください。候補にない場合はテキスト欄で修正できます。");
        report.push(...result.warnings);
        report.forEach(line=>{
            const item=document.createElement("li");
            item.textContent=line; noteList.appendChild(item);
        });
        for(const review of result.reviewChoices) {
            const item=document.createElement("li");
            const label=document.createElement("p");
            label.textContent=`${review.label}：カード名の判定が曖昧です。元画像と照合して選択してください。`;
            item.append(label);
            if(review.original) {
                const recognized=document.createElement("p");
                recognized.textContent="OCR読み取り： "+review.original;
                item.append(recognized);
            }
            const actions=document.createElement("div");
            actions.className="image-review-actions";
            const message=document.createElement("p");
            message.setAttribute("role","status");
            for(const name of review.suggestions) {
                const candidate=document.createElement("button");
                candidate.type="button";
                const card=findCardForImport(name);
                candidate.textContent=card?.type?`${name}（${card.type}）`:name;
                candidate.addEventListener("click",()=>{
                    const field=document.getElementById("deck-import");
                    const updated=replaceImageReviewLine(field.value,review,name);
                    if(updated===null) {
                        message.textContent="取り込み欄の該当行が変更されています。テキスト欄で確認してください。";
                        return;
                    }
                    field.value=updated;
                    saveDeckState();
                    updateRecipeDiffButton();
                    resolvedReviewCount++;
                    updateImageResultStatus();
                    actions.remove();
                    message.textContent="選択済み： "+name;
                });
                actions.append(candidate);
            }
            item.append(actions,message);
            noteList.append(item);
        }
        notes.hidden=false; notes.open=Boolean(problems);
        progress.value=100;
    } catch(error) {
        status.textContent="画像読み込み失敗："+error.message;
        status.style.color="red";
        console.error(error);
    } finally {
        if(worker) { try { await worker.terminate(); } catch(error) { console.warn(error); } }
        progress.hidden=true; imageImportBusy=false;
        button.disabled=pdfButton.disabled=applyButton.disabled=false;
    }
}

document.getElementById("image-import-button").addEventListener("click",readDeckImage);

// デッキの一括リセット
async function resetDeck() {
    if (imageImportBusy || pdfImportBusy) {
        await showCheckerModal({
            title: "読み込み中",
            message: "読み込み完了後にリセットしてください",
            confirmLabel: "閉じる"
        });
        return;
    }

    // リセット前の確認。アプリ内ブラウザで抑止される標準confirmは使わない。
    if (!await showCheckerModal({
        title: "デッキのリセット",
        message: "現在のデッキと評価結果をすべてリセットしますか？",
        confirmLabel: "リセットする",
        cancelLabel: "キャンセル",
        destructive: true
    })) return;

    // メイン・EXデッキを初期化
   mainDeck = [];
extraDeck = [];
importedDeckBaseline = null;

// デッキ名を初期化
document.getElementById("deck-name")
    .value = "";

    // テキスト取り込み欄を初期化
    document.getElementById("deck-import")
        .value = "";

    // PDFファイルの選択を解除
    document.getElementById("pdf-file")
        .value = "";

    // PDF取り込み結果を初期化
    document.getElementById("pdf-result")
        .textContent = "";

    // 画像取り込み欄を初期化
    document.getElementById("image-file").value = "";
    document.getElementById("image-result").textContent = "";
    document.getElementById("image-notes").hidden = true;
    document.getElementById("image-notes").open = false;
    document.getElementById("image-note-list").replaceChildren();

    // テキスト取り込み結果を初期化
    document.getElementById("import-result")
        .textContent = "";

    // カード検索欄を初期化
    document.getElementById("card-search")
        .value = "";

    // デッキ表示・評価結果を更新（保存済みデッキも空にする）
    commitDeckChanges();

    // 検索結果を更新
    searchCards();
}

// リセットボタンの処理
document.getElementById("reset-deck-button")
    .addEventListener("click", resetDeck);



// デッキレシピをテキスト化
function createRecipeText() {

    return [
        "[メインデッキ]",

        ...getSortedDeck(mainDeck).map(card =>
            `${card.name},${card.quantity}`
        ),

        "",

        "[EXデッキ]",

        ...getSortedDeck(extraDeck).map(card =>
            `${card.name},${card.quantity}`
        )

    ].join("\n");
}


// デッキレシピをクリップボードにコピー
async function copyExportText() {

    const status =
        document.getElementById("export-status");

    const text = createRecipeText();

    try {

        await navigator.clipboard.writeText(text);

        status.textContent =
            "クリップボードにコピーしました";

        status.style.color = "green";

    } catch (error) {

        status.textContent =
            "コピーに失敗しました";

        status.style.color = "red";

        console.error(error);
    }
}


// デッキレシピのコピーボタン
 document.getElementById("copy-recipe-button")
    .addEventListener("click", copyExportText);


// 評価結果をPNG画像で出力
async function downloadResultImage() {

    const status =
        document.getElementById("export-status");

    // 評価済みか確認
    if (document.getElementById("power-details").hidden) {
        alert("先にデッキパワーを計算してください");
        return;
    }

    // 画像の表示・保存によりブラウザがページを離れる前に確実に保存する。
    saveDeckState();
    try {

        const deckName = document
            .getElementById("deck-name").value.trim();

        // 評価結果を取得
        function getResultText(id) {
            return document.getElementById(id).textContent;
        }

    const power = getResultText("power-result");

        const rankLetter = document.getElementById("rank-letter").dataset.rank;
        const standard = isStandardRegulation();
        const rankInfo = standard ? RANK_CONFIG.find(item => item.rank === rankLetter) : getSpecialRank();
        if (!rankInfo) throw new Error("ランクを取得できません");
        const rankName = getResultText("rank-result");
        const machineName = getResultText("machine-name");
        const strength = getResultText("historical-strength");
        const regulationLabel = getRegulation().label;
        const badgeImage = await loadRankBadgeImage(rankInfo);

        // 画像の基本設定
        const width = 1200;
        const padding = 48;
        const columnGap = 32;
        const columnWidth =
            (width - padding * 2 - columnGap) / 2;

        const rowHeight = 38;

        const maxRows = Math.max(
            mainDeck.length,
            extraDeck.length,
            1
        );

        const addedDetailRows = ["handtrap-excess-power-result", "theme-ability-power-result", "starter-rate-power-result", "extra-composition-result"]
            .filter(id => !document.getElementById(id).hidden).length;
        const recipeTop = 610 + (deckName ? 60 : 0) + addedDetailRows * 32;

        const height =
            recipeTop + 65 +
            maxRows * rowHeight + 128;

        // Canvasを作成
        const canvas = document.createElement("canvas");

        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");

        if (!ctx) {
            throw new Error("画像を生成できません");
        }

        // 文字描画用の共通処理
        function drawText(
            text, x, y, size,
            color = "#FFFFFF",
            bold = false,
            align = "left"
        ) {

            ctx.font =
                `${bold ? "bold" : "normal"} ${size}px ` +
                `"Yu Gothic", "Meiryo", sans-serif`;

            ctx.fillStyle = color;
            ctx.textAlign = align;
            ctx.textBaseline = "middle";

            if (ctx.cardTextOutline) {
                ctx.strokeStyle = "#182333";
                ctx.lineWidth = 3;
                ctx.lineJoin = "round";
                ctx.strokeText(text, x, y);
            }
            ctx.fillText(text, x, y);
        }

        // 長いカード名を枠内に収める
        function drawFitText(
            text, x, y, maxWidth,
            size, color, bold = false
        ) {

            let fontSize = size;

            ctx.font =
                `${bold ? "bold" : "normal"} ${fontSize}px ` +
                `"Yu Gothic", "Meiryo", sans-serif`;

            while (
                ctx.measureText(text).width > maxWidth &&
                fontSize > 10
            ) {

                fontSize--;

                ctx.font =
                    `${bold ? "bold" : "normal"} ${fontSize}px ` +
                    `"Yu Gothic", "Meiryo", sans-serif`;
            }

            ctx.fillStyle = color;
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";

            if (ctx.cardTextOutline) {
                ctx.strokeStyle = "#182333";
                ctx.lineWidth = 3;
                ctx.lineJoin = "round";
                ctx.strokeText(text, x, y, maxWidth);
            }
            ctx.fillText(text, x, y, maxWidth);
        }

        // 区切り線
        function drawLine(y) {

            ctx.strokeStyle = "#42536B";
            ctx.lineWidth = 2;

            ctx.beginPath();
            ctx.moveTo(padding, y);
            ctx.lineTo(width - padding, y);
            ctx.stroke();
        }

        // 背景
        ctx.fillStyle = "#182333";
        ctx.fillRect(0, 0, width, height);

        // タイトル
        drawText(
            "遊戯王 MASTER DUEL",
            padding, 42, 22, "#AABED5"
        );

        drawText(
            "DECK POWER CHECKER",
            padding, 82, 38, "#FFFFFF", true
        );

        drawLine(120);

        // デッキ名
        let offset = 0;

        if (deckName) {

            drawFitText(
                deckName,
                padding, 155,
                width - padding * 2,
                32, "#FFFFFF", true
            );

            offset = 60;
        }

        // 画面と同じ構成：得点・マシンレベル・デッキ分類の右にランクバッジ。
        const badgeSize = 170;
        ctx.drawImage(badgeImage, width - padding - badgeSize, 137 + offset, badgeSize, badgeSize);

        drawText(
            "DECK POWER",
            padding, 151 + offset,
            23, "#AABED5", true
        );
        drawText(
            power,
            padding, 196 + offset,
            56, "#FFFFFF", true
        );
        drawFitText(
            machineName,
            padding, 249 + offset, width - 2 * padding - badgeSize - 28,
            32, "#FFFFFF", true
        );
        drawFitText(
            rankName,
            padding, 285 + offset, width - 2 * padding - badgeSize - 28,
            24, "#D5E2F0", true
        );

        drawLine(315 + offset);

        const rightX = padding + columnWidth + columnGap;
        // 評価点の内訳（すべてのレギュレーションで共通）。
        drawText(
            "評価点の内訳",
            padding, 345 + offset,
            24, "#B5D4FF", true
        );

        const detailIds = [
            "main-power-result",
            "extra-power-result",
            "theme-ability-power-result",
            "extra-composition-result",
            "handtrap-power-result",
            "generic-power-result",
            "theme-power-result",
            "lock-power-result",
            "generic-ex-power-result",
            "handtrap-excess-power-result",
            "starter-rate-power-result"
        ];

        detailIds.filter(id => !document.getElementById(id).hidden).forEach((id, index) => {

            drawFitText(
                getResultText(id),
                padding,
                382 + offset + index * 32,
                columnWidth,
                22, "#FFFFFF"
            );
        });

        // デッキ構成
        const countsX = rightX;
        drawText(
            "デッキ構成",
            countsX, 345 + offset,
            24, "#B5D4FF", true
        );

        const countIds = ["result-main-count", "result-extra-count", "result-generic-count", "result-starter-rate"]
            .filter(id => !document.getElementById(id).hidden);

        countIds.forEach((id, index) => {

            drawFitText(
                getResultText(id),
                countsX,
                382 + offset + index * 32,
                columnWidth,
                22, "#FFFFFF"
            );
        });

        if (!standard) {
            drawFitText("レギュレーション：" + regulationLabel,
                countsX, 486 + offset, columnWidth, 22, "#D5E2F0");
            if (strength) {
                drawFitText("このレギュレーションでの強さ：" + strength,
                    countsX, 524 + offset, columnWidth, 23, "#E6CDAB", true);
            }
        }

        drawLine(recipeTop);

        // デッキレシピの描画
        function drawDeckList(deck, x, title) {

            // 見出し
            ctx.fillStyle = "#304761";

            ctx.fillRect(
                x, recipeTop + 18,
                columnWidth, 42
            );

            drawText(
                `${title} / ${getDeckCount(deck)}`,
                x + 12,
                recipeTop + 39,
                24, "#FFFFFF", true
            );

            // EXデッキが0枚の場合
            if (deck.length === 0) {

                drawText(
                    "採用なし",
                    x + 12,
                    recipeTop + 84,
                    22, "#AABED5"
                );

                return;
            }

            // 編集画面と同じカード枠の種類順・カードDB順で画像にも描画する。
            getSortedDeck(deck).forEach((card, index) => {

                const y =
                    recipeTop + 65 +
                    index * rowHeight;

                // 1行ごとに背景色を変更
                const palette = getCardPalette(card);
                const textColor = palette?.text || "#FFFFFF";
                if (palette?.pendulum) {
                    const gradient = ctx.createLinearGradient(x, y, x, y + rowHeight);
                    gradient.addColorStop(0.3, palette.top);
                    gradient.addColorStop(0.7, palette.bottom);
                    ctx.fillStyle = gradient;
                } else {
                    ctx.fillStyle = palette?.top || (index % 2 === 0 ? "#233248" : "#1D2A3C");
                }

                ctx.fillRect(
                    x, y,
                    columnWidth, rowHeight
                );

                // カード名
                ctx.cardTextOutline = Boolean(palette?.pendulum);
                drawFitText(
                    card.name,
                    x + 12,
                    y + rowHeight / 2,
                    columnWidth - 76,
                    22, textColor
                );

                // 採用枚数
                drawText(
                    `×${card.quantity}`,
                    x + columnWidth - 12,
                    y + rowHeight / 2,
                    22, textColor,
                    true, "right"
                );
                ctx.cardTextOutline = false;
            });
        }

        // メインデッキ
        drawDeckList(
            mainDeck, padding, "メインデッキ"
        );

        // EXデッキ
        drawDeckList(
            extraDeck, rightX, "EXデッキ"
        );

        // フッター
        drawLine(height - 103);

        drawText(
            "※独自の評価基準によるデッキパワーの参考指標です。",
            padding,
            height - 68,
            20, "#AABED5"
        );

        drawFitText(
            "修正に関するお問い合わせは X：@U_Nagi_Nagi8888（巫部 優）まで",
            padding, height - 36, width - 2 * padding,
            20, "#AABED5"
        );

        // PNG画像に変換
        const blob = await new Promise(resolve => {
            canvas.toBlob(resolve, "image/png");
        });

        if (!blob) {
            throw new Error("PNGへの変換に失敗しました");
        }

        // ダウンロード用URLを作成
        const url = URL.createObjectURL(blob);

        const link = document.createElement("a");

        const safeName = deckName
            .replace(/[\\/:*?"<>|]/g, "_");

        link.href = url;

        link.download = safeName
            ? `${safeName}_deck_power.png`
            : "deck_power_result.png";

        document.body.appendChild(link);

        link.click();
        link.remove();

        // 使用済みURLを解放
        setTimeout(() => {
            URL.revokeObjectURL(url);
        }, 1000);

        status.textContent =
            "PNG画像を生成しました";

        status.style.color = "green";

    } catch (error) {

        status.textContent =
            `画像の生成に失敗しました：${error.message}`;

        status.style.color = "red";

        console.error(error);
    }
}


// PNG画像保存ボタンの処理
document.getElementById("download-image-button")
    .addEventListener("click", downloadResultImage);


// スマートフォン用タブ（既存のDOMを維持）
(() => {
    const workspace = document.querySelector(".workspace");
    const panel = document.getElementById("tab-deck");
    const details = document.querySelector(".import-collapse");
    const media = window.matchMedia("(max-width: 1000px)");
    const pages = document.querySelectorAll(".mobile-tabs [data-tab]");
    const decks = document.querySelectorAll(".mobile-deck-tabs button");
    const cardDetailsToggle = document.querySelector(".deck-display-options");
    const desktopDetailsSlot = document.getElementById("desktop-card-details-slot");
    const mobileDetailsSlot = document.getElementById("mobile-card-details-slot");
    let desktopOpen = details.open;
    function syncLayout() {
        // 同じ設定欄を画面幅に応じて移動し、選択状態やイベントを保持する。
        const targetSlot = media.matches ? mobileDetailsSlot : desktopDetailsSlot;
        if (cardDetailsToggle.parentElement !== targetSlot) {
            targetSlot.appendChild(cardDetailsToggle);
        }
        if (media.matches) {
            details.open = true;
        } else {
            details.open = desktopOpen;
        }
    }
    details.addEventListener("toggle", () => {
        if (!media.matches) desktopOpen = details.open;
    });
    pages.forEach(button => button.addEventListener("click", () => {
        workspace.dataset.mobilePage = button.dataset.tab;
        pages.forEach(b => {
            b.classList.toggle("active", b === button);
            b.setAttribute("aria-pressed", String(b === button));
        });
        if (media.matches) window.scrollTo(0, 0);
        saveDeckState();
    }));
    decks.forEach(button => button.addEventListener("click", () => {
        panel.dataset.deckView = button.dataset.deckView;
        decks.forEach(b => b.setAttribute("aria-pressed", String(b === button)));
        saveDeckState();
    }));
    details.querySelector("summary").addEventListener("click", event => {
        if (media.matches) event.preventDefault();
    });
    media.addEventListener("change", syncLayout);
    syncLayout();
})();


// デッキの差分。並び順は無視し、メイン・EXをそれぞれカード名単位で比較。
function calculateRecipeDiff(before, after) {
    const collect = deck => {
        const map = new Map();
        for (const card of deck) {
            const key = normalizeSearch(card.name);
            const existing = map.get(key);
            if (existing) existing.quantity += card.quantity;
            else map.set(key, {name: card.name, quantity: card.quantity});
        }
        return map;
    };
    const oldMap = collect(before);
    const newMap = collect(after);
    const removed = [], added = [];
    for (const key of new Set([...oldMap.keys(), ...newMap.keys()])) {
        const previous = oldMap.get(key)?.quantity || 0;
        const current = newMap.get(key)?.quantity || 0;
        if (previous === current) continue;
        const row = {name: (newMap.get(key) || oldMap.get(key)).name,
            previous, current, delta: Math.abs(current - previous)};
        (current < previous ? removed : added).push(row);
    }
    return {beforeCount: getDeckCount(before), afterCount: getDeckCount(after), removed, added};
}

function getRecipeDiff() {
    if (!importedDeckBaseline) return null;
    return [
        {label: "メインデッキ", ...calculateRecipeDiff(importedDeckBaseline.main, mainDeck)},
        {label: "EXデッキ", ...calculateRecipeDiff(importedDeckBaseline.extra, extraDeck)}
    ];
}

function recipeDiffText(sections) {
    if (!sections.some(section => section.removed.length || section.added.length)) {
        return "取り込み時から変更はありません。";
    }
    return sections.map(section => [
        `[${section.label}] ${section.beforeCount} → ${section.afterCount}枚`,
        ...[["抜くカード", "−", section.removed], ["入れるカード", "＋", section.added]]
            .flatMap(([label, sign, rows]) => [
                `${label}（${rows.reduce((sum, row) => sum + row.delta, 0)}枚）`,
                ...rows.map(row => `${sign}${row.delta}枚　${row.name}（${row.previous} → ${row.current}枚）`),
                ...(rows.length ? [] : ["なし"])
            ])
    ].join("\n")).join("\n\n");
}

function updateRecipeDiffButton() {
    const button = document.getElementById("recipe-diff-button");
    if (!button) return;
    const hasDraft = Boolean(document.getElementById("deck-import").value.trim()) &&
        mainDeck.length + extraDeck.length > 0 && cardDatabaseLoaded && banlistLoaded;
    button.disabled = !importedDeckBaseline && !hasDraft;
    button.title = button.disabled ? "デッキレシピを取り込むと比較できます" :
        "取り込み時からの追加・削除・採用枚数の変更を確認";
}

// 汎用ダイアログ。内容が多い場合もページ全体ではなくダイアログ内でスクロールする。
function createCheckerDialog(id, title) {
    const dialog = document.createElement("dialog");
    dialog.id = id;
    dialog.className = "checker-dialog";
    dialog.setAttribute("aria-labelledby", id + "-title");
    const header = document.createElement("div");
    header.className = "checker-dialog-header";
    const heading = document.createElement("h2");
    heading.id = id + "-title";
    heading.textContent = title;
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "閉じる ×";
    close.addEventListener("click", () => dialog.close());
    header.append(heading, close);
    const body = document.createElement("div");
    body.className = "checker-dialog-body";
    dialog.append(header, body);
    document.body.appendChild(dialog);
    return {dialog, body};
}

function initializeRecipeDiffUI() {
    const copyRecipe = document.getElementById("copy-recipe-button");
    const button = document.createElement("button");
    button.type = "button";
    button.id = "recipe-diff-button";
    button.textContent = "変更差分を表示";
    button.disabled = true;
    button.setAttribute("aria-haspopup", "dialog");
    copyRecipe.after(button);

    const {dialog, body} = createCheckerDialog("recipe-diff-dialog", "デッキ変更差分");
    const actions = document.createElement("div");
    actions.className = "checker-dialog-actions";
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "変更差分をコピー";
    actions.append(copy, status);
    dialog.append(actions);

    function render() {
        const sections = getRecipeDiff();
        if (!sections) return;
        body.replaceChildren();
        status.textContent = "";
        const changed = sections.some(section => section.removed.length || section.added.length);
        const info = document.createElement("p");
        info.className = "recipe-diff-intro";
        info.textContent = changed ? "取り込み時 → 現在のデッキ（変更のあるカードのみ）" : "取り込み時から変更はありません。";
        body.append(info);
        for (const section of sections) {
            const group = document.createElement("section");
            group.className = "recipe-diff-section";
            const title = document.createElement("h3");
            title.textContent = `${section.label}　${section.beforeCount} → ${section.afterCount}枚`;
            group.append(title);
            if (!section.removed.length && !section.added.length) {
                const empty = document.createElement("p");
                empty.textContent = "変更なし";
                empty.className = "recipe-diff-intro";
                group.append(empty);
            } else {
                for (const [label, sign, rows, kind] of [
                    ["抜くカード", "−", section.removed, "removed"],
                    ["入れるカード", "＋", section.added, "added"]
                ]) {
                    const block = document.createElement("div");
                    block.className = "recipe-diff-block " + kind;
                    const heading = document.createElement("h4");
                    heading.textContent = `${label}（${rows.reduce((sum, row) => sum + row.delta, 0)}枚）`;
                    block.append(heading);
                    const list = document.createElement("ul");
                    if (!rows.length) {
                        const empty = document.createElement("li");
                        empty.textContent = "なし";
                        list.append(empty);
                    }
                    for (const row of rows) {
                        const item = document.createElement("li");
                        const name = document.createElement("span");
                        name.className = "recipe-diff-name";
                        name.textContent = row.name;
                        const delta = document.createElement("strong");
                        delta.textContent = `${sign}${row.delta}枚`;
                        const counts = document.createElement("span");
                        counts.className = "recipe-diff-count";
                        counts.textContent = `${row.previous} → ${row.current}枚`;
                        item.append(name, delta, counts);
                        list.append(item);
                    }
                    block.append(list);
                    group.append(block);
                }
            }
            body.append(group);
        }
        copy.disabled = !changed;
        body.scrollTop = 0;
    }
    button.addEventListener("click", async () => {
        if (!importedDeckBaseline) {
            // 更新前に取り込んだレシピが残っていれば、編集内容を上書きせず比較元を復元可能。
            if (!cardDatabaseLoaded || !banlistLoaded) return;
            const input = document.getElementById("deck-import").value.trim();
            if (!input) return;
            if (!await showCheckerModal({
                title: "比較元の設定",
                message: "取り込み時の構成がまだ保存されていません。現在の取り込み欄のテキストを比較元に設定しますか？（現在のデッキは変更しません）",
                confirmLabel: "設定する",
                cancelLabel: "キャンセル"
            })) return;
            const parsed = parseRecipeInput(input);
            if (!parsed.main.length && !parsed.extra.length) {
                await showCheckerModal({
                    title: "比較できるカードがありません",
                    message: "取り込み欄のテキストをご確認ください。",
                    confirmLabel: "閉じる"
                });
                return;
            }
            importedDeckBaseline = snapshotImportedDeck(parsed.main, parsed.extra);
            saveDeckState();
            updateRecipeDiffButton();
        }
        render();
        dialog.showModal();
    });
    copy.addEventListener("click", async () => {
        const sections = getRecipeDiff();
        if (!sections) return;
        const text = recipeDiffText(sections);
        try {
            await navigator.clipboard.writeText(text);
            status.textContent = "変更差分をコピーしました";
        } catch (error) {
            // 非対応ブラウザでは直接選択できるテキストを表示する。
            let fallback = body.querySelector(".recipe-diff-fallback");
            if (!fallback) {
                fallback = document.createElement("textarea");
                fallback.className = "recipe-diff-fallback";
                fallback.readOnly = true;
                fallback.rows = 5;
                fallback.setAttribute("aria-label", "変更差分コピーペースト用テキスト");
                body.append(fallback);
            }
            fallback.value = text;
            fallback.focus();
            fallback.select();
            status.textContent = "自動コピーできませんでした。選択したテキストを手動でコピーしてください。";
        }
    });
    document.getElementById("deck-import").addEventListener("input", updateRecipeDiffButton);
}

// Xなどのアプリ内ブラウザでも使える、ページ内の確認・案内UI。
// window.confirm()/alert()やHTMLDialogElement.showModal()には依存しない。
let checkerModalActive = false;

function showCheckerModal({title, message = "", content = null, confirmLabel = "OK", cancelLabel = null, destructive = false}) {
    if (checkerModalActive) return Promise.resolve(false);
    checkerModalActive = true;
    const previousFocus = document.activeElement;
    return new Promise(resolve => {
        const overlay = document.createElement("div");
        overlay.className = "checker-modal-overlay";
        const panel = document.createElement("section");
        panel.className = "checker-modal-card";
        panel.setAttribute("role", cancelLabel ? "alertdialog" : "dialog");
        panel.setAttribute("aria-modal", "true");
        panel.setAttribute("aria-labelledby", "checker-modal-title");
        panel.setAttribute("aria-describedby", "checker-modal-content");

        const heading = document.createElement("h2");
        heading.id = "checker-modal-title";
        heading.textContent = title;
        const body = document.createElement("div");
        body.id = "checker-modal-content";
        body.className = "checker-modal-content";
        if (message) {
            const paragraph = document.createElement("p");
            paragraph.textContent = message;
            body.append(paragraph);
        }
        if (content) body.append(content);
        const actions = document.createElement("div");
        actions.className = "checker-modal-actions";
        let cancelButton = null;
        if (cancelLabel) {
            cancelButton = document.createElement("button");
            cancelButton.type = "button";
            cancelButton.textContent = cancelLabel;
            cancelButton.className = "checker-modal-cancel";
            cancelButton.addEventListener("click", () => finish(false));
            actions.append(cancelButton);
        }
        const ok = document.createElement("button");
        ok.type = "button";
        ok.textContent = confirmLabel;
        ok.className = destructive ? "checker-modal-confirm destructive" : "checker-modal-confirm";
        ok.addEventListener("click", () => finish(true));
        actions.append(ok);
        panel.append(heading, body, actions);
        overlay.append(panel);

        const buttons = cancelButton ? [cancelButton, ok] : [ok];
        let finished = false;
        function onKeyDown(event) {
            if (event.key === "Escape") {
                event.preventDefault();
                finish(false);
            } else if (event.key === "Tab") {
                const index = buttons.indexOf(document.activeElement);
                const next = event.shiftKey
                    ? (index <= 0 ? buttons.length - 1 : index - 1)
                    : (index < 0 ? 0 : (index + 1) % buttons.length);
                event.preventDefault();
                buttons[next].focus();
            }
        }
        function focusWithoutScroll(element) {
            if (!element || typeof element.focus !== "function") return;
            try { element.focus({preventScroll:true}); }
            catch (error) { element.focus(); }
        }
        function finish(accepted) {
            if (finished) return;
            finished = true;
            document.removeEventListener("keydown", onKeyDown, true);
            overlay.remove();
            document.documentElement.classList.remove("checker-modal-open");
            checkerModalActive = false;
            if (previousFocus && previousFocus.isConnected) focusWithoutScroll(previousFocus);
            resolve(accepted);
        }
        overlay.addEventListener("click", event => {
            if (event.target === overlay) finish(false);
        });
        document.body.append(overlay);
        document.documentElement.classList.add("checker-modal-open");
        document.addEventListener("keydown", onKeyDown, true);
        // 破壊的操作ではキャンセル側を初期フォーカスとする。
        focusWithoutScroll(cancelButton || ok);
    });
}

// スマホでは長い検索説明を非表示にして、必要な時だけ同じ説明を開く。
function initializeMobileSearchGuide() {
    const guide = document.getElementById("search-guide");
    if (!guide) return;
    const button = document.createElement("button");
    button.id = "mobile-search-guide-button";
    button.type = "button";
    button.textContent = "検索方法";
    button.setAttribute("aria-haspopup", "dialog");
    guide.before(button);
    button.addEventListener("click", () => {
        const explanation = guide.cloneNode(true);
        explanation.removeAttribute("id");
        explanation.className = "checker-search-explanation";
        showCheckerModal({
            title: "カード検索の方法",
            content: explanation,
            confirmLabel: "閉じる"
        });
    });
}

// 注意事項はヘッダーに集約。フッターの文章・リンクはそのままダイアログに移動する。
function initializeCompactHeader() {
    const header = document.querySelector(".site-header") || document.querySelector("header");
    if (!header) return;
    const notice = document.createElement("div");
    notice.id = "md-format-notice";
    notice.textContent = "遊戯王 マスターデュエル準拠";
    const button = document.createElement("button");
    button.type = "button";
    button.id = "header-notice-button";
    button.textContent = "注意事項";
    button.setAttribute("aria-haspopup", "dialog");
    const {dialog, body} = createCheckerDialog("site-notice-dialog", "対応フォーマット・注意事項");
    const heading = document.createElement("h3");
    heading.textContent = "遊戯王 マスターデュエル準拠";
    const detail = document.createElement("p");
    detail.textContent = "MD未実装のOCGカードは対象外です。旧レギュレーションもMD実装カード・カード効果に準拠します。";
    body.append(heading, detail);
    const footer = document.querySelector("footer.site-footer, .site-footer, footer");
    if (footer) {
        const notes = document.createElement("div");
        notes.className = "site-footer checker-notice-content";
        while (footer.firstChild) notes.appendChild(footer.firstChild);
        body.append(notes);
        footer.remove();
    }
    header.append(notice, button);
    button.addEventListener("click", () => dialog.showModal());
    if (!/マスターデュエル|MASTER DUEL/i.test(document.title)) {
        document.title += " | マスターデュエル準拠";
    }
}

// 既存のHTML・style.cssは変更不要。最新版のスクリプト差し替えだけで適用する。
function installCompactLayoutStyles() {
    const style = document.createElement("style");
    style.textContent = `
        /* スマートフォン用の検索案内、およびWebView対応のページ内確認。 */
        #mobile-search-guide-button {display:none;}
        .image-review-actions {display:flex; flex-wrap:wrap; gap:6px; margin:5px 0;}
        .image-review-actions button {min-height:36px; padding:6px 8px; font-size:12px; text-align:left;}
        html.checker-modal-open, html.checker-modal-open body {overflow:hidden;}
        .checker-modal-overlay {
            position:fixed; inset:0; z-index:2147483000;
            display:flex; align-items:center; justify-content:center;
            padding:14px; background:rgba(10,17,26,.78);
            overscroll-behavior:contain;
        }
        .checker-modal-card {
            box-sizing:border-box; width:min(420px,100%); min-width:0;
            max-height:calc(100vh - 28px); max-height:calc(100dvh - 28px);
            display:flex; flex-direction:column; gap:14px;
            padding:16px; border:1px solid var(--highlight,#739acb);
            border-radius:12px; color:var(--text,#d5e2f0); background:var(--panel,#26374d);
            box-shadow:0 12px 48px rgba(0,0,0,.4); overflow:hidden;
        }
        .checker-modal-card h2 {margin:0; font-size:18px; flex-shrink:0;}
        .checker-modal-content {font-size:14px; line-height:1.6; overflow-wrap:anywhere; min-height:0; overflow-y:auto; overscroll-behavior:contain;}
        .checker-search-explanation {margin:0;}
        .checker-search-explanation span {display:block;}
        .checker-search-explanation span + span {margin-top:8px;}
        .checker-modal-actions {display:flex; gap:8px; flex-shrink:0;}
        .checker-modal-actions button {
            flex:1 1 0; min-width:0; padding:9px 8px; min-height:44px;
            font-size:14px; line-height:1.4;
        }
        .checker-modal-cancel {background:var(--surface,#304761); border:1px solid var(--border,#405570);}
        .checker-modal-confirm {background:var(--accent,#426d9e);}
        .checker-modal-confirm.destructive {background:#aa3e43; color:#fff;}
        .checker-modal-confirm.destructive:hover:not(:disabled) {background:#bd5055;}
        #md-format-notice {
            box-sizing: border-box; min-width: 0; overflow-wrap: anywhere;
            padding: 4px 10px; background: #172b45; color: #fff;
            border: 1px solid #60a5fa; border-radius: 6px;
            font-weight: 800; font-size: 14px; line-height: 1.35; text-align: center;
        }
        #header-notice-button {
            font-size: 12px; line-height: 1.3; padding: 6px 10px;
            background: var(--surface, #304761); border: 1px solid var(--highlight, #739acb);
            min-height: 30px; white-space: nowrap;
        }
        #recipe-diff-button {
            width: 100%; margin-top: 10px; min-height: 42px;
        }
        #recipe-diff-button:not(:disabled) {
            background: var(--surface, #304761); border: 1px solid var(--highlight, #739acb);
        }
        #recipe-diff-button:hover:not(:disabled), #header-notice-button:hover {
            background: var(--accent, #426d9e);
        }
        .checker-dialog {
            box-sizing: border-box; width: min(620px, calc(100% - 24px));
            max-height: calc(100vh - 28px); max-height: calc(100dvh - 28px); margin: auto;
            padding: 14px; border: 1px solid var(--highlight, #739acb); border-radius: 12px;
            color: var(--text, #d5e2f0); background: var(--panel, #26374d);
            box-shadow: 0 12px 48px rgba(0,0,0,.4); overflow: hidden;
        }
        .checker-dialog[open] {display:flex; flex-direction:column; gap:12px;}
        .checker-dialog::backdrop {background: rgba(10,17,26,.74);}
        .checker-dialog-header {display:flex; justify-content:space-between; align-items:center; gap:8px; flex-shrink:0;}
        .checker-dialog-header h2 {margin:0; font-size:18px;}
        .checker-dialog-header button {flex-shrink:0; min-height:36px; background:var(--surface,#304761);}
        .checker-dialog-body {min-height:0; overflow-y:auto; overscroll-behavior:contain; overflow-wrap:anywhere;}
        .checker-dialog-actions {flex-shrink:0; display:flex; flex-direction:column; gap:4px;}
        .checker-dialog-actions p {font-size:12px; color:var(--text-muted,#9eb2ca);}
        .checker-dialog-actions p:empty {display:none;}
        .checker-dialog-actions button {min-height:38px;}
        .recipe-diff-intro {font-size:13px; color:var(--text-muted,#9eb2ca); margin-bottom:6px;}
        .recipe-diff-section {padding:10px; margin-top:8px; border:1px solid var(--border,#405570); border-radius:8px;}
        .recipe-diff-section h3 {margin:0 0 6px; color:white;}
        .recipe-diff-block {margin-top:6px;}
        .recipe-diff-block h4 {font-size:13px; margin:0 0 3px;}
        .recipe-diff-block.removed h4,.recipe-diff-block.removed strong {color:var(--error,#ff8b8b);}
        .recipe-diff-block.added h4,.recipe-diff-block.added strong {color:var(--success,#80c5aa);}
        .recipe-diff-block ul {list-style:none; padding:0; margin:0;}
        .recipe-diff-block li {
            display:grid; grid-template-columns:minmax(0,1fr) auto auto; align-items:baseline;
            gap:6px; padding:5px 0; border-top:1px solid var(--border,#405570);
        }
        .recipe-diff-name {min-width:0; overflow-wrap:anywhere;}
        .recipe-diff-count {font-size:12px; color:var(--text-muted,#9eb2ca); white-space:nowrap;}
        .recipe-diff-block strong {white-space:nowrap;}
        .recipe-diff-fallback {width:100%; margin-top:8px;}
        #site-notice-dialog .checker-notice-content {
            padding:12px 0 0; margin-top:12px; font-size:13px;
            text-align:left; line-height:1.7;
        }
        #site-notice-dialog .checker-notice-content p + p {margin-top:8px;}
        @media (min-width:1001px) {
            html {height:100%; overflow:hidden;}
            body {
                height:100vh; height:100dvh; min-height:0; overflow:hidden;
                display:flex; flex-direction:column;
            }
            .site-header {
                flex:0 0 auto; display:grid; grid-template-columns:minmax(0,1fr) auto auto;
                gap:3px 12px; padding:8px 24px; align-items:center;
            }
            .site-header .header-title {grid-column:1; grid-row:1;}
            .site-header .header-title h1 {font-size:clamp(20px,2.2vw,28px); line-height:1.2;}
            .site-header #md-format-notice {grid-column:2; grid-row:1;}
            .site-header #header-notice-button {grid-column:3; grid-row:1; justify-self:end;}
            .site-header .header-subtitle {grid-column:1; grid-row:2; margin:0; font-size:12px;}
            .site-header > .last-updated {grid-column:2 / -1; grid-row:2; margin:0; font-size:11px;}
            .site-header #data-status {grid-column:1 / -1; grid-row:3; margin:0;}
            .workspace {
                flex:1 1 0; width:100%; min-height:0; height:auto;
                grid-template-rows:minmax(0,1fr); align-items:stretch;
                padding:10px 16px; gap:12px; overflow:hidden;
            }
            .workspace > .panel, .workspace > .import-panel:has(.import-collapse:not([open])) {
                height:100%; min-height:0; max-height:none;
                overflow-y:auto; overflow-x:hidden; overscroll-behavior-y:contain;
                scrollbar-width:thin;
            }
            .workspace > .deck-panel .deck-section {min-height:86px;}
            .workspace > .import-panel:has(.import-collapse:not([open])) > .panel-section:not(.import-collapse) {min-height:150px;}
            .workspace > .result-panel {position:static;}
            .result-panel #recipe-diff-button {margin-top:4px; min-height:32px; padding:5px 8px;}
        }
        @media (min-width:1200px) {
            .result-panel #export-buttons {
                display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:4px 6px;
            }
            .result-panel #export-buttons > #download-image-button,
            .result-panel #export-buttons > #export-status {grid-column:1 / -1;}
            .result-panel #export-buttons > button {margin-top:0;}
        }
        @media (max-width:1000px) {
            .site-header {padding:5px 10px; gap:3px 6px;}
            .site-header #md-format-notice {grid-column:1; grid-row:4; font-size:clamp(11px,3.4vw,14px);}
            .site-header #header-notice-button {grid-column:2; grid-row:4; padding:5px 8px; min-height:28px;}
            .site-header #data-status {margin:0;}
            #recipe-diff-dialog .recipe-diff-section {padding:8px;}
            /* PCの検索説明はそのまま、スマホだけ専用ボタンに置き換える。 */
            #search-guide {display:none;}
            #mobile-search-guide-button {
                display:block; grid-column:3; grid-row:1; align-self:center;
                padding:3px 7px; min-height:26px; font-size:11px; line-height:1.25;
                white-space:nowrap; background:var(--surface,#304761); border:1px solid var(--border,#405570);
            }
            .workspace[data-mobile-page="deck"] {
                grid-template-rows:minmax(210px,38fr) minmax(0,62fr);
            }
            .workspace[data-mobile-page="deck"] #tab-import > section {
                grid-template-columns:minmax(0,1fr) auto auto;
                grid-template-rows:auto auto minmax(0,1fr);
            }
            #search-count {max-width:120px; overflow-wrap:anywhere; line-height:1.25;}
            #card-search {grid-column:1 / -1; grid-row:2;}
            #search-results {grid-column:1 / -1; grid-row:3; min-height:0; max-height:none; overflow-y:auto;}
        }
        @media (max-width:360px) {
            .recipe-diff-block li {grid-template-columns:minmax(0,1fr) auto; gap:2px 6px;}
            .recipe-diff-count {grid-column:2; font-size:11px;}
        }
    `;
    document.head.appendChild(style);
}

installCompactLayoutStyles();
initializeCompactHeader();
initializeMobileSearchGuide();
initializeRecipeDiffUI();

// 全DOM・イベント・評価処理の準備が完了してから設定とデッキを復元する。
initializeCardDetailsPreference();
initializeRegulationPreference().then(initializeDeckState);
