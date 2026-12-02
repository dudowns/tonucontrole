// ============================================
// SUPABASE - Configuração e cliente (COM OFFLINE E CONFIG DINÂMICA)
// ============================================

// ============================================
// 🔥 getBaseUrl() - CORRIGIDO PARA GITHUB PAGES
// ============================================
function getBaseUrl() {
    var hostname = window.location.hostname;
    var origin = window.location.origin;
    var pathname = window.location.pathname;

    // 🔥 GitHub Pages
    if (hostname.includes('github.io')) {
        // Remove o nome do repositório do pathname
        var parts = pathname.split('/');
        if (parts.length > 1 && parts[1] !== '' && parts[1] !== 'index.html') {
            return origin + '/' + parts[1];
        }
        return origin;
    }

    // Render.com / Vercel / Netlify / localhost
    if (hostname.includes('onrender.com') ||
        hostname.includes('vercel.app') ||
        hostname.includes('netlify.app') ||
        hostname === 'localhost' ||
        hostname === '127.0.0.1') {
        return origin;
    }

    // Fallback
    return origin;
}

// 🔥 GARANTIR QUE A FUNÇÃO ESTÁ DISPONÍVEL GLOBALMENTE
window.getBaseUrl = getBaseUrl;

// ============================================
// ============================================
// CREDENCIAIS PADRÃO DE PRODUÇÃO (APENAS HOSTING ESTÁTICO PÚBLICO / GITHUB PAGES / PWA)
// ============================================
const DEFAULT_SUPABASE_URL = 'https://rbtxrbacdpenbslqcbbl.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJidHhyYmFjZHBlbmJzbHFjYmJsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODY0MDA5MjksImV4cCI6MjEwMTk3NjkyOX0.VDmJ-pty8oLzkgEad4WBpk7leR9ZR-b_bXXUE3HkPcM';

function isMaskedSlashValue(raw) {
    if (typeof raw !== 'string') return false;
    var trimmed = raw.trim();
    if (!trimmed) return false;
    return /^\/+$/.test(trimmed) || /^\/{2,}/.test(trimmed);
}

function decodeJwtJsonPartClient(segment) {
    if (typeof segment !== 'string' || !/^[A-Za-z0-9_-]+$/.test(segment)) {
        return null;
    }
    try {
        var base64 = segment.replace(/-/g, '+').replace(/_/g, '/');
        var padLen = base64.length % 4;
        if (padLen === 2) base64 += '==';
        else if (padLen === 3) base64 += '=';
        else if (padLen === 1) return null;

        var binary = atob(base64);
        var jsonText = binary;
        if (typeof TextDecoder === 'function') {
            var bytes = new Uint8Array(binary.length);
            for (var i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            jsonText = new TextDecoder('utf-8').decode(bytes);
        }
        var parsed = JSON.parse(jsonText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
        }
        return parsed;
    } catch (_) {
        return null;
    }
}

function parseValidSupabaseUrl(rawUrl) {
    if (typeof rawUrl !== 'string') {
        return { valid: false, code: 'SUPABASE_URL_MISSING', error: 'SUPABASE_URL ausente ou inválida.' };
    }
    var trimmed = rawUrl.trim();
    if (!trimmed) {
        return { valid: false, code: 'SUPABASE_URL_MISSING', error: 'SUPABASE_URL não configurada.' };
    }
    if (isMaskedSlashValue(trimmed)) {
        return { valid: false, code: 'SUPABASE_MASKED_CONFIG', error: 'SUPABASE_URL mascarada com barras ("////").' };
    }
    if (/[\s\u0000-\u001F]/.test(trimmed)) {
        return { valid: false, code: 'SUPABASE_URL_INVALID', error: 'SUPABASE_URL contém caracteres ou espaços inválidos.' };
    }

    var parsed;
    try {
        parsed = new URL(trimmed);
    } catch (_) {
        return { valid: false, code: 'SUPABASE_URL_INVALID', error: 'SUPABASE_URL malformada.' };
    }

    var hostname = (parsed.hostname || '').toLowerCase();
    var isLocal = hostname === 'localhost' || hostname === '127.0.0.1';
    var validProtocol = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocal);

    if (!validProtocol) {
        return { valid: false, code: 'SUPABASE_URL_INVALID_PROTOCOL', error: 'SUPABASE_URL deve usar HTTPS (ou HTTP apenas em localhost/127.0.0.1).' };
    }
    if (parsed.username || parsed.password) {
        return { valid: false, code: 'SUPABASE_URL_INVALID', error: 'SUPABASE_URL não pode conter credenciais embutidas.' };
    }
    if (!hostname || (!isLocal && (hostname.indexOf('.') === -1 || !/^[a-z0-9.-]+$/.test(hostname) || hostname.charAt(0) === '.' || hostname.charAt(hostname.length - 1) === '.' || hostname.indexOf('..') !== -1))) {
        return { valid: false, code: 'SUPABASE_URL_INVALID_HOST', error: 'SUPABASE_URL possui hostname inválido.' };
    }
    if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
        return { valid: false, code: 'SUPABASE_URL_INVALID', error: 'SUPABASE_URL deve informar apenas a origem do projeto (sem path, query ou hash).' };
    }

    var sbMatch = hostname.match(/^([a-z0-9-]+)\.supabase\.(co|in)$/);
    var projectRef = sbMatch ? sbMatch[1] : null;

    return {
        valid: true,
        url: parsed.origin,
        hostname: hostname,
        projectRef: projectRef,
        isLocal: isLocal
    };
}

