// ========================================================================
// SUPABASE EDGE FUNCTION: sync-quotes
// Atualiza cotações da B3 na tabela public.asset_quotes via BRAPI
// ========================================================================

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.48.1';

function isAllowedOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const customAllowed = (Deno.env.get('ALLOWED_ORIGINS') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (customAllowed.includes(origin)) return true;

    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === 'dudowns.github.io' ||
      host.endsWith('.github.io') ||
      host.endsWith('.run.app') ||
      host.endsWith('.googleusercontent.com') ||
      host.endsWith('.usercontent.goog') ||
      host.endsWith('.vercel.app') ||
      host.endsWith('.netlify.app') ||
      host.endsWith('.onrender.com')
    ) {
      return u.protocol === 'https:' || u.protocol === 'http:';
    }
    return u.protocol === 'capacitor:' || u.protocol === 'ionic:';
  } catch {
    return false;
  }
}

function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  const allowedOrigin = isAllowedOrigin(origin) ? origin : 'https://dudowns.github.io';
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function isAuthorizedCronOrService(req: Request, serviceKey: string): boolean {
  const cronSecret = (Deno.env.get('CRON_SECRET') || '').trim();
  const headerCron = (req.headers.get('x-cron-secret') || '').trim();
  const authHeader = (req.headers.get('authorization') || '').trim();
  const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();

  if (cronSecret && (constantTimeEqual(headerCron, cronSecret) || constantTimeEqual(bearerToken, cronSecret))) {
    return true;
  }
  if (serviceKey && constantTimeEqual(bearerToken, serviceKey)) {
    return true;
  }
  return false;
}

async function verifySupabaseUser(req: Request, supabaseUrl: string, anonKey: string): Promise<{ id: string } | null> {
  const authHeader = (req.headers.get('authorization') || '').trim();
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  try {
    const res = await fetch(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/user`, {
      method: 'GET',
      headers: {
        'apikey': anonKey || (req.headers.get('apikey') || ''),
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json',
      },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.id) return null;
    return { id: String(data.id) };
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  const corsHeaders = buildCorsHeaders(req);
  // Tratamento de preflight CORS (OPTIONS)
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') || req.headers.get('apikey') || '';
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const brapiToken = Deno.env.get('BRAPI_TOKEN');

    if (!supabaseUrl || !supabaseServiceKey) {
      throw new Error('SUPABASE_URL ou SUPABASE_SERVICE_ROLE_KEY não configurados.');
    }

    const isAuthorizedCron = isAuthorizedCronOrService(req, supabaseServiceKey);
    const authUser = isAuthorizedCron ? null : await verifySupabaseUser(req, supabaseUrl, supabaseAnonKey);
    if (!isAuthorizedCron && !authUser) {
      return new Response(
        JSON.stringify({ ok: false, error: 'Não autorizado: token válido ou CRON_SECRET obrigatório.' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 401 }
      );
    }

    if (!brapiToken) {
      throw new Error('Secret BRAPI_TOKEN não configurada no Supabase.');
    }

    // Cliente com permissão de escrita (service_role ignora RLS)
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // 1. Busca todos os tickers únicos cadastrados na tabela 'investments'
    const { data: investments, error: investError } = await supabase
      .from('investments')
      .select('ticker');

    if (investError) {
      throw new Error(`Erro ao consultar investments: ${investError.message}`);
    }

    // Extrai e sanitiza os tickers (ações, FIIs, BDRs, etc.)
    const rawTickers = (investments || [])
      .map((item: { ticker: string }) => item.ticker)
      .filter((t: string) => t && typeof t === 'string' && t.trim().length >= 3)
      .map((t: string) => t.toUpperCase().trim().replace(/\.SA$/, ''));

    const uniqueTickers = [...new Set(rawTickers)];

    if (uniqueTickers.length === 0) {
      return new Response(
        JSON.stringify({ ok: true, count: 0, message: 'Nenhum ticker encontrado na carteira.' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
      );
    }

    console.log(`📡 Atualizando ${uniqueTickers.length} tickers: ${uniqueTickers.join(', ')}`);

    // 2. Consulta a BRAPI individualmente (1 por requisição - Plano Free BRAPI)
    const upsertRows: Array<{
      ticker: string;
      price: number;
      change: number;
      change_value: number;
      previous_close: number;
      currency: string;
      updated_at: string;
    }> = [];

    const nowIso = new Date().toISOString();
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let successCount = 0;
    let failCount = 0;

    for (const ticker of uniqueTickers) {
      const cleanTicker = ticker.trim().toUpperCase().replace(/\.SA$/, '');
      const brapiUrl = `https://brapi.dev/api/quote/${encodeURIComponent(cleanTicker)}?token=${encodeURIComponent(brapiToken)}`;

      try {
        const response = await fetch(brapiUrl, {
          headers: { 'Accept': 'application/json' }
        });

        if (!response.ok) {
          let errDetail = `${response.status}`;
          try {
            const errBody = await response.json();
            if (errBody?.message) errDetail += ` - ${errBody.message}`;
          } catch (_) {}
          console.warn(`📡 Buscando ${cleanTicker.padEnd(7)}... ⚠️ (${errDetail})`);
          failCount++;
          await sleep(200);
          continue;
        }

        const data = await response.json();
        const item = (data.results && data.results[0]) || null;
        const price = Number(item?.regularMarketPrice);

        if (!item || !Number.isFinite(price) || price <= 0) {
          console.warn(`📡 Buscando ${cleanTicker.padEnd(7)}... ⚠️ (sem dados)`);
          failCount++;
          await sleep(200);
          continue;
        }

        const changePct = Number(item.regularMarketChangePercent || 0);
        const sinal = changePct >= 0 ? '+' : '';

        upsertRows.push({
          ticker: cleanTicker,
          price: price,
          change: changePct,
          change_value: Number(item.regularMarketChange || 0),
          previous_close: Number(item.regularMarketPreviousClose || price),
          currency: item.currency || 'BRL',
          updated_at: nowIso
        });

        console.log(`📡 Buscando ${cleanTicker.padEnd(7)}... ✅ R$ ${price.toFixed(2).padStart(6)} (${sinal}${changePct.toFixed(2)}%)`);
        successCount++;

      } catch (tickerErr: any) {
        console.error(`📡 Buscando ${cleanTicker.padEnd(7)}... ⚠️ (${tickerErr.message})`);
        failCount++;
      }

      await sleep(200);
    }

    if (upsertRows.length === 0) {
      return new Response(
        JSON.stringify({ ok: false, count: 0, message: 'Nenhuma cotação válida retornada pela BRAPI.' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 502 }
      );
    }

    // 3. Grava no banco de dados via upsert (onConflict: ticker)
    const { error: upsertError } = await supabase
      .from('asset_quotes')
      .upsert(upsertRows, { onConflict: 'ticker' });

    if (upsertError) {
      throw new Error(`Erro ao salvar no asset_quotes: ${upsertError.message}`);
    }

    console.log(`✅ ${upsertRows.length} cotações atualizadas no Supabase com sucesso.`);

    return new Response(
      JSON.stringify({
        ok: true,
        count: upsertRows.length,
        tickers: upsertRows.map(r => r.ticker),
        updated_at: nowIso
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
    );

  } catch (err: any) {
    console.error('❌ Falha na execução de sync-quotes:', err.message);
    return new Response(
      JSON.stringify({ ok: false, error: err.message }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500 }
    );
  }
});
