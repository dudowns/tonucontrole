// ==========================================================================
// TONUCONTROLE - MOTOR DE RELATÓRIO DE IMPOSTO DE RENDA (IR)
// Arquivo: js/reports/ir-report.js
// Gera dados para a Declaração Anual de Ajuste do IRPF:
// 1. Bens e Direitos (Posição de custódia em 31/12 do ano-calendário pelo custo de aquisição)
// 2. Rendimentos Isentos e Não Tributáveis (Dividendos, Rendimentos FIIs, Vendas Ações até R$ 20k)
// 3. Rendimentos Sujeitos à Tributação Exclusiva/Definitiva (JCP líquido)
// 4. Renda Variável (Apuração mensal de ganhos/perdas líquidas, compensação de prejuízos)
// ==========================================================================

(function (root, factory) {
    if (typeof define === 'function' && define.amd) {
        define([], factory);
    } else if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.TonuIRReport = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const JCP_TAX_RATE = (typeof root !== 'undefined' && root.TONU_JCP_TAX_RATE !== undefined)
        ? root.TONU_JCP_TAX_RATE
        : ((typeof window !== 'undefined' && window.TONU_JCP_TAX_RATE !== undefined)
            ? window.TONU_JCP_TAX_RATE
            : ((typeof globalThis !== 'undefined' && globalThis.TONU_JCP_TAX_RATE !== undefined)
                ? globalThis.TONU_JCP_TAX_RATE
                : ((typeof global !== 'undefined' && global.TONU_JCP_TAX_RATE !== undefined) ? global.TONU_JCP_TAX_RATE : 0.20)));
    const SWING_TRADE_MONTHLY_EXEMPTION_LIMIT = 20000.00; // Limite de isenção para ações no swing trade

    const KNOWN_STOCK_UNITS = (typeof window !== 'undefined' && window.KNOWN_STOCK_UNITS) ||
        (typeof globalThis !== 'undefined' && globalThis.KNOWN_STOCK_UNITS) ||
        new Set([
            'TAEE11', 'SANB11', 'SAPR11', 'KLBN11', 'ALUP11', 'BPAC11', 'ENGI11', 'CPLE11',
            'SULA11', 'TIET11', 'BIDI11', 'RPMG11', 'MODL11', 'IGTI11', 'VVAR11', 'STBP11',
            'AESB11', 'ELET11', 'PPLA11', 'ALLD11', 'ENEV11', 'BMEB11', 'BMGB11', 'BRAP11',
            'CAMB11', 'CURY11', 'EMAE11', 'LCAM11', 'MOVI11', 'ODPV11', 'PARD11', 'RANI11',
            'RAPT11', 'SIMH11', 'TRIS11', 'TUPY11', 'VAMO11', 'VBBR11', 'VULC11', 'WHRL11'
        ]);

    function parseSafeNumber(val) {
        if (typeof val === 'number') return isNaN(val) ? 0 : val;
        if (val === null || val === undefined || val === '') return 0;
        let str = String(val).trim().replace(/[R$\s]/gi, '');
        if (str.includes('.') && str.includes(',')) {
            str = str.replace(/\./g, '').replace(',', '.');
        } else if (str.includes(',')) {
            str = str.replace(',', '.');
        } else if (str.includes('.')) {
            const parts = str.split('.');
            if (parts.length > 2) {
                str = parts.join('');
            } else if (parts[1] && parts[1].length === 3 && parts[0].length > 1) {
                str = parts[0] + parts[1];
            }
        }
        const num = parseFloat(str);
        return isNaN(num) ? 0 : num;
    }

    function normalizeDateOnly(dateVal) {
        if (!dateVal) return '';
        const str = String(dateVal).trim();
        const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (isoMatch) {
            return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
        }
        const brMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
        if (brMatch) {
            return `${brMatch[3]}-${brMatch[2].padStart(2, '0')}-${brMatch[1].padStart(2, '0')}`;
        }
        try {
            const d = new Date(dateVal);
            if (!isNaN(d.getTime())) {
                const y = d.getFullYear();
                const m = String(d.getMonth() + 1).padStart(2, '0');
                const day = String(d.getDate()).padStart(2, '0');
                return `${y}-${m}-${day}`;
            }
        } catch (_) {}
        return str.substring(0, 10);
    }

    function formatPtBrDate(dateStr) {
        if (!dateStr) return '-';
        const s = String(dateStr).split('T')[0].trim();
        if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
            const parts = s.split('-');
            return `${parts[2]}/${parts[1]}/${parts[0]}`;
        }
        return s;
    }

    function getDividendEventDate(div, taxYear) {
        const yearStr = String(taxYear);
        const startOfYear = `${yearStr}-01-01`;
        const endOfYear = `${yearStr}-12-31`;

        // 1. Data de pagamento (payment_date, date, date_payment)
        const payDateRaw = div.payment_date || div.date || div.date_payment;
        const normPayDate = normalizeDateOnly(payDateRaw);
        if (normPayDate && normPayDate >= startOfYear && normPayDate <= endOfYear) {
            return normPayDate;
        }

        // 2. Data Com (date_com, data_com ou note)
        let dateComRaw = div.date_com || div.data_com || div.dataCom;
        if (!dateComRaw && typeof div.note === 'string') {
            const match = div.note.match(/\[?DataCom:\s*([^\]\s;,]+)\]?/i);
            if (match) dateComRaw = match[1];
        }
        const normComDate = normalizeDateOnly(dateComRaw);
        if (normComDate && normComDate >= startOfYear && normComDate <= endOfYear) {
            return normComDate;
        }

        // 3. Fallback se inicia com o ano
        if (normPayDate && normPayDate.startsWith(yearStr)) return normPayDate;
        if (normComDate && normComDate.startsWith(yearStr)) return normComDate;

        return null;
    }

    function getCnpjInfo(ticker) {
        if (!ticker) return null;
        const cleanTicker = String(ticker).toUpperCase().trim();
        let base = null;
        if (typeof window !== 'undefined' && window.TONU_CNPJ_BASE) {
            base = window.TONU_CNPJ_BASE;
        } else if (typeof globalThis !== 'undefined' && globalThis.TONU_CNPJ_BASE) {
            base = globalThis.TONU_CNPJ_BASE;
        } else if (typeof global !== 'undefined' && global.TONU_CNPJ_BASE) {
            base = global.TONU_CNPJ_BASE;
        } else if (typeof require === 'function') {
            try {
                base = require('../data/cnpj-base');
            } catch (_) {}
        }
        if (base && base[cleanTicker]) {
            return base[cleanTicker];
        }
        return null;
    }

    function formatDiscriminacaoIR(ticker, assetClass, currentQty, prevCostBasis, currentCostBasis, taxYear) {
        const yearInt = parseInt(taxYear, 10);
        const cnpjInfo = getCnpjInfo(ticker);
        const cleanTicker = String(ticker || '').toUpperCase().trim();

        // Linha 1: Ticker - Nome Completo (ou só Ticker se não houver nome)
        const header = cnpjInfo && cnpjInfo.name ? `${cleanTicker} - ${cnpjInfo.name}` : cleanTicker;

        // Linha 2: CNPJ (se existir na base)
        const cnpjLine = cnpjInfo && cnpjInfo.cnpj ? `CNPJ: ${cnpjInfo.cnpj}\n` : '';

        // Linha 3: Quantidade em 31/12/ANO
        const qtdNum = Number(currentQty) || 0;
        const qtdStr = (qtdNum % 1 === 0) ? String(qtdNum) : qtdNum.toLocaleString('pt-BR', { maximumFractionDigits: 4 });

        // Linhas 4 e 5: Situações em 31/12
        const valAntStr = (Math.round((Number(prevCostBasis) || 0) * 100) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const valAtuStr = (Math.round((Number(currentCostBasis) || 0) * 100) / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        return `${header}\n${cnpjLine}Quantidade em 31/12/${yearInt}: ${qtdStr}\nSituação em 31/12/${yearInt - 1}: R$ ${valAntStr}\nSituação em 31/12/${yearInt}: R$ ${valAtuStr}`;
    }

    /**
     * Gera relatório completo para o ano-calendário especificado
     * @param {number} taxYear - Ano-calendário (ex: 2024)
     * @param {Array} transactions - Histórico de investimentos
     * @param {Array} dividends - Histórico de proventos
     * @param {Array} corporateEvents - Histórico de eventos corporativos
     * @returns {Object} Relatório consolidado para o IRPF
     */
    function generateAnnualTaxReport(taxYear, transactions = [], dividends = [], corporateEvents = []) {
        const yearInt = parseInt(taxYear, 10);
        const endDateCurrentYear = `${yearInt}-12-31`;
        const endDatePreviousYear = `${yearInt - 1}-12-31`;

        // 1. Apura Posição em 31/12 do Ano Anterior e do Ano Corrente (Bens e Direitos)
        const posPrevYear = computePositionsAtDate(endDatePreviousYear, transactions, corporateEvents);
        const posCurrYear = computePositionsAtDate(endDateCurrentYear, transactions, corporateEvents);

        // Mescla tickers que tiveram posição em qualquer dos dois anos
        const allTickers = new Set([...Object.keys(posPrevYear), ...Object.keys(posCurrYear)]);
        const bensEDireitos = [];

        allTickers.forEach(ticker => {
            const pPrev = posPrevYear[ticker] || { quantity: 0, costBasis: 0, assetClass: 'Ações' };
            const pCurr = posCurrYear[ticker] || { quantity: 0, costBasis: 0, assetClass: 'Ações' };

            if (pPrev.quantity > 0.0001 || pCurr.quantity > 0.0001) {
                const discriminacao = formatDiscriminacaoIR(
                    ticker,
                    pCurr.assetClass || pPrev.assetClass || 'Ações',
                    pCurr.quantity,
                    pPrev.costBasis,
                    pCurr.costBasis,
                    yearInt
                );
                bensEDireitos.push({
                    ticker,
                    assetClass: pCurr.assetClass || pPrev.assetClass || 'Ações',
                    prevQuantity: pPrev.quantity,
                    prevCostBasis: Math.round(pPrev.costBasis * 100) / 100,
                    currentQuantity: pCurr.quantity,
                    currentCostBasis: Math.round(pCurr.costBasis * 100) / 100,
                    currentAverageCost: pCurr.quantity > 0 ? Math.round((pCurr.costBasis / pCurr.quantity) * 100) / 100 : 0,
                    discriminacao
                });
            }
        });

        // 2. Apura Proventos Recebidos no Ano
        let totalDividendos = 0;
        let totalRendimentosFII = 0;
        let totalJCPBruto = 0;
        let totalJCPLiquido = 0;
        let totalIRRetidoJCP = 0;

        const proventosDetalhe = [];

        (dividends || []).forEach(div => {
            const eventDate = getDividendEventDate(div, yearInt);
            if (!eventDate) return;

            const ticker = (div.ticker || '').toUpperCase().trim();
            if (!ticker) return;

            const rawType = (div.type || '').trim();
            let type = 'Dividendo';
            let irCategory = 'Isento';

            const rawTypeLower = rawType.toLowerCase();
            if (rawTypeLower.includes('jcp') || rawTypeLower.includes('juros')) {
                type = 'JCP';
                irCategory = 'Tributação Exclusiva';
            } else if (rawTypeLower.includes('rendimento')) {
                type = 'Rendimento';
                irCategory = 'Isento';
            } else if (rawTypeLower.includes('bonif')) {
                type = 'Bonificação';
                irCategory = 'Isento';
            } else {
                type = 'Dividendo';
                irCategory = 'Isento';
            }

            const grossVal = parseSafeNumber(div.total_value || div.amount || (parseSafeNumber(div.quantity) * parseSafeNumber(div.unit_value || div.unit_price)));
            let netVal = parseSafeNumber(div.net_value);

            if (type === 'JCP') {
                if (netVal <= 0) netVal = grossVal * (1 - JCP_TAX_RATE);
                const tax = Math.max(0, grossVal - netVal);
                totalJCPBruto += grossVal;
                totalJCPLiquido += netVal;
                totalIRRetidoJCP += tax;
                proventosDetalhe.push({
                    ticker,
                    date: eventDate,
                    type: 'JCP',
                    grossValue: Math.round(grossVal * 100) / 100,
                    netValue: Math.round(netVal * 100) / 100,
                    taxWithheld: Math.round(tax * 100) / 100,
                    irCategory: 'Tributação Exclusiva'
                });
            } else if (type === 'Rendimento') {
                if (netVal <= 0) netVal = grossVal;
                totalRendimentosFII += netVal;
                proventosDetalhe.push({
                    ticker,
                    date: eventDate,
                    type: 'Rendimento',
                    grossValue: Math.round(grossVal * 100) / 100,
                    netValue: Math.round(netVal * 100) / 100,
                    taxWithheld: 0,
                    irCategory: 'Isento'
                });
            } else if (type === 'Bonificação') {
                if (netVal <= 0) netVal = grossVal;
                proventosDetalhe.push({
                    ticker,
                    date: eventDate,
                    type: 'Bonificação',
                    grossValue: Math.round(grossVal * 100) / 100,
                    netValue: Math.round(netVal * 100) / 100,
                    taxWithheld: 0,
                    irCategory: 'Isento'
                });
            } else {
                if (netVal <= 0) netVal = grossVal;
                totalDividendos += netVal;
                proventosDetalhe.push({
                    ticker,
                    date: eventDate,
                    type: 'Dividendo',
                    grossValue: Math.round(grossVal * 100) / 100,
                    netValue: Math.round(netVal * 100) / 100,
                    taxWithheld: 0,
                    irCategory: 'Isento'
                });
            }
        });

        // Ordenar por data (mais recente primeiro)
        proventosDetalhe.sort((a, b) => {
            const da = new Date(a.date + 'T12:00:00').getTime();
            const db = new Date(b.date + 'T12:00:00').getTime();
            if (da !== db) return db - da;
            return a.ticker.localeCompare(b.ticker);
        });

        // 3. Apuração Mensal de Renda Variável (Ganhos de Capital em Vendas)
        const monthlyTrading = computeMonthlyTrading(yearInt, transactions, corporateEvents);

        return {
            taxYear: yearInt,
            generatedAt: new Date().toISOString(),
            bensEDireitos: bensEDireitos.sort((a, b) => a.ticker.localeCompare(b.ticker)),
            proventos: {
                totalDividendos: Math.round(totalDividendos * 100) / 100,
                totalRendimentosFII: Math.round(totalRendimentosFII * 100) / 100,
                totalIsentos: Math.round((totalDividendos + totalRendimentosFII) * 100) / 100,
                totalJCPBruto: Math.round(totalJCPBruto * 100) / 100,
                totalJCPLiquido: Math.round(totalJCPLiquido * 100) / 100,
                totalIRRetidoJCP: Math.round(totalIRRetidoJCP * 100) / 100,
                detalhes: proventosDetalhe,
                detalhe: proventosDetalhe
            },
            rendaVariavel: monthlyTrading
        };
    }

    /**
     * Calcula o portfólio de ativos até uma data específica
     */
    function computePositionsAtDate(targetDateStr, transactions, corporateEvents) {
        const normTarget = normalizeDateOnly(targetDateStr) || targetDateStr;

        const normalizedTx = (transactions || [])
            .filter(t => t && (t.ticker || t.symbol))
            .map(t => {
                const sortDate = normalizeDateOnly(t.date || t.created_at) || '1970-01-01';
                const typeLower = (t.type || '').toLowerCase().trim();
                const isBuy = typeLower.includes('compra') || typeLower.includes('buy') || typeLower === 'c';
                return {
                    ...t,
                    isCorporateEvent: false,
                    sortDate,
                    sortPriority: isBuy ? 1 : 2
                };
            })
            .filter(t => t.sortDate <= normTarget);

        const normalizedEvents = (corporateEvents || [])
            .filter(e => e && (e.ticker || e.symbol) && (e.event_date || e.date))
            .map(e => ({
                ...e,
                isCorporateEvent: true,
                sortDate: normalizeDateOnly(e.event_date || e.date) || '1970-01-01',
                sortPriority: 0
            }))
            .filter(e => e.sortDate <= normTarget);

        const timeline = [...normalizedTx, ...normalizedEvents].sort((a, b) => {
            const da = new Date(a.sortDate + 'T12:00:00').getTime();
            const db = new Date(b.sortDate + 'T12:00:00').getTime();
            if (da !== db) return da - db;
            if (a.sortPriority !== b.sortPriority) return a.sortPriority - b.sortPriority;
            return (a.created_at || '').localeCompare(b.created_at || '');
        });

        const map = {};

        timeline.forEach(item => {
            const ticker = (item.ticker || item.symbol || '').toUpperCase().trim();
            if (!ticker) return;

            if (!map[ticker]) {
                const isUnit = KNOWN_STOCK_UNITS.has(ticker);
                const inferredCls = (ticker.endsWith('11') && !isUnit) ? 'FIIs' : 'Ações';
                map[ticker] = {
                    ticker,
                    assetClass: isUnit ? 'Ações' : (item.asset_class || inferredCls),
                    quantity: 0,
                    costBasis: 0
                };
            }

            const p = map[ticker];

            if (item.isCorporateEvent) {
                const evType = (item.event_type || item.type || '').trim();
                if (evType === 'Desdobramento' || evType === 'Agrupamento' || evType === 'Split' || evType === 'Inplit') {
                    const rf = parseSafeNumber(item.ratio_from) || 1;
                    const rt = parseSafeNumber(item.ratio_to) || 1;
                    if (rf > 0 && rt > 0 && p.quantity > 0) {
                        p.quantity = (p.quantity * rt) / rf;
                    }
                } else if (evType === 'Bonificação' || evType === 'Subscrição') {
                    const bShares = parseSafeNumber(item.bonus_shares || item.shares_received || 0);
                    const bCost = parseSafeNumber(item.bonus_unit_cost || item.unit_value || 0);
                    if (bShares > 0) {
                        p.quantity += bShares;
                        p.costBasis += (bShares * bCost);
                    }
                } else if (evType === 'Amortização') {
                    const amort = parseSafeNumber(item.amortization_per_share || item.unit_value || 0);
                    if (amort > 0 && p.quantity > 0) {
                        p.costBasis = Math.max(0, p.costBasis - (amort * p.quantity));
                    }
                }
                return;
            }

            // Operação
            const qty = parseSafeNumber(item.quantity);
            let unit = parseSafeNumber(item.unit_price || item.unit_value);
            let total = parseSafeNumber(item.total_value || item.amount);
            if (total <= 0 && qty > 0 && unit > 0) total = qty * unit;
            if (unit <= 0 && qty > 0 && total > 0) unit = total / qty;

            const typeLower = (item.type || '').toLowerCase().trim();
            const isBuy = typeLower.includes('compra') || typeLower.includes('buy') || typeLower === 'c';
            const isSell = typeLower.includes('venda') || typeLower.includes('sell') || typeLower === 'v';

            if (isBuy) {
                p.costBasis += total;
                p.quantity += qty;
            } else if (isSell) {
                const avg = p.quantity > 0 ? p.costBasis / p.quantity : 0;
                const soldQty = Math.min(qty, p.quantity);
                p.costBasis = Math.max(0, p.costBasis - (avg * soldQty));
                p.quantity = Math.max(0, p.quantity - soldQty);
                if (p.quantity <= 0.0000001) {
                    p.quantity = 0;
                    p.costBasis = 0;
                }
            }
        });

        return map;
    }

    /**
     * Calcula o resultado mensal de vendas com apuração de imposto devido
     */
    function computeMonthlyTrading(taxYear, transactions, corporateEvents) {
        // Inicializa 12 meses
        const months = [];
        for (let m = 1; m <= 12; m++) {
            const mStr = String(m).padStart(2, '0');
            months.push({
                month: `${taxYear}-${mStr}`,
                monthNumber: m,
                totalAcoesSales: 0,
                totalFIISales: 0,
                realizedGainAcoes: 0,
                realizedGainFII: 0,
                isExemptAcoes: false,
                taxDueAcoes: 0,
                taxDueFII: 0,
                totalTaxDue: 0
            });
        }

        // Simula linha do tempo completa para saber PM em cada venda
        const normalizedTx = (transactions || [])
            .filter(t => t && (t.ticker || t.symbol))
            .map(t => {
                const sortDate = normalizeDateOnly(t.date || t.created_at) || '1970-01-01';
                const typeLower = (t.type || '').toLowerCase().trim();
                const isBuy = typeLower.includes('compra') || typeLower.includes('buy') || typeLower === 'c';
                return {
                    ...t,
                    isCorporateEvent: false,
                    sortDate,
                    sortPriority: isBuy ? 1 : 2
                };
            });

        const normalizedEvents = (corporateEvents || [])
            .filter(e => e && (e.ticker || e.symbol) && (e.event_date || e.date))
            .map(e => ({
                ...e,
                isCorporateEvent: true,
                sortDate: normalizeDateOnly(e.event_date || e.date) || '1970-01-01',
                sortPriority: 0
            }));

        const timeline = [...normalizedTx, ...normalizedEvents].sort((a, b) => {
            const da = new Date(a.sortDate + 'T12:00:00').getTime();
            const db = new Date(b.sortDate + 'T12:00:00').getTime();
            if (da !== db) return da - db;
            if (a.sortPriority !== b.sortPriority) return a.sortPriority - b.sortPriority;
            return (a.created_at || '').localeCompare(b.created_at || '');
        });

        const map = {};

        timeline.forEach(item => {
            const ticker = (item.ticker || '').toUpperCase().trim();
            if (!ticker) return;

            if (!map[ticker]) {
                const isUnit = KNOWN_STOCK_UNITS.has(ticker);
                const inferredCls = (ticker.endsWith('11') && !isUnit) ? 'FIIs' : 'Ações';
                map[ticker] = {
                    ticker,
                    assetClass: isUnit ? 'Ações' : (item.asset_class || inferredCls),
                    quantity: 0,
                    costBasis: 0
                };
            }
            const p = map[ticker];

            if (item.isCorporateEvent) {
                const evType = (item.event_type || item.type || '').trim();
                if (evType === 'Desdobramento' || evType === 'Agrupamento' || evType === 'Split' || evType === 'Inplit') {
                    const rf = parseSafeNumber(item.ratio_from) || 1;
                    const rt = parseSafeNumber(item.ratio_to) || 1;
                    if (rf > 0 && rt > 0 && p.quantity > 0) p.quantity = (p.quantity * rt) / rf;
                } else if (evType === 'Bonificação') {
                    const bShares = parseSafeNumber(item.bonus_shares || item.shares_received || 0);
                    const bCost = parseSafeNumber(item.bonus_unit_cost || item.unit_value || 0);
                    if (bShares > 0) {
                        p.quantity += bShares;
                        p.costBasis += (bShares * bCost);
                    }
                } else if (evType === 'Amortização') {
                    const amort = parseSafeNumber(item.amortization_per_share || item.unit_value || 0);
                    if (amort > 0 && p.quantity > 0) p.costBasis = Math.max(0, p.costBasis - (amort * p.quantity));
                }
                return;
            }

            const isBuy = (item.type || '').toLowerCase().includes('compra');
            const qty = parseSafeNumber(item.quantity);
            let unit = parseSafeNumber(item.unit_price);
            let total = parseSafeNumber(item.total_value || item.amount);
            if (total <= 0 && qty > 0 && unit > 0) total = qty * unit;

            if (isBuy) {
                p.costBasis += total;
                p.quantity += qty;
            } else {
                // Venda
                const dateStr = item.sortDate;
                const year = dateStr.substring(0, 4);
                const monthStr = dateStr.substring(0, 7);

                const avg = p.quantity > 0 ? p.costBasis / p.quantity : 0;
                const soldQty = Math.min(qty, p.quantity);
                const costOfSold = avg * soldQty;
                const gain = total - costOfSold;

                p.costBasis = Math.max(0, p.costBasis - costOfSold);
                p.quantity = Math.max(0, p.quantity - soldQty);
                if (p.quantity <= 0.0000001) {
                    p.quantity = 0;
                    p.costBasis = 0;
                }

                if (year === String(taxYear)) {
                    const mObj = months.find(m => m.month === monthStr);
                    if (mObj) {
                        const isUnit = KNOWN_STOCK_UNITS.has(ticker);
                        const isFII = !isUnit && (p.assetClass === 'FIIs' || (ticker.endsWith('11') && !isUnit));
                        if (isFII) {
                            mObj.totalFIISales += total;
                            mObj.realizedGainFII += gain;
                        } else {
                            mObj.totalAcoesSales += total;
                            mObj.realizedGainAcoes += gain;
                        }
                    }
                }
            }
        });

        // Consolidação dos tributos com limite de isenção de 20k em Ações
        let accumulatedLossAcoes = 0;
        let accumulatedLossFII = 0;

        months.forEach(m => {
            // AÇÕES: Isenção até R$ 20.000 de vendas mensais no mercado à vista
            if (m.totalAcoesSales <= SWING_TRADE_MONTHLY_EXEMPTION_LIMIT) {
                m.isExemptAcoes = true;
                m.taxDueAcoes = 0;
            } else {
                m.isExemptAcoes = false;
                if (m.realizedGainAcoes > 0) {
                    const taxableGain = Math.max(0, m.realizedGainAcoes - accumulatedLossAcoes);
                    accumulatedLossAcoes = Math.max(0, accumulatedLossAcoes - m.realizedGainAcoes);
                    m.taxDueAcoes = taxableGain * 0.15; // 15% Swing Trade
                } else {
                    accumulatedLossAcoes += Math.abs(m.realizedGainAcoes);
                    m.taxDueAcoes = 0;
                }
            }

            // FIIs: Sem isenção mensal, alíquota de 20%
            if (m.realizedGainFII > 0) {
                const taxableGainFII = Math.max(0, m.realizedGainFII - accumulatedLossFII);
                accumulatedLossFII = Math.max(0, accumulatedLossFII - m.realizedGainFII);
                m.taxDueFII = taxableGainFII * 0.20; // 20% FIIs
            } else {
                accumulatedLossFII += Math.abs(m.realizedGainFII);
                m.taxDueFII = 0;
            }

            m.totalTaxDue = Math.round((m.taxDueAcoes + m.taxDueFII) * 100) / 100;
        });

        return months;
    }

    /**
     * Exibe o modal completo do Relatório de Imposto de Renda
     */
    function showIRReportModal(transactions = [], dividends = [], corporateEvents = [], initialYear = null) {
        let existing = document.getElementById('tonuIRReportModal');
        if (existing) existing.remove();

        const currentRealYear = new Date().getFullYear();
        let targetYear = initialYear ? parseInt(initialYear, 10) : (currentRealYear - 1);

        // Identifica anos disponíveis nos dados
        const availableYears = new Set([currentRealYear, currentRealYear - 1]);
        (transactions || []).forEach(t => {
            const y = parseInt((t.date || '').slice(0, 4), 10);
            if (y && y > 2000) availableYears.add(y);
        });
        (dividends || []).forEach(d => {
            const dt = d.payment_date || d.date || '';
            const y = parseInt(dt.slice(0, 4), 10);
            if (y && y > 2000) availableYears.add(y);
        });
        const yearsList = Array.from(availableYears).sort((a, b) => b - a);
        if (!yearsList.includes(targetYear)) targetYear = yearsList[0] || currentRealYear;

        const formatMoney = (val) => {
            if (typeof window !== 'undefined' && typeof window.formatCurrency === 'function') {
                return window.formatCurrency(val);
            }
            const n = Number(val) || 0;
            return n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        };

        const modalHtml = `
        <div id="tonuIRReportModal" class="tonu-ui-overlay" role="dialog" aria-modal="true" aria-label="Relatório IRPF">
            <div class="tonu-ui-modal tonu-ui-modal--xl">
                <div class="tonu-ui-modal-header tonu-ui-modal-header--accent">
                    <div class="tonu-ui-modal-title-wrap">
                        <div class="tonu-ui-modal-badge-icon" aria-hidden="true">
                            <i class="fas fa-file-invoice-dollar"></i>
                        </div>
                        <div>
                            <h2 class="tonu-ui-modal-title">Relatório IRPF • Imposto de Renda</h2>
                            <div class="tonu-ui-modal-sub">
                                Apuração de Bens e Direitos, Proventos e Renda Variável para a Receita Federal
                            </div>
                        </div>
                    </div>
                    <div class="tonu-ir-controls">
                        <label class="tonu-ir-year-label" for="irReportYearSelect">Ano-Calendário:</label>
                        <select id="irReportYearSelect" class="tonu-ir-year-select">
                            ${yearsList.map(y => `<option value="${y}" ${y === targetYear ? 'selected' : ''}>${y} (Declaração ${y + 1})</option>`).join('')}
                        </select>
                        <button type="button" class="tonu-ir-btn-print" data-ir-action="print" title="Imprimir Relatório IRPF">
                            <i class="fas fa-print"></i> Imprimir
                        </button>
                        <button type="button" class="tonu-ui-modal-close" data-ir-action="close" title="Fechar" aria-label="Fechar">
                            <i class="fas fa-times" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>

                <div class="tonu-ir-tabs" role="tablist">
                    <button type="button" class="ir-tab-btn active" data-ir-tab="bens" role="tab" aria-selected="true">
                        <i class="fas fa-cubes"></i> 1. Bens e Direitos
                    </button>
                    <button type="button" class="ir-tab-btn" data-ir-tab="proventos" role="tab" aria-selected="false">
                        <i class="fas fa-hand-holding-usd"></i> 2. Proventos Recebidos
                    </button>
                    <button type="button" class="ir-tab-btn" data-ir-tab="operacoes" role="tab" aria-selected="false">
                        <i class="fas fa-chart-line"></i> 3. Renda Variável & Vendas
                    </button>
                </div>

                <div id="irReportContentBody" class="tonu-ir-body"></div>

                <div class="tonu-ui-modal-footer">
                    <span class="tonu-ir-footer-note">
                        💡 Custo de aquisição atualizado com desdobramentos, agrupamentos e bonificações.
                    </span>
                    <div class="tonu-ui-modal-footer-actions">
                        <button type="button" class="tonu-ir-btn-copy-summary" data-ir-action="copy-summary">
                            <i class="fas fa-copy"></i> Copiar Resumo
                        </button>
                        <button type="button" class="tonu-ir-btn-close-footer" data-ir-action="close">
                            Fechar
                        </button>
                    </div>
                </div>
            </div>
        </div>
        `;

        document.body.insertAdjacentHTML('beforeend', modalHtml);

        const modalEl = document.getElementById('tonuIRReportModal');
        let activeTab = 'bens';
        let currentReport = null;
        let currentDiscriminacoes = [];

        function renderReportForYear(year) {
            currentReport = generateAnnualTaxReport(year, transactions, dividends, corporateEvents);
            const container = document.getElementById('irReportContentBody');
            if (!container) return;

            if (activeTab === 'bens') {
                const items = currentReport.bensEDireitos || [];
                currentDiscriminacoes = items.map(i => i.discriminacao || '');
                if (items.length === 0) {
                    container.innerHTML = `
                        <div class="tonu-ir-empty">
                            <i class="fas fa-inbox"></i>
                            <p>Nenhum ativo em custódia apurado para ${year}.</p>
                        </div>
                    `;
                    return;
                }

                container.innerHTML = `
                    <div class="tonu-ir-intro">
                        Declare os ativos mantidos em 31/12/${year} na ficha <strong>Bens e Direitos</strong> (Grupo 03 - Participações Societárias ou 04 - Fundos) pelo seu <strong>custo de aquisição</strong>:
                    </div>
                    <div class="tonu-ui-stack tonu-ui-stack--sm">
                        ${items.map((item, idx) => `
                            <div class="tonu-ir-asset-card">
                                <div class="tonu-ir-asset-head">
                                    <div class="tonu-ui-inline">
                                        <span class="tonu-ir-ticker">${item.ticker}</span>
                                        <span class="tonu-ir-class">${item.assetClass}</span>
                                    </div>
                                    <div class="tonu-ir-positions">
                                        <div>Em 31/12/${year - 1}: <strong>${formatMoney(item.prevCostBasis)}</strong></div>
                                        <div>Em 31/12/${year}: <strong class="tonu-text-primary">${formatMoney(item.currentCostBasis)}</strong></div>
                                    </div>
                                </div>
                                <div class="tonu-ir-discriminacao-box">
                                    <span class="tonu-ir-discriminacao-text">${item.discriminacao}</span>
                                    <button type="button" class="tonu-ir-btn-copy" data-ir-copy-idx="${idx}" title="Copiar para colar no IRPF">
                                        <i class="fas fa-copy"></i> Copiar
                                    </button>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                `;
            } else if (activeTab === 'proventos') {
                const p = currentReport.proventos || {};
                const provList = p.detalhes || p.detalhe || [];
                container.innerHTML = `
                    <div class="tonu-ir-summary-grid">
                        <div class="tonu-ir-sum-card tonu-ir-sum-card--exempt">
                            <div class="tonu-ir-sum-title tonu-ir-sum-title--exempt">Rendimentos Isentos (Ações + FIIs)</div>
                            <div class="tonu-ir-sum-val tonu-text-success">
                                ${formatMoney((p.totalDividendos || 0) + (p.totalRendimentosFII || 0))}
                            </div>
                            <div class="tonu-ir-sum-sub">
                                Dividendos: ${formatMoney(p.totalDividendos || 0)} • FIIs: ${formatMoney(p.totalRendimentosFII || 0)}
                            </div>
                        </div>

                        <div class="tonu-ir-sum-card tonu-ir-sum-card--taxed">
                            <div class="tonu-ir-sum-title tonu-ir-sum-title--taxed">Tributação Exclusiva (JCP Líquido)</div>
                            <div class="tonu-ir-sum-val tonu-text-indigo">
                                ${formatMoney(p.totalJCPLiquido || 0)}
                            </div>
                            <div class="tonu-ir-sum-sub">
                                IR Retido na Fonte (${Math.round((typeof JCP_TAX_RATE !== 'undefined' ? JCP_TAX_RATE : 0.20) * 100)}%): ${formatMoney(p.totalIRRetidoJCP || 0)}
                            </div>
                        </div>
                    </div>

                    <div class="tonu-ir-section-label">Detalhamento de Proventos Recebidos em ${year}:</div>
                    <div class="tonu-ir-table-wrap">
                        <table class="tonu-ir-table">
                            <thead>
                                <tr>
                                    <th>Data</th>
                                    <th>Ticker</th>
                                    <th>Tipo</th>
                                    <th class="tonu-ir-th-right">Valor Líquido</th>
                                    <th>Ficha IRPF</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${provList.length === 0 ? `<tr><td colspan="5" class="tonu-ir-th-center tonu-text-muted">Nenhum provento registrado em ${year}.</td></tr>` :
                                provList.map(d => `
                                    <tr>
                                        <td class="tonu-text-muted">${formatPtBrDate(d.date)}</td>
                                        <td class="tonu-font-bold">${d.ticker}</td>
                                        <td>${d.type}</td>
                                        <td class="tonu-ir-td-right tonu-font-semibold">${formatMoney(d.netValue)}</td>
                                        <td class="tonu-text-muted">${d.irCategory}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                `;
            } else if (activeTab === 'operacoes') {
                const months = currentReport.rendaVariavel || [];
                const monthNames = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
                const totalTaxYear = months.reduce((acc, m) => acc + (m.totalTaxDue || 0), 0);

                container.innerHTML = `
                    <div class="tonu-ir-ops-bar">
                        <div class="tonu-ir-intro">
                            Apuração mensal no mercado à vista (Swing Trade). Isenção de até R$ 20.000 em vendas de ações. FIIs tributados a 20%.
                        </div>
                        <div class="tonu-ir-darf-pill">
                            Total DARF Apurado no Ano: ${formatMoney(totalTaxYear)}
                        </div>
                    </div>
                    <div class="tonu-ir-table-wrap tonu-ir-table-wrap--wide">
                        <table class="tonu-ir-table tonu-ir-table--wide">
                            <thead>
                                <tr>
                                    <th>Mês</th>
                                    <th class="tonu-ir-th-right">Vendas Ações</th>
                                    <th class="tonu-ir-th-center">Isenção 20k</th>
                                    <th class="tonu-ir-th-right">Ganho/Perda Ações</th>
                                    <th class="tonu-ir-th-right">Vendas FIIs</th>
                                    <th class="tonu-ir-th-right">Ganho/Perda FIIs</th>
                                    <th class="tonu-ir-th-right tonu-font-bold">Imposto Devido</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${months.map(m => {
                                    const mIdx = parseInt(m.month.slice(5, 7), 10) - 1;
                                    const name = monthNames[mIdx] || m.month;
                                    return `
                                    <tr>
                                        <td class="tonu-font-semibold">${name}</td>
                                        <td class="tonu-ir-td-right">${formatMoney(m.totalAcoesSales)}</td>
                                        <td class="tonu-ir-td-center">
                                            <span class="tonu-ir-exempt-badge ${m.isExemptAcoes ? 'tonu-ir-exempt-badge--yes' : 'tonu-ir-exempt-badge--no'}">
                                                ${m.isExemptAcoes ? 'Isento' : 'Tributável'}
                                            </span>
                                        </td>
                                        <td class="tonu-ir-td-right tonu-font-semibold ${m.realizedGainAcoes >= 0 ? 'tonu-text-success' : 'tonu-text-danger'}">
                                            ${formatMoney(m.realizedGainAcoes)}
                                        </td>
                                        <td class="tonu-ir-td-right">${formatMoney(m.totalFIISales)}</td>
                                        <td class="tonu-ir-td-right tonu-font-semibold ${m.realizedGainFII >= 0 ? 'tonu-text-success' : 'tonu-text-danger'}">
                                            ${formatMoney(m.realizedGainFII)}
                                        </td>
                                        <td class="tonu-ir-td-right tonu-font-bold ${m.totalTaxDue > 0 ? 'tonu-text-danger' : 'tonu-text-muted'}">
                                            ${formatMoney(m.totalTaxDue)}
                                        </td>
                                    </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                `;
            }
        }

        function switchIRTabInternal(tabName, btn) {
            activeTab = tabName;
            if (modalEl) {
                modalEl.querySelectorAll('.ir-tab-btn').forEach(b => {
                    const isActive = b === btn || b.dataset.irTab === tabName;
                    b.classList.toggle('active', isActive);
                    b.setAttribute('aria-selected', isActive ? 'true' : 'false');
                });
            }
            renderReportForYear(targetYear);
        }

        window.switchIRTab = function (tabName, btn) {
            switchIRTabInternal(tabName, btn);
        };

        const yearSelect = document.getElementById('irReportYearSelect');
        if (yearSelect) {
            yearSelect.addEventListener('change', (e) => {
                targetYear = parseInt(e.target.value, 10);
                renderReportForYear(targetYear);
            });
        }

        window.copyIRReportSummary = function () {
            if (!currentReport) return;
            const bensCount = (currentReport.bensEDireitos || []).length;
            const provTot = (currentReport.proventos?.totalDividendos || 0) + (currentReport.proventos?.totalRendimentosFII || 0) + (currentReport.proventos?.totalJCPLiquido || 0);
            const text = `=== TONUCONTROLE • RESUMO IRPF (ANO-CALENDÁRIO ${currentReport.taxYear}) ===\n` +
                         `Ativos em Bens e Direitos: ${bensCount}\n` +
                         `Total Proventos Recebidos: ${formatMoney(provTot)}\n` +
                         `  - Dividendos Isentos: ${formatMoney(currentReport.proventos?.totalDividendos)}\n` +
                         `  - Rendimentos FIIs: ${formatMoney(currentReport.proventos?.totalRendimentosFII)}\n` +
                         `  - JCP Líquido: ${formatMoney(currentReport.proventos?.totalJCPLiquido)} (IR Retido: ${formatMoney(currentReport.proventos?.totalIRRetidoJCP)})\n` +
                         `Gerado via TonuControle em ${new Date().toLocaleDateString('pt-BR')}`;
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).catch(() => {});
            }
            if (window.showToast) window.showToast('Resumo do IRPF copiado para a área de transferência! 📋', 'success');
            else console.info('Resumo do IRPF copiado!');
        };

        if (modalEl) {
            modalEl.addEventListener('click', (e) => {
                if (e.target === modalEl) {
                    modalEl.remove();
                    return;
                }
                const tabBtn = e.target.closest('.ir-tab-btn');
                if (tabBtn) {
                    switchIRTabInternal(tabBtn.dataset.irTab || 'bens', tabBtn);
                    return;
                }
                const actionBtn = e.target.closest('[data-ir-action]');
                if (actionBtn) {
                    const action = actionBtn.dataset.irAction;
                    if (action === 'close') modalEl.remove();
                    else if (action === 'print') window.print();
                    else if (action === 'copy-summary') window.copyIRReportSummary();
                    return;
                }
                const copyBtn = e.target.closest('[data-ir-copy-idx]');
                if (copyBtn) {
                    const idx = parseInt(copyBtn.dataset.irCopyIdx, 10);
                    const disc = currentDiscriminacoes[idx] || '';
                    if (disc && navigator.clipboard && navigator.clipboard.writeText) {
                        navigator.clipboard.writeText(disc).catch(() => {});
                    }
                    if (window.showToast) window.showToast('Discriminação copiada! 📋', 'success');
                }
            });
        }

        renderReportForYear(targetYear);
    }

    return {
        generateAnnualTaxReport,
        computePositionsAtDate,
        computeMonthlyTrading,
        showIRReportModal
    };
}));