/**
 * Validação ESTRUTURAL do JWT do Supabase (formato, cabeçalho, claims e role).
 * Não constitui verificação criptográfica de assinatura (feita pelo servidor Supabase).
 */
function parseValidSupabaseAnonKey(rawKey) {
    if (typeof rawKey !== 'string') {
        return { valid: false, code: 'SUPABASE_KEY_MISSING', error: 'SUPABASE_ANON_KEY ausente ou inválida.' };
    }
    var trimmed = rawKey.trim();
    if (!trimmed) {
        return { valid: false, code: 'SUPABASE_KEY_MISSING', error: 'SUPABASE_ANON_KEY não configurada.' };
    }
    if (isMaskedSlashValue(trimmed)) {
        return { valid: false, code: 'SUPABASE_MASKED_CONFIG', error: 'SUPABASE_ANON_KEY mascarada com barras ("////").' };
    }
    if (/[\s\u0000-\u001F]/.test(trimmed)) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID', error: 'SUPABASE_ANON_KEY contém espaços ou caracteres inválidos.' };
    }

    if (trimmed.indexOf('sb_secret_') === 0) {
        return { valid: false, code: 'SUPABASE_FORBIDDEN_KEY_ROLE', error: 'SUPABASE_SERVICE_ROLE_KEY (sb_secret_) não pode ser usada no navegador.' };
    }

    if (trimmed.indexOf('sb_publishable_') === 0) {
        if (!/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(trimmed)) {
            return { valid: false, code: 'SUPABASE_KEY_INVALID_FORMAT', error: 'Chave sb_publishable_ malformada ou muito curta.' };
        }
        return {
            valid: true,
            key: trimmed,
            role: 'anon',
            issuer: 'supabase',
            projectRef: null,
            keyType: 'publishable'
        };
    }

    var parts = trimmed.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_JWT', error: 'SUPABASE_ANON_KEY não possui estrutura JWT válida (header.payload.signature).' };
    }
    if (!/^[A-Za-z0-9_-]+$/.test(parts[2]) || parts[2].length < 16) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_SIGNATURE', error: 'Assinatura da SUPABASE_ANON_KEY ausente ou estruturalmente inválida.' };
    }

    var header = decodeJwtJsonPartClient(parts[0]);
    var payload = decodeJwtJsonPartClient(parts[1]);
    if (!header || !payload) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_JSON', error: 'SUPABASE_ANON_KEY possui header ou payload JSON inválido.' };
    }

    if (typeof header.alg !== 'string' || !header.alg.trim() || header.alg.trim().toLowerCase() === 'none') {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_ALG', error: 'SUPABASE_ANON_KEY possui algoritmo JWT inválido ou inseguro ("none").' };
    }
    if (header.typ !== undefined && (typeof header.typ !== 'string' || header.typ.trim().toUpperCase() !== 'JWT')) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_TYP', error: 'SUPABASE_ANON_KEY possui header typ inválido.' };
    }

    if (payload.role === 'service_role') {
        return { valid: false, code: 'SUPABASE_FORBIDDEN_KEY_ROLE', error: 'SUPABASE_SERVICE_ROLE_KEY não pode ser usada no navegador.' };
    }
    if (payload.role !== 'anon') {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_ROLE', error: 'SUPABASE_ANON_KEY não possui claim role="anon".' };
    }
    if (typeof payload.iss !== 'string' || !payload.iss.trim()) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_ISSUER', error: 'SUPABASE_ANON_KEY não possui claim iss válido.' };
    }

    var projectRef = null;
    if (payload.ref !== undefined) {
        if (typeof payload.ref !== 'string' || !/^[a-z0-9-]+$/i.test(payload.ref.trim())) {
            return { valid: false, code: 'SUPABASE_KEY_INVALID_REF', error: 'SUPABASE_ANON_KEY possui claim ref inválido.' };
        }
        projectRef = payload.ref.trim().toLowerCase();
    } else if (payload.iss.trim().toLowerCase() === 'supabase') {
        return { valid: false, code: 'SUPABASE_KEY_MISSING_REF', error: 'SUPABASE_ANON_KEY com iss="supabase" exige claim ref.' };
    }

    if (payload.iat !== undefined && (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat <= 0)) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_CLAIMS', error: 'Claim iat da SUPABASE_ANON_KEY inválido.' };
    }
    if (payload.exp !== undefined && (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp))) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_CLAIMS', error: 'Claim exp da SUPABASE_ANON_KEY inválido.' };
    }
    if (typeof payload.iat === 'number' && typeof payload.exp === 'number' && payload.exp <= payload.iat) {
        return { valid: false, code: 'SUPABASE_KEY_INVALID_CLAIMS', error: 'Claims iat/exp da SUPABASE_ANON_KEY inconsistentes.' };
    }

    return {
        valid: true,
        key: trimmed,
        role: payload.role,
        issuer: payload.iss.trim(),
        projectRef: projectRef
    };
}

