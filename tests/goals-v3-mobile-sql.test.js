// ==========================================================================
// TONUCONTROLE - MOBILE AURORA + SQL V3 + ROLLBACK V3 INTEGRATION TESTS
// Executa em VM isolada carregando js/core.js, js/sync.js, js/goals.js (compat)
// e os scripts reais extraídos de pages/mobile/goals.html, além de validação
// estática e simulação comportamental de goals_v3_hardening.sql e rollback.
// ==========================================================================

const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const webcrypto = require('crypto').webcrypto;

const ROOT = path.join(__dirname, '..');

function loadFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractInlineScripts(html) {
    const scripts = [];
    const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
        if (m[1] && m[1].trim()) scripts.push(m[1]);
    }
    return scripts;
}

function extractHtmlIds(html) {
    const ids = new Set();
    const re = /\bid=["']([^"']+)["']/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
        ids.add(m[1]);
    }
    return ids;
}

// ==========================================================================
// IN-MEMORY INDEXEDDB MOCK (compartilhável entre Mobile/Desktop/reloads)
// ==========================================================================
function createSharedIndexedDB() {
    const stores = {
        sync_queue: new Map(),
        shared_target_data: new Map(),
        offline_entity_cache: new Map()
    };
    const autoInc = {
        sync_queue: 0,
        shared_target_data: 0
    };

    function makeReq(executor) {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        Promise.resolve().then(() => {
            try {
                const res = executor();
                req.result = res;
                if (typeof req.onsuccess === 'function') {
                    req.onsuccess({ target: { result: res } });
                }
            } catch (err) {
                req.error = err;
                if (typeof req.onerror === 'function') {
                    req.onerror({ target: { error: err } });
                }
            }
        });
        return req;
    }

    const dbObj = {
        objectStoreNames: {
            contains: (name) => Object.prototype.hasOwnProperty.call(stores, name)
        },
        createObjectStore: (name) => {
            if (!stores[name]) stores[name] = new Map();
            return { createIndex: () => {} };
        },
        transaction: () => ({
            objectStore: (name) => {
                const map = stores[name];
                return {
                    add: (item) => makeReq(() => {
                        const copy = JSON.parse(JSON.stringify(item));
                        const key = ++autoInc[name];
                        copy.id = key;
                        map.set(key, copy);
                        return key;
                    }),
                    put: (item) => makeReq(() => {
                        const copy = JSON.parse(JSON.stringify(item));
                        const key = name === 'offline_entity_cache' ? copy.key : copy.id;
                        map.set(key, copy);
                        return key;
                    }),
                    get: (key) => makeReq(() => {
                        const v = map.get(key);
                        return v ? JSON.parse(JSON.stringify(v)) : undefined;
                    }),
                    getAll: () => makeReq(() => Array.from(map.values()).map(v => JSON.parse(JSON.stringify(v)))),
                    delete: (key) => makeReq(() => {
                        map.delete(key);
                        return true;
                    }),
                    clear: () => makeReq(() => {
                        map.clear();
                        return true;
                    })
                };
            }
        })
    };

    return {
        indexedDB: {
            open: () => {
                const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
                Promise.resolve().then(() => {
                    req.result = dbObj;
                    if (typeof req.onsuccess === 'function') {
                        req.onsuccess({ target: { result: dbObj } });
                    }
                });
                return req;
            }
        },
        inspectQueueRaw: () => Array.from(stores.sync_queue.values()).map(v => JSON.parse(JSON.stringify(v))),
        inspectCacheRaw: (key) => {
            const v = stores.offline_entity_cache.get(key);
            return v ? JSON.parse(JSON.stringify(v)) : null;
        }
    };
}

function createElementMock(id = '') {
    const classSet = new Set();
    let _textContent = '';
    let _innerHTML = '';
    return {
        id,
        value: '',
        checked: false,
        disabled: false,
        readOnly: false,
        required: false,
        title: '',
        placeholder: '',
        get textContent() { return _textContent; },
        set textContent(v) {
            _textContent = String(v ?? '');
            _innerHTML = _textContent.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        },
        get innerHTML() { return _innerHTML; },
        set innerHTML(v) {
            _innerHTML = String(v ?? '');
            _textContent = _innerHTML;
        },
        style: {},
        dataset: {},
        classList: {
            add: (...cls) => cls.forEach(c => classSet.add(c)),
            remove: (...cls) => cls.forEach(c => classSet.delete(c)),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classSet.has(c)) classSet.delete(c);
                    else classSet.add(c);
                } else if (force) classSet.add(c);
                else classSet.delete(c);
            },
            contains: (c) => classSet.has(c)
        },
        appendChild: () => {},
        removeChild: () => {},
        remove: () => {},
        focus: () => {},
        reset: () => {},
        querySelector: () => createElementMock(),
        querySelectorAll: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
        setAttribute: () => {},
        getAttribute: () => null,
        closest: () => null
    };
}

