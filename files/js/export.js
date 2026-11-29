// ======================================================
// export.js - EJジャーナル分析 出力処理
// TXT / PDF / Excel (xlsx) の3形式に対応
// window.SalesExportData を参照して出力する
// ======================================================

document.addEventListener('DOMContentLoaded', function () {

    const exportButton       = document.getElementById('export-button');
    const exportJournalLabel = document.getElementById('export-journal-label');
    const exportJournalCheck = document.getElementById('export-journal');
    const exportDetailCheck  = document.getElementById('export-detail');

    // ---- 形式選択によるジャーナルチェックの有効/無効切り替え ----
    document.querySelectorAll('input[name="export-format"]').forEach(function (radio) {
        radio.addEventListener('change', function () {
            const isXlsx = radio.value === 'xlsx';
            exportJournalCheck.disabled = !isXlsx;
            if (!isXlsx) exportJournalCheck.checked = false;
            exportJournalLabel.classList.toggle('enabled', isXlsx);
        });
    });

    // ---- ユーティリティ ----
    function numFmt(n) {
        return Number(n).toLocaleString('ja-JP');
    }

    function getFormat() {
        return document.querySelector('input[name="export-format"]:checked').value;
    }

    function includeDetail() {
        return exportDetailCheck.checked;
    }

    function includeJournal() {
        return exportJournalCheck.checked && !exportJournalCheck.disabled;
    }

    // 複数レジの合算では、分類順と信用売りの行名を sales.js が SalesExportData に置く
    function creditLabel() {
        const d = window.SalesExportData;
        if (d && d.creditLabel) return d.creditLabel;
        return (window.SalesPage && window.SalesPage.CREDIT_LABEL) || 'クレジット';
    }

    function getFilenameBase() {
        const d = window.SalesExportData;
        const parts = ['sales-ej'];
        if (d.startDate) parts.push(d.startDate);
        if (d.endDate && d.endDate !== d.startDate) parts.push(d.endDate);
        return parts.join('_');
    }

    function getSortedCategories(analysisResult) {
        const d = window.SalesExportData;
        const order = (d && d.analysisResult) ? d.categoryOrder
                    : (window.SalesPage ? window.SalesPage.CATEGORY_ORDER : null);
        return Object.keys(analysisResult).sort((a, b) => {
            if (!order) return a.localeCompare(b);
            const ia = order.indexOf(a);
            const ib = order.indexOf(b);
            const oa = ia === -1 ? order.length : ia;
            const ob = ib === -1 ? order.length : ib;
            return oa - ob;
        });
    }

    // ---- サマリーデータ構築 ----
    function buildSummaryData(analysisResult) {
        const sortedCategories = getSortedCategories(analysisResult);
        let totalQty    = 0;
        let totalAmount = 0;
        const rows = [];

        for (const category of sortedCategories) {
            const priceBreakdown = analysisResult[category];
            let catQty = 0, catAmount = 0;
            for (const [price, count] of Object.entries(priceBreakdown)) {
                if (count === 0) continue;
                catQty    += count;
                catAmount += Number(price) * count;
            }
            if (catQty === 0) continue;
            totalQty    += catQty;
            totalAmount += catAmount;
            rows.push({ category, catQty, catAmount });
        }

        return { rows, totalQty, totalAmount };
    }

    // ---- 詳細データ構築 ----
    function buildDetailData(analysisResult) {
        const sortedCategories = getSortedCategories(analysisResult);
        const rows = [];

        for (const category of sortedCategories) {
            const priceBreakdown = analysisResult[category];
            const sortedPrices   = Object.keys(priceBreakdown).map(Number).sort((a, b) => b - a);

            for (const price of sortedPrices) {
                const count = priceBreakdown[price];
                if (count === 0) continue;
                rows.push({ category, price, count, subtotal: price * count });
            }
        }

        return rows;
    }

    // ---- レジ別データ構築（複数レジの合算時のみ）----
    // 戻り値: { names, rows: [{ category, cells: [{q, a}], total: {q, a} }], totals, payments }
    function buildRegisterData(registers, analysisResult) {
        if (!registers || registers.length < 2) return null;
        const sum = (stats, cat) => {
            let q = 0, a = 0;
            for (const [p, c] of Object.entries(stats[cat] || {})) { q += c; a += Number(p) * c; }
            return { q, a };
        };
        const rows = [];
        const totals = registers.map(() => ({ q: 0, a: 0 }));
        for (const category of getSortedCategories(analysisResult)) {
            const cells = registers.map(r => sum(r.categoryStats, category));
            const total = cells.reduce((t, c) => ({ q: t.q + c.q, a: t.a + c.a }), { q: 0, a: 0 });
            if (total.q === 0 && total.a === 0) continue;
            cells.forEach((c, i) => { totals[i].q += c.q; totals[i].a += c.a; });
            rows.push({ category, cells, total });
        }
        const payments = [['現金', 'cash'], [creditLabel(), 'credit']].map(([label, key]) => ({
            label, values: registers.map(r => (r.paymentStats ? r.paymentStats[key] : 0)),
        }));
        return { names: registers.map(r => r.name), creditLabels: registers.map(r => r.creditLabel || creditLabel()), rows, totals, payments };
    }

    // ---- 金額別データ構築（全部門横断。集計は sales.js と共通）----
    function buildPriceData(analysisResult) {
        return window.SalesPriceBreakdown.build(analysisResult, getSortedCategories(analysisResult));
    }

    function formatPriceParts(parts) {
        return parts.map(pt => pt.category + ' ' + numFmt(pt.count)).join(' / ');
    }

    // ---- TXT出力 ----
    function exportTxt() {
        const d = window.SalesExportData;
        if (!d.analysisResult) return;

        const lines = [];
        const header = d.regLabel ? `電子ジャーナル分析 - ${d.regLabel}` : '電子ジャーナル分析';
        lines.push(header);
        if (d.startDate || d.endDate) {
            lines.push(`期間: ${d.startDate || '最初'} 〜 ${d.endDate || '最後'}`);
        }
        lines.push('');

        // サマリー
        lines.push('【集計結果】');
        lines.push('カテゴリ          販売数    販売額');
        lines.push('─'.repeat(36));
        const { rows, totalQty, totalAmount } = buildSummaryData(d.analysisResult);
        for (const r of rows) {
            lines.push(
                r.category.padEnd(10) +
                String(numFmt(r.catQty)).padStart(8) + '  ' +
                String(numFmt(r.catAmount)).padStart(10)
            );
        }
        lines.push('─'.repeat(36));
        lines.push(
            '合計'.padEnd(10) +
            String(numFmt(totalQty)).padStart(8) + '  ' +
            String(numFmt(totalAmount)).padStart(10)
        );

        // 支払方法
        if (d.paymentStats) {
            if (d.paymentStats.cash !== 0) {
                lines.push(
                    '現金'.padEnd(10) +
                    '        ' + '  ' +
                    String(numFmt(d.paymentStats.cash)).padStart(10)
                );
            }
            if (d.paymentStats.credit !== 0) {
                lines.push(
                    creditLabel().padEnd(10) +
                    '        ' + '  ' +
                    String(numFmt(d.paymentStats.credit)).padStart(10)
                );
            }
        }

        // レジ別（複数レジの合算時）
        const reg = buildRegisterData(d.registers, d.analysisResult);
        if (reg) {
            reg.names.forEach((name, i) => {
                lines.push('');
                lines.push('【' + name + '】');
                lines.push('カテゴリ          販売数    販売額');
                lines.push('─'.repeat(36));
                for (const r of reg.rows) {
                    const c = r.cells[i];
                    if (c.q === 0 && c.a === 0) continue;
                    lines.push(r.category.padEnd(10) + String(numFmt(c.q)).padStart(8) + '  ' + String(numFmt(c.a)).padStart(10));
                }
                lines.push('─'.repeat(36));
                lines.push('合計'.padEnd(10) + String(numFmt(reg.totals[i].q)).padStart(8) + '  ' + String(numFmt(reg.totals[i].a)).padStart(10));
                reg.payments.forEach((p, k) => {
                    const label = k === 0 ? p.label : reg.creditLabels[i]; // 信用売りはそのレジの印字名
                    if (p.values[i] !== 0) lines.push(label.padEnd(10) + '          ' + String(numFmt(p.values[i])).padStart(10));
                });
            });
        }

        // 詳細
        if (includeDetail()) {
            lines.push('');
            lines.push('【詳細】');
            lines.push('カテゴリ          金額      販売数    小計');
            lines.push('─'.repeat(44));
            const detailRows = buildDetailData(d.analysisResult);
            for (const r of detailRows) {
                lines.push(
                    r.category.padEnd(10) +
                    String(numFmt(r.price)).padStart(8) + '  ' +
                    String(numFmt(r.count)).padStart(6) + '  ' +
                    String(numFmt(r.subtotal)).padStart(10)
                );
            }

            lines.push('');
            lines.push('【金額別（全部門）】');
            lines.push('    金額    販売数        小計  内訳');
            lines.push('─'.repeat(44));
            for (const r of buildPriceData(d.analysisResult)) {
                lines.push(
                    String(numFmt(r.price)).padStart(8) + '  ' +
                    String(numFmt(r.count)).padStart(8) + '  ' +
                    String(numFmt(r.subtotal)).padStart(10) + '  ' +
                    formatPriceParts(r.parts)
                );
            }
        }

        const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
        downloadBlob(blob, getFilenameBase() + '.txt');
    }

    // ---- PDF出力（印刷ダイアログ） ----
    function exportPdf() {
        const detailTable   = document.querySelector('.detailTable');
        const detailHeading = document.querySelector('.detail-heading');
        // 金額別も「詳細」の選択に従う
        const priceParts    = document.querySelectorAll('.priceTable, .price-heading');

        if (!includeDetail()) {
            if (detailTable)   detailTable.classList.add('print-hide');
            if (detailHeading) detailHeading.classList.add('print-hide');
            priceParts.forEach(el => el.classList.add('print-hide'));
        }

        const originalTitle = document.title;
        document.title = getFilenameBase();

        window.print();

        document.title = originalTitle;
        if (detailTable)   detailTable.classList.remove('print-hide');
        if (detailHeading) detailHeading.classList.remove('print-hide');
        priceParts.forEach(el => el.classList.remove('print-hide'));
    }

    // ---- Excel出力 ----
    function exportXlsx() {
        const d = window.SalesExportData;
        if (!d.analysisResult) return;

        const wb = XLSX.utils.book_new();

        // シート1: サマリー
        const summaryAoa = [['カテゴリ', '販売数合計', '販売額合計']];
        const { rows, totalQty, totalAmount } = buildSummaryData(d.analysisResult);
        for (const r of rows) {
            summaryAoa.push([r.category, r.catQty, r.catAmount]);
        }
        summaryAoa.push(['合計', totalQty, totalAmount]);
        if (d.paymentStats) {
            if (d.paymentStats.cash !== 0)   summaryAoa.push(['現金', '', d.paymentStats.cash]);
            if (d.paymentStats.credit !== 0) summaryAoa.push([creditLabel(), '', d.paymentStats.credit]);
        }
        const wsSummary = XLSX.utils.aoa_to_sheet(summaryAoa);
        XLSX.utils.book_append_sheet(wb, wsSummary, 'サマリー');

        // レジ別（複数レジの合算時）: 列はレジごとに 販売数・販売額
        const reg = buildRegisterData(d.registers, d.analysisResult);
        if (reg) {
            const head = ['カテゴリ'];
            reg.names.forEach(n => head.push(n + ' 販売数', n + ' 販売額'));
            head.push('合計 販売数', '合計 販売額');
            const aoa = [head];
            for (const r of reg.rows) {
                const row = [r.category];
                r.cells.forEach(c => row.push(c.q, c.a));
                row.push(r.total.q, r.total.a);
                aoa.push(row);
            }
            const tot = ['合計'];
            reg.totals.forEach(t => tot.push(t.q, t.a));
            tot.push(totalQty, totalAmount);
            aoa.push(tot);
            for (const p of reg.payments) {
                const row = [p.label];
                p.values.forEach(v => row.push('', v));
                row.push('', p.values.reduce((x, y) => x + y, 0));
                aoa.push(row);
            }
            XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'レジ別');
        }

        // シート2: 詳細（選択時）
        if (includeDetail()) {
            const detailAoa = [['カテゴリ', '金額', '販売数', '小計']];
            const detailRows = buildDetailData(d.analysisResult);
            for (const r of detailRows) {
                detailAoa.push([r.category, r.price, r.count, r.subtotal]);
            }
            const wsDetail = XLSX.utils.aoa_to_sheet(detailAoa);
            XLSX.utils.book_append_sheet(wb, wsDetail, '詳細');

            const priceAoa = [['金額', '販売数', '小計', '内訳（部門 個数）']];
            for (const r of buildPriceData(d.analysisResult)) {
                priceAoa.push([r.price, r.count, r.subtotal, formatPriceParts(r.parts)]);
            }
            const wsPrice = XLSX.utils.aoa_to_sheet(priceAoa);
            XLSX.utils.book_append_sheet(wb, wsPrice, '金額別');
        }

        // シート3: 電子ジャーナル（選択時）
        if (includeJournal() && d.filteredContent) {
            const journalLines = d.filteredContent.split('\n').map(line => [line]);
            const wsJournal = XLSX.utils.aoa_to_sheet(journalLines);
            XLSX.utils.book_append_sheet(wb, wsJournal, '電子ジャーナル');
        }

        XLSX.writeFile(wb, getFilenameBase() + '.xlsx');
    }

    // ---- ダウンロードヘルパー ----
    function downloadBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a   = document.createElement('a');
        a.href     = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    // ---- ダウンロードボタン ----
    if (exportButton) {
        exportButton.addEventListener('click', function () {
            const d = window.SalesExportData;
            if (!d || !d.analysisResult) {
                alert('分析結果がありません。先にファイルを分析してください。');
                return;
            }

            const fmt = getFormat();
            if (fmt === 'txt')  exportTxt();
            if (fmt === 'pdf')  exportPdf();
            if (fmt === 'xlsx') exportXlsx();
        });
    }
});