function validateSupabaseCredentialPair(rawUrl, rawKey) {
    var urlStr = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    var keyStr = typeof rawKey === 'string' ? rawKey.trim() : '';

    if (isMaskedSlashValue(urlStr) || isMaskedSlashValue(keyStr)) {
        return {
            valid: false,
            code: 'SUPABASE_MASKED_CONFIG',
            error: 'Configuração do Supabase mascarada com barras ("////"); inicialização bloqueada sem fallback para produção.'
        };
    }

    if ((urlStr && !keyStr) || (!urlStr && keyStr)) {
        return {
            valid: false,
            code: 'SUPABASE_INCOMPLETE_CONFIG',
            error: 'Configuração incompleta: SUPABASE_URL e SUPABASE_ANON_KEY devem ser informadas em conjunto.'
        };
    }

    var urlRes = parseValidSupabaseUrl(urlStr);
    if (!urlRes.valid) {
        return { valid: false, code: urlRes.code, error: urlRes.error };
    }

    var keyRes = parseValidSupabaseAnonKey(keyStr);
    if (!keyRes.valid) {
        return { valid: false, code: keyRes.code, error: keyRes.error };
    }

    if (urlRes.projectRef && keyRes.keyType !== 'publishable') {
        if (!keyRes.projectRef) {
            return {
                valid: false,
                code: 'SUPABASE_KEY_MISSING_REF',
                error: 'Anon key incompatível: ausência de claim "ref" para corresponder ao projeto da URL.'
            };
        }
        if (urlRes.projectRef !== keyRes.projectRef) {
            return {
                valid: false,
                code: 'SUPABASE_PROJECT_MISMATCH',
                error: 'Credenciais incompatíveis: URL aponta para o projeto "' + urlRes.projectRef + '", mas a anon key pertence ao projeto "' + keyRes.projectRef + '".'
            };
        }
    }

    return {
        valid: true,
        supabaseUrl: urlRes.url,
        supabaseAnonKey: keyRes.key,
        projectRef: urlRes.projectRef || keyRes.projectRef || null
    };
}

function isHomologHostname(hostname) {
    return /(^|[.-])(homolog|homologacao|homologação|staging|stage|hml|qa|preview)(\.|-|$)/i.test(String(hostname || '').toLowerCase());
}

function isGitHubPagesHost(hostname) {
    var host = String(hostname || '').toLowerCase();
    return host === 'github.io' || host.endsWith('.github.io');
}

function isStaticPublicHost(hostname, protocol) {
    var host = String(hostname || '').toLowerCase();
    var proto = String(protocol || '').toLowerCase();
    if (isHomologHostname(host)) {
        return false;
    }
    if (proto === 'file:' || proto === 'capacitor:' || proto === 'ionic:') {
        return true;
    }
    if (isGitHubPagesHost(host)) {
        return true;
    }
    return false;
}

