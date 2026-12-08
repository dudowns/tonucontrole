// ==========================================================================
// TONUCONTROLE - AUTOMATED TEST RUNNER (Unit & E2E Tests)
// ==========================================================================

const { runUnitTests } = require('./unit.test');
const { runE2ETests } = require('./e2e.test');
const { runSecurityTests } = require('./security.test');
const { runComputePositionsTests } = require('./computeRealPositions.test');

async function main() {
    console.log('\n======================================================');
    console.log('🧪 INICIANDO SUÍTE DE TESTES AUTOMATIZADOS TONUCONTROLE');
    console.log('======================================================\n');

    let totalTests = 0;
    let passedTests = 0;
    let failedTests = 0;

    const startTime = Date.now();

    // 1. Testes Unitários
    console.log('📦 [1/4] Executando Testes Unitários...');
    const unitResults = await runUnitTests();
    unitResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });

    console.log('');

    // 2. Motor de Custódia e Eventos Corporativos
    console.log('📈 [2/4] Executando Testes do Motor de Custódia & Splits (computeRealPositions)...');
    const posResults = runComputePositionsTests();
    posResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });

    console.log('');

    // 3. Testes E2E & Integração
    console.log('🔄 [3/4] Executando Testes End-to-End (E2E) & Fluxos...');
    const e2eResults = await runE2ETests();
    e2eResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });

    console.log('');

    // 4. Testes de Segurança e Servidor
    console.log('🛡️ [4/4] Executando Testes de Segurança & Servidor...');
    const secResults = await runSecurityTests();
    secResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });

    console.log('');

    // 5. Colisões de escopo global
    console.log('🛡️ [5/6] Executando Testes de Colisão de Escopo Global...');
    const { runTest: runGlobalScopeTest } = require('./global-scope.test');
    const gsResults = runGlobalScopeTest();
    gsResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });
    console.log('');

    // 6. Resolução e Validação de Credenciais Supabase
    console.log('🔐 [6/7] Executando Testes de Credenciais Supabase...');
    const { runSupabaseConfigTests } = require('./supabase-config.test');
    const sbConfigResults = await runSupabaseConfigTests();
    sbConfigResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });
    console.log('');

    // 7. Segurança Auth, Edge Functions e SQL RLS
    console.log('🛡️ [7/9] Executando Testes de Segurança Auth, Edge Functions & SQL RLS...');
    const { runAuthEdgeSecurityTests } = require('./auth-edge-security.test');
    const authEdgeResults = await runAuthEdgeSecurityTests();
    authEdgeResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });
    console.log('');

    // 8. Tratamento de Erros na Edge Function send-push
    console.log('🔔 [8/9] Executando Testes de Erro na Edge Function send-push...');
    const { runSendPushErrorTests } = require('./send-push-errors.test');
    const sendPushErrResults = await runSendPushErrorTests();
    sendPushErrResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });
    console.log('');

    // 9. Acessibilidade (Botões Fechar & Focus Trap)
    console.log('♿ [9/10] Executando Testes de Acessibilidade & Focus Trap...');
    const { runA11yFocusTrapTests } = require('./a11y-focus-trap.test');
    const a11yResults = await runA11yFocusTrapTests();
    a11yResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });
    console.log('');

    // 10. Tutorial Interativo por Tela (12 telas: 6 PC + 6 Mobile)
    console.log('🎓 [10/11] Executando Testes do Tutorial Interativo por Tela...');
    const { runTutorialTests } = require('./tutorial.test');
    const tutorialResults = await runTutorialTests();
    tutorialResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });
    console.log('');

    // 11. Reparos do Módulo de Investimentos (Desktop & Mobile)
    console.log('📈 [11/11] Executando Testes dos Reparos do Módulo de Investimentos...');
    const { runInvestmentsAuditFixTests } = require('./investments-audit-fixes.test');
    const investFixResults = await runInvestmentsAuditFixTests();
    investFixResults.forEach(r => {
        totalTests++;
        if (r.passed) {
            passedTests++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failedTests++;
            console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
        }
    });
    console.log('');

    const duration = Date.now() - startTime;

    console.log('\n------------------------------------------------------');
    console.log(`📊 RESULTADO FINAL: ${passedTests}/${totalTests} testes passaram (${duration}ms)`);
    console.log('------------------------------------------------------');

    if (failedTests > 0) {
        console.error(`❌ ${failedTests} teste(s) falharam.\n`);
        process.exit(1);
    } else {
        console.log('🎉 TODOS OS TESTES PASSARAM COM SUCESSO!\n');
        process.exit(0);
    }
}

main().catch(err => {
    console.error('Erro fatal durante execução dos testes:', err);
    process.exit(1);
});
