// ======================================================
// sales.js - EJジャーナル分析 共通UI・ページ操作
//
// window.SalesPageMain（sales-207.js）と window.SalesPageSub（sales-147.js）を
// 両方定義してから読み込む。ファイル内容の 責任\d+ の有無でメイン/サブを判定する。
// 選択（SDカード）ごとに1台のレジとして追加でき、複数台はレジごとに解析して合算する。
// ======================================================

document.addEventListener('DOMContentLoaded', function () {

    // ---- DOM参照 ----
    const dropZone                = document.getElementById('drop-zone');
    const fileInput               = document.getElementById('journal_file');
    const fileNameDisplay         = document.getElementById('file-name-display');
    const dropZoneText            = document.getElementById('drop-zone-text');
    const runButton               = document.getElementById('run-button');
    const rerunButton             = document.getElementById('rerun-button');
    const uploadFormSection       = document.getElementById('upload-form-section');
    const resultSection           = document.getElementById('result-section');
    const resultTitle             = document.getElementById('result-title');
    const resultTables            = document.getElementById('result-tables');
    const resetButton             = document.getElementById('reset-button');
    const errorMessage            = document.getElementById('error-message');
    const journalDisplayContainer = document.getElementById('journal-display-container');
    const journalContent          = document.getElementById('journal-content');
    const journalPre              = document.getElementById('journal-pre');
    const journalToggleButton     = document.getElementById('journal-toggle-button');
    const rerunToggleButton       = document.getElementById('rerun-toggle-button');
    const rerunDatePanel          = document.getElementById('rerun-date-panel');
    const folderInput             = document.getElementById('journal_folder');
    const folderButton            = document.getElementById('folder-button');

    const registerList            = document.getElementById('register-list');
    const resultRegisterList      = document.getElementById('result-register-list');
    const resultRegisters         = document.getElementById('result-registers');

    // ---- 追加済みのレジと読み込み済みジャーナル ----
    // レジ3台（メイン1・サブ2）を同時に動かす日があるので、SDカード（選択）ごとに
    // 1台のレジとして追加し、分析ではレジごとに解析してから合算する。
    // registers: [{ kind: 'main'|'sub', source: 表示用の読み込み元, contents: [ジャーナル本文] }]
    let registers       = [];
    let pendingSelects  = Promise.resolve(); // 読み込み中の選択（分析ボタンはこれを待つ）
    let currentJournals = null;              // 分析中のレジ [{ name, kind, parser, content }]
    let currentView     = null;              // 表示用の分類順・色分け・信用売りの行名
    let lastRun         = null;              // 直近の分析の日付（結果画面でレジを足し引きしたときの再集計用）

    // ---- 出力用データ保持 ----
    window.SalesExportData = {
        analysisResult:  null,
        filteredContent: null,
        startDate:       null,
        endDate:         null,
        regLabel:        null,
    };

    // ---- SalesPage プロパティへのアクセサ ----
    function getCacheContentKey()  { return window.SalesPage.CACHE_CONTENT_KEY; }
    function getCacheFilenameKey() { return window.SalesPage.CACHE_FILENAME_KEY; }
    function getCategoryClassMap() { return currentView ? currentView.classMap : window.SalesPage.CATEGORY_CLASS_MAP; }
    function getCategoryOrder()    { return currentView ? currentView.order    : window.SalesPage.CATEGORY_ORDER; }
    function getCreditLabel()      { return currentView ? currentView.creditLabel : (window.SalesPage.CREDIT_LABEL || 'クレジット'); }

    function sortCategories(cats) {
        const order = getCategoryOrder();
        return cats.slice().sort((a, b) => {
            if (!order) return a.localeCompare(b);
            const ia = order.indexOf(a), ib = order.indexOf(b);
            return (ia === -1 ? order.length : ia) - (ib === -1 ? order.length : ib);
        });
    }

    // ---- 合算表示の設定 ----
    // 分類順はメインレジのものを使う（サブレジは順序を持たない）。
    // 信用売りはメインが「クレジット」、サブが「信用」と印字されるので、混在時は両方を並べる。
    function buildView(journals) {
        const parsers  = journals.map(j => j.parser);
        const classMap = {};
        parsers.forEach(p => Object.assign(classMap, p.CATEGORY_CLASS_MAP));
        const withOrder = parsers.find(p => p.CATEGORY_ORDER);
        const labels    = [...new Set(parsers.map(p => p.CREDIT_LABEL || 'クレジット'))];
        return {
            classMap:    classMap,
            order:       withOrder ? withOrder.CATEGORY_ORDER : null,
            creditLabel: labels.join('・'),
        };
    }

    function parserOfKind(kind) {
        return kind === 'main' ? window.SalesPageMain : window.SalesPageSub;
    }

    function kindOfContent(utf8Content) {
        return /責任\d+/.test(utf8Content) ? 'main' : 'sub';
    }

    // レジの呼び名は店での呼び方に合わせて POS1〜3（POS1 = XE-A207、POS2・POS3 = XE-A147）。
    //   レジスタ番号が設定されていれば「POS<番号>」。
    //   000000 のままの XE-A207 は1台しかないので POS1。
    //   000000 のままの XE-A147 はどちらの POS か分からないので機種名にし、複数台なら追加順に (1)(2) を付ける
    const MODEL_NAMES = { main: 'XE-A207', sub: 'XE-A147' };
    function registerNames(list) {
        const total = {}, seen = {};
        list.forEach(r => { if (!r.regNo) total[r.kind] = (total[r.kind] || 0) + 1; });
        return list.map(r => {
            if (r.regNo) return 'POS' + Number(r.regNo);
            if (r.kind === 'main' && total.main === 1) return 'POS1';
            seen[r.kind] = (seen[r.kind] || 0) + 1;
            return MODEL_NAMES[r.kind] + (total[r.kind] > 1 ? ' (' + seen[r.kind] + ')' : '');
        });
    }

    // ---- レジスタ番号 ----
    // 取引番号の行 "000002#4586" の先頭6桁。レジ本体で設定し、初期値は 000000（未設定扱い）。
    // 設定を変えた日のファイルには変更前の 000000 も混ざるので、000000 以外の最後の番号をそのファイルの番号とする。
    function regNoOfContent(content) {
        const nos = (content.match(/^\s*\d{6}(?=#\d+)/gm) || []).map(x => x.trim()).filter(x => x !== '000000');
        return nos.length ? nos[nos.length - 1] : '';
    }

    // ---- キャッシュ操作 ----
    function setJournalCache(content, fileName) {
        try {
            localStorage.setItem(getCacheContentKey(), content || '');
            localStorage.setItem(getCacheFilenameKey(), fileName || '');
        } catch (e) {}
    }

    function getJournalCache() {
        try {
            return {
                content:  localStorage.getItem(getCacheContentKey())  || '',
                fileName: localStorage.getItem(getCacheFilenameKey()) || '',
            };
        } catch (e) {
            return { content: '', fileName: '' };
        }
    }

    function clearJournalCache() {
        currentJournals = null;
        try {
            if (window.SalesPageMain) {
                localStorage.removeItem(window.SalesPageMain.CACHE_CONTENT_KEY);
                localStorage.removeItem(window.SalesPageMain.CACHE_FILENAME_KEY);
            }
            if (window.SalesPageSub) {
                localStorage.removeItem(window.SalesPageSub.CACHE_CONTENT_KEY);
                localStorage.removeItem(window.SalesPageSub.CACHE_FILENAME_KEY);
            }
            localStorage.removeItem(getCacheContentKey());
            localStorage.removeItem(getCacheFilenameKey());
        } catch (e) {}
    }

    // ---- 終了日オプション制御 ----
    function setupEndDateToggle(checkboxId, selectorId) {
        const checkbox = document.getElementById(checkboxId);
        const selector = document.getElementById(selectorId);
        if (!checkbox || !selector) return;

        function update() {
            selector.classList.toggle('disabled', !checkbox.checked);
        }

        checkbox.addEventListener('change', update);
        update();
    }

    setupEndDateToggle('end-date-enable', 'end-date-selector');
    setupEndDateToggle('rerun-end-date-enable', 'rerun-end-date-selector');

    // ---- 終了日が明示指定されているか ----
    function isEndDateExplicit(prefix) {
        const cbId = prefix === 'rerun_end' ? 'rerun-end-date-enable' : 'end-date-enable';
        const cb = document.getElementById(cbId);
        return cb ? cb.checked : true;
    }

    // ---- 日付ユーティリティ ----
    function getDateString(prefix) {
        const y = document.getElementById(prefix + '_year_input').value;
        const m = document.getElementById(prefix + '_month_input').value;
        const d = document.getElementById(prefix + '_day_input').value;
        if (!y || !m || !d) return null;
        return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
    }

    // 終了日: チェックOFF→開始日と同じ値、チェックON→入力値
    function getEndDateString(startPrefix, endPrefix) {
        if (!isEndDateExplicit(endPrefix)) return getDateString(startPrefix);
        return getDateString(endPrefix);
    }

    function setDateInputs(prefix, dateStr) {
        if (!dateStr) return;
        const parts = dateStr.split('-');
        if (parts.length !== 3) return;
        document.getElementById(prefix + '_year_input').value  = parseInt(parts[0], 10);
        document.getElementById(prefix + '_month_input').value = parseInt(parts[1], 10);
        document.getElementById(prefix + '_day_input').value   = parseInt(parts[2], 10);
    }

    function setupDateMaxDays(prefix) {
        const y = document.getElementById(prefix + '_year_input');
        const m = document.getElementById(prefix + '_month_input');
        const d = document.getElementById(prefix + '_day_input');
        if (!y || !m || !d) return;

        function updateMax() {
            const year    = parseInt(y.value) || 2026;
            const month   = parseInt(m.value) || 1;
            const maxDays = new Date(year, month, 0).getDate();
            d.max = maxDays;
            if (parseInt(d.value) > maxDays) d.value = maxDays;
        }

        y.addEventListener('input', updateMax);
        m.addEventListener('input', updateMax);
    }

    setupDateMaxDays('start');
    setupDateMaxDays('end');
    setupDateMaxDays('rerun_start');
    setupDateMaxDays('rerun_end');

    // ---- マウスホイールで日付入力を増減 ----
    function setupWheelInput(prefix) {
        const y = document.getElementById(prefix + '_year_input');
        const m = document.getElementById(prefix + '_month_input');
        const d = document.getElementById(prefix + '_day_input');

        function addWheel(el, min, max) {
            el.addEventListener('wheel', function (e) {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 1 : -1;
                let val = parseInt(el.value) || min;
                val = Math.min(max, Math.max(min, val + delta));
                el.value = val;
                el.dispatchEvent(new Event('input'));
            }, { passive: false });
        }

        if (y) addWheel(y, 2020, 2100);
        if (m) addWheel(m, 1, 12);
        if (d) addWheel(d, 1, 31);
    }

    setupWheelInput('start');
    setupWheelInput('end');
    setupWheelInput('rerun_start');
    setupWheelInput('rerun_end');

    // ---- 日付行パース ----
    function parseDateFromLine(line) {
        const m = line.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/);
        if (!m) return null;
        return m[1] + '-' + String(m[2]).padStart(2, '0') + '-' + String(m[3]).padStart(2, '0');
    }

    // ---- 日付フィルタリング ----
    function filterJournalByDate(content, startDate, endDate) {
        if (!startDate && !endDate) return content;

        const lines    = content.split('\n');
        const filtered = [];
        let include    = false;

        for (const line of lines) {
            const dateStr = parseDateFromLine(line);
            if (dateStr) {
                include = true;
                if (startDate && dateStr < startDate) include = false;
                if (endDate   && dateStr > endDate)   include = false;
            }
            if (include) filtered.push(line);
        }

        return filtered.join('\n');
    }

    // ---- Shift-JIS → UTF-8 変換 ----
    function decodeFileContent(arrayBuffer) {
        const uint8 = new Uint8Array(arrayBuffer);

        if (typeof Encoding !== 'undefined') {
            const detected = Encoding.detect(uint8);
            if (detected && detected !== 'UNICODE') {
                const unicode = Encoding.convert(uint8, { to: 'UNICODE', from: detected });
                return Encoding.codeToString(unicode);
            }
        }

        try {
            return new TextDecoder('shift_jis').decode(uint8);
        } catch (e) {
            return new TextDecoder('utf-8').decode(uint8);
        }
    }

    // ---- 複数ファイルの結合 ----
    // 途中でSD書き込みした日はジャーナルが複数ファイルに分かれる。
    // 日付行ごとの取引ブロックに分け、日時+取引番号が同じブロックは1つにする
    // （メインレジの「書込のみ」は後のファイルが前の内容を含むため、重なりを除く）。
    // ファイルは先頭ブロックの日時が早い順に並べる。
    function splitTransactionBlocks(content) {
        const blocks = [];
        let current  = null;

        for (const line of content.split('\n')) {
            const m = line.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*(\d{1,2}):(\d{2})/);
            if (m) {
                current = {
                    time:  m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0') +
                           ' ' + m[4].padStart(2, '0') + ':' + m[5],
                    lines: [line],
                };
                blocks.push(current);
            } else if (current) {
                current.lines.push(line);
            }
        }

        for (const b of blocks) {
            const txLine = b.lines.find(l => /^\d{6}#\d+/.test(l.trim()));
            b.key = txLine
                ? b.time + ' ' + txLine.trim().match(/^\d{6}#(\d+)/)[1]
                : b.lines.join('\n');
        }
        return blocks;
    }

    function mergeJournalContents(contents) {
        if (contents.length === 1) return contents[0];

        const files = contents
            .map(c => splitTransactionBlocks(c))
            .filter(blocks => blocks.length > 0)
            .sort((a, b) => a[0].time < b[0].time ? -1 : a[0].time > b[0].time ? 1 : 0);

        const seen   = new Set();
        const merged = [];
        for (const blocks of files) {
            for (const b of blocks) {
                if (seen.has(b.key)) continue;
                seen.add(b.key);
                merged.push(b.lines.join('\n'));
            }
        }
        return merged.join('\n');
    }

    // ---- 数値フォーマット ----
    function numFmt(n) {
        return Number(n).toLocaleString('ja-JP');
    }

    // ---- HTMLエスケープ ----
    function escHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    // ---- 時間帯別分析 ----
    // トランザクション単位に分割（各ブロックは日付行で始まる）
    function splitTransactions(content) {
        const lines  = content.split('\n');
        const blocks = [];
        let cur = null;
        for (const raw of lines) {
            const line = raw.trim();
            if (parseDateFromLine(line)) {
                if (cur) blocks.push(cur);
                const tm = line.match(/(\d{1,2}):(\d{2})/);
                const minutes = tm ? (parseInt(tm[1], 10) * 60 + parseInt(tm[2], 10)) : null;
                cur = { minutes: minutes, lines: [line] };
            } else if (cur) {
                cur.lines.push(line);
            }
        }
        if (cur) blocks.push(cur);
        return blocks;
    }

    function getBandMinutes() {
        const sel = document.getElementById('timeband-granularity');
        const v = sel ? parseInt(sel.value, 10) : 60;
        return (v && v > 0) ? v : 60;
    }

    function bandLabel(startMin, bandMinutes) {
        const pad = n => String(n).padStart(2, '0');
        const sh = Math.floor(startMin / 60), sm = startMin % 60;
        if (bandMinutes === 60 && sm === 0) return sh + '時台';
        const end = startMin + bandMinutes;
        return pad(sh) + ':' + pad(sm) + '–' + pad(Math.floor(end / 60)) + ':' + pad(end % 60);
    }

    // カテゴリ別の個数・金額を1バンドから取得
    function bandCatQtyAmt(band, cat) {
        const pb = band.categoryStats[cat];
        let q = 0, a = 0;
        if (pb) for (const p in pb) { q += pb[p]; a += Number(p) * pb[p]; }
        return { q: q, a: a };
    }

    // 既存パーサをトランザクション単位で再利用して時間帯別に集計
    // journals: [{ parser, filtered }]（レジごとの日付絞り込み済みジャーナル）。全レジを合算する
    function analyzeByTimeBand(journals, bandMinutes) {
        if (!journals || journals.length === 0) return { bands: [], categories: [] };

        const bandMap = {}; // startMin -> { count, categoryStats }
        const catSet  = new Set();

        for (const j of journals) for (const b of splitTransactions(j.filtered || '')) {
            const parser = j.parser;
            if (b.minutes == null) continue;
            const res = parser.parseJournalContent(b.lines.join('\n'));
            const cs  = res.categoryStats || res;

            let qty = 0, amt = 0;
            for (const cat in cs) for (const p in cs[cat]) { qty += cs[cat][p]; amt += Number(p) * cs[cat][p]; }

            const startMin = Math.floor(b.minutes / bandMinutes) * bandMinutes;
            if (!bandMap[startMin]) bandMap[startMin] = { count: 0, categoryStats: {} };
            const band = bandMap[startMin];

            for (const cat in cs) {
                catSet.add(cat);
                if (!band.categoryStats[cat]) band.categoryStats[cat] = {};
                for (const p in cs[cat]) {
                    band.categoryStats[cat][p] = (band.categoryStats[cat][p] || 0) + cs[cat][p];
                }
            }
            // 売上のある会計のみカウント（両替・入金なし解除は0なので除外される）
            if (qty !== 0 || amt !== 0) band.count++;
        }

        const categories = sortCategories([...catSet]);

        const bands = Object.keys(bandMap).map(Number).sort((a, b) => a - b)
            .filter(startMin => bandMap[startMin].count > 0) // 売上のない空バンド（両替のみ等）は除外
            .map(startMin => ({
                startMin:      startMin,
                label:         bandLabel(startMin, bandMinutes),
                count:         bandMap[startMin].count,
                categoryStats: bandMap[startMin].categoryStats,
            }));

        return { bands: bands, categories: categories };
    }

    // PC向け: 時間帯×カテゴリのマトリクス表（各セル「個数 / 金額」）
    function buildTimeBandMatrix(bands, categories) {
        const CCM = getCategoryClassMap();
        let head = '<th>時間帯</th><th class="amount">会計件数</th>';
        for (const c of categories) {
            head += `<th class="amount category-${escHtml(CCM[c] || '')}">${escHtml(c)}</th>`;
        }
        head += '<th class="amount">金額合計</th>';

        const totals = { count: 0, cat: {}, amt: 0 };
        let rows = '';
        for (const b of bands) {
            let bandAmt = 0, cells = '';
            for (const c of categories) {
                const { q, a } = bandCatQtyAmt(b, c);
                bandAmt += a;
                totals.cat[c] = totals.cat[c] || { q: 0, a: 0 };
                totals.cat[c].q += q; totals.cat[c].a += a;
                const qd = (c === 'パン') ? '—' : numFmt(q);
                cells += `<td class="amount">${(q !== 0 || a !== 0) ? qd + ' / ¥' + numFmt(a) : '—'}</td>`;
            }
            totals.count += b.count; totals.amt += bandAmt;
            rows += `<tr><td>${escHtml(b.label)}</td><td class="amount">${numFmt(b.count)}</td>${cells}<td class="amount">¥${numFmt(bandAmt)}</td></tr>`;
        }

        let tcells = '';
        for (const c of categories) {
            const t = totals.cat[c] || { q: 0, a: 0 };
            const qd = (c === 'パン') ? '—' : numFmt(t.q);
            tcells += `<td class="amount">${qd} / ¥${numFmt(t.a)}</td>`;
        }
        const totalRow = `<tr class="timeband-total"><td>合計</td><td class="amount">${numFmt(totals.count)}</td>${tcells}<td class="amount">¥${numFmt(totals.amt)}</td></tr>`;

        return `<div class="timeband-matrix-wrap">
            <table class="timeband-matrix">
                <thead><tr>${head}</tr></thead>
                <tbody>${rows}${totalRow}</tbody>
            </table>
            <p class="timeband-legend">各カテゴリのセル：個数 / 金額</p>
        </div>`;
    }

    // SP向け: 時間帯ごとのミニ表
    function buildTimeBandCards(bands, categories) {
        const CCM = getCategoryClassMap();
        let html = '<div class="timeband-cards">';
        for (const b of bands) {
            let body = '', bandAmt = 0;
            for (const c of categories) {
                const { q, a } = bandCatQtyAmt(b, c);
                if (q === 0 && a === 0) continue;
                bandAmt += a;
                const qd = (c === 'パン') ? '—' : numFmt(q);
                body += `<tr class="category-${escHtml(CCM[c] || '')}"><td>${escHtml(c)}</td><td class="amount">${qd}</td><td class="amount">¥${numFmt(a)}</td></tr>`;
            }
            html += `<div class="timeband-card">
                <div class="timeband-card-head">${escHtml(b.label)}　会計${numFmt(b.count)}件　¥${numFmt(bandAmt)}</div>
                <table class="timeband-card-table">
                    <thead><tr><th>分類</th><th class="amount">個数</th><th class="amount">金額</th></tr></thead>
                    <tbody>${body || '<tr><td colspan="3">—</td></tr>'}</tbody>
                </table>
            </div>`;
        }
        return html + '</div>';
    }

    function renderTimeBand(journals) {
        const section   = document.getElementById('timeband-section');
        const container = document.getElementById('timeband-tables');
        if (!section || !container) return;

        if (!journals || journals.length === 0) { section.style.display = 'none'; return; }

        const { bands, categories } = analyzeByTimeBand(journals, getBandMinutes());
        if (bands.length === 0) { section.style.display = 'none'; return; }

        section.style.display = '';
        container.innerHTML = buildTimeBandMatrix(bands, categories) + buildTimeBandCards(bands, categories);
    }

    // ---- 金額別（全部門横断）----
    // パンは単価ではなく合計額で登録されるため、集計結果の販売数と同様に除外する
    const PRICE_BREAKDOWN_EXCLUDE = ['パン'];

    function buildPriceBreakdown(analysisResult, sortedCategories) {
        const map = new Map();
        for (const category of sortedCategories) {
            if (PRICE_BREAKDOWN_EXCLUDE.includes(category)) continue;
            for (const [p, count] of Object.entries(analysisResult[category])) {
                if (count === 0) continue;
                const price = Number(p);
                if (!map.has(price)) map.set(price, { price, count: 0, parts: [] });
                const row = map.get(price);
                row.count += count;
                row.parts.push({ category, count });
            }
        }
        return Array.from(map.values())
            .filter(r => r.count !== 0)
            .sort((a, b) => b.price - a.price)
            .map(r => Object.assign(r, { subtotal: r.price * r.count }));
    }
    window.SalesPriceBreakdown = { build: buildPriceBreakdown, exclude: PRICE_BREAKDOWN_EXCLUDE };

    // ---- 結果テーブル描画 ----
    // ---- レジ別の内訳表（複数レジを合算したときだけ表示）----
    // 各セル「個数 / 金額」。パンは単価で登録されないので個数は出さない
    function buildRegisterBreakdown(perRegister, sortedCategories, CATEGORY_CLASS_MAP) {
        const cell = (cat, q, a) => (q !== 0 || a !== 0)
            ? (cat === 'パン' ? '—' : numFmt(q)) + ' / ¥' + numFmt(a)
            : '—';
        const sumCat = (stats, cat) => {
            let q = 0, a = 0;
            for (const [p, c] of Object.entries(stats[cat] || {})) { q += c; a += Number(p) * c; }
            return { q: q, a: a };
        };

        const head = '<th>カテゴリ</th>' + perRegister.map(r => `<th class="register-col">${escHtml(r.name)}</th>`).join('') +
                     '<th class="register-col">合計</th>';
        let rows = '';
        const regTotals = perRegister.map(() => ({ q: 0, a: 0 }));
        const all       = { q: 0, a: 0 };
        for (const cat of sortedCategories) {
            let cq = 0, ca = 0, cells = '';
            perRegister.forEach((r, i) => {
                const { q, a } = sumCat(r.categoryStats, cat);
                cq += q; ca += a;
                regTotals[i].q += q; regTotals[i].a += a;
                cells += `<td class="amount">${cell(cat, q, a)}</td>`;
            });
            if (cq === 0 && ca === 0 && cat !== 'パン') continue;
            all.q += cq; all.a += ca;
            const cls = CATEGORY_CLASS_MAP[cat] || '';
            rows += `<tr class="category-${escHtml(cls)}"><td>${escHtml(cat)}</td>${cells}<td class="amount">${cell(cat, cq, ca)}</td></tr>`;
        }
        rows += '<tr class="timeband-total"><td>合計</td>' +
            regTotals.map(t => `<td class="amount">${numFmt(t.q)} / ¥${numFmt(t.a)}</td>`).join('') +
            `<td class="amount">${numFmt(all.q)} / ¥${numFmt(all.a)}</td></tr>`;

        const payRow = (label, key) => {
            let sum = 0, cells = '';
            for (const r of perRegister) {
                const v = r.paymentStats ? r.paymentStats[key] : 0;
                sum += v;
                cells += `<td class="amount">¥${numFmt(v)}</td>`;
            }
            return `<tr class="register-payment"><td>${escHtml(label)}</td>${cells}<td class="amount">¥${numFmt(sum)}</td></tr>`;
        };
        rows += payRow('現金', 'cash');
        rows += payRow(getCreditLabel(), 'credit');

        return `<h3 class="register-heading" style="margin-top:40px;">レジ別</h3>
            <div class="register-matrix-wrap">
                <table class="timeband-matrix register-matrix">
                    <thead><tr>${head}</tr></thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
            <p class="timeband-legend register-heading">各カテゴリのセル：個数 / 金額</p>`;
    }

    function renderResults(analysisResult, paymentStats, cancelledWithPayment, everRegistered, startDate, endDate, filteredContent, endExplicit, perRegister) {
        perRegister = perRegister || [];
        const multi = perRegister.length > 1;
        const CATEGORY_CLASS_MAP = getCategoryClassMap();
        const CATEGORY_ORDER     = getCategoryOrder();

        // タイトル: 同じ日付なら1日だけ表示
        let titleText = '分析結果';
        if (startDate) {
            if (!endExplicit || startDate === endDate) {
                titleText += ' (' + startDate + ')';
            } else {
                titleText += ' (' + startDate + ' 〜 ' + endDate + ')';
            }
        }
        resultTitle.textContent = titleText;

        const regLabel = perRegister.length > 0
            ? perRegister.map(r => r.name).join('・') + (multi ? ' の合算' : '')
            : null;

        const regIndicator = document.getElementById('reg-indicator');
        if (regIndicator) {
            regIndicator.textContent = regLabel || '';
            regIndicator.style.display = regLabel ? '' : 'none';
        }

        // 出力用にデータを保持
        window.SalesExportData.analysisResult        = analysisResult;
        window.SalesExportData.paymentStats          = paymentStats;
        window.SalesExportData.cancelledWithPayment  = cancelledWithPayment;
        window.SalesExportData.filteredContent       = filteredContent;
        window.SalesExportData.startDate             = startDate;
        window.SalesExportData.endDate               = endDate;
        window.SalesExportData.regLabel              = regLabel;
        window.SalesExportData.categoryOrder         = getCategoryOrder();
        window.SalesExportData.creditLabel           = getCreditLabel();
        window.SalesExportData.registers             = multi ? perRegister.map(r => ({
            name: r.name, categoryStats: r.categoryStats, paymentStats: r.paymentStats,
            creditLabel: r.parser.CREDIT_LABEL || 'クレジット',
        })) : null;

        if (!analysisResult || Object.keys(analysisResult).length === 0) {
            resultTables.innerHTML = '<p>指定された期間のデータがありません。</p>';
        } else {
            const sortedCategories = sortCategories(Object.keys(analysisResult));

            // 集計テーブル
            let totalQty    = 0;
            let totalAmount = 0;
            let summaryRows = '';

            for (const category of sortedCategories) {
                const priceBreakdown = analysisResult[category];
                let catQty    = 0;
                let catAmount = 0;

                for (const [price, count] of Object.entries(priceBreakdown)) {
                    if (count === 0) continue;
                    catQty    += count;
                    catAmount += Number(price) * count;
                }

                const isBread = category === 'パン';

                // パン以外は0件をスキップ
                if (!isBread && catQty === 0) continue;

                totalQty    += catQty;
                totalAmount += catAmount;
                const cls = CATEGORY_CLASS_MAP[category] || '';

                // パンは件数セルを非表示（—表示）、他は通常表示
                const qtyCell = isBread
                    ? `<td class="amount">—</td>`
                    : `<td class="amount">${numFmt(catQty)}</td>`;

                summaryRows += `<tr class="category-${escHtml(cls)}">
                    <td>${escHtml(category)}</td>
                    ${qtyCell}
                    <td class="amount">${numFmt(catAmount)}</td>
                </tr>`;
            }

            // パンがデータに存在しない場合、一度でも登録されていれば行を表示
            if (!sortedCategories.includes('パン')) {
                const wasEverRegistered = !everRegistered || everRegistered.has('パン');
                if (wasEverRegistered) {
                    const cls = CATEGORY_CLASS_MAP['パン'] || '';
                    summaryRows += `<tr class="category-${escHtml(cls)}">
                        <td>パン</td>
                        <td class="amount">—</td>
                        <td class="amount">0</td>
                    </tr>`;
                }
            }

            summaryRows += `<tr style="font-weight:bold;background-color:#f0f0f0;">
                <td>合計</td>
                <td class="amount">${numFmt(totalQty)}</td>
                <td class="amount">${numFmt(totalAmount)}</td>
            </tr>`;

            // 支払方法行
            if (paymentStats) {
                summaryRows += `<tr style="background-color:#e8f4fd;">
                    <td>—</td>
                    <td class="amount">現金</td>
                    <td class="amount">${numFmt(paymentStats.cash)}</td>
                </tr>`;
                summaryRows += `<tr style="background-color:#e8f4fd;">
                    <td>—</td>
                    <td class="amount">${escHtml(getCreditLabel())}</td>
                    <td class="amount">${numFmt(paymentStats.credit)}</td>
                </tr>`;
            }

            // 明細テーブル
            let detailRows = '';
            for (const category of sortedCategories) {
                const priceBreakdown = analysisResult[category];
                const sortedPrices   = Object.keys(priceBreakdown)
                    .map(Number)
                    .sort((a, b) => b - a);

                for (const price of sortedPrices) {
                    const count = priceBreakdown[price];
                    if (count === 0) continue;
                    const subtotal = price * count;
                    const cls = CATEGORY_CLASS_MAP[category] || '';
                    detailRows += `<tr class="category-${escHtml(cls)}">
                        <td>${escHtml(category)}</td>
                        <td class="amount">${numFmt(price)}</td>
                        <td>${numFmt(count)}</td>
                        <td class="amount">${numFmt(subtotal)}</td>
                    </tr>`;
                }
            }

            // 金額別テーブル（全部門横断）
            const priceRows = buildPriceBreakdown(analysisResult, sortedCategories);
            let priceRowsHtml = '';
            let priceTotalQty = 0, priceTotalAmount = 0;
            for (const r of priceRows) {
                priceTotalQty    += r.count;
                priceTotalAmount += r.subtotal;
                const parts = r.parts.map(pt => `${escHtml(pt.category)} ${numFmt(pt.count)}`).join(' / ');
                priceRowsHtml += `<tr>
                        <td class="amount">${numFmt(r.price)}</td>
                        <td class="amount">${numFmt(r.count)}</td>
                        <td class="amount">${numFmt(r.subtotal)}</td>
                        <td>${parts}</td>
                    </tr>`;
            }
            priceRowsHtml += `<tr style="font-weight:bold;background-color:#f0f0f0;">
                    <td>合計</td>
                    <td class="amount">${numFmt(priceTotalQty)}</td>
                    <td class="amount">${numFmt(priceTotalAmount)}</td>
                    <td></td>
                </tr>`;
            const excluded = sortedCategories.filter(c => PRICE_BREAKDOWN_EXCLUDE.includes(c));
            const priceNote = excluded.length > 0
                ? `<p class="price-note">${excluded.map(escHtml).join('・')}は単価ではなく合計額で登録されるため含みません。</p>`
                : '';

            resultTables.innerHTML = `
                <h3 class="summary-heading" style="margin-top:40px;">集計結果</h3>
                <table class="summaryTable">
                    <thead>
                        <tr>
                            <th>カテゴリ</th>
                            <th class="amount">販売数合計</th>
                            <th class="amount">販売額合計</th>
                        </tr>
                    </thead>
                    <tbody>${summaryRows}</tbody>
                </table>
                ${multi ? buildRegisterBreakdown(perRegister, sortedCategories, CATEGORY_CLASS_MAP) : ''}

                <h3 class="detail-heading" style="margin-top:40px;">詳細</h3>
                <table class="detailTable">
                    <thead>
                        <tr>
                            <th>カテゴリ</th>
                            <th>金額</th>
                            <th>販売数</th>
                            <th class="amount">小計</th>
                        </tr>
                    </thead>
                    <tbody>${detailRows}</tbody>
                </table>

                <h3 class="price-heading" style="margin-top:40px;">金額別（全部門）</h3>
                <table class="priceTable">
                    <thead>
                        <tr>
                            <th class="amount">金額</th>
                            <th class="amount">販売数</th>
                            <th class="amount">小計</th>
                            <th>内訳（部門 個数）</th>
                        </tr>
                    </thead>
                    <tbody>${priceRowsHtml}</tbody>
                </table>
                <div class="price-heading">${priceNote}</div>
            `;
        }

        // 一部入金後解除の警告
        const warningContainer = document.getElementById('cancelled-payment-warning');
        if (warningContainer) {
            if (cancelledWithPayment && cancelledWithPayment.length > 0) {
                let rows = cancelledWithPayment.map(tx =>
                    `<tr>
                        ${multi ? `<td>${escHtml(tx.register || '')}</td>` : ''}
                        <td>${escHtml(tx.date || '')}</td>
                        <td>#${escHtml(tx.txNo || '')}</td>
                        <td class="amount">${numFmt(tx.payment)}</td>
                        <td>${formatCancelledItems(tx.items)}</td>
                        <td>${formatCorrection(tx.correction)}</td>
                    </tr>`
                ).join('');
                warningContainer.innerHTML = `
                    <div class="cancelled-payment-warning${multi ? ' with-register' : ''}">
                        <p class="warning-title"><i class="fa-solid fa-triangle-exclamation"></i> 一部入金後に解除された会計があります</p>
                        <p class="warning-desc">以下の会計は残額自動補填によりレジ日計に売上・入金として計上されています。同じ日のそれ以降に同じ分類・単価の打ち消し（XE-A207 は戻品、XE-A147 は取引後訂正）があれば「訂正」欄に表示します（自動判定のため目安です）。訂正がない会計は二重計上の可能性があるので確認してください。</p>
                        <table class="warning-table">
                            <thead><tr>${multi ? '<th>レジ</th>' : ''}<th>日付</th><th>No.</th><th class="amount">金額</th><th>内訳（分類・単価・個数）</th><th>訂正</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>`;
                warningContainer.style.display = '';

                // ポップアップ表示
                showWarningPopup(cancelledWithPayment, multi);
            } else {
                warningContainer.innerHTML = '';
                warningContainer.style.display = 'none';
            }
        }

        // 時間帯別分析
        window.SalesExportData.timebandJournals = perRegister;
        renderTimeBand(perRegister);

        // ジャーナル表示
        if (filteredContent) {
            journalPre.textContent = filteredContent;
            journalDisplayContainer.style.display = '';
        } else {
            journalDisplayContainer.style.display = 'none';
        }

        // 表示切り替え
        uploadFormSection.classList.add('hidden');
        resultSection.classList.add('visible');

        // データがある場合のみrerunパネルを閉じる
        if (analysisResult && Object.keys(analysisResult).length > 0) {
            rerunDatePanel.classList.remove('visible');
            rerunToggleButton.setAttribute('aria-expanded', 'false');
        }
        journalContent.classList.remove('visible');
        journalToggleButton.setAttribute('aria-expanded', 'false');

        // rerunパネルの日付・チェックボックスを同期
        if (startDate) setDateInputs('rerun_start', startDate);
        const rerunCb  = document.getElementById('rerun-end-date-enable');
        const rerunSel = document.getElementById('rerun-end-date-selector');
        if (rerunCb)  rerunCb.checked = endExplicit;
        if (rerunSel) rerunSel.classList.toggle('disabled', !endExplicit);
        setDateInputs('rerun_end', endExplicit ? endDate : startDate);
    }

    // ---- 分析実行 ----
    // journals: [{ name, kind, parser, content }]。レジごとに解析してから合算する
    // （取引番号や訂正ヒントはレジの中でしか意味を持たないため、ジャーナルはつながない）
    function runAnalysis(journals, startDate, endDate, endExplicit) {
        currentJournals = journals;
        lastRun         = { startDate: startDate, endDate: endDate, endExplicit: endExplicit };
        currentView     = buildView(journals);
        window.SalesPage = journals[0].parser; // 単体のパーサを参照する旧コード向け
        if (journals.length === 1) setJournalCache(journals[0].content, journals[0].name);

        const categoryStats  = {};
        const paymentStats   = { cash: 0, credit: 0 };
        const cancelled      = [];
        const everRegistered = new Set();

        const perRegister = journals.map(function (j) {
            const parsed = j.parser.parseJournalContent(j.content, startDate, endDate);
            const r = {
                name:           j.name,
                parser:         j.parser,
                categoryStats:  parsed.categoryStats || parsed,
                paymentStats:   parsed.paymentStats  || { cash: 0, credit: 0 },
                filtered:       filterJournalByDate(j.content, startDate, endDate),
            };
            for (const cat in r.categoryStats) {
                if (!categoryStats[cat]) categoryStats[cat] = {};
                for (const p in r.categoryStats[cat]) {
                    categoryStats[cat][p] = (categoryStats[cat][p] || 0) + r.categoryStats[cat][p];
                }
            }
            paymentStats.cash   += r.paymentStats.cash;
            paymentStats.credit += r.paymentStats.credit;
            for (const tx of parsed.cancelledWithPayment || []) cancelled.push(Object.assign({ register: j.name }, tx));
            for (const c of parsed.everRegistered || []) everRegistered.add(c);
            return r;
        });

        const filtered = perRegister.length === 1
            ? perRegister[0].filtered
            : perRegister.map(r => '===== ' + r.name + ' =====\n' + r.filtered).join('\n\n');

        renderResults(categoryStats, paymentStats, cancelled, everRegistered, startDate, endDate, filtered, endExplicit, perRegister);
    }

    // ---- ファイル読み込み ----
    function readFileAsArrayBuffer(file) {
        return new Promise(function (resolve, reject) {
            const reader = new FileReader();
            reader.onload  = function (e) { resolve(e.target.result); };
            reader.onerror = function () { reject(reader.error); };
            reader.readAsArrayBuffer(file);
        });
    }

    function analyzeRegisters(startDate, endDate, endExplicit) {
        const names    = registerNames(registers);
        const journals = registers.map((r, i) => ({
            name:    names[i],
            kind:    r.kind,
            parser:  parserOfKind(r.kind),
            content: mergeJournalContents(r.contents),
        }));
        clearJournalCache();
        runAnalysis(journals, startDate, endDate, endExplicit);
    }

    // ---- 読み込み対象の選別 ----
    // フォルダ指定時は EJ/日付-n/EJFILE.TXT だけを拾う。
    // EJPRINT（印刷用の写し）と Mac が作る ._ ファイルは除く。
    function isJournalPath(path) {
        const parts = path.split('/');
        const name  = parts[parts.length - 1];
        if (name.startsWith('._')) return false;
        if (name.toUpperCase() !== 'EJFILE.TXT') return false;
        return !parts.some(p => p.toUpperCase() === 'EJPRINT');
    }

    function isTxtFile(name) {
        return name.toLowerCase().endsWith('.txt') && !name.startsWith('._');
    }

    // フォルダ名の表示用: 選択したフォルダ（パスの先頭）
    function topFolderName(paths) {
        const tops = new Set(paths.map(p => p.split('/')[0]));
        return Array.from(tops).join(', ');
    }

    // ---- レジの追加 ----
    // 1回の選択（ファイル群・フォルダ）を1台のレジとして追加する。
    // 中身でメイン/サブを判定し、両方が含まれていれば（SHARP フォルダごと・混在選択）機種ごとに分ける。
    // 同じ機種の2台目は、別のSDカードとして改めて追加してもらう（中身からは区別できない）。
    function sourceLabel(items, isFolder, card) {
        if (!isFolder) {
            return items.length === 1
                ? 'ファイル: ' + items[0].path
                : 'ファイル: ' + items.length + '件' + (items.length <= 3 ? '（' + items.map(it => it.path).join(', ') + '）' : '');
        }
        return 'フォルダ: ' + (card || topFolderName(items.map(it => it.path))) +
               '（EJFILE.TXT ' + items.length + '件）';
    }

    // ---- SDカード1枚分の単位に分ける ----
    // 147 は2台とも同じ構成（ECRXXX15/EJ/日付-n）なので、パスの「…/ECRXXX15」までを1枚とみなす。
    // 機種フォルダが無いパスは「…/EJ」まで、それも無ければまとめて1つにする。
    function cardOfPath(path) {
        const parts = path.split('/');
        let i = parts.findIndex(p => MODEL_FOLDERS.some(mf => mf.folder === p.toUpperCase()));
        if (i === -1) i = parts.findIndex(p => p.toUpperCase() === 'EJ') - 1;
        return i >= 0 ? parts.slice(0, i + 1).join('/') : '';
    }

    // ---- 2台分が混ざっていないか ----
    // 1台のレジの取引番号は時刻順に増えていく（9999 の次は 0 に戻る）。
    // 2台分をつなぐと番号が2系統になり、何度も逆戻りする。中身では台を区別できないので警告だけ出す。
    function looksMixed(contents) {
        const nos = splitTransactionBlocks(mergeJournalContents(contents))
            .map(b => { const m = b.key.match(/ (\d+)$/); return m ? Number(m[1]) : null; })
            .filter(n => n !== null);
        let back = 0;
        for (let i = 1; i < nos.length; i++) {
            const wrap = nos[i - 1] >= 9000 && nos[i] < 1000;
            if (nos[i] < nos[i - 1] && !wrap) back++;
        }
        return back >= 3;
    }

    // items: [{ file, path }]
    function addRegisters(items, isFolder) {
        const job = Promise.all(items.map(it => readFileAsArrayBuffer(it.file))).then(function (buffers) {
            // 取引が1件もないファイル（書き込み直後の空ファイルなど）は判定から外す
            const loaded = buffers.map((buf, i) => ({ item: items[i], content: decodeFileContent(buf) }))
                .filter(x => /\d{4}年\s*\d{1,2}月\s*\d{1,2}日/.test(x.content));
            if (loaded.length === 0) {
                alert('ジャーナルのデータが見つかりませんでした。');
                return;
            }

            // SDカードごと → 機種ごとに分ける
            const cards = new Map();
            for (const x of loaded) {
                const card = isFolder ? cardOfPath(x.item.path) : '';
                if (!cards.has(card)) cards.set(card, []);
                cards.get(card).push(x);
            }

            let added = 0;
            const messages = [];
            for (const [card, list] of cards) {
                const folderKind = isFolder ? modelOfPath(card) : null;
                for (const kind of ['main', 'sub']) {
                    // 機種フォルダが分かるときはそれを正とする（207 のカードに 147 のファイルが紛れていた実例あり）
                    if (folderKind && folderKind !== kind) continue;
                    const ofKind = list.filter(x => kindOfContent(x.content) === kind);
                    if (ofKind.length === 0) continue;
                    // レジスタ番号ごとに分ける。番号の無い（000000 だけの）ファイルは、同じSDカードに番号付きが
                    // 1種類だけならそのレジのもの（設定変更前の分）とみなし、それ以外は番号なしの1台にまとめる
                    const byNo = new Map();
                    for (const x of ofKind) {
                        const no = regNoOfContent(x.content);
                        if (!byNo.has(no)) byNo.set(no, []);
                        byNo.get(no).push(x);
                    }
                    const numbered = [...byNo.keys()].filter(Boolean);
                    if (isFolder && byNo.has('') && numbered.length === 1) {
                        byNo.get(numbered[0]).unshift(...byNo.get(''));
                        byNo.delete('');
                    }
                  for (const [regNo, group] of byNo) {
                    const contents = group.map(x => x.content);
                    let source = sourceLabel(group.map(x => x.item), isFolder, card);
                    const stray = folderKind ? list.length - ofKind.length : 0;
                    if (stray > 0) source += '・機種の違うファイル' + stray + '件を除外';
                    const key = contents.slice().sort().join('\u0000');
                    if (registers.some(r => r.key === key)) {
                        messages.push('同じジャーナルがすでに追加されています（' + source + '）。');
                        continue;
                    }
                    const mixed = looksMixed(contents);
                    if (mixed) {
                        messages.push(source + ' は取引番号が2系統あり、同じ機種の2台分が混ざっている可能性があります。' +
                                      '1台として合算しますが、レジ別に見るときはSDカードごとに分けて追加してください。');
                    }
                    registers.push({ kind: kind, regNo: regNo, source: source, contents: contents, key: key, mixed: mixed });
                    added++;
                  }
                }
            }
            if (messages.length > 0) alert(messages.join('\n\n'));
            if (added > 0) {
                sortRegisters();
                clearJournalCache();
                renderRegisterList();
                reanalyzeIfShowingResults();
            }
        }).catch(function () {
            alert('ファイルの読み込みに失敗しました。');
        });
        pendingSelects = pendingSelects.then(() => job);
        return job;
    }

    // POS の番号順に並べる（POS2 → POS1 の順に追加しても POS1, POS2 と表示する）。
    // 番号の無い XE-A207 は POS1 扱い。番号の無い XE-A147 はどの POS か分からないので最後に、追加順のまま置く
    function sortRegisters() {
        const order = r => r.regNo ? Number(r.regNo) : (r.kind === 'main' ? 1 : Infinity);
        registers.sort((a, b) => order(a) - order(b)); // sort は安定なので同順位は追加順のまま
    }

    function removeRegister(index) {
        registers.splice(index, 1);
        clearJournalCache();
        renderRegisterList();
        if (resultSection.classList.contains('visible')) {
            if (registers.length === 0) doReset();
            else reanalyzeIfShowingResults();
        }
    }

    // 結果画面でレジを足し引きしたら、直近と同じ日付で集計しなおす
    function reanalyzeIfShowingResults() {
        if (!lastRun || !resultSection.classList.contains('visible') || registers.length === 0) return;
        analyzeRegisters(lastRun.startDate, lastRun.endDate, lastRun.endExplicit);
    }

    function renderRegisterList() {
        if (registers.length === 0) {
            fileNameDisplay.textContent = '';
            dropZoneText.classList.remove('hidden');
        } else {
            dropZoneText.classList.add('hidden');
            fileNameDisplay.innerHTML = '<i class="fa-solid fa-plus"></i> 別のレジを追加';
        }
        // アップロード画面と結果画面の両方に同じ一覧を出す
        [registerList, resultRegisterList].forEach(fillRegisterList);
    }

    function fillRegisterList(container) {
        if (!container) return;
        if (registers.length === 0) {
            container.innerHTML = '';
            container.style.display = 'none';
            return;
        }
        const names = registerNames(registers);
        container.innerHTML =
            '<span class="register-list-title">分析するレジ（' + registers.length + '台' +
            (registers.length > 1 ? '・合算して集計' : '') + '）</span>' +
            '<ul>' + registers.map((r, i) =>
                `<li><span class="register-name">${escHtml(names[i])}</span>` +
                `<span class="register-source">${escHtml(r.source)}</span>` +
                (r.mixed ? '<span class="register-mixed">2台分が混ざっている可能性</span>' : '') +
                `<button type="button" class="register-remove" data-index="${i}" aria-label="${escHtml(names[i])}を外す">` +
                '<i class="fa-solid fa-xmark"></i></button></li>'
            ).join('') + '</ul>';
        container.style.display = '';
        container.querySelectorAll('.register-remove').forEach(function (btn) {
            btn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                removeRegister(Number(btn.dataset.index));
            });
        });
    }

    function selectFiles(files) {
        const txtFiles = files.filter(f => isTxtFile(f.name));
        if (txtFiles.length === 0) {
            alert('.txtファイルのみアップロード可能です。');
            return;
        }
        addRegisters(txtFiles.map(f => ({ file: f, path: f.name })), false);
    }

    // SDカードの機種フォルダ: ECRXXX10 = メイン (XE-A207)、ECRXXX15 = サブ (XE-A147)
    const MODEL_FOLDERS = [
        { key: 'main', folder: 'ECRXXX10', label: 'XE-A207' },
        { key: 'sub',  folder: 'ECRXXX15', label: 'XE-A147' },
    ];

    function modelOfPath(path) {
        const parts = path.toUpperCase().split('/');
        const m = MODEL_FOLDERS.find(mf => parts.includes(mf.folder));
        return m ? m.key : null;
    }

    // items: [{ file, path }]（path はフォルダからの相対パス）
    function selectFolderItems(items) {
        const journals = items.filter(it => isJournalPath(it.path));
        if (journals.length === 0) {
            alert('フォルダ内に EJFILE.TXT が見つかりません。SDカードの SHARP / ECRXXX10 / ECRXXX15 フォルダを選択してください。');
            return;
        }
        addRegisters(journals, true);
    }

    // ---- ドロップされたフォルダの展開 ----
    function readAllEntries(dirReader) {
        return new Promise(function (resolve, reject) {
            const all = [];
            (function next() {
                dirReader.readEntries(function (entries) {
                    if (entries.length === 0) { resolve(all); return; }
                    all.push(...entries);
                    next();
                }, reject);
            })();
        });
    }

    function collectFromEntry(entry) {
        if (entry.isFile) {
            return new Promise(function (resolve, reject) {
                entry.file(f => resolve([{ file: f, path: entry.fullPath.replace(/^\//, '') }]), reject);
            });
        }
        if (entry.isDirectory) {
            return readAllEntries(entry.createReader())
                .then(entries => Promise.all(entries.map(collectFromEntry)))
                .then(lists => [].concat(...lists));
        }
        return Promise.resolve([]);
    }

    // ---- エラー表示 ----
    function hideError() {
        if (errorMessage) errorMessage.style.display = 'none';
    }

    // ---- 解除会計の内訳（分類・単価・個数）を整形 ----
    // ---- 解除会計の訂正ヒント（同じ日の戻品・取引後訂正）を整形 ----
    function formatCorrection(c) {
        if (!c) return '—';
        const refs = c.returns.map(r =>
            `#${escHtml(r.txNo || '')} ${escHtml(r.kind || '戻品')} -${numFmt(r.amount)}`).join('<br>');
        if (c.status === 'full')    return `<span class="correction-full">訂正済みの可能性</span><br>${refs}`;
        if (c.status === 'partial') return `<span class="correction-partial">一部のみ訂正あり（¥${numFmt(c.covered)} / ¥${numFmt(c.need)}）</span><br>${refs}`;
        return '<span class="correction-none">訂正なし（同じ日に該当する打ち消しなし）</span>';
    }

    function formatCancelledItems(items) {
        if (!items || items.length === 0) return '—';
        return items.map(it =>
            `${escHtml(it.category)} ¥${numFmt(it.unitPrice)} × ${numFmt(it.qty)}個`
        ).join('<br>');
    }

    // ---- 一部入金後解除の警告ポップアップ ----
    function showWarningPopup(cancelledList, multi) {
        const modal = document.getElementById('warning-popup-modal');
        const body  = document.getElementById('warning-popup-body');
        if (!modal || !body) return;

        let rows = cancelledList.map(tx =>
            `<tr>
                ${multi ? `<td>${escHtml(tx.register || '')}</td>` : ''}
                <td>${escHtml(tx.date || '')}</td>
                <td>#${escHtml(tx.txNo || '')}</td>
                <td class="amount">${numFmt(tx.payment)}</td>
                <td>${formatCancelledItems(tx.items)}</td>
                        <td>${formatCorrection(tx.correction)}</td>
            </tr>`
        ).join('');

        body.innerHTML = `
            <p class="warning-desc">以下の会計は残額自動補填によりレジ日計に売上・入金として計上されています。同じ日のそれ以降に同じ分類・単価の打ち消し（XE-A207 は戻品、XE-A147 は取引後訂正）があれば「訂正」欄に表示します（自動判定のため目安です）。訂正がない会計は二重計上の可能性があるので確認してください。</p>
            <table class="warning-table${multi ? ' with-register' : ''}">
                <thead><tr>${multi ? '<th>レジ</th>' : ''}<th>日付</th><th>No.</th><th class="amount">金額</th><th>内訳（分類・単価・個数）</th><th>訂正</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>`;

        modal.classList.add('visible');
        modal.setAttribute('aria-hidden', 'false');
    }

    // ---- ドロップゾーン ----
    if (dropZone) {
        dropZone.addEventListener('click', function (e) {
            e.preventDefault();
            fileInput.click();
        });
        dropZone.addEventListener('touchend', function (e) {
            e.preventDefault();
            fileInput.click();
        });
        dropZone.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInput.click();
            }
        });
        dropZone.addEventListener('dragover', function (e) {
            e.preventDefault();
            e.stopPropagation();
            dropZone.classList.add('dragover');
        });
        dropZone.addEventListener('dragleave', function (e) {
            e.preventDefault();
            e.stopPropagation();
            dropZone.classList.remove('dragover');
        });
        dropZone.addEventListener('drop', function (e) {
            e.preventDefault();
            e.stopPropagation();
            dropZone.classList.remove('dragover');
            handleDrop(e);
        });
    }

    function handleDrop(e) {
        // フォルダが含まれていれば中を辿る（エントリはイベント中に取得する必要がある）
        const entries = Array.from(e.dataTransfer.items || [])
            .map(it => it.webkitGetAsEntry ? it.webkitGetAsEntry() : null)
            .filter(Boolean);
        if (entries.some(en => en.isDirectory)) {
            Promise.all(entries.map(collectFromEntry))
                .then(lists => selectFolderItems([].concat(...lists)))
                .catch(() => alert('フォルダの読み込みに失敗しました。'));
            return;
        }

        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) selectFiles(files);
    }

    // ---- 結果画面からのレジ追加 ----
    if (resultRegisters) {
        const addFolder = document.getElementById('result-add-folder');
        const addFile   = document.getElementById('result-add-file');
        if (addFolder && folderInput) addFolder.addEventListener('click', function (e) { e.preventDefault(); folderInput.click(); });
        if (addFile && fileInput)     addFile.addEventListener('click',   function (e) { e.preventDefault(); fileInput.click(); });
        resultRegisters.addEventListener('dragover', function (e) {
            e.preventDefault();
            resultRegisters.classList.add('dragover');
        });
        resultRegisters.addEventListener('dragleave', function () {
            resultRegisters.classList.remove('dragover');
        });
        resultRegisters.addEventListener('drop', function (e) {
            e.preventDefault();
            resultRegisters.classList.remove('dragover');
            handleDrop(e);
        });
    }

    if (fileInput) {
        fileInput.addEventListener('change', function () {
            if (fileInput.files.length > 0) selectFiles(Array.from(fileInput.files));
            fileInput.value = '';
        });
    }

    if (folderButton && folderInput) {
        folderButton.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            folderInput.click();
        });
        folderInput.addEventListener('change', function () {
            const files = Array.from(folderInput.files);
            selectFolderItems(files.map(f => ({ file: f, path: f.webkitRelativePath || f.name })));
            folderInput.value = '';
        });
    }

    // ---- 分析実行ボタン ----
    if (runButton) {
        runButton.addEventListener('click', function () {
            const startDate   = getDateString('start');
            const endExplicit = isEndDateExplicit('end');
            const endDate     = getEndDateString('start', 'end');

            if (startDate && endDate && endDate < startDate) {
                alert('日付の入力が不正です');
                return;
            }

            document.activeElement.blur();
            pendingSelects.then(function () {
                if (registers.length === 0) {
                    alert('ファイルが選択されていません。');
                    return;
                }
                if (!endExplicit) setDateInputs('end', startDate);
                analyzeRegisters(startDate, endDate, endExplicit);
            });
        });
    }

    // ---- 再計算ボタン ----
    if (rerunButton) {
        rerunButton.addEventListener('click', function () {
            // 何か月分も読み込むと localStorage に入りきらないので、メモリー上の内容を優先する
            let journals = currentJournals;
            if (!journals) {
                const cache = getJournalCache();
                if (cache.content) {
                    const kind = kindOfContent(cache.content);
                    journals = [{ name: registerNames([{ kind: kind }])[0], kind: kind, parser: parserOfKind(kind), content: cache.content }];
                }
            }
            if (!journals) {
                alert('保持されたファイル情報がありません。再度ファイルをアップロードしてください。');
                return;
            }
            const startDate   = getDateString('rerun_start');
            const endExplicit = isEndDateExplicit('rerun_end');
            const endDate     = getEndDateString('rerun_start', 'rerun_end');

            if (startDate && endDate && endDate < startDate) {
                alert('日付の入力が不正です');
                return;
            }

            rerunToggleButton.setAttribute('aria-expanded', 'false');
            rerunDatePanel.classList.remove('visible');

            runAnalysis(journals, startDate, endDate, endExplicit);

            if (startDate) setDateInputs('start', startDate);
            if (endExplicit && endDate) setDateInputs('end', endDate);
            if (!endExplicit) setDateInputs('rerun_end', startDate);
        });
    }

    // ---- 日付変更パネルトグル ----
    if (rerunToggleButton && rerunDatePanel) {
        rerunToggleButton.addEventListener('click', function () {
            const isVisible = rerunDatePanel.classList.contains('visible');
            rerunDatePanel.classList.toggle('visible');
            rerunToggleButton.setAttribute('aria-expanded', isVisible ? 'false' : 'true');
        });
    }

    // ---- ジャーナル表示トグル ----
    if (journalToggleButton && journalContent) {
        journalToggleButton.addEventListener('click', function () {
            const isVisible = journalContent.classList.contains('visible');
            journalContent.classList.toggle('visible');
            journalToggleButton.setAttribute('aria-expanded', isVisible ? 'false' : 'true');
        });
    }

    // ---- リセットボタン ----
    // 読み込んだレジが2台以上あるときは、まとめて消える前に確認する
    function confirmReset() {
        if (registers.length >= 2 &&
            !confirm('読み込んだ ' + registers.length + ' 台のレジをすべて外して、最初の画面に戻りますか？')) return;
        doReset();
    }

    function doReset() {
        uploadFormSection.classList.remove('hidden');
        resultSection.classList.remove('visible');

        fileInput.value = '';
        if (folderInput) folderInput.value = '';
        registers = [];
        renderRegisterList();
        clearJournalCache();
        hideError();

        // 終了日チェックボックスをリセット
        ['end-date-enable', 'rerun-end-date-enable'].forEach(function (id) {
            const cb = document.getElementById(id);
            if (cb) {
                cb.checked = false;
                cb.dispatchEvent(new Event('change'));
            }
        });
    }

    if (resetButton) resetButton.addEventListener('click', confirmReset);
    const resultReset = document.getElementById('result-reset');
    if (resultReset) resultReset.addEventListener('click', confirmReset);

    // ---- 当日の日付を初期値にセット ----
    const today  = new Date();
    const todayY = today.getFullYear();
    const todayM = today.getMonth() + 1;
    const todayD = today.getDate();

    for (const prefix of ['start', 'end', 'rerun_start', 'rerun_end']) {
        document.getElementById(prefix + '_year_input').value  = todayY;
        document.getElementById(prefix + '_month_input').value = todayM;
        document.getElementById(prefix + '_day_input').value   = todayD;
    }

    // ---- 警告ポップアップ ----
    const warningPopupModal = document.getElementById('warning-popup-modal');
    const warningPopupClose = document.getElementById('warning-popup-close');

    if (warningPopupClose) {
        warningPopupClose.addEventListener('click', function () {
            warningPopupModal.classList.remove('visible');
            warningPopupModal.setAttribute('aria-hidden', 'true');
        });
    }
    if (warningPopupModal) {
        warningPopupModal.addEventListener('click', function (e) {
            if (e.target === warningPopupModal) {
                warningPopupModal.classList.remove('visible');
                warningPopupModal.setAttribute('aria-hidden', 'true');
            }
        });
    }

    // ---- 時間帯別分析: 区切り変更で再描画 ----
    const timebandGranularity = document.getElementById('timeband-granularity');
    if (timebandGranularity) {
        timebandGranularity.addEventListener('change', function () {
            renderTimeBand(window.SalesExportData.timebandJournals);
        });
    }

    // ---- ヘルプモーダル ----
    const helpButton = document.getElementById('help-button');
    const helpModal  = document.getElementById('help-modal');
    const helpClose  = document.getElementById('help-close');

    if (helpButton && helpModal) {
        helpButton.addEventListener('click', function () {
            helpModal.classList.add('visible');
            helpModal.setAttribute('aria-hidden', 'false');
        });
        helpClose.addEventListener('click', function () {
            helpModal.classList.remove('visible');
            helpModal.setAttribute('aria-hidden', 'true');
        });
        helpModal.addEventListener('click', function (e) {
            if (e.target === helpModal) {
                helpModal.classList.remove('visible');
                helpModal.setAttribute('aria-hidden', 'true');
            }
        });
    }

    // ---- 初期状態 ----
    resultSection.classList.remove('visible');
    uploadFormSection.classList.remove('hidden');
});