// ============================================
// RESOLUÇÃO DE CONFIGURAÇÃO SUPABASE
// ============================================
function resolveSupabaseCredentials() {
    var win = typeof window !== 'undefined' ? window : null;

    // 1. Objeto dinâmico injetado pelo servidor Express no HTML
    if (win && win.__TONU_CONFIG__ && typeof win.__TONU_CONFIG__ === 'object') {
        var injected = win.__TONU_CONFIG__;
        if (injected.valid === false || injected.error || injected.configError) {
            return {
                valid: false,
                url: '',
                anonKey: '',
                projectRef: null,
                source: 'injected_error',
                code: injected.code || 'SERVER_CONFIG_INVALID',
                error: injected.error || injected.configError || 'Configuração do Supabase inválida no servidor.'
            };
        }
        var injectedPair = validateSupabaseCredentialPair(injected.supabaseUrl, injected.supabaseAnonKey);
        if (!injectedPair.valid) {
            return {
                valid: false,
                url: '',
                anonKey: '',
                projectRef: null,
                source: 'injected_invalid',
                code: injectedPair.code,
                error: injectedPair.error
            };
        }
        return {
            valid: true,
            url: injectedPair.supabaseUrl,
            anonKey: injectedPair.supabaseAnonKey,
            projectRef: injectedPair.projectRef,
            source: 'injected',
            code: null,
            error: null
        };
    }

    // 2. Objeto de configuração global alternativo (apenas quando possuir chaves Supabase explícitas)
    if (win && win.APP_CONFIG && typeof win.APP_CONFIG === 'object') {
        var appCfg = win.APP_CONFIG;
        var hasExplicitAppCfg = ('SUPABASE_URL' in appCfg) || ('SUPABASE_ANON_KEY' in appCfg) || ('supabaseUrl' in appCfg) || ('supabaseAnonKey' in appCfg);
        if (hasExplicitAppCfg) {
            var rawAppUrl = ('SUPABASE_URL' in appCfg) ? appCfg.SUPABASE_URL : appCfg.supabaseUrl;
            var rawAppKey = ('SUPABASE_ANON_KEY' in appCfg) ? appCfg.SUPABASE_ANON_KEY : appCfg.supabaseAnonKey;
            var appPair = validateSupabaseCredentialPair(rawAppUrl, rawAppKey);
            if (!appPair.valid) {
                return {
                    valid: false,
                    url: '',
                    anonKey: '',
                    projectRef: null,
                    source: 'app_config_invalid',
                    code: appPair.code,
                    error: appPair.error
                };
            }
            return {
                valid: true,
                url: appPair.supabaseUrl,
                anonKey: appPair.supabaseAnonKey,
                projectRef: appPair.projectRef,
                source: 'app_config',
                code: null,
                error: null
            };
        }
    }

    // 3. Hospedagem estática pública (GitHub Pages e PWA estático sem servidor Express)
    var loc = (win && win.location) ? win.location : (typeof location !== 'undefined' ? location : null);
    var hostname = loc && loc.hostname ? String(loc.hostname).toLowerCase() : '';
    var protocol = loc && loc.protocol ? String(loc.protocol).toLowerCase() : '';
    var explicitClientEnv = win && win.__TONU_ENV__ ? String(win.__TONU_ENV__).trim().toLowerCase() : '';

    if (explicitClientEnv && explicitClientEnv !== 'production' && explicitClientEnv !== 'prod') {
        return {
            valid: false,
            url: '',
            anonKey: '',
            projectRef: null,
            source: 'client_env_missing',
            code: 'SUPABASE_CONFIG_MISSING',
            error: 'Ambiente "' + explicitClientEnv + '" sem configuração Supabase explícita; fallback para produção bloqueado.'
        };
    }

    if (isStaticPublicHost(hostname, protocol) && !isHomologHostname(hostname)) {
        var staticPair = validateSupabaseCredentialPair(DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_ANON_KEY);
        if (!staticPair.valid) {
            return {
                valid: false,
                url: '',
                anonKey: '',
                projectRef: null,
                source: 'static_default_invalid',
                code: staticPair.code,
                error: staticPair.error
            };
        }
        return {
            valid: true,
            url: staticPair.supabaseUrl,
            anonKey: staticPair.supabaseAnonKey,
            projectRef: staticPair.projectRef,
            source: 'default_public_static',
            code: null,
            error: null
        };
    }

    return {
        valid: false,
        url: '',
        anonKey: '',
        projectRef: null,
        source: 'missing_config',
        code: 'SUPABASE_CONFIG_MISSING',
        error: 'Credenciais do Supabase não configuradas para este ambiente; fallback automático para produção bloqueado.'
    };
}