// ==========================================================================
// SIMULADOR FIEL DA LÓGICA SQL V3 (TRIGGERS, RLS, FIFO, BACKFILL, ROLLBACK)
// ==========================================================================
function createPostgresV3Server(defaultUserId = '11111111-1111-4111-8111-111111111111') {
    const state = {
        goals: [],
        deposits: [],
        withdrawals: [],
        allocations: [],
        historyArchive: [],
        rpcCalls: [],
        tableMutations: [],
        rpcInterceptor: null,
        tableInterceptor: null,
        goalRpcActive: false,
        rolledBackToV2: false
    };

    const round2 = (n) => Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;

    function rebuildFifoForGoal(goalId, userId) {
        const g = state.goals.find(x => String(x.id) === String(goalId) && String(x.user_id) === String(userId));
        if (!g) throw { code: 'P0001', message: 'Meta não encontrada para reconstrução FIFO' };

        // Remove antigas alocações da meta
        state.allocations = state.allocations.filter(a => String(a.goal_id) !== String(goalId));

        const deps = state.deposits
            .filter(d => String(d.goal_id) === String(goalId) && String(d.user_id) === String(userId))
            .sort((a, b) => String(a.deposit_date).localeCompare(String(b.deposit_date))
                || String(a.created_at || '').localeCompare(String(b.created_at || ''))
                || String(a.id).localeCompare(String(b.id)));

        const wds = state.withdrawals
            .filter(w => String(w.goal_id) === String(goalId) && String(w.user_id) === String(userId))
            .sort((a, b) => String(a.withdrawal_date).localeCompare(String(b.withdrawal_date))
                || String(a.created_at || '').localeCompare(String(b.created_at || ''))
                || String(a.id).localeCompare(String(b.id)));

        const sumDeps = round2(deps.reduce((s, d) => s + Number(d.amount || 0), 0));
        const sumWds = round2(wds.reduce((s, w) => s + Number(w.amount || 0), 0));
        const vLegacyOpening = round2(Number(g.current_amount || 0) - (sumDeps - sumWds));
        if (vLegacyOpening < -0.001) {
            throw { code: 'P0001', message: 'Divergência histórica negativa detectada (v_legacy_opening < 0)' };
        }

        const lots = [];
        if (vLegacyOpening > 0) {
            lots.push({ id: null, deposit_date: '0000-01-01', remaining: vLegacyOpening, isLegacy: true });
        }
        deps.forEach(d => {
            d.remaining_amount = round2(d.amount);
            lots.push({ id: d.id, deposit_date: d.deposit_date, remaining: d.remaining_amount, depRef: d });
        });

        for (const w of wds) {
            let need = round2(w.amount);
            for (const lot of lots) {
                if (need <= 0) break;
                if (lot.remaining <= 0) continue;
                if (lot.deposit_date > w.withdrawal_date) continue;
                const take = round2(Math.min(lot.remaining, need));
                lot.remaining = round2(lot.remaining - take);
                need = round2(need - take);
                if (lot.id && lot.depRef) {
                    lot.depRef.remaining_amount = lot.remaining;
                    state.allocations.push({
                        id: `alloc-${w.id}-${lot.id}`,
                        user_id: userId,
                        goal_id: goalId,
                        withdrawal_id: w.id,
                        deposit_id: lot.id,
                        allocated_amount: take
                    });
                }
            }
            if (need > 0.001) {
                throw { code: 'P0001', message: `Saldo FIFO cronológico insuficiente na data ${w.withdrawal_date} (faltam ${need.toFixed(2)})` };
            }
        }
    }

    function runPreConditionsCheck() {
        for (const g of state.goals) {
            if (round2(g.current_amount) < 0) {
                throw { code: 'P0001', message: 'Pre-condição falhou: meta com current_amount negativo' };
            }
            const deps = state.deposits.filter(d => d.goal_id === g.id);
            const wds = state.withdrawals.filter(w => w.goal_id === g.id);
            const sumD = round2(deps.reduce((s, d) => s + Number(d.amount), 0));
            const sumW = round2(wds.reduce((s, w) => s + Number(w.amount), 0));
            if (round2(Number(g.current_amount) - (sumD - sumW)) < 0) {
                throw { code: 'P0001', message: 'Pre-condição falhou: saldo histórico negativo (v_legacy_opening < 0)' };
            }
        }
        return true;
    }

    function enforceGoalWriteIntegrity(op, oldRow, newRow) {
        if (state.rolledBackToV2) return;
        if (op === 'INSERT') {
            if (!newRow.type) {
                throw { code: 'P0001', message: 'O campo type é obrigatório para novas metas.' };
            }
            if (!['financial', 'project', 'habit', 'dividends', 'wealth', 'net_worth'].includes(newRow.type)) {
                throw { code: '23514', message: 'goals_type_check violated' };
            }
            if (newRow.type === 'financial' && round2(newRow.current_amount) !== 0) {
                throw { code: 'P0001', message: 'Novas metas financeiras devem iniciar com current_amount = 0.' };
            }
        }
        if (op === 'UPDATE') {
            if (oldRow.type !== null && newRow.type === null) {
                throw { code: 'P0001', message: 'Não é permitido remover o type de uma meta já classificada.' };
            }
            if (oldRow.type !== newRow.type) {
                const hasMov = state.deposits.some(d => d.goal_id === oldRow.id)
                    || state.withdrawals.some(w => w.goal_id === oldRow.id);
                if (hasMov) {
                    throw { code: 'P0001', message: 'Não é permitido alterar o tipo de meta que já possui movimentações.' };
                }
            }
            const effectiveType = newRow.type ?? oldRow.type ?? 'financial';
            const wasFin = oldRow.type === 'financial' || oldRow.type === null;
            const isFin = effectiveType === 'financial';
            if ((wasFin || isFin) && round2(newRow.current_amount) !== round2(oldRow.current_amount)) {
                if (!state.goalRpcActive) {
                    throw { code: 'P0001', message: 'Saldo financeiro só pode ser alterado via RPCs financeiras V3.' };
                }
            }
        }
    }

    function fromTable(table, userId = defaultUserId) {
        const filters = [];
        let op = 'select';
        let payload = null;
        let singleMode = null;

        const builder = {
            select: () => builder,
            insert: (rows) => { op = 'insert'; payload = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: (vals) => { op = 'update'; payload = { ...vals }; return builder; },
            delete: () => { op = 'delete'; return builder; },
            eq: (col, val) => { filters.push({ type: 'eq', col, val }); return builder; },
            is: (col, val) => { filters.push({ type: 'is', col, val }); return builder; },
            order: () => builder,
            limit: () => builder,
            maybeSingle: () => { singleMode = 'maybeSingle'; return execute(); },
            single: () => { singleMode = 'single'; return execute(); },
            then: (res, rej) => execute().then(res, rej)
        };

        async function execute() {
            state.tableMutations.push({ table, op, payload, filters: [...filters] });
            if (typeof state.tableInterceptor === 'function') {
                const intercepted = await state.tableInterceptor({ table, op, payload, filters });
                if (intercepted !== undefined) return intercepted;
            }

            const matches = (row) => filters.every(f => {
                if (f.type === 'eq') return String(row[f.col]) === String(f.val);
                if (f.type === 'is') return f.val === null ? (row[f.col] === null || row[f.col] === undefined) : row[f.col] === f.val;
                return true;
            });

            if (table === 'goal_deposits' && op !== 'select') {
                if (!state.rolledBackToV2) {
                    return { data: null, error: { code: '42501', status: 403, message: 'permission denied for table goal_deposits' } };
                }
            }
            if ((table === 'goal_withdrawals' || table === 'goal_withdrawal_allocations' || table === 'goal_history_archive') && op !== 'select') {
                return { data: null, error: { code: '42501', status: 403, message: `permission denied for table ${table}` } };
            }

            if (table === 'goals') {
                if (op === 'select') {
                    const rows = state.goals.filter(matches).map(r => ({ ...r }));
                    return { data: singleMode ? (rows[0] || null) : rows, error: null };
                }
                if (op === 'insert') {
                    const inserted = [];
                    for (const row of payload) {
                        if (state.goals.some(g => String(g.id) === String(row.id))) {
                            return { data: null, error: { code: '23505', status: 409, message: 'duplicate key value violates unique constraint' } };
                        }
                        const rec = { deleted_at: null, current_amount: 0, completed: false, ...row };
                        try {
                            enforceGoalWriteIntegrity('INSERT', null, rec);
                        } catch (err) {
                            return { data: null, error: err };
                        }
                        state.goals.push(rec);
                        inserted.push({ ...rec });
                    }
                    return { data: singleMode ? inserted[0] : inserted, error: null };
                }
                if (op === 'update') {
                    const matched = state.goals.filter(r => matches(r) && !r.deleted_at);
                    const updatedOut = [];
                    for (const r of matched) {
                        const candidate = { ...r, ...payload };
                        try {
                            enforceGoalWriteIntegrity('UPDATE', r, candidate);
                        } catch (err) {
                            return { data: null, error: err };
                        }
                        Object.assign(r, candidate);
                        updatedOut.push({ ...r });
                    }
                    return { data: singleMode ? (updatedOut[0] || null) : updatedOut, error: null };
                }
                if (op === 'delete') {
                    if (!state.rolledBackToV2) {
                        const toArchive = state.goals.filter(matches);
                        for (const g of toArchive) {
                            state.historyArchive.push({ goal_id: g.id, user_id: g.user_id, snapshot: { ...g } });
                        }
                    }
                    state.goals = state.goals.filter(r => !matches(r));
                    return { data: [], error: null };
                }
            }

            if (table === 'goal_deposits') {
                if (op === 'select') {
                    const rows = state.deposits.filter(matches).map(r => ({ ...r }));
                    return { data: singleMode ? (rows[0] || null) : rows, error: null };
                }
                if (op === 'delete' && state.rolledBackToV2) {
                    // Em rollback V2, gwa_deposit_id_fkey tem ON DELETE CASCADE
                    const removed = state.deposits.filter(matches);
                    const removedIds = new Set(removed.map(d => String(d.id)));
                    state.allocations = state.allocations.filter(a => !removedIds.has(String(a.deposit_id)));
                    state.deposits = state.deposits.filter(d => !matches(d));
                    return { data: [], error: null };
                }
            }

            if (table === 'goal_withdrawals') {
                const rows = state.withdrawals.filter(matches).map(r => ({ ...r }));
                return { data: singleMode ? (rows[0] || null) : rows, error: null };
            }

            return { data: singleMode ? null : [], error: null };
        }

        return builder;
    }

    async function rpc(fnName, params, userId = defaultUserId) {
        state.rpcCalls.push({ fnName, params: { ...params } });
        if (typeof state.rpcInterceptor === 'function') {
            const intercepted = await state.rpcInterceptor(fnName, params, state);
            if (intercepted !== undefined) return intercepted;
        }

        if (fnName === 'register_goal_deposit') {
            const { p_movement_id, p_goal_id, p_amount, p_deposit_date, p_source, p_note } = params;
            const prev = state.deposits.find(d => String(d.client_request_id || d.id) === String(p_movement_id) && String(d.user_id) === String(userId));
            if (prev) {
                if (String(prev.goal_id) !== String(p_goal_id) || Math.abs(Number(prev.amount) - round2(p_amount)) > 0.001) {
                    return { data: null, error: { code: '23505', message: 'Conflito de idempotência para p_movement_id' } };
                }
                const g = state.goals.find(x => String(x.id) === String(p_goal_id));
                return { data: { already_processed: true, goal: g ? { ...g } : null, deposit: { ...prev } }, error: null };
            }
            const g = state.goals.find(x => String(x.id) === String(p_goal_id) && String(x.user_id) === String(userId) && !x.deleted_at);
            if (!g) return { data: null, error: { code: 'P0001', message: 'Meta não encontrada ou arquivada' } };
            if ((g.type || 'financial') !== 'financial') {
                return { data: null, error: { code: 'P0001', message: 'Aportes financeiros exigem meta classificada como financial' } };
            }
            const amt = round2(p_amount);
            if (!amt || amt <= 0) {
                return { data: null, error: { code: 'P0001', message: 'Valor do aporte deve ser maior que zero' } };
            }
            const depDate = p_deposit_date || '2026-11-29';
            const dep = {
                id: p_movement_id,
                client_request_id: p_movement_id,
                user_id: userId,
                goal_id: g.id,
                amount: amt,
                remaining_amount: amt,
                deposit_date: depDate,
                source: p_source || 'manual',
                note: p_note ?? null,
                created_at: new Date().toISOString()
            };
            state.deposits.push(dep);
            state.goalRpcActive = true;
            try {
                const candidate = { ...g, current_amount: round2(Number(g.current_amount || 0) + amt) };
                if (candidate.target_amount > 0 && candidate.current_amount >= candidate.target_amount) {
                    candidate.completed = true;
                }
                enforceGoalWriteIntegrity('UPDATE', g, candidate);
                Object.assign(g, candidate);
                // Reconstrói FIFO caso exista resgate posterior à data do aporte retroativo
                if (state.withdrawals.some(w => String(w.goal_id) === String(g.id) && String(w.withdrawal_date) >= String(depDate))) {
                    rebuildFifoForGoal(g.id, userId);
                }
            } catch (err) {
                state.deposits = state.deposits.filter(d => d.id !== dep.id);
                state.goalRpcActive = false;
                return { data: null, error: err };
            }
            state.goalRpcActive = false;
            return { data: { already_processed: false, goal: { ...g }, deposit: { ...dep } }, error: null };
        }

        if (fnName === 'register_goal_withdrawal') {
            const { p_movement_id, p_goal_id, p_amount, p_withdrawal_date, p_reason } = params;
            const prev = state.withdrawals.find(w => String(w.client_request_id || w.id) === String(p_movement_id) && String(w.user_id) === String(userId));
            if (prev) {
                const g = state.goals.find(x => String(x.id) === String(p_goal_id));
                return { data: { already_processed: true, goal: g ? { ...g } : null, withdrawal: { ...prev } }, error: null };
            }
            const g = state.goals.find(x => String(x.id) === String(p_goal_id) && String(x.user_id) === String(userId) && !x.deleted_at);
            if (!g) return { data: null, error: { code: 'P0001', message: 'Meta não encontrada ou arquivada' } };
            if ((g.type || 'financial') !== 'financial') {
                return { data: null, error: { code: 'P0001', message: 'Resgates exigem meta financeira' } };
            }
            const amt = round2(p_amount);
            if (!amt || amt <= 0) return { data: null, error: { code: 'P0001', message: 'Valor do resgate deve ser positivo' } };
            if (amt > round2(g.current_amount) + 0.001) {
                return { data: null, error: { code: 'P0001', message: 'Saldo insuficiente para realizar o resgate' } };
            }
            const wd = {
                id: p_movement_id,
                client_request_id: p_movement_id,
                user_id: userId,
                goal_id: g.id,
                amount: amt,
                withdrawal_date: p_withdrawal_date || '2026-11-29',
                reason: p_reason ?? null,
                created_at: new Date().toISOString()
            };
            state.withdrawals.push(wd);
            state.goalRpcActive = true;
            try {
                const nextBal = round2(Number(g.current_amount || 0) - amt);
                const candidate = { ...g, current_amount: nextBal };
                if (candidate.target_amount > 0 && candidate.current_amount < candidate.target_amount) {
                    candidate.completed = false;
                }
                enforceGoalWriteIntegrity('UPDATE', g, candidate);
                Object.assign(g, candidate);
                rebuildFifoForGoal(g.id, userId);
            } catch (err) {
                state.withdrawals = state.withdrawals.filter(w => w.id !== wd.id);
                // Reverte current_amount
                g.current_amount = round2(Number(g.current_amount || 0) + amt);
                state.goalRpcActive = false;
                return { data: null, error: err };
            }
            state.goalRpcActive = false;
            return { data: { already_processed: false, goal: { ...g }, withdrawal: { ...wd } }, error: null };
        }

        if (fnName === 'remove_goal_deposit') {
            const { p_deposit_id } = params;
            const dep = state.deposits.find(d => String(d.id) === String(p_deposit_id) && String(d.user_id) === String(userId));
            if (!dep) {
                return { data: { already_removed: true, goal: null }, error: null };
            }
            const g = state.goals.find(x => String(x.id) === String(dep.goal_id) && !x.deleted_at);
            if (!g) return { data: null, error: { code: 'P0001', message: 'Meta arquivada ou inexistente' } };

            // Reconstrói FIFO defensivamente se houver resgates sem alocações
            if (state.withdrawals.some(w => String(w.goal_id) === String(g.id))
                && !state.allocations.some(a => String(a.goal_id) === String(g.id))) {
                rebuildFifoForGoal(g.id, userId);
            }

            if (round2(dep.remaining_amount) < round2(dep.amount)
                || state.allocations.some(a => String(a.deposit_id) === String(dep.id))) {
                return { data: null, error: { code: 'P0001', message: 'Aporte já parcialmente ou totalmente consumido por resgates FIFO' } };
            }

            state.goalRpcActive = true;
            state.deposits = state.deposits.filter(d => String(d.id) !== String(p_deposit_id));
            const nextBal = Math.max(0, round2(Number(g.current_amount || 0) - Number(dep.amount)));
            g.current_amount = nextBal;
            if (g.target_amount > 0 && g.current_amount < g.target_amount) g.completed = false;
            state.goalRpcActive = false;
            return { data: { already_removed: false, goal: { ...g } }, error: null };
        }

        if (fnName === 'remove_goal_withdrawal') {
            const { p_withdrawal_id } = params;
            const wd = state.withdrawals.find(w => String(w.id) === String(p_withdrawal_id) && String(w.user_id) === String(userId));
            if (!wd) {
                return { data: { already_removed: true, goal: null }, error: null };
            }
            const g = state.goals.find(x => String(x.id) === String(wd.goal_id) && !x.deleted_at);
            if (!g) return { data: null, error: { code: 'P0001', message: 'Meta arquivada ou inexistente' } };
            state.goalRpcActive = true;
            state.withdrawals = state.withdrawals.filter(w => String(w.id) !== String(p_withdrawal_id));
            g.current_amount = round2(Number(g.current_amount || 0) + Number(wd.amount));
            if (g.target_amount > 0 && g.current_amount >= g.target_amount) g.completed = true;
            rebuildFifoForGoal(g.id, userId);
            state.goalRpcActive = false;
            return { data: { already_removed: false, goal: { ...g } }, error: null };
        }

        if (fnName === 'archive_goal') {
            const { p_goal_id } = params;
            const g = state.goals.find(x => String(x.id) === String(p_goal_id) && String(x.user_id) === String(userId));
            if (!g) return { data: null, error: { code: 'P0001', message: 'Meta não encontrada' } };
            if (g.deleted_at) {
                return { data: { already_archived: true, goal: { ...g } }, error: null };
            }
            g.deleted_at = new Date().toISOString();
            return { data: { already_archived: false, goal: { ...g } }, error: null };
        }

        throw new Error(`RPC desconhecida: ${fnName}`);
    }

    return {
        state,
        fromTable,
        rpc,
        rebuildFifoForGoal,
        runPreConditionsCheck
    };
}

// ==========================================================================
// HARNESS DE VM PARA MOBILE AURORA E DESKTOP
// ==========================================================================
function createAppHarness(mode = 'mobile', options = {}) {
    const sharedDb = options.sharedDb || createSharedIndexedDB();
    const userId = options.userId || '11111111-1111-4111-8111-111111111111';
    const userEmail = options.userEmail || 'mobile@tonu.app';
    const pg = options.pg || createPostgresV3Server(userId);
    const navigatorState = {
        userAgent: 'NodeMobileTest',
        onLine: options.onLine !== undefined ? options.onLine : true,
        vibrate: () => {}
    };

    const elements = new Map();
    function getEl(id) {
        if (!elements.has(id)) elements.set(id, createElementMock(id));
        return elements.get(id);
    }

    const listeners = {};
    const toasts = [];
    const localStore = options.localStore || new Map();
    const sessionStore = options.sessionStore || new Map();
    sessionStore.set('tonu_user', JSON.stringify({ user: { id: userId, email: userEmail } }));

    const supabaseClient = {
        auth: {
            getSession: async () => ({ data: { session: { user: { id: userId, email: userEmail } } }, error: null }),
            getUser: async () => ({ data: { user: { id: userId, email: userEmail } }, error: null })
        },
        functions: {
            invoke: async () => ({ data: { cdi: { daily_rate: 0.04 } }, error: null })
        },
        from: (table) => pg.fromTable(table, userId),
        rpc: (fnName, params) => pg.rpc(fnName, params, userId)
    };

    const ctxObj = {
        window: null,
        self: null,
        globalThis: null,
        location: {
            hostname: 'localhost',
            pathname: mode === 'mobile' ? '/pages/mobile/goals.html' : '/pages/goals.html',
            origin: 'http://localhost',
            search: '',
            hash: '',
            href: `http://localhost${mode === 'mobile' ? '/pages/mobile/goals.html' : '/pages/goals.html'}`
        },
        navigator: navigatorState,
        document: {
            readyState: 'complete',
            body: createElementMock('body'),
            head: createElementMock('head'),
            documentElement: createElementMock('html'),
            getElementById: (id) => getEl(id),
            querySelector: () => createElementMock(),
            querySelectorAll: () => [],
            createElement: () => createElementMock(),
            addEventListener: (ev, cb) => {
                if (!listeners[`doc:${ev}`]) listeners[`doc:${ev}`] = [];
                listeners[`doc:${ev}`].push(cb);
            },
            removeEventListener: () => {}
        },
        addEventListener: (ev, cb) => {
            if (!listeners[ev]) listeners[ev] = [];
            listeners[ev].push(cb);
        },
        removeEventListener: () => {},
        dispatchEvent: (ev) => {
            const list = listeners[ev?.type] || [];
            list.forEach(cb => cb(ev));
        },
        CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
        localStorage: {
            getItem: (k) => localStore.has(k) ? localStore.get(k) : null,
            setItem: (k, v) => localStore.set(k, String(v)),
            removeItem: (k) => localStore.delete(k)
        },
        sessionStorage: {
            getItem: (k) => sessionStore.has(k) ? sessionStore.get(k) : null,
            setItem: (k, v) => sessionStore.set(k, String(v)),
            removeItem: (k) => sessionStore.delete(k)
        },
        indexedDB: sharedDb.indexedDB,
        crypto: webcrypto,
        supabaseClient,
        getAuthenticatedUser: async () => ({ id: userId, email: userEmail }),
        TonuConfirm: async () => true,
        TonuCrypto: options.cryptoMock || null,
        showToast: (msg, type) => { toasts.push({ msg, type }); },
        getComputedStyle: () => ({ position: 'relative' }),
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        Intl,
        Math,
        Date,
        JSON,
        Promise,
        Set,
        Map,
        Array,
        Object,
        Number,
        String,
        Boolean,
        Error,
        Uint8Array,
        URLSearchParams
    };

    ctxObj.window = ctxObj;
    ctxObj.self = ctxObj;
    ctxObj.globalThis = ctxObj;

    const context = vm.createContext(ctxObj);
    vm.runInContext(loadFile('js/core.js'), context, { filename: 'js/core.js' });
    vm.runInContext(loadFile('js/sync.js'), context, { filename: 'js/sync.js' });

    if (mode === 'mobile') {
        const html = loadFile('pages/mobile/goals.html');
        const inlineScripts = extractInlineScripts(html);
        inlineScripts.forEach((code, idx) => {
            vm.runInContext(code, context, { filename: `pages/mobile/goals.html#script-${idx}` });
        });
        context.triggerCelebrationModal = () => {};
        context.triggerGoalConfetti = () => {};
    } else {
        vm.runInContext(loadFile('js/goals.js'), context, { filename: 'js/goals.js' });
        context.triggerCelebration = () => {};
    }
    context.TonuConfirm = async () => true;

    async function bootPage() {
        const cbs = listeners['doc:DOMContentLoaded'] || [];
        for (const cb of cbs) {
            await cb();
        }
        for (let i = 0; i < 15 && !context.tonuSync.db; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await context.loadGoals();
    }

    return {
        context,
        eval: (code) => vm.runInContext(code, context),
        pg,
        server: pg.state,
        sharedDb,
        navigatorState,
        getEl,
        toasts,
        userId,
        bootPage,
        setOnline: (online) => {
            navigatorState.onLine = online;
            context.tonuSync.isOnline = online;
        }
    };
}

// ==========================================================================
// SUÍTE COMPLETA: SQL V3 + ROLLBACK + MOBILE AURORA + COMPAT DESKTOP
// ==========================================================================
async function runMobileAndSqlV3Tests() {
    const results = [];
    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err.stack || err.message });
        }
    }

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    // 0A. Validação sintática dos scripts inline e IDs do HTML Mobile Aurora
    await test('0A. Scripts inline de pages/mobile/goals.html compilam sem SyntaxError e IDs de modais existem no HTML', async () => {
        const html = loadFile('pages/mobile/goals.html');
        const scripts = extractInlineScripts(html);
        assert.ok(scripts.length >= 1, 'Deve existir script inline em pages/mobile/goals.html');
        scripts.forEach((code, i) => {
            new vm.Script(code, { filename: `pages/mobile/goals.html#script-${i}` });
        });
        const ids = extractHtmlIds(html);
        [
            'goalsContainer', 'modalGoal', 'goalForm', 'goalEditId', 'goalType', 'goalTitle',
            'goalTarget', 'goalCurrent', 'goalDeadline', 'goalCategory', 'goalColor', 'goalCdiPercent',
            'goalCycleSelect', 'modalDeposit', 'depositGoalId', 'depositAmount',
            'modalWithdraw', 'withdrawGoalId', 'withdrawAmount',
            'modalMobileYield', 'mobileYieldCdiInput', 'mobileQuickDepositAmt', 'mobileQuickDepositDate',
            'mobileGoalDepositsList', 'heroTotalAcumulado', 'heroTotalAlvo', 'heroMetasConcluidas',
            'heroProgressPct', 'heroProgressFill', 'heroRemainingText',
            'mobileGoalsAnalyticsCard', 'btnMobileTabEvolucao', 'btnMobileTabCdi',
            'mobileGoalsEvolutionChart', 'mobileGoalsSearchInput',
            'mobileCountAll', 'mobileCountProject', 'mobileCountMoney', 'mobileCountAuto', 'mobileCountCompleted',
            'mobileRecentDepositsSection', 'mobileGoalsTipBanner',
            'modalMobileCdiSimulator', 'modalMobileConquests', 'modalMobileMovements'
        ].forEach(id => assert.ok(ids.has(id), `ID obrigatório ausente no HTML mobile: #${id}`));
    });

    // 0B. Auditoria estrutural de goals_v3_hardening.sql e goals_v3_rollback.sql
    await test('0B. Auditoria estrutural SQL V3 e Rollback V3: triggers, REVOKEs, zero {public}, ON DELETE CASCADE, archive_goal compat', async () => {
        const v3 = loadFile('migrations/goals_v3_hardening.sql');
        const rb = loadFile('migrations/goals_v3_rollback.sql');

        // Hardening V3
        assert.ok(v3.includes('v_legacy_opening'), 'V3 deve validar v_legacy_opening nas pré-condições e backfill');
        assert.ok(v3.includes('REVOKE ALL ON TABLE public.goal_deposits FROM anon, PUBLIC, authenticated'), 'V3 deve revogar todas permissões de goal_deposits antes do GRANT SELECT');
        assert.ok(v3.includes('GRANT SELECT ON TABLE public.goal_deposits TO authenticated'), 'V3 deve conceder somente SELECT em goal_deposits');
        assert.ok(v3.includes('REVOKE ALL ON TABLE public.goal_withdrawals FROM anon, PUBLIC, authenticated'), 'V3 deve revogar todas permissões de goal_withdrawals antes do GRANT SELECT');
        assert.ok(v3.includes('GRANT SELECT ON TABLE public.goal_withdrawals TO authenticated'), 'V3 deve conceder somente SELECT em goal_withdrawals');
        assert.ok(v3.includes('enforce_goal_write_integrity'), 'V3 deve criar trigger enforce_goal_write_integrity');
        assert.ok(v3.includes("tonu.goal_rpc_active"), 'V3 deve usar GUC transacional tonu.goal_rpc_active');
        assert.ok(v3.includes('REVOKE ALL ON FUNCTION public._rebuild_goal_fifo_allocations(uuid, uuid) FROM PUBLIC, anon, authenticated'));
        assert.ok(v3.includes('REVOKE ALL ON FUNCTION public.enforce_goal_write_integrity() FROM PUBLIC, anon, authenticated'));
        assert.ok(v3.includes('REVOKE ALL ON FUNCTION public.archive_goal_before_delete() FROM PUBLIC, anon, authenticated'));
        assert.ok(v3.includes('REVOKE ALL ON FUNCTION public.validate_goal_withdrawal_allocation() FROM PUBLIC, anon, authenticated'));
        assert.ok(/ADD\s+CONSTRAINT\s+goals_type_check\s+CHECK\s*\(\s*type\s+IS\s+NULL\s+OR\s+type\s+IN/i.test(v3), 'V3 deve preservar linhas legadas type IS NULL sem violar constraint');
        assert.ok(v3.includes('ALREADY_REMOVED') || v3.includes('already_removed'), 'remove_goal_deposit / remove_goal_withdrawal devem retornar already_removed');
        assert.ok(v3.includes('PERFORM public._rebuild_goal_fifo_allocations(v_rec.id, v_rec.user_id)'), 'Seção 9 deve executar backfill transacional FIFO');

        // Verifica que todas CREATE POLICY no V3 têm TO authenticated
        const v3Policies = v3.match(/CREATE POLICY[\s\S]*?;/gi) || [];
        assert.ok(v3Policies.length >= 6);
        v3Policies.forEach(p => assert.ok(/\bTO\s+authenticated\b/i.test(p), `Política V3 sem TO authenticated: ${p.slice(0, 80)}`));

        // Rollback V3
        assert.ok(rb.includes('DROP TRIGGER IF EXISTS trg_enforce_goal_write_integrity ON public.goals'));
        assert.ok(rb.includes('DROP FUNCTION IF EXISTS public.enforce_goal_write_integrity()'));
        assert.ok(rb.includes('gwa_deposit_id_fkey') && rb.includes('ON DELETE CASCADE'), 'Rollback deve recriar gwa_deposit_id_fkey com ON DELETE CASCADE');
        assert.ok(rb.includes('CREATE OR REPLACE FUNCTION public.archive_goal'), 'Rollback deve manter archive_goal(uuid) compatível');
        assert.ok((rb.match(/deleted_at\s+IS\s+NULL/gi) || []).length >= 7, 'Rollback deve preservar deleted_at IS NULL em policies e RPCs V2');
        const rbPolicies = rb.match(/CREATE POLICY[\s\S]*?;/gi) || [];
        assert.ok(rbPolicies.length >= 16);
        rbPolicies.forEach(p => assert.ok(/\bTO\s+authenticated\b/i.test(p), `Política Rollback sem TO authenticated: ${p.slice(0, 80)}`));
    });

    // 1. Aporte online Mobile (handleDepositSubmit, quickAddMobileAmount, handleMobileQuickDeposit)
    await test('1. Aporte online Mobile usa register_goal_deposit em todos os 3 pontos e atualiza saldo confirmado pelo servidor', async () => {
        const h = createAppHarness('mobile');
        const goalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Reserva Mobile',
            target_amount: 3000, current_amount: 100, cdi_percent: 100, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        await h.context.quickAddMobileAmount(goalId, 500);
        assert.strictEqual(h.server.rpcCalls[0].fnName, 'register_goal_deposit');
        assert.strictEqual(h.server.rpcCalls[0].params.p_source, 'quick_add');
        assert.ok(UUID_RE.test(h.server.rpcCalls[0].params.p_movement_id));

        h.getEl('depositGoalId').value = goalId;
        h.getEl('depositAmount').value = '250';
        await h.context.handleDepositSubmit({ preventDefault: () => {} });
        assert.strictEqual(h.server.rpcCalls[1].fnName, 'register_goal_deposit');
        assert.strictEqual(h.server.rpcCalls[1].params.p_source, 'manual');

        h.eval(`currentMobileYieldGoalId = '${goalId}'`);
        h.getEl('mobileQuickDepositAmt').value = '150';
        h.getEl('mobileQuickDepositDate').value = '2026-04-15';
        await h.context.handleMobileQuickDeposit({ preventDefault: () => {} });
        assert.strictEqual(h.server.rpcCalls[2].fnName, 'register_goal_deposit');
        assert.strictEqual(h.server.rpcCalls[2].params.p_source, 'yield_modal');
        assert.strictEqual(h.server.rpcCalls[2].params.p_deposit_date, '2026-04-15');

        const g = h.eval('goals').find(x => x.id === goalId);
        assert.strictEqual(g.current_amount, 1000);
        assert.strictEqual(g._confirmedAmount, 1000);
        assert.strictEqual(g._projectedAmount, 1000);
        assert.ok(!h.server.tableMutations.some(m => m.table === 'goal_deposits' && m.op === 'insert'));
    });

    // 2. Aporte offline + sincronização posterior Mobile
    await test('2. Aporte offline Mobile preserva saldo confirmado e projectedAmount após reload e reconcilia ao voltar online', async () => {
        const sharedDb = createSharedIndexedDB();
        const pg = createPostgresV3Server('11111111-1111-4111-8111-111111111111');
        const goalId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        pg.state.goals.push({
            id: goalId, user_id: '11111111-1111-4111-8111-111111111111', type: 'financial',
            title: 'Viagem Mobile', target_amount: 2000, current_amount: 200, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });

        const h1 = createAppHarness('mobile', { sharedDb, pg });
        await h1.bootPage();
        h1.setOnline(false);

        const res = await h1.context.quickAddMobileAmount(goalId, 300);
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.queued, true);

        const gOff = h1.eval('goals').find(g => g.id === goalId);
        assert.strictEqual(gOff.current_amount, 200);
        assert.strictEqual(gOff._confirmedAmount, 200);
        assert.strictEqual(gOff._projectedAmount, 500);
        assert.strictEqual(gOff._hasPendingOps, true);

        const h2 = createAppHarness('mobile', { sharedDb, pg, onLine: false });
        await h2.bootPage();
        const gReloaded = h2.eval('goals').find(g => g.id === goalId);
        assert.strictEqual(gReloaded._confirmedAmount, 200);
        assert.strictEqual(gReloaded._projectedAmount, 500);

        h2.setOnline(true);
        const flush = await h2.context.tonuSync.flushQueue();
        assert.strictEqual(flush.successCount, 1);
        await h2.context.loadGoals();
        const gSynced = h2.eval('goals').find(g => g.id === goalId);
        assert.strictEqual(gSynced.current_amount, 500);
        assert.strictEqual(gSynced._projectedAmount, 500);
        assert.strictEqual(gSynced._hasPendingOps, false);
    });

    // 3. Reprocessamento idempotente do mesmo aporte
    await test('3. Reprocessamento idempotente do mesmo aporte não duplica depósito nem saldo (already_processed)', async () => {
        const h = createAppHarness('mobile');
        const goalId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Idempotente',
            target_amount: 1000, current_amount: 0, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        const fixedMoveId = h.context.generateMovementUUID();
        const r1 = await h.context.registerGoalDepositFlow({ goalId, amount: 250, depositDate: '2026-06-01', movementId: fixedMoveId });
        const r2 = await h.context.registerGoalDepositFlow({ goalId, amount: 250, depositDate: '2026-06-01', movementId: fixedMoveId });
        assert.strictEqual(r1.ok, true);
        assert.strictEqual(r1.data.already_processed, false);
        assert.strictEqual(r2.ok, true);
        assert.strictEqual(r2.data.already_processed, true);
        assert.strictEqual(h.server.deposits.length, 1);
        assert.strictEqual(h.server.goals[0].current_amount, 250);
    });

    // 4. Resgate online Mobile
    await test('4. Resgate online Mobile usa register_goal_withdrawal e consome FIFO', async () => {
        const h = createAppHarness('mobile');
        const goalId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        const dep1 = 'd1111111-1111-4111-8111-111111111111';
        const dep2 = 'd2222222-2222-4222-8222-222222222222';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Resgate FIFO',
            target_amount: 2000, current_amount: 700, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        h.server.deposits.push(
            { id: dep1, user_id: h.userId, goal_id: goalId, amount: 400, remaining_amount: 400, deposit_date: '2026-01-10' },
            { id: dep2, user_id: h.userId, goal_id: goalId, amount: 300, remaining_amount: 300, deposit_date: '2026-02-10' }
        );
        await h.bootPage();

        h.getEl('withdrawGoalId').value = goalId;
        h.getEl('withdrawAmount').value = '500';
        await h.context.handleWithdrawSubmit({ preventDefault: () => {} });

        assert.strictEqual(h.server.goals[0].current_amount, 200);
        assert.strictEqual(h.server.deposits.find(d => d.id === dep1).remaining_amount, 0);
        assert.strictEqual(h.server.deposits.find(d => d.id === dep2).remaining_amount, 200);
    });

    // 5. Resgate offline + sincronização posterior
    await test('5. Resgate offline Mobile entra após aporte pendente e executa FIFO em ordem estrita', async () => {
        const h = createAppHarness('mobile');
        const goalId = 'e5555555-5555-4555-8555-555555555555';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Aporte+Resgate Off',
            target_amount: 2000, current_amount: 100, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        // Pré-deposita 100 para ter cobertura FIFO inicial
        h.server.deposits.push({ id: 'e0000000-0000-4000-8000-000000000001', user_id: h.userId, goal_id: goalId, amount: 100, remaining_amount: 100, deposit_date: '2026-01-01' });
        await h.bootPage();

        h.setOnline(false);
        await h.context.quickAddMobileAmount(goalId, 500);
        h.getEl('withdrawGoalId').value = goalId;
        h.getEl('withdrawAmount').value = '400';
        await h.context.handleWithdrawSubmit({ preventDefault: () => {} });

        const q = await h.context.tonuSync.getQueue();
        assert.strictEqual(q.length, 2);
        assert.strictEqual(q[0].action, 'REGISTER_GOAL_DEPOSIT');
        assert.strictEqual(q[1].action, 'REGISTER_GOAL_WITHDRAWAL');
        assert.strictEqual(h.eval('goals')[0]._projectedAmount, 200);

        h.setOnline(true);
        const flush = await h.context.tonuSync.flushQueue();
        assert.strictEqual(flush.successCount, 2);
        assert.strictEqual(h.server.goals[0].current_amount, 200);
    });

    // 6. Bloqueio de resgate acima do saldo disponível
    await test('6. Resgate acima do saldo efetivo é bloqueado no client Mobile e também na RPC se contornado', async () => {
        const h = createAppHarness('mobile');
        const goalId = 'f6666666-6666-4666-8666-666666666666';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Limite',
            target_amount: 1000, current_amount: 150, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        h.server.deposits.push({ id: 'f0000000-0000-4000-8000-000000000001', user_id: h.userId, goal_id: goalId, amount: 150, remaining_amount: 150, deposit_date: '2026-01-01' });
        await h.bootPage();

        h.getEl('withdrawGoalId').value = goalId;
        h.getEl('withdrawAmount').value = '200';
        await h.context.handleWithdrawSubmit({ preventDefault: () => {} });
        assert.strictEqual(h.server.rpcCalls.length, 0);
        assert.strictEqual(h.server.goals[0].current_amount, 150);

        // Se tentar direto na RPC:
        const rpcFail = await h.pg.rpc('register_goal_withdrawal', {
            p_movement_id: h.context.generateMovementUUID(),
            p_goal_id: goalId,
            p_amount: 200,
            p_withdrawal_date: '2026-11-29',
            p_reason: null
        });
        assert.ok(rpcFail.error && rpcFail.error.code === 'P0001');
    });

    // 7. Estorno de aporte não consumido via remove_goal_deposit
    await test('7. deleteMobileGoalDeposit estorna lote livre via remove_goal_deposit sem DELETE direto', async () => {
        const h = createAppHarness('mobile');
        const goalId = '71111111-1111-4111-8111-111111111111';
        const depId = '72222222-2222-4222-8222-222222222222';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Estorno Mobile',
            target_amount: 1000, current_amount: 300, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        h.server.deposits.push({ id: depId, user_id: h.userId, goal_id: goalId, amount: 300, remaining_amount: 300, deposit_date: '2026-02-01' });
        await h.bootPage();

        h.eval(`currentMobileYieldGoalId = '${goalId}'`);
        await h.context.deleteMobileGoalDeposit(depId, 300);

        assert.strictEqual(h.server.goals[0].current_amount, 0);
        assert.strictEqual(h.server.deposits.length, 0);
        assert.ok(!h.server.tableMutations.some(m => m.table === 'goal_deposits' && m.op === 'delete'));
    });

    // 8. Bloqueio de estorno de aporte consumido no FIFO
    await test('8. Estorno de aporte já consumido no FIFO é bloqueado, mantém saldo e não entra na fila', async () => {
        const h = createAppHarness('mobile');
        const goalId = '81111111-1111-4111-8111-111111111111';
        const depId = '82222222-2222-4222-8222-222222222222';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Consumido FIFO',
            target_amount: 1000, current_amount: 400, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        h.server.deposits.push({ id: depId, user_id: h.userId, goal_id: goalId, amount: 400, remaining_amount: 400, deposit_date: '2026-01-01' });
        await h.pg.rpc('register_goal_deposit', {
            p_movement_id: '83333333-3333-4333-8333-333333333333',
            p_goal_id: goalId, p_amount: 200, p_deposit_date: '2026-02-01', p_source: 'manual', p_note: null
        });
        await h.pg.rpc('register_goal_withdrawal', {
            p_movement_id: '84444444-4444-4444-8444-444444444444',
            p_goal_id: goalId, p_amount: 100, p_withdrawal_date: '2026-03-01', p_reason: null
        });
        await h.bootPage();

        h.eval(`currentMobileYieldGoalId = '${goalId}'`);
        await h.context.deleteMobileGoalDeposit(depId, 400);

        assert.strictEqual(h.server.goals[0].current_amount, 500);
        assert.strictEqual((await h.context.tonuSync.getQueue()).length, 0);
        assert.ok(h.server.deposits.some(d => d.id === depId));
    });

    // 9. Repetição idempotente de remoção já aplicada
    await test('9. Repetição idempotente de remove_goal_deposit e remove_goal_withdrawal retorna already_removed=true sem alterar saldo', async () => {
        const pg = createPostgresV3Server();
        const gId = '91111111-1111-4111-8111-111111111111';
        const dId = '92222222-2222-4222-8222-222222222222';
        const wId = '93333333-3333-4333-8333-333333333333';
        pg.state.goals.push({ id: gId, user_id: '11111111-1111-4111-8111-111111111111', type: 'financial', title: 'Idem', target_amount: 1000, current_amount: 0, completed: false, deleted_at: null });

        await pg.rpc('register_goal_deposit', { p_movement_id: dId, p_goal_id: gId, p_amount: 300, p_deposit_date: '2026-01-10', p_source: 'manual', p_note: null });
        await pg.rpc('register_goal_withdrawal', { p_movement_id: wId, p_goal_id: gId, p_amount: 100, p_withdrawal_date: '2026-02-10', p_reason: null });

        const rw1 = await pg.rpc('remove_goal_withdrawal', { p_withdrawal_id: wId });
        const rw2 = await pg.rpc('remove_goal_withdrawal', { p_withdrawal_id: wId });
        assert.strictEqual(rw1.data.already_removed, false);
        assert.strictEqual(rw2.data.already_removed, true);
        assert.strictEqual(pg.state.goals[0].current_amount, 300);

        const rd1 = await pg.rpc('remove_goal_deposit', { p_deposit_id: dId });
        const rd2 = await pg.rpc('remove_goal_deposit', { p_deposit_id: dId });
        assert.strictEqual(rd1.data.already_removed, false);
        assert.strictEqual(rd2.data.already_removed, true);
        assert.strictEqual(pg.state.goals[0].current_amount, 0);
    });

    // 10. Bloqueio de movimentação e edição em meta arquivada
    await test('10. Meta arquivada ou com ARCHIVE_GOAL pendente bloqueia aporte, resgate, estorno e edição no Mobile e no SQL', async () => {
        const h = createAppHarness('mobile');
        const gId = 'a1111111-1111-4111-8111-111111111111';
        h.server.goals.push({
            id: gId, user_id: h.userId, type: 'financial', title: 'Arquivar Mobile',
            target_amount: 1000, current_amount: 200, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        h.server.deposits.push({ id: 'a2222222-2222-4222-8222-222222222222', user_id: h.userId, goal_id: gId, amount: 200, remaining_amount: 200, deposit_date: '2026-01-01' });
        await h.bootPage();

        h.setOnline(false);
        await h.context.deleteGoal(gId);
        assert.strictEqual(h.eval('goals').some(g => g.id === gId), false);

        const rDep = await h.context.registerGoalDepositFlow({ goalId: gId, amount: 50 });
        assert.strictEqual(rDep.ok, false);

        // Volta online e arquiva no servidor
        h.setOnline(true);
        await h.context.tonuSync.flushQueue();
        assert.ok(h.server.goals[0].deleted_at !== null);

        // Banco também bloqueia movimentação em meta já arquivada
        const sqlDep = await h.pg.rpc('register_goal_deposit', {
            p_movement_id: h.context.generateMovementUUID(), p_goal_id: gId, p_amount: 50, p_deposit_date: '2026-11-29', p_source: 'manual', p_note: null
        });
        assert.ok(sqlDep.error && sqlDep.error.code === 'P0001');
        const sqlUpd = await h.pg.fromTable('goals').update({ title: 'Tentativa' }).eq('id', gId);
        assert.strictEqual(sqlUpd.data.length, 0);
    });

    // 11. Criação offline de meta financeira com saldo inicial > 0
    await test('11. Criação offline Mobile gera UUID v4 real, insere com current_amount=0 e encadeia REGISTER_GOAL_DEPOSIT', async () => {
        const h = createAppHarness('mobile');
        await h.bootPage();
        h.setOnline(false);

        h.getEl('goalEditId').value = '';
        h.getEl('goalType').value = 'financial';
        h.eval("selectedMobileType = 'financial'");
        h.getEl('goalTitle').value = 'Meta Mobile Offline';
        h.getEl('goalTarget').value = '5000';
        h.getEl('goalCurrent').value = '750';
        h.getEl('goalCycleSelect').value = String(new Date().getFullYear());
        h.getEl('goalDeadline').value = `${new Date().getFullYear()}-12-31`;
        h.getEl('goalCategory').value = 'emergency';
        h.getEl('goalColor').value = '#10B981';
        h.getEl('goalCdiPercent').value = '100';

        await h.context.handleGoalSubmit({ preventDefault: () => {} });

        const q = await h.context.tonuSync.getQueue();
        assert.strictEqual(q.length, 2);
        assert.strictEqual(q[0].action, 'INSERT_GOAL');
        assert.ok(UUID_RE.test(q[0].data.id));
        assert.strictEqual(q[0].data.current_amount, 0);
        assert.strictEqual(q[1].action, 'REGISTER_GOAL_DEPOSIT');
        assert.strictEqual(q[1].data.goalId, q[0].data.id);
        assert.strictEqual(q[1].data.amount, 750);

        const localG = h.eval('goals').find(g => g.id === q[0].data.id);
        assert.strictEqual(localG._confirmedAmount, 0);
        assert.strictEqual(localG._projectedAmount, 750);

        h.setOnline(true);
        const flush = await h.context.tonuSync.flushQueue();
        assert.strictEqual(flush.successCount, 2);
        assert.strictEqual(h.server.goals[0].current_amount, 750);
    });

    // 12. Tratamento seguro de meta com ID temporário legado (offline_goal_...)
    await test('12. Meta com ID temporário legado offline_goal_... é preservada na projeção Mobile sem descarte silencioso', async () => {
        const h = createAppHarness('mobile');
        await h.bootPage();
        h.setOnline(false);

        const legacyId = 'offline_goal_1700000000_abc';
        await h.context.tonuSync.enqueue('INSERT_GOAL', {
            id: legacyId, user_id: h.userId, type: 'financial', title: 'Legada Offline',
            target_amount: 1000, current_amount: 0, target_year: new Date().getFullYear()
        });
        await h.context.tonuSync.enqueue('REGISTER_GOAL_DEPOSIT', {
            movementId: h.context.generateMovementUUID(), goalId: legacyId, userId: h.userId, amount: 120
        });

        await h.context.loadGoals();
        const gLegacy = h.eval('goals').find(g => g.id === legacyId);
        assert.ok(gLegacy, 'Meta legada com offline_goal_ não pode desaparecer');
        assert.strictEqual(gLegacy._hasLegacyTempId, true);
        assert.strictEqual(gLegacy._projectedAmount, 120);
    });

    // 13. Retry após falha transitória
    await test('13. Falha transitória (503/network) preserva item >3 tentativas com o mesmo movementId até sincronizar', async () => {
        const h = createAppHarness('mobile');
        const gId = 'c3333333-3333-4333-8333-333333333333';
        h.server.goals.push({
            id: gId, user_id: h.userId, type: 'financial', title: 'Retry Mobile',
            target_amount: 1000, current_amount: 0, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        let failCount = 0;
        h.server.rpcInterceptor = async () => {
            failCount++;
            if (failCount <= 4) return { data: null, error: { status: 503, message: 'Service Unavailable' } };
            return undefined;
        };

        const r = await h.context.quickAddMobileAmount(gId, 200);
        assert.strictEqual(r.queued, true);
        const origId = r.movementId;

        for (let i = 0; i < 3; i++) {
            const q = await h.context.tonuSync.getQueue();
            q[0].nextRetryAt = 0;
            await h.context.tonuSync.updateQueueItem(q[0]);
            await h.context.tonuSync.flushQueue();
        }
        const qMid = await h.context.tonuSync.getQueue();
        assert.strictEqual(qMid.length, 1, 'Item financeiro não pode ser descartado após 3 falhas transitórias');
        assert.strictEqual(qMid[0].data.movementId, origId);

        qMid[0].nextRetryAt = 0;
        await h.context.tonuSync.updateQueueItem(qMid[0]);
        const finalFlush = await h.context.tonuSync.flushQueue();
        assert.strictEqual(finalFlush.successCount, 1);
        assert.strictEqual(h.server.goals[0].current_amount, 200);
    });

    // 14. Falha definitiva na Meta A não bloqueia sincronização da Meta B
    await test('14. Falha definitiva na Meta A bloqueia Meta A e permite retry/descarte sem travar Meta B', async () => {
        const h = createAppHarness('mobile');
        const gA = 'd4444441-4444-4444-8444-444444444441';
        const gB = 'd4444442-4444-4444-8444-444444444442';
        h.server.goals.push(
            { id: gA, user_id: h.userId, type: 'financial', title: 'Meta A', target_amount: 1000, current_amount: 50, target_year: new Date().getFullYear(), deleted_at: null },
            { id: gB, user_id: h.userId, type: 'financial', title: 'Meta B', target_amount: 1000, current_amount: 50, target_year: new Date().getFullYear(), deleted_at: null }
        );
        await h.bootPage();
        h.setOnline(false);

        await h.context.tonuSync.enqueue('REGISTER_GOAL_WITHDRAWAL', {
            movementId: h.context.generateMovementUUID(), goalId: gA, userId: h.userId, amount: 900, withdrawalDate: '2026-11-29'
        });
        await h.context.tonuSync.enqueue('REGISTER_GOAL_DEPOSIT', {
            movementId: h.context.generateMovementUUID(), goalId: gA, userId: h.userId, amount: 100
        });
        await h.context.tonuSync.enqueue('REGISTER_GOAL_DEPOSIT', {
            movementId: h.context.generateMovementUUID(), goalId: gB, userId: h.userId, amount: 150
        });

        h.setOnline(true);
        const res = await h.context.tonuSync.flushQueue();
        assert.strictEqual(res.successCount, 1);
        assert.strictEqual(h.server.goals.find(g => g.id === gB).current_amount, 200);
        assert.strictEqual(h.server.goals.find(g => g.id === gA).current_amount, 50);

        const q = await h.context.tonuSync.getQueue();
        assert.strictEqual(q[0].status, 'failed_definitive');
        assert.strictEqual(q[1].status, 'pending');

        await h.context.discardMobileFailedGoalSync(q[0].id);
        const res2 = await h.context.tonuSync.flushQueue();
        assert.strictEqual(res2.successCount, 1);
        assert.strictEqual(h.server.goals.find(g => g.id === gA).current_amount, 150);
    });

    // 15. Reconciliação FIFO, backfill histórico, pré-condições negativas e trigger/permissões SQL V3
    await test('15. Reconciliação FIFO SQL V3: backfill histórico, aporte retroativo, bloqueio de escrita direta e atualização legada type IS NULL', async () => {
        const pg = createPostgresV3Server();
        const uId = '11111111-1111-4111-8111-111111111111';
        const gId = 'e5555551-5555-4555-8555-555555555551';

        // Meta com saldo legado + 2 aportes + 1 resgate sem alocação (simulando migração V2 -> V3)
        pg.state.goals.push({ id: gId, user_id: uId, type: 'financial', title: 'Backfill', target_amount: 2000, current_amount: 600, deleted_at: null });
        pg.state.deposits.push(
            { id: 'dep-1', user_id: uId, goal_id: gId, amount: 300, remaining_amount: 300, deposit_date: '2026-01-10', created_at: '2026-01-10T10:00:00Z' },
            { id: 'dep-2', user_id: uId, goal_id: gId, amount: 400, remaining_amount: 400, deposit_date: '2026-02-10', created_at: '2026-02-10T10:00:00Z' }
        );
        pg.state.withdrawals.push(
            { id: 'wd-1', user_id: uId, goal_id: gId, amount: 350, withdrawal_date: '2026-03-01', created_at: '2026-03-01T10:00:00Z' }
        );
        // sumDeps - sumWds = 700 - 350 = 350; current_amount = 600 => legacyOpening = 250!
        pg.runPreConditionsCheck();
        pg.rebuildFifoForGoal(gId, uId);
        // wd-1 (350) consome 250 do legado + 100 de dep-1 => dep-1.remaining = 200, dep-2.remaining = 400
        assert.strictEqual(pg.state.deposits.find(d => d.id === 'dep-1').remaining_amount, 200);
        assert.strictEqual(pg.state.deposits.find(d => d.id === 'dep-2').remaining_amount, 400);

        // Aporte retroativo em 2026-01-05 reconstrói FIFO automaticamente
        await pg.rpc('register_goal_deposit', {
            p_movement_id: 'dep-0', p_goal_id: gId, p_amount: 100, p_deposit_date: '2026-01-05', p_source: 'yield_modal', p_note: null
        });
        // Agora wd-1 (350) consome 250 legado + 100 dep-0 => dep-0.remaining = 0 e dep-1.remaining volta a 300!
        assert.strictEqual(pg.state.deposits.find(d => d.id === 'dep-0').remaining_amount, 0);
        assert.strictEqual(pg.state.deposits.find(d => d.id === 'dep-1').remaining_amount, 300);

        // Pré-condição aborta se v_legacy_opening < 0
        const badPg = createPostgresV3Server();
        badPg.state.goals.push({ id: 'bad-g', user_id: uId, type: 'financial', title: 'Inconsistente', current_amount: 100, deleted_at: null });
        badPg.state.deposits.push({ id: 'bad-d', user_id: uId, goal_id: 'bad-g', amount: 500, deposit_date: '2026-01-01' });
        assert.throws(() => badPg.runPreConditionsCheck());

        // Trigger bloqueia INSERT direto em goal_deposits e UPDATE direto em current_amount
        const directDep = await pg.fromTable('goal_deposits').insert([{ id: 'x', goal_id: gId, amount: 10 }]);
        assert.strictEqual(directDep.error.code, '42501');
        const directBal = await pg.fromTable('goals').update({ current_amount: 99999 }).eq('id', gId);
        assert.strictEqual(directBal.error.code, 'P0001');

        // Linha legada com type IS NULL aceita UPDATE legítimo de título, mas INSERT novo com type NULL falha
        pg.state.goals.push({ id: 'leg-g', user_id: uId, type: null, title: 'Legada Sem Type', current_amount: 50, deleted_at: null });
        const legUpd = await pg.fromTable('goals').update({ title: 'Legada Renomeada' }).eq('id', 'leg-g');
        assert.strictEqual(legUpd.error, null);
        const newNullIns = await pg.fromTable('goals').insert([{ id: 'new-null', user_id: uId, type: null, title: 'Nova Sem Type' }]);
        assert.strictEqual(newNullIns.error.code, 'P0001');
    });

    // 16. Concorrência: 2 operações simultâneas (double click + race estorno)
    await test('16. Concorrência: inFlightGoalActions bloqueia duplo clique Mobile e race remove_goal_deposit é determinística', async () => {
        const h = createAppHarness('mobile');
        const gId = 'f1616161-1616-4161-8161-161616161616';
        h.server.goals.push({
            id: gId, user_id: h.userId, type: 'financial', title: 'Concorrência Mobile',
            target_amount: 1000, current_amount: 0, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        h.server.rpcInterceptor = async () => {
            await new Promise(r => setTimeout(r, 20));
            return undefined;
        };
        const [p1, p2] = await Promise.all([
            h.context.quickAddMobileAmount(gId, 100),
            h.context.quickAddMobileAmount(gId, 100)
        ]);
        assert.strictEqual(p1.ok, true);
        assert.strictEqual(p2.ok, false);
        assert.strictEqual(h.server.goals[0].current_amount, 100);

        // Race dupla em remove_goal_deposit no Postgres simulator
        h.server.rpcInterceptor = null;
        const dId = h.server.deposits[0].id;
        const [r1, r2] = await Promise.all([
            h.pg.rpc('remove_goal_deposit', { p_deposit_id: dId }),
            h.pg.rpc('remove_goal_deposit', { p_deposit_id: dId })
        ]);
        assert.strictEqual(r1.data.already_removed, false);
        assert.strictEqual(r2.data.already_removed, true);
        assert.strictEqual(h.server.goals[0].current_amount, 0);
    });

    // 17. Reconciliação de saldo após sincronização + bloqueio edição saldo/tipo financeiro
    await test('17. Reconciliação de saldo iguala _confirmedAmount/_projectedAmount/servidor e edição financeira bloqueia alteração de saldo/tipo', async () => {
        const h = createAppHarness('mobile');
        const gId = 'a1717171-1717-4171-8171-171717171717';
        h.server.goals.push({
            id: gId, user_id: h.userId, type: 'financial', title: 'Edição Segura',
            target_amount: 1000, current_amount: 250, completed: false, target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        h.context.openEditGoalModal(gId);
        assert.strictEqual(h.getEl('goalCurrent').readOnly, true);
        assert.strictEqual(h.getEl('goalCurrent').disabled, true);

        // Tentativa de alterar saldo manualmente
        h.getEl('goalCurrent').value = '999';
        await h.context.handleGoalSubmit({ preventDefault: () => {} });
        assert.strictEqual(h.server.goals[0].current_amount, 250);

        // Tentativa de alterar tipo de meta financeira existente para projeto
        h.getEl('goalCurrent').value = '250';
        h.context.selectMobileGoalType('project', null);
        assert.strictEqual(h.eval('selectedMobileType'), 'financial');

        // Edição legítima apenas de título -> payload sem current_amount
        h.getEl('goalTitle').value = 'Edição Segura v2';
        await h.context.handleGoalSubmit({ preventDefault: () => {} });
        const upd = h.server.tableMutations.find(m => m.table === 'goals' && m.op === 'update');
        assert.ok(upd);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(upd.payload, 'current_amount'), false);
        assert.strictEqual(h.server.goals[0].title, 'Edição Segura v2');
    });

    // 18. Compatibilidade Desktop x Mobile + Rollback V2 seguro
    await test('18. Compatibilidade total Desktop x Mobile na mesma fila/cache e Rollback V2 seguro (ON DELETE CASCADE + archive_goal compat)', async () => {
        const sharedDb = createSharedIndexedDB();
        const pg = createPostgresV3Server('11111111-1111-4111-8111-111111111111');
        const gId = 'b1818181-1818-4181-8181-181818181818';
        pg.state.goals.push({
            id: gId, user_id: '11111111-1111-4111-8111-111111111111', type: 'financial',
            title: 'Cross Client', target_amount: 1000, current_amount: 100, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });

        // Mobile carrega online (popula cache) e depois faz aporte offline
        const mob = createAppHarness('mobile', { sharedDb, pg, onLine: true });
        await mob.bootPage();
        mob.setOnline(false);
        await mob.context.quickAddMobileAmount(gId, 200);
        assert.strictEqual(mob.eval('goals')[0]._projectedAmount, 300);

        // Desktop abre a mesma fila/cache ainda offline -> enxerga a mesma projeção e sincroniza
        const desk = createAppHarness('desktop', { sharedDb, pg, onLine: false });
        await desk.bootPage();
        const gDesk = desk.eval('allGoals').find(g => g.id === gId);
        assert.strictEqual(gDesk._confirmedAmount, 100);
        assert.strictEqual(gDesk._projectedAmount, 300);

        desk.setOnline(true);
        const flush = await desk.context.tonuSync.flushQueue();
        assert.strictEqual(flush.successCount, 1);
        assert.strictEqual(pg.state.goals[0].current_amount, 300);

        // Simula Rollback para V2: V2 DELETE em goal_deposits funciona com ON DELETE CASCADE em allocations e archive_goal segue operacional
        pg.state.rolledBackToV2 = true;
        const depId = pg.state.deposits[0].id;
        pg.state.allocations.push({ id: 'alloc-v2', goal_id: gId, deposit_id: depId, withdrawal_id: 'w-v2', allocated_amount: 50 });
        const delDep = await pg.fromTable('goal_deposits').delete().eq('id', depId);
        assert.strictEqual(delDep.error, null);
        assert.strictEqual(pg.state.allocations.length, 0);

        const archCompat = await pg.rpc('archive_goal', { p_goal_id: gId });
        assert.strictEqual(archCompat.error, null);
        assert.ok(pg.state.goals[0].deleted_at !== null);
    });

    // 19. Mockup v2 Mobile: Progresso do Hero, contadores de filtro, busca sem acento e Simulador CDI somente leitura
    await test('19. Mockup v2 Mobile: Progresso geral, contadores, busca sem acento e simulador CDI em memória sem alterar banco', async () => {
        const h = createAppHarness('mobile');
        const yr = new Date().getFullYear();
        h.server.goals.push(
            {
                id: 'c1919191-1919-4191-8191-191919191901', user_id: h.userId, type: 'financial',
                title: 'Reserva de Emergência', target_amount: 10000, current_amount: 2500, completed: false,
                target_year: yr, deleted_at: null
            },
            {
                id: 'c1919191-1919-4191-8191-191919191902', user_id: h.userId, type: 'project',
                title: 'Curso de Inglês', target_amount: 1, current_amount: 1, completed: true,
                target_year: yr, deleted_at: null
            },
            {
                id: 'c1919191-1919-4191-8191-191919191903', user_id: h.userId, type: 'wealth',
                title: 'Patrimônio 50k', target_amount: 50000, current_amount: 1350, completed: false,
                target_year: yr, deleted_at: null
            }
        );

        await h.bootPage();

        // Contadores de filtros
        assert.strictEqual(h.getEl('mobileCountAll').textContent, '3');
        assert.strictEqual(h.getEl('mobileCountProject').textContent, '1');
        assert.strictEqual(h.getEl('mobileCountMoney').textContent, '1');
        assert.strictEqual(h.getEl('mobileCountAuto').textContent, '1');
        assert.strictEqual(h.getEl('mobileCountCompleted').textContent, '1');

        // Progresso global no Hero (2500 + 1350 = 3850 / 60000 = 6%)
        assert.strictEqual(h.getEl('heroProgressPct').textContent, '6%');

        // Busca insensível a acentos ("emergencia" -> "Reserva de Emergência")
        h.eval(`mobileSearchQuery = 'emergencia';`);
        const searched = h.eval(`_filterVisibleGoals()`);
        assert.strictEqual(searched.length, 1);
        assert.strictEqual(searched[0].title, 'Reserva de Emergência');
        h.eval(`mobileSearchQuery = '';`);

        // Simulador CDI em memória (zero chamadas RPC ou mutations)
        const rpcBefore = h.server.rpcCalls.length;
        const mutBefore = h.server.tableMutations.length;
        h.getEl('mobSimInitial').value = '1.000,00';
        h.getEl('mobSimMonthly').value = '200,00';
        h.getEl('mobSimMonths').value = '12';
        h.getEl('mobSimCdiPct').value = '100';
        h.context.recalculateMobileCdiSim();

        const netTotalTxt = h.getEl('mobSimOutNetTotal').textContent;
        assert.ok(netTotalTxt && !netTotalTxt.includes('NaN'), 'Saída líquida do simulador deve ser válida');
        assert.strictEqual(h.server.rpcCalls.length, rpcBefore, 'Simulador não deve disparar RPC');
        assert.strictEqual(h.server.tableMutations.length, mutBefore, 'Simulador não deve gravar no banco');
    });

    // Print results
    console.log('\n======================================================');
    console.log('🧪 TESTES INTEGRADOS: MOBILE AURORA + SQL V3 + ROLLBACK');
    console.log('======================================================\n');
    let passed = 0;
    let failed = 0;
    for (const r of results) {
        if (r.passed) {
            passed++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failed++;
            console.error(`   ❌ FAIL: ${r.name}\n      ${r.error}`);
        }
    }
    console.log(`\n📊 RESULTADO MOBILE + SQL V3: ${passed}/${results.length} passaram\n`);
    return { passed, failed, total: results.length };
}

module.exports = { runMobileAndSqlV3Tests };

if (require.main === module) {
    runMobileAndSqlV3Tests()
        .then(summary => process.exit(summary.failed > 0 ? 1 : 0))
        .catch(err => {
            console.error('Erro fatal:', err);
            process.exit(1);
        });
}
