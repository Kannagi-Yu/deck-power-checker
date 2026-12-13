
let cardDatabase = [];
let mainDeck = [];
let extraDeck = [];
let themeTier = new Map();
let themeTierLoaded = false;
let banlist = new Map();
let banlistLoaded = false;

// カード種類の並び順（同じ種類は元の順序を維持）
function cardSortOrder(card) {
    if (card.unknown) return 99;
    const type = (card.type || "").normalize("NFKC");
    if (type.includes("魔法")) return 6;
    if (type.includes("罠")) return 7;
    const p = type.includes("ペンデュラム");
    if (type.includes("融合")) return p ? 9 : 8;
    if (type.includes("シンクロ")) return p ? 11 : 10;
    if (type.includes("エクシーズ")) return p ? 13 : 12;
    if (type.includes("リンク")) return 14;
    if (type.includes("儀式")) return p ? 5 : 2;
    if (type.includes("通常")) return p ? 3 : 0;
    if (type.includes("効果") || p) return p ? 4 : 1;
    return 99;
}
function compareCardTypes(a, b) {
    return cardSortOrder(a) - cardSortOrder(b);
}

// 同じタブ内で編集中のデッキを保存
const deckStorageKey = "deck-power-checker-draft-v1";
let draftReady = false;
function saveDeckDraft() {
    if (!draftReady) return;
    try {
        const name = document.getElementById("deck-name").value;
        if (!mainDeck.length && !extraDeck.length && !name) {
            sessionStorage.removeItem(deckStorageKey);
            return;
        }
        const pack = deck => deck.map(card => ({
            name: card.name, quantity: card.quantity,
            invalidQuantity: Boolean(card.invalidQuantity)
        }));
        sessionStorage.setItem(deckStorageKey, JSON.stringify({
            main: pack(mainDeck), extra: pack(extraDeck), name,
            evaluated: !document.getElementById("power-details").hidden,
            page: document.querySelector(".workspace").dataset.mobilePage,
            view: document.getElementById("tab-deck").dataset.deckView
        }));
    } catch (error) { console.warn("デッキの一時保存に失敗", error); }
}
async function initializeDeckApp() {
    await Promise.all([loadCardData(), loadThemeTier(), loadBanlist()]);
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(deckStorageKey)); }
    catch (error) { console.warn("一時保存の読み込みに失敗", error); }
    if (saved && cardDatabase.length && banlistLoaded) {
        const main = [], extra = [];
        const lookup = new Map(cardDatabase.map(card => [normalizeSearch(card.name), card]));
        function restore(rows, fallback) {
            if (!Array.isArray(rows)) return;
            for (const row of rows) {
                if (!row || typeof row.name !== "string" || !Number.isSafeInteger(row.quantity) || row.quantity < 1) continue;
                const known = lookup.get(normalizeSearch(row.name));
                const target = known ? (isExtraDeckCard(known) ? extra : main) : fallback;
                const card = known || {name: row.name, type: "", score: null, handTrap: false, theme: "", unknown: true};
                const existing = target.find(item => item.name === card.name);
                if (existing) {
                    existing.quantity += row.quantity;
                    existing.invalidQuantity ||= Boolean(row.invalidQuantity);
                } else target.push({...card, quantity: row.quantity, invalidQuantity: Boolean(row.invalidQuantity)});
            }
        }
        restore(saved.main, main);
        restore(saved.extra, extra);
        mainDeck = main;
        extraDeck = extra;
        document.getElementById("deck-name").value = typeof saved.name === "string" ? saved.name : "";
        renderDecks();
        searchCards();
        if (saved.evaluated && themeTierLoaded && !document.getElementById("calculate-button").disabled && [...mainDeck, ...extraDeck].every(card => Number.isFinite(card.score))) calculateDeckPower();
        document.querySelectorAll(".mobile-tabs [data-tab]").forEach(button => { if (button.dataset.tab === saved.page) button.click(); });
        document.querySelectorAll(".mobile-deck-tabs button").forEach(button => { if (button.dataset.deckView === saved.view) button.click(); });
    }
    draftReady = Boolean(cardDatabase.length && banlistLoaded);
    if (draftReady) saveDeckDraft();
}