function removeConfigurationErrorNotice() {
    if (typeof document === 'undefined') return;
    var noticeId = 'tonu-config-error-banner';
    var banner = document.getElementById(noticeId);
    if (banner && banner.parentNode) {
        banner.parentNode.removeChild(banner);
    }
}

function showConfigurationErrorNotice(message) {
    if (typeof document === 'undefined') return;
    var noticeId = 'tonu-config-error-banner';
    var existing = document.getElementById(noticeId);
    if (existing) {
        existing.textContent = '⚠️ Erro de Configuração: ' + String(message || '');
        return;
    }

    var banner = document.createElement('div');
    banner.id = noticeId;
    banner.style.cssText = 'position:fixed; top:12px; left:50%; transform:translateX(-50%); z-index:999999; background:#ff7675; color:#ffffff; padding:12px 20px; border-radius:10px; font-family:sans-serif; font-size:13px; font-weight:600; box-shadow:0 8px 24px rgba(0,0,0,0.25); text-align:center; max-width:90%;';
    banner.textContent = '⚠️ Erro de Configuração: ' + String(message || '');
    if (document.body) {
        document.body.appendChild(banner);
    } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('DOMContentLoaded', function () {
            if (document.body) document.body.appendChild(banner);
        });
    }
}

// ============================================
// CRIAR CLIENTE SUPABASE REAL
// ============================================
var supabaseClient = null;
var creds = resolveSupabaseCredentials();

var SUPABASE_URL = creds && creds.valid ? creds.url : '';
var SUPABASE_ANON_KEY = creds && creds.valid ? creds.anonKey : '';
if (typeof window !== 'undefined') {
    window.SUPABASE_URL = SUPABASE_URL;
    window.SUPABASE_ANON_KEY = SUPABASE_ANON_KEY;
}

function clearSupabaseClientState(code, errorMessage, cause) {
    SUPABASE_URL = '';
    SUPABASE_ANON_KEY = '';
    supabaseClient = null;
    if (typeof window !== 'undefined') {
        window.SUPABASE_URL = '';
        window.SUPABASE_ANON_KEY = '';
        window.supabaseClient = null;
        window.__TONU_SUPABASE_ERROR__ = {
            code: code || 'SUPABASE_CONFIG_INVALID',
            error: errorMessage || 'Configuração do Supabase inválida.',
            cause: cause || null
        };
    }
    console.error('❌ Supabase bloqueado [' + (code || 'SUPABASE_CONFIG_INVALID') + ']:', errorMessage, cause || '');
    showConfigurationErrorNotice(errorMessage || 'Não foi possível validar as credenciais do Supabase.');
    return null;
}

function initializeSupabaseClient(url, key) {
    var pair = validateSupabaseCredentialPair(url, key);
    if (!pair.valid) {
        return clearSupabaseClientState(pair.code, pair.error);
    }

    var clientInstance = null;
    var options = {
        auth: {
            autoRefreshToken: true,
            persistSession: true,
            detectSessionInUrl: true,
            redirectTo: getBaseUrl() + '/pages/dashboard.html'
        }
    };

    var sdk = (typeof supabase !== 'undefined' && supabase.createClient)
        ? supabase
        : ((typeof window !== 'undefined' && window.supabase && window.supabase.createClient) ? window.supabase : null);

    if (sdk) {
        try {
            clientInstance = sdk.createClient(pair.supabaseUrl, pair.supabaseAnonKey, options);
        } catch (err) {
            var causeMsg = (err && err.message) ? err.message : String(err || 'Erro desconhecido ao criar cliente');
            return clearSupabaseClientState(
                'SUPABASE_SDK_INIT_FAILED',
                'Falha ao inicializar SDK do Supabase (' + causeMsg + ').',
                err
            );
        }
    } else {
        console.warn('⚠️ Supabase JS SDK não encontrado no escopo global.');
    }

    SUPABASE_URL = pair.supabaseUrl;
    SUPABASE_ANON_KEY = pair.supabaseAnonKey;
    supabaseClient = clientInstance;
    if (typeof window !== 'undefined') {
        window.SUPABASE_URL = pair.supabaseUrl;
        window.SUPABASE_ANON_KEY = pair.supabaseAnonKey;
        window.supabaseClient = clientInstance;
        window.__TONU_SUPABASE_ERROR__ = null;
    }

    // Remove qualquer aviso residual de erro apenas após validação e inicialização bem-sucedidas
    removeConfigurationErrorNotice();

    return clientInstance;
}

// Inicializa imediatamente se as credenciais forem válidas; caso contrário, bloqueia com erro explícito
if (creds && creds.valid) {
    initializeSupabaseClient(creds.url, creds.anonKey);
} else {
    clearSupabaseClientState(
        creds && creds.code,
        (creds && creds.error) || 'Credenciais do Supabase não configuradas ou inválidas.'
    );
}

function getActiveCredentials() {
    if (typeof window !== 'undefined' && window.__TONU_SUPABASE_ERROR__) {
        return null;
    }
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
        return null;
    }
    var pair = validateSupabaseCredentialPair(SUPABASE_URL, SUPABASE_ANON_KEY);
    if (!pair.valid) {
        return null;
    }
    return {
        supabaseUrl: pair.supabaseUrl,
        supabaseAnonKey: pair.supabaseAnonKey,
        projectRef: pair.projectRef
    };
}

if (typeof window !== 'undefined') {
    window.TonuSupabaseConfig = {
        DEFAULT_SUPABASE_URL: DEFAULT_SUPABASE_URL,
        DEFAULT_SUPABASE_ANON_KEY: DEFAULT_SUPABASE_ANON_KEY,
        isMaskedSlashValue: isMaskedSlashValue,
        isHomologHostname: isHomologHostname,
        isGitHubPagesHost: isGitHubPagesHost,
        isStaticPublicHost: isStaticPublicHost,
        parseValidSupabaseUrl: parseValidSupabaseUrl,
        parseValidSupabaseAnonKey: parseValidSupabaseAnonKey,
        validateSupabaseCredentialPair: validateSupabaseCredentialPair,
        resolveSupabaseCredentials: resolveSupabaseCredentials,
        initializeSupabaseClient: initializeSupabaseClient,
        clearSupabaseClientState: clearSupabaseClientState,
        getActiveCredentials: getActiveCredentials
    };
}

// Busca assíncrona em background para sincronizar credenciais dinâmicas do servidor (exceto hosts estáticos como GitHub Pages / file:)
if (typeof fetch === 'function' && typeof window !== 'undefined' && window.location &&
    !isStaticPublicHost(window.location.hostname, window.location.protocol)) {
    var baseApi = (typeof window.getBaseUrl === 'function' ? window.getBaseUrl() : '').replace(/\/+$/, '');
    var configEndpoint = baseApi ? (baseApi + '/api/config') : '/api/config';

    fetch(configEndpoint)
        .then(function (res) {
            return res.json()
                .catch(function () { return null; })
                .then(function (body) { return { ok: res.ok, status: res.status, body: body }; });
        })
        .then(function (resp) {
            if (!resp.ok) {
                var errMsg = (resp.body && resp.body.error) || ('Servidor retornou HTTP ' + resp.status + ' para /api/config.');
                var errCode = (resp.body && resp.body.code) || 'SERVER_CONFIG_INVALID';
                if (resp.status >= 500 || (resp.body && (resp.body.error || resp.body.code))) {
                    clearSupabaseClientState(errCode, errMsg);
                }
                return;
            }

            var data = resp.body;
            if (!data || data.valid === false || data.error || data.configError) {
                clearSupabaseClientState(
                    (data && data.code) || 'SERVER_CONFIG_INVALID',
                    (data && (data.error || data.configError)) || 'Configuração Supabase inválida retornada por /api/config.'
                );
                return;
            }

            var remotePair = validateSupabaseCredentialPair(data.supabaseUrl, data.supabaseAnonKey);
            if (!remotePair.valid) {
                clearSupabaseClientState(remotePair.code, remotePair.error);
                return;
            }

            window.__TONU_CONFIG__ = Object.assign(window.__TONU_CONFIG__ || {}, data, {
                valid: true,
                supabaseUrl: remotePair.supabaseUrl,
                supabaseAnonKey: remotePair.supabaseAnonKey
            });
            if (remotePair.supabaseUrl !== SUPABASE_URL || remotePair.supabaseAnonKey !== SUPABASE_ANON_KEY || !supabaseClient) {
                initializeSupabaseClient(remotePair.supabaseUrl, remotePair.supabaseAnonKey);
            }
        })
        .catch(function () {
            if (supabaseClient && SUPABASE_URL && SUPABASE_ANON_KEY) {
                console.log('ℹ️ Modo offline/estático: mantendo configuração Supabase já validada.');
            }
        });
}

// ============================================
// SUPABASE OFFLINE MANAGER
// ============================================

const OFFLINE_STORAGE_KEY = 'tonu_offline_session';

class SupabaseOfflineManager {
    constructor() {
        this.isOnline = navigator.onLine;
        this.setupNetworkListeners();
        console.log('📶 Offline Manager:', this.isOnline ? 'Online' : 'Offline');
    }

    setupNetworkListeners() {
        window.addEventListener('online', () => {
            this.isOnline = true;
            console.log('🌐 Conexão restabelecida');
            this.tryReconnect();
        });

        window.addEventListener('offline', () => {
            this.isOnline = false;
            console.log('📶 Modo offline ativado');
        });
    }

    saveOfflineSession(user) {
        try {
            localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify({
                user: user,
                timestamp: Date.now(),
                email: user.email
            }));
            console.log('💾 Sessão salva para offline:', user.email);
        } catch (e) {
            console.warn('⚠️ Erro ao salvar sessão offline:', e);
        }
    }

    loadOfflineSession() {
        try {
            var data = localStorage.getItem(OFFLINE_STORAGE_KEY);
            if (data) {
                var parsed = JSON.parse(data);
                var expiryDays = 7;
                var timestamp = parsed.timestamp || Date.now();
                if (Date.now() - timestamp < expiryDays * 24 * 60 * 60 * 1000) {
                    var u = parsed.user || parsed;
                    if (u && (u.id || u.email)) {
                        console.log('📂 Sessão offline carregada:', u.email);
                        return u;
                    }
                }
                localStorage.removeItem(OFFLINE_STORAGE_KEY);
                console.log('🗑️ Sessão offline expirada');
            }
        } catch (e) {
            console.warn('⚠️ Erro ao carregar sessão offline:', e);
        }
        return null;
    }

    async tryReconnect() {
        try {
            if (!window.supabaseClient || !window.supabaseClient.auth) {
                console.warn('⚠️ Supabase client não disponível para reconectar');
                return null;
            }
            var { data: { user } } = await window.supabaseClient.auth.getUser();
            if (user) {
                this.saveOfflineSession(user);
                console.log('✅ Reconectado e sessão atualizada:', user.email);
                return user;
            }
        } catch (e) {
            console.log('⚠️ Erro ao reconectar:', e);
        }
        return null;
    }

    async isAuthenticated() {
        // SE ESTIVER NA PÁGINA DE LOGIN, NÃO VERIFICA
        if (window.__TONU_IS_LOGIN_PAGE === true) {
            console.log('🔒 Página de login - ignorando verificação');
            return null;
        }

        // VERIFICAR SE ESTÁ EM PROCESSO DE LOGOUT
        if (sessionStorage.getItem('tonu_logout_in_progress') === 'true') {
            console.log('🚪 Logout em progresso, ignorando autenticação');
            return null;
        }

        if (this.isOnline && window.supabaseClient && window.supabaseClient.auth) {
            try {
                var { data: sessData } = await window.supabaseClient.auth.getSession();
                if (sessData && sessData.session && sessData.session.user) {
                    this.saveOfflineSession(sessData.session.user);
                    return sessData.session.user;
                }
                var { data: { user } } = await window.supabaseClient.auth.getUser();
                if (user) {
                    this.saveOfflineSession(user);
                    return user;
                }
            } catch (e) {
                console.log('⚠️ Erro ao verificar autenticação online:', e);
            }
        }

        // 2. Verificar sessionStorage ('tonu_user') - sessão da aba atual pós Face ID/biometria
        try {
            var sUser = sessionStorage.getItem('tonu_user');
            if (sUser) {
                var sParsed = JSON.parse(sUser);
                var actualS = sParsed.user || sParsed;
                if (actualS && (actualS.id || actualS.email)) {
                    return actualS;
                }
            }
        } catch (_) {}

        // 3. Carregar sessão offline salva
        var offlineUser = this.loadOfflineSession();
        if (offlineUser) {
            console.log('📶 Usuário autenticado OFFLINE:', offlineUser.email);
            return offlineUser;
        }

        // 4. Biometria configurada (Face ID)
        try {
            var bioInfo = localStorage.getItem('tonu_biometrics_user_info');
            var bioEnabled = localStorage.getItem('tonu_biometrics_enabled') === 'true';
            if (bioEnabled && bioInfo) {
                var bParsed = JSON.parse(bioInfo);
                var bUser = bParsed.user || bParsed;
                if (bUser && (bUser.id || bUser.email)) {
                    return bUser;
                }
            }
        } catch (_) {}

        return null;
    }

    async logout() {
        try {
            localStorage.removeItem(OFFLINE_STORAGE_KEY);
            sessionStorage.removeItem('tonu_user');

            if (this.isOnline && window.supabaseClient && window.supabaseClient.auth) {
                await window.supabaseClient.auth.signOut();
            }
            console.log('🚪 Logout realizado');
        } catch (e) {
            console.warn('⚠️ Erro ao fazer logout:', e);
            localStorage.removeItem(OFFLINE_STORAGE_KEY);
        }

        sessionStorage.removeItem('tonu_logout_in_progress');
        window.location.href = getBaseUrl() + '/index.html';
    }

    forceSync() {
        if (this.isOnline) {
            console.log('🔄 Sincronizando dados...');
            this.tryReconnect();
            if (window.tonuSync) {
                window.tonuSync.flushQueue();
            }
            return true;
        } else {
            console.warn('⚠️ Não é possível sincronizar offline');
            return false;
        }
    }
}

window.supabaseOffline = new SupabaseOfflineManager();

// ============================================
// VERIFICAÇÃO DE AUTENTICAÇÃO
// ============================================

document.addEventListener('DOMContentLoaded', async function () {
    // SE ESTIVER NA PÁGINA DE LOGIN, NÃO FAZ NADA
    if (window.__TONU_IS_LOGIN_PAGE === true) {
        console.log('🔒 Página de login - sem verificação automática');
        return;
    }

    // VERIFICAR SE ESTÁ EM PROCESSO DE LOGOUT
    if (sessionStorage.getItem('tonu_logout_in_progress') === 'true') {
        console.log('🚪 Logout em progresso, aguardando...');
        setTimeout(() => {
            sessionStorage.removeItem('tonu_logout_in_progress');
        }, 2000);
        return;
    }

    try {
        var user = await window.supabaseOffline.isAuthenticated();
        var path = window.location.pathname;
        var baseUrl = getBaseUrl();

        console.log('📌 Status:', user ? 'Logado' : 'Não logado');
        console.log('📌 Path:', path);
        console.log('📌 Online:', navigator.onLine);

        if (user && (path.includes('index.html') || path === '/' || path.endsWith('/'))) {
            console.log('🔀 Redirecionando para dashboard');
            window.location.href = baseUrl + '/pages/dashboard.html';
            return;
        }

        if (!user && path.includes('/pages/')) {
            console.log('🔀 Redirecionando para login');
            window.location.href = baseUrl + '/index.html';
            return;
        }

        if (user && path.includes('/pages/')) {
            console.log('✅ Usuário logado em página protegida');
            if (window.loadGlobalUserProfile) {
                setTimeout(() => {
                    window.loadGlobalUserProfile();
                }, 500);
            }
        }

        if (user && !navigator.onLine) {
            console.log('📶 Modo Offline - Dados em cache');
            if (window.showToast) {
                setTimeout(function () {
                    window.showToast('📶 Modo Offline - Dados em cache disponíveis', 'warning');
                }, 1000);
            }
        }

        if (user && navigator.onLine && window.tonuSync) {
            setTimeout(function () {
                window.tonuSync.flushQueue();
            }, 3000);
        }

    } catch (error) {
        console.error('❌ Erro na verificação:', error);
        var offlineUser = window.supabaseOffline.loadOfflineSession();
        if (offlineUser && window.location.pathname.includes('/pages/')) {
            console.log('📶 Fallback: Usuário offline, permitindo acesso');
            return;
        }
        if (window.location.pathname.includes('/pages/')) {
            window.location.href = getBaseUrl() + '/index.html';
        }
    }
});

// ============================================
// EXPORTAR FUNÇÕES
// ============================================

window.forceSync = function () {
    return window.supabaseOffline.forceSync();
};

window.getOfflineStatus = function () {
    return {
        online: navigator.onLine,
        hasOfflineSession: !!window.supabaseOffline.loadOfflineSession(),
        user: window.supabaseOffline.loadOfflineSession()
    };
};

console.log('✅ Supabase com suporte OFFLINE carregado!');