// CSVの読み込み
async function loadCardData() {
    const status = document.getElementById("data-status");

    try {
        const response = await fetch("./data/card_power.csv");

        if (!response.ok) {
            throw new Error("CSV取得失敗");
        }

        const csvText = await response.text();

        const rows = csvText
            .replace(/^\uFEFF/, "")
            .trim()
            .split(/\r?\n/)
            .filter(row => row.trim() !== "");

        cardDatabase = rows.slice(1).map(row => {
            const columns = row.split(",");

            return {
                name: columns[0]?.trim() || "",
                type: columns[1]?.trim() || "",
                score: columns[2]?.trim()
                    ? Number(columns[2])
                    : null,
                handTrap: columns[3]?.trim() === "1",
                theme: columns[4]?.trim() || ""
            };
        });

        status.textContent =
            `カードデータ読み込み成功：${cardDatabase.length}件`;

        status.style.color = "green";

        searchCards();

    } catch (error) {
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
    const kind = ["魔法", "罠", "融合", "シンクロ", "エクシーズ", "リンク", "儀式", "通常", "効果"].find(k => type.includes(k)) || (pendulum ? "効果" : "");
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

// カード検索
function searchCards() {
   const keyword = normalizeSearch(
    document.getElementById("card-search").value
);

    const results = document.getElementById("search-results");
    const count = document.getElementById("search-count");

    results.replaceChildren();

    if (keyword === "") {
        count.textContent = "カード名を入力してください";
        return;
    }

    const matchedCards = cardDatabase.filter(card =>
    normalizeSearch(card.name).includes(keyword)
).sort(compareCardTypes);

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

  const limitLabel = getLimitLabel(card.name);
const cardLimit = getCardLimit(card.name);
const currentQuantity = getCardQuantity(card.name);

button.disabled =
    !banlistLoaded || currentQuantity >= cardLimit;

item.append(
    `${card.name} `
);


if (limitLabel) {
    const label = document.createElement("span");

    label.className = "card-limit-label";
    label.textContent = `【${limitLabel}】 `;
    label.style.color = cardLimit === 0
        ? "red"
        : "darkorange";

    item.appendChild(label);
}

item.appendChild(button);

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

    if (card.type.includes("魔法") || card.type.includes("罠")) return false;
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

    const cardLimit = getCardLimit(card.name);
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

    renderDecks();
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

    renderDecks();
    searchCards();
}


// デッキの表示
function renderDeck(deck, containerId) {

    const container =
        document.getElementById(containerId);

    container.replaceChildren();

    deck.forEach(card => {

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
                getCardLimit(card.name);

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
cardRow.append(name, controls);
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

                renderDecks();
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
    mainDeck.sort(compareCardTypes);
    extraDeck.sort(compareCardTypes);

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
        !validDeckSize || errors.length > 0;

    // 評価結果の表示
    const powerResult =
        document.getElementById("power-result");

    if (!validDeckSize) {

        powerResult.textContent =
            "規定枚数になるまでデッキパワーを判定できません。";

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
    .textContent = "";

document.getElementById("rank-letter")
    .removeAttribute("data-rank");

document.getElementById("rank-result")
    .textContent = "";

powerResult.classList.remove("calculated");



// 評価結果の詳細を非表示にする
document.getElementById("power-details")
    .hidden = true;

// PNG画像保存ボタンを無効化
document.getElementById("download-image-button")
    .disabled = true;

// デッキにカードがあればレシピをコピー可能
document.getElementById("copy-recipe-button")
    .disabled = mainCount + extraCount === 0;

// コピー結果のメッセージを初期化
document.getElementById("export-status")
    .textContent = "";


    // 古い取り込みメッセージを消す
    document.getElementById("import-result")
        .textContent = "";
    saveDeckDraft();
}



// 検索欄の入力を監視
document.getElementById("card-search")
    .addEventListener("input", searchCards);

// 起動時の処理
renderDecks();


// デッキの平均評価点
function getAverageScore(deck) {
    const count = getDeckCount(deck);

    if (count === 0) return 0;

    const total = deck.reduce((sum, card) => {
        return sum + card.score * card.quantity;
    }, 0);

    return total / count;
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
    if (!banlistLoaded || !themeTierLoaded) {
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

    // メイン・EXの平均評価点
    const mainAverage = getAverageScore(mainDeck);
    const extraAverage = getAverageScore(extraDeck);

    // メイン・EXの評価点
    const mainPower = extraCount === 0
        ? mainAverage
        : mainAverage * 0.35;

    const extraPower = extraCount === 0
        ? 0
        : extraAverage * 0.65;

    // 基本評価点
    const basePower = mainPower + extraPower;

    // 手札誘発の合計枚数
    const handTrapCount = mainDeck.reduce(
        (sum, card) => {
            return sum +
                (card.handTrap ? card.quantity : 0);
        }, 0
    );

    // 手札誘発による補正
    const handTrapBonus = handTrapCount === 0
        ? -5
        : Math.min(
            15,
            40 * handTrapCount / mainCount
        );

    // テーマTier補正
    const themeBonus = calculateThemeBonus();

    // 最終評価点
    const power =
        basePower + handTrapBonus + themeBonus;

    // ランク判定
    let rank;

    if (power >= 110) rank = "S";
    else if (power >= 95) rank = "A";
    else if (power >= 80) rank = "B";
    else if (power >= 65) rank = "C";
    else if (power >= 50) rank = "D";
    else if (power >= 35) rank = "E";
    else rank = "F";

    // ランクごとの名称
    const rankNames = {
        S: "環境上位",
        A: "環境中堅",
        B: "準環境・高パワー",
        C: "強めのカジュアル",
        D: "標準的なカジュアル",
        E: "ファンデッキ",
        F: "低パワーデッキ"
    };

  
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

rankLetter.textContent = rank;
rankLetter.dataset.rank = rank;

document.getElementById("rank-result")
    .textContent = rankNames[rank];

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
    `${mainPower.toFixed(2)} pt` +
    (extraCount === 0 ? "（100％）" : "（35％）")
);

// EXデッキ評価点
setDetail(
    "extra-power-result",
    "EXデッキ評価点",
    `${extraPower.toFixed(2)} pt` +
    (extraCount === 0 ? "（採用なし）" : "（65％）")
);

// 手札誘発補正
setDetail(
    "handtrap-power-result",
    "手札誘発補正",
    `${handTrapBonus >= 0 ? "+" : ""}${handTrapBonus.toFixed(2)} pt`
);

document.getElementById("handtrap-power-result")
    .style.color = handTrapBonus < 0 ? "red" : "";

// テーマTier補正
setDetail(
    "theme-power-result",
    "テーマTier補正",
    `+${themeBonus.toFixed(2)} pt`
);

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

    const handTrapRatio =
        handTrapCount / mainCount * 100;

    document.getElementById("result-handtrap-count")
        .textContent =
        `汎用手札誘発：${handTrapCount}枚` +
        `（${handTrapRatio.toFixed(1)}％）`;

 // 評価結果の詳細を表示
document.getElementById("power-details")
    .hidden = false;

// PNG画像保存ボタンを有効化
document.getElementById("download-image-button")
    .disabled = false;
    saveDeckDraft();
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
                themeTier.set(theme, tier);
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



// テーマTierによる補正点の計算
function calculateThemeBonus() {

    const tierPoints = {
        1: 15,
        2: 12.5,
        3: 10,
        4: 7.5,
        5: 5
    };

    const themeCounts = new Map();
    let nonHandTrapCount = 0;

    // メインデッキのテーマ別採用枚数
    mainDeck.forEach(card => {

        // 手札誘発は集計対象外
        if (card.handTrap) return;

        nonHandTrapCount += card.quantity;

        if (!card.theme) return;

        const current = themeCounts.get(card.theme) || 0;

        themeCounts.set(
            card.theme,
            current + card.quantity
        );
    });

    if (nonHandTrapCount === 0) return 0;

    const bonuses = [];

    // テーマごとの補正点
    themeCounts.forEach((quantity, theme) => {

        const tier = themeTier.get(theme);
        const maxBonus = tierPoints[tier] || 0;

        const ratio = quantity / nonHandTrapCount;

        const bonus =
            maxBonus * Math.min(1, ratio / 0.3);

        bonuses.push(bonus);
    });

    // 補正点が高い順に並べる
    bonuses.sort((a, b) => b - a);

    // 最大のテーマは100％
    // その他のテーマは3分の1
    const totalBonus = bonuses.reduce(
        (sum, bonus, index) => {
            return sum + (index === 0 ? bonus : bonus / 3);
        }, 0
    );

    // テーマ補正は最大20点
    return Math.min(20, totalBonus);
}



// リミットレギュレーションの読み込み
async function loadBanlist() {
    try {
        const response = await fetch("./data/banlist.csv");

        if (!response.ok) {
            throw new Error("規制情報取得失敗");
        }

        const csvText = await response.text();

        const rows = csvText
            .replace(/^\uFEFF/, "")
            .trim()
            .split(/\r?\n/)
            .filter(row => row.trim() !== "");

        banlist.clear();

        rows.slice(1).forEach(row => {
            const columns = row.split(",");
            const name = columns[0]?.trim();
            const limit = Number(columns[1]);

            if (name && columns[1]?.trim()
                && Number.isInteger(limit)
                && limit >= 0 && limit <= 3) {
                banlist.set(name, limit);
            }
        });

        banlistLoaded = true;

        console.log(
            `規制情報読み込み成功：${banlist.size}件`
        );

        searchCards();
        renderDecks();

    } catch (error) {
        banlistLoaded = false;
        console.error(error);
        alert("規制情報の読み込みに失敗しました");
    }
}

// カードの採用可能枚数を取得
function getCardLimit(cardName) {
    return banlist.get(cardName) ?? 3;
}

// 規制状況の名称を取得
function getLimitLabel(cardName) {
    const limit = getCardLimit(cardName);

    if (limit === 0) return "禁止";
    if (limit === 1) return "制限";
    if (limit === 2) return "準制限";

    return "";
}

// 現在の採用枚数を取得
function getCardQuantity(cardName) {
    return [...mainDeck, ...extraDeck]
        .filter(card => card.name === cardName)
        .reduce((sum, card) => sum + card.quantity, 0);
}






// デッキレシピの一括取り込み
function importDeck() {

    const input = document
        .getElementById("deck-import").value.trim();

    const result = document
        .getElementById("import-result");

    if (!banlistLoaded || cardDatabase.length === 0) {
        alert("データの読み込みが完了していません");
        return;
    }

    if (!input) {
        alert("デッキレシピを入力してください");
        return;
    }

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

        const card = cardDatabase.find(item =>
            normalizeSearch(item.name) ===
            normalizeSearch(name)
        );

        // 未登録カードも仮登録する
        const importedCard = card
            ? { ...card }
            : {
                name: name || "名称不明",
                type: "",
                score: null,
                handTrap: false,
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

    if (
        newMainDeck.length === 0 &&
        newExtraDeck.length === 0
    ) {
        alert("取り込めるカードがありません");
        return;
    }

    // 既存デッキの上書き確認
    if (mainDeck.length > 0 || extraDeck.length > 0) {

        if (!confirm("現在のデッキを上書きしますか？")) {
            return;
        }
    }

    mainDeck = newMainDeck;
    extraDeck = newExtraDeck;

    renderDecks();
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

    if (!card.unknown) {

        const limit = getCardLimit(card.name);

        if (limit === 0) {
            errors.push("禁止カードです");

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

    const correctedCard = cardDatabase.find(item =>
        normalizeSearch(item.name) ===
        normalizeSearch(correctedName)
    );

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

    renderDecks();
    searchCards();
}





// PDFからデッキレシピを読み取る
async function readDeckPdf() {

    const file = document
        .getElementById("pdf-file").files[0];

    const result = document
        .getElementById("pdf-result");

    if (!file) {
        alert("PDFファイルを選択してください");
        return;
    }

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

        if (pdf.numPages !== 1) {
            throw new Error("対応していないPDF形式です");
        }

        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 1 });

        if (
            Math.abs(viewport.width - 595) > 2 ||
            Math.abs(viewport.height - 842) > 2 ||
            page.rotate !== 0
        ) {
            throw new Error("対応していないページ形式です");
        }

        const content = await page.getTextContent();

        const items = content.items
            .filter(item => item.str && item.str.trim())
            .map(item => ({
                text: item.str,
                x: item.transform[4],
                y: item.transform[5]
            }));

        // 指定座標の文字を取得
        function getTextAt(x, y) {

            const item = items.find(item =>
                Math.abs(item.x - x) < 1.5 &&
                Math.abs(item.y - y) < 1.5
            );

            return item ? item.text.trim() : "";
        }

        // 表からカード名と採用枚数を抽出
        function extractColumn(
            nameX, countX, startY, rowCount, section
        ) {

            const cards = [];

            for (let row = 0; row < rowCount; row++) {

                const y = startY - row * 14;

                const name = items
                    .filter(item =>
                        item.x >= nameX - 1 &&
                        item.x < countX - 5 &&
                        Math.abs(
                            item.y - (y + 3.69)
                        ) < 1.5
                    )
                    .sort((a, b) => a.x - b.x)
                    .map(item => item.text)
                    .join("")
                    .trim();

                const quantity = getTextAt(countX, y);

                // 空欄は除外
                if (!name && !quantity) continue;

                cards.push({
                    name: name ||
                        `名称不明_${section}_${row + 1}`,
                    quantity: /^[1-3]$/.test(quantity)
                        ? Number(quantity)
                        : "不明"
                });
            }

            return cards;
        }

        // モンスターカード
        const monsters = extractColumn(
            70, 222.78, 692.9, 30, "モンスター"
        );

        // 魔法カード
        const spells = extractColumn(
            240, 392.78, 692.9, 30, "魔法"
        );

        // 罠カード
        const traps = extractColumn(
            410, 562.78, 692.9, 30, "罠"
        );

        // EXデッキ
        const extra = extractColumn(
            70, 222.78, 234.9, 15, "EX"
        );

        const main = [
            ...monsters,
            ...spells,
            ...traps
        ];

        const allCards = [...main, ...extra];

        if (allCards.length === 0) {
            throw new Error(
                "カード情報を抽出できませんでした"
            );
        }

        // 合計枚数を計算
        function totalCards(cards) {

            return cards.reduce((sum, card) =>
                sum + (
                    typeof card.quantity === "number"
                        ? card.quantity
                        : 0
                ), 0);
        }

        const mainTotal = totalCards(main);
        const extraTotal = totalCards(extra);

        // PDFに記載されている合計枚数
        const expectedMain =
            getTextAt(220.55, 722.9);

        const expectedExtra =
            getTextAt(220.55, 24.9);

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

        // 読み取りエラーの確認
        const hasUnknown = allCards.some(card =>
            card.name.startsWith("名称不明_") ||
            card.quantity === "不明"
        );

        const totalsMatch =
            /^\d+$/.test(expectedMain) &&
            /^\d+$/.test(expectedExtra) &&
            Number(expectedMain) === mainTotal &&
            Number(expectedExtra) === extraTotal;

        result.textContent =
            `PDF抽出完了：メイン${mainTotal}枚 / EX${extraTotal}枚`;

        if (hasUnknown || !totalsMatch) {

            result.textContent +=
                "（読み取り結果を確認してください）";

            result.style.color = "red";

        } else {

            result.textContent +=
                "（合計枚数一致）";

            result.style.color = "green";
        }

        // 抽出結果の確認用
        console.log("PDF抽出結果");

        console.log("モンスター");
        console.table(monsters);

        console.log("魔法");
        console.table(spells);

        console.log("罠");
        console.table(traps);

        console.log("EXデッキ");
        console.table(extra);

        console.log("PDF記載のメイン枚数", expectedMain);
        console.log("PDF記載のEX枚数", expectedExtra);

    } catch (error) {

        result.textContent =
            `PDF読み込み失敗：${error.message}`;

        result.style.color = "red";

        console.error(error);

    } finally {

        if (pdf) {
            await pdf.loadingTask.destroy();
        }
    }
}

// PDF読み込みボタンの処理
document.getElementById("pdf-import-button")
    .addEventListener("click", readDeckPdf);



// デッキの一括リセット
function resetDeck() {

    // リセット前の確認
    if (!confirm(
        "現在のデッキと評価結果をすべてリセットしますか？"
    )) {
        return;
    }

    // メイン・EXデッキを初期化
   mainDeck = [];
extraDeck = [];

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

    // テキスト取り込み結果を初期化
    document.getElementById("import-result")
        .textContent = "";

    // カード検索欄を初期化
    document.getElementById("card-search")
        .value = "";

    // デッキ表示・評価結果を更新
    renderDecks();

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

        ...mainDeck.map(card =>
            `${card.name},${card.quantity}`
        ),

        "",

        "[EXデッキ]",

        ...extraDeck.map(card =>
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

    try {

        const deckName = document
            .getElementById("deck-name").value.trim();

        // 評価結果を取得
        function getResultText(id) {
            return document.getElementById(id).textContent;
        }

    const power = getResultText("power-result");

const rankLetter = getResultText("rank-letter");

const rank =
    `${rankLetter}（${getResultText("rank-result")}）`;

        // ランクごとの色
  const rankColors = {
    S: "#C9A449",
    A: "#B95050",
    B: "#426D9E",
    C: "#40866B",
    D: "#319BBA",
    E: "#B66DAD",
    F: "#D99045"
};
      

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

        const recipeTop = deckName ? 570 : 510;

        const height =
            recipeTop + 65 +
            maxRows * rowHeight + 100;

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

        // ランクの背景
        ctx.fillStyle =
            rankColors[rankLetter] || "#64748B";

        ctx.fillRect(
            padding, 145 + offset, 150, 150
        );

        // ランク
        drawText(
            rankLetter,
            padding + 75,
            220 + offset,
            100, "#FFFFFF", true, "center"
        );

        // 総合評価点
        drawText(
            "DECK POWER",
            230, 165 + offset,
            24, "#AABED5", true
        );

        drawText(
            power,
            230, 220 + offset,
            64, "#FFFFFF", true
        );

        drawText(
            rank,
            230, 280 + offset,
            28, "#D5E2F0"
        );

        drawLine(315 + offset);

        // 評価点の内訳
        drawText(
            "評価点の内訳",
            padding, 345 + offset,
            24, "#B5D4FF", true
        );

        const detailIds = [
            "main-power-result",
            "extra-power-result",
            "handtrap-power-result",
            "theme-power-result"
        ];

        detailIds.forEach((id, index) => {

            drawFitText(
                getResultText(id),
                padding,
                382 + offset + index * 32,
                columnWidth,
                22, "#FFFFFF"
            );
        });

        // デッキ構成
        const rightX =
            padding + columnWidth + columnGap;

        drawText(
            "デッキ構成",
            rightX, 345 + offset,
            24, "#B5D4FF", true
        );

        const countIds = [
            "result-main-count",
            "result-extra-count",
            "result-handtrap-count"
        ];

        countIds.forEach((id, index) => {

            drawFitText(
                getResultText(id),
                rightX,
                382 + offset + index * 32,
                columnWidth,
                22, "#FFFFFF"
            );
        });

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

            deck.forEach((card, index) => {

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
        drawLine(height - 75);

        drawText(
            "※独自の評価基準によるデッキパワーの参考指標です。",
            padding,
            height - 40,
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

        saveDeckDraft();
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
    let desktopOpen = details.open;
    function syncLayout() {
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
    }));
    decks.forEach(button => button.addEventListener("click", () => {
        panel.dataset.deckView = button.dataset.deckView;
        decks.forEach(b => b.setAttribute("aria-pressed", String(b === button)));
    }));
    details.querySelector("summary").addEventListener("click", event => {
        if (media.matches) event.preventDefault();
    });
    media.addEventListener("change", syncLayout);
    syncLayout();
})();

// 保存・復元の初期化
document.getElementById("deck-name").addEventListener("input", saveDeckDraft);
window.addEventListener("pagehide", saveDeckDraft);
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") saveDeckDraft();
});
document.querySelectorAll(".mobile-tabs button, .mobile-deck-tabs button").forEach(button => button.addEventListener("click", saveDeckDraft));
initializeDeckApp();
