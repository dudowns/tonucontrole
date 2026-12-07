// ============================================================================
// TONUCONTROLE - TUTORIAL INTERATIVO POR TELA (TODAS AS 12 TELAS: 6 PC + 6 MOBILE)
// Permite visualizar o guia passo a passo de uma tela por vez, com troca rápida
// entre qualquer tela pela Central de Tutoriais.
// ============================================================================
(function (globalScope) {
    'use strict';

    var STORAGE_PREFIX = 'tonu_tutorial_seen_';

    var SCREEN_ORDER = ['dashboard', 'transactions', 'bills', 'goals', 'investments', 'settings'];

    var SCREEN_CATALOG = {
        'desktop:dashboard': {
            key: 'desktop:dashboard',
            screenId: 'dashboard',
            platform: 'desktop',
            title: 'Dashboard',
            icon: 'fa-chart-pie',
            path: 'dashboard.html',
            summary: 'Visão geral do saldo operacional, entradas, saídas, gráficos mensais e saúde financeira.',
            steps: [
                {
                    target: ['.global-period-bar', '.month-selector'],
                    title: 'Seletor de Mês e Ano',
                    description: 'Alterne rapidamente entre meses ou abra o calendário para escolher qualquer mês e ano. O botão "Mês atual" traz você de volta com um clique.'
                },
                {
                    target: ['#cardStatBalance'],
                    title: 'Saldo Operacional do Mês',
                    description: 'Exibe a diferença entre suas receitas recebidas e despesas pagas no período. Toque no card para abrir o extrato detalhado.'
                },
                {
                    target: ['#summaryGrid'],
                    title: 'Cards de Resumo Clicáveis',
                    description: 'Acompanhe Total de Receitas, Despesas, Contas a Pagar e Patrimônio Investido. Cada card leva direto para a tela correspondente.'
                },
                {
                    target: ['#toolsDropdownBtn', '.topbar-actions .btn-primary'],
                    title: 'Ferramentas, Relatórios e Lançamento',
                    description: 'Em "Ferramentas", acesse a Projeção de Caixa, Resumo Semanal e Exportação em PDF. Use "+ Nova" ou o ícone de olho para ocultar valores.'
                },
                {
                    target: ['.monthly-chart-card', '.category-chart-card'],
                    title: 'Gráficos de Evolução e Categorias',
                    description: 'Compare receitas e despesas nos últimos 6 ou 12 meses e visualize exatamente para onde vai cada percentual dos seus gastos.'
                },
                {
                    target: ['#dashboardInsightsCard', '#aiInsightsCard', '#dashboardGoalsCard'],
                    title: 'Saúde Financeira, Insights IA e Metas',
                    description: 'Receba diagnóstico 360º automático, análises inteligentes dos últimos 90 dias e acompanhe o progresso das suas metas ativas.'
                }
            ]
        },

        'desktop:transactions': {
            key: 'desktop:transactions',
            screenId: 'transactions',
            platform: 'desktop',
            title: 'Transações',
            icon: 'fa-exchange-alt',
            path: 'transactions.html',
            summary: 'Extrato completo, importação de extratos bancários OFX/CSV e filtros por status, forma e categoria.',
            steps: [
                {
                    target: ['.topbar-actions .btn-primary', '.topbar-actions'],
                    title: 'Lançar, Importar e Exportar',
                    description: 'Crie novas receitas ou despesas em "+ Nova", importe extratos bancários OFX/CSV automaticamente ou exporte os dados filtrados para CSV.'
                },
                {
                    target: ['.transactions-grid'],
                    title: 'Resumo Dinâmico do Extrato',
                    description: 'Os cards de Receitas, Despesas, Saldo e Total de registros são recalculados em tempo real conforme os filtros escolhidos.'
                },
                {
                    target: ['.month-selector'],
                    title: 'Navegação Mensal',
                    description: 'Use as setas para consultar lançamentos de meses anteriores ou conferir receitas e despesas previstas para os próximos meses.'
                },
                {
                    target: ['.filters-bar.tx-filters-bar'],
                    title: 'Busca e Filtros Inteligentes',
                    description: 'Pesquise por descrição ou #tag, e filtre por status (Pagas ou Pendentes), tipo, forma de pagamento (Parceladas/Recorrentes) e categoria.'
                },
                {
                    target: ['#btnToggleAdvFilters', '#advancedFiltersPanel'],
                    title: 'Filtro Avançado por Data e Valor',
                    description: 'Abra o painel Avançado para definir um intervalo exato de datas, faixa de valores mínimo/máximo ou filtrar por uma #tag específica.'
                },
                {
                    target: ['#transactionsContainer'],
                    title: 'Lista de Movimentações',
                    description: 'Clique em qualquer lançamento para editar valores, trocar categoria, marcar como pago/pendente ou excluir.'
                }
            ]
        },

        'desktop:bills': {
            key: 'desktop:bills',
            screenId: 'bills',
            platform: 'desktop',
            title: 'Contas a Pagar',
            icon: 'fa-file-invoice-dollar',
            path: 'bills.html',
            summary: 'Gestão de boletos, contas recorrentes, compras parceladas e soma rápida por seleção múltipla.',
            steps: [
                {
                    target: ['[data-bill-action="new"]', '.topbar-actions'],
                    title: 'Cadastrar Nova Conta',
                    description: 'Adicione boletos únicos, contas fixas mensais, semestrais ou compras parceladas com geração automática das parcelas futuras.'
                },
                {
                    target: ['.bills-grid'],
                    title: 'Visão Rápida de Vencimentos',
                    description: 'Veja imediatamente o Total a Pagar, quanto já foi quitado no mês, o valor ainda pendente e possíveis contas em atraso.'
                },
                {
                    target: ['.progress-section'],
                    title: 'Progresso de Pagamentos',
                    description: 'Acompanhe em porcentagem quanto das suas obrigações do período já foi pago até agora.'
                },
                {
                    target: ['.filters-bar'],
                    title: 'Filtros de Contas e Parcelas',
                    description: 'Encontre facilmente contas atrasadas, apenas parceladas em andamento, recorrentes ou filtre por fornecedor e categoria.'
                },
                {
                    target: ['#btnToggleSelectBills'],
                    title: 'Seleção para Soma Visual',
                    description: 'Ative o modo "Selecionar" para marcar várias contas da lista e visualizar na hora o valor total somado no rodapé.'
                },
                {
                    target: ['#billsContainer', '.bills-list-toolbar'],
                    title: 'Lista e Baixa de Contas',
                    description: 'Alterne entre Pendentes, Pagas e Todas, dê baixa com um clique ao pagar e acompanhe o número de cada parcela.'
                }
            ]
        },

        'desktop:goals': {
            key: 'desktop:goals',
            screenId: 'goals',
            platform: 'desktop',
            title: 'Metas',
            icon: 'fa-bullseye',
            path: 'goals.html',
            summary: 'Objetivos financeiros e projetos anuais, acompanhamento gráfico de evolução e simulador em CDI.',
            steps: [
                {
                    target: ['#btnNewGoalTopbar'],
                    title: 'Criar Nova Meta',
                    description: 'Crie metas do tipo Projeto (checklist), Financeira (aportes manuais), Proventos ou Patrimônio vinculadas automaticamente à sua carteira.'
                },
                {
                    target: ['#headerCycleControl'],
                    title: 'Ciclo Anual ou Longo Prazo',
                    description: 'Alterne entre os objetivos planejados para um ano específico e suas metas contínuas de longo prazo.'
                },
                {
                    target: ['#goalsHeroStats'],
                    title: 'Indicadores Consolidados',
                    description: 'Acompanhe o Total Poupado, Objetivo Global, quantidade de metas concluídas e a barra de progresso geral.'
                },
                {
                    target: ['#goalsEvolutionCard'],
                    title: 'Gráfico de Evolução',
                    description: 'Alterne as abas entre Patrimônio, Metas e CDI para enxergar a evolução histórica dos seus aportes e reservas.'
                },
                {
                    target: ['#cdiYieldBanner'],
                    title: 'Rendimento CDI e Simulador',
                    description: 'Veja a estimativa de rendimento líquido já descontando IOF e IR, e clique em "Simular" para projetar novos aportes.'
                },
                {
                    target: ['#goalsContainer', '.goals-toolbar'],
                    title: 'Gerenciar Metas e Aportes',
                    description: 'Filtre por categoria, registre aportes ou resgates em cada cartão e confira suas conquistas na barra lateral.'
                }
            ]
        },

        'desktop:investments': {
            key: 'desktop:investments',
            screenId: 'investments',
            platform: 'desktop',
            title: 'Investimentos',
            icon: 'fa-chart-line',
            path: 'investments.html',
            summary: 'Controle de custódia, operações de compra/venda, proventos, eventos corporativos e relatório de IR.',
            steps: [
                {
                    target: ['#btnNewOperationHeader'],
                    title: 'Lançar Operação de Compra ou Venda',
                    description: 'Registre operações em Ações, FIIs, ETFs, Tesouro/Renda Fixa ou Cripto para atualizar preço médio e custódia.'
                },
                {
                    target: ['#btnNewDividendHeader', '#btnIRReportHeader'],
                    title: 'Proventos, Eventos e Relatório de IR',
                    description: 'Cadastre dividendos/JCP, lance eventos corporativos (desdobramentos/bonificações) e gere seu resumo anual para Imposto de Renda.'
                },
                {
                    target: ['#achievementCardPC'],
                    title: 'Conquista da Carteira',
                    description: 'Acompanhe a evolução patrimonial nos últimos 30 dias e a soma de proventos recebidos nos últimos 90 dias.'
                },
                {
                    target: ['.investments-grid'],
                    title: 'Indicadores Principais',
                    description: 'Patrimônio atual, total de ativos em carteira, rentabilidade percentual acumulada e proventos recebidos.'
                },
                {
                    target: ['.tabs-container'],
                    title: 'Abas do Painel',
                    description: 'Alterne entre a visão da Carteira, lista de Proventos, histórico completo de Lançamentos e Eventos Corporativos.'
                },
                {
                    target: ['.portfolio-container', '.charts-row'],
                    title: 'Gráficos e Posições Detalhadas',
                    description: 'Analise a alocação por classe de ativo e clique em qualquer ativo da lista para ver operações, lucro e rentabilidade.'
                }
            ]
        },

        'desktop:settings': {
            key: 'desktop:settings',
            screenId: 'settings',
            platform: 'desktop',
            title: 'Configurações',
            icon: 'fa-cog',
            path: 'settings.html',
            summary: 'Tema escuro, moeda, categorias, limites de orçamento, notificações push, segurança por PIN/Biometria e backup.',
            steps: [
                {
                    target: ['#profileHero'],
                    title: 'Perfil e Moeda Ativa',
                    description: 'Atualize sua foto, acompanhe o status de sincronização em nuvem e confira a moeda padrão configurada.'
                },
                {
                    target: ['#section-general'],
                    title: 'Preferências, Categorias e Tutorial',
                    description: 'Ative o Modo Escuro, escolha a moeda (BRL, USD, EUR), gerencie categorias personalizadas e acesse este tutorial sempre que quiser.'
                },
                {
                    target: ['#section-security'],
                    title: 'Segurança e Privacidade',
                    description: 'Proteja o acesso com PIN de 4 dígitos, bloqueio automático por inatividade, Biometria/Face ID e autenticação em 2 etapas.'
                },
                {
                    target: ['#section-budgets'],
                    title: 'Limites e Tetos de Gastos',
                    description: 'Defina tetos mensais por categoria e escolha o percentual preventivo (ex: 80%) para ser avisado antes de estourar o orçamento.'
                },
                {
                    target: ['#section-notifications'],
                    title: 'Notificações Push e Lembretes',
                    description: 'Ative alertas no navegador e escolha com quantos dias de antecedência deseja receber lembretes de contas a vencer.'
                },
                {
                    target: ['#section-data'],
                    title: 'Backup e Sincronização',
                    description: 'Exporte backups completos em JSON, restaure cópias de segurança, force sincronização ou limpe apenas o cache local do navegador.'
                }
            ]
        },

        'mobile:dashboard': {
            key: 'mobile:dashboard',
            screenId: 'dashboard',
            platform: 'mobile',
            title: 'Dashboard',
            icon: 'fa-chart-pie',
            path: 'dashboard.html',
            summary: 'Resumo do mês, atalhos rápidos para lançar gastos, gráfico interativo e diagnóstico financeiro.',
            steps: [
                {
                    target: ['.month-bar'],
                    title: 'Navegação por Mês',
                    description: 'Toque nas setas para alternar entre o mês atual, meses anteriores ou futuros e conferir seu histórico.'
                },
                {
                    target: ['#summaryContainer'],
                    title: 'Saldo, Entradas e Reserva',
                    description: 'Veja seu saldo operacional do mês, total de receitas e despesas e acompanhe também o card de Caixa Reserva.'
                },
                {
                    target: ['.mobile-quick-actions'],
                    title: 'Ações Rápidas',
                    description: 'Registre uma Despesa ou Receita com um toque, ou salte diretamente para Contas, Investir e Metas.'
                },
                {
                    target: ['#mobileChartContainer'],
                    title: 'Gráfico Interativo',
                    description: 'Alterne no próprio cartão entre a distribuição de gastos por categoria e a evolução dos últimos meses.'
                },
                {
                    target: ['#mobileInsightsContainer', '#mobileAIInsightsCard'],
                    title: 'Diagnóstico e Insights IA',
                    description: 'Confira o que fazer hoje, sua pontuação de saúde financeira e insights gerados sobre os últimos 90 dias.'
                },
                {
                    target: ['#bottomNavAddBtn', '.bottom-nav'],
                    title: 'Menu Inferior e Botão +',
                    description: 'Use a barra inferior para trocar entre as telas do app e toque no botão central + para lançar uma transação a qualquer hora.'
                }
            ]
        },

        'mobile:transactions': {
            key: 'mobile:transactions',
            screenId: 'transactions',
            platform: 'mobile',
            title: 'Transações',
            icon: 'fa-exchange-alt',
            path: 'transactions.html',
            summary: 'Extrato móvel com busca rápida, chips por tipo, gaveta de filtros completos e exportação CSV.',
            steps: [
                {
                    target: ['.mob-month-action-row', '#topNewTxBtn'],
                    title: 'Mês e Novo Lançamento',
                    description: 'Alterne o mês selecionado nas setas ou toque em "+ Nova" para cadastrar rapidamente uma receita ou despesa.'
                },
                {
                    target: ['#monthSummaryHero'],
                    title: 'Saldo Operacional do Mês',
                    description: 'Acompanhe o saldo líquido, total de entradas e saídas conforme os filtros aplicados no extrato.'
                },
                {
                    target: ['.mob-tx-search-row', '#openTxFiltersBtn'],
                    title: 'Busca e Gaveta de Filtros',
                    description: 'Pesquise por nome ou toque em "Filtros" para filtrar por status (Pagas/Pendentes), antecipações e categoria.'
                },
                {
                    target: ['#typeFilterChips'],
                    title: 'Chips Rápidos por Tipo',
                    description: 'Alterne com um toque entre Todos os lançamentos, apenas Entradas ou apenas Saídas.'
                },
                {
                    target: ['#mobileExportCsvBtn', '.topbar-actions'],
                    title: 'Exportar CSV e Privacidade',
                    description: 'Exporte o extrato filtrado pelo ícone de exportação ou oculte os valores da tela no botão de olho.'
                },
                {
                    target: ['#transactionList'],
                    title: 'Extrato Interativo',
                    description: 'Toque em qualquer transação da lista para editar descrição, valor, categoria ou excluir.'
                }
            ]
        },

        'mobile:bills': {
            key: 'mobile:bills',
            screenId: 'bills',
            platform: 'mobile',
            title: 'Contas a Pagar',
            icon: 'fa-file-invoice-dollar',
            path: 'bills.html',
            summary: 'Boletos e parcelas no bolso, filtros por status e seleção múltipla para somar contas.',
            steps: [
                {
                    target: ['.mob-btn-primary-pill', '.mob-month-action-row'],
                    title: 'Cadastrar Conta ou Parcelamento',
                    description: 'Toque em "+ Conta" para lançar boletos avulsos, gastos mensais fixos ou compras divididas em parcelas.'
                },
                {
                    target: ['#billsHeroCard'],
                    title: 'Painel de Vencimentos',
                    description: 'Veja o Total a Pagar do mês dividido entre contas A Vencer, Pagas e Atrasadas.'
                },
                {
                    target: ['.mob-bills-controls-row', '#btnToggleSelectMobile'],
                    title: 'Filtros e Soma Múltipla',
                    description: 'Filtre por status, abra filtros avançados ou toque em "Selecionar" para marcar várias contas e ver a soma no rodapé.'
                },
                {
                    target: ['#billsContainer'],
                    title: 'Baixa Rápida de Contas',
                    description: 'Marque contas como pagas direto no cartão, confira parcelas restantes ou toque para editar detalhes.'
                },
                {
                    target: ['.bottom-nav'],
                    title: 'Navegação Entre Telas',
                    description: 'Alterne pela barra inferior entre Dashboard, Transações, Metas, Investimentos ou use o botão +.'
                }
            ]
        },

        'mobile:goals': {
            key: 'mobile:goals',
            screenId: 'goals',
            platform: 'mobile',
            title: 'Metas',
            icon: 'fa-bullseye',
            path: 'goals.html',
            summary: 'Metas por ciclo anual ou longo prazo, gráfico de evolução, rendimento CDI e aportes.',
            steps: [
                {
                    target: ['#mobileCycleSummaryBanner', '.goals-cycle-bar'],
                    title: 'Ciclo Anual e Checklist',
                    description: 'Escolha entre metas do ano ou contínuas e toque no banner para ver todas as conquistas do ciclo.'
                },
                {
                    target: ['#goalsHeroCard'],
                    title: 'Resumo Geral das Metas',
                    description: 'Confira o total poupado, objetivo global, metas concluídas e a barra de progresso acumulado.'
                },
                {
                    target: ['#mobileGoalsAnalyticsCard'],
                    title: 'Evolução e Rendimento CDI',
                    description: 'Alterne entre as abas "Evolução" e "Rendimento CDI" para acompanhar a curva da carteira e simular ganhos.'
                },
                {
                    target: ['.chip-filters', '#mobileGoalsSearchWrap'],
                    title: 'Busca e Filtros por Tipo',
                    description: 'Pesquise pelo nome ou filtre entre Projetos, Dinheiro, Patrimônio/Proventos e metas Concluídas.'
                },
                {
                    target: ['.tab-action-bar .btn-add-primary', '#goalsContainer'],
                    title: 'Criar Metas e Aportar',
                    description: 'Toque em "+ Nova Meta" para começar um objetivo ou selecione uma meta da lista para registrar aportes e resgates.'
                }
            ]
        },

        'mobile:investments': {
            key: 'mobile:investments',
            screenId: 'investments',
            platform: 'mobile',
            title: 'Investimentos',
            icon: 'fa-chart-line',
            path: 'investments.html',
            summary: 'Abas de Carteira, Operações, Proventos, alocação gráfica e relatório anual de IR no celular.',
            steps: [
                {
                    target: ['.invest-primary-tabs'],
                    title: 'Abas do Portfólio',
                    description: 'Alterne entre Carteira, histórico de Operações, Proventos recebidos e Eventos Corporativos (quando habilitado).'
                },
                {
                    target: ['#investHeroCard'],
                    title: 'Patrimônio em Custódia',
                    description: 'Veja seu patrimônio atual, total investido, soma de proventos e rentabilidade consolidada da carteira.'
                },
                {
                    target: ['#mobileAllocationCard'],
                    title: 'Alocação e Evolução Gráfica',
                    description: 'Troque no topo do cartão entre o gráfico de rosca por classe de ativo e a curva de evolução.'
                },
                {
                    target: ['.invest-filter-tabs'],
                    title: 'Filtro por Classe de Ativo',
                    description: 'Filtre rapidamente entre Todos, Ações, FIIs, Renda Fixa, ETFs e Cripto.'
                },
                {
                    target: ['.mob-invest-action-btns', '.mob-invest-action-bar'],
                    title: 'Nova Operação e Relatório IR',
                    description: 'Toque em "+ Operação" para cadastrar compra ou venda e use "IR" para consultar o resumo anual de bens e proventos.'
                }
            ]
        },

        'mobile:settings': {
            key: 'mobile:settings',
            screenId: 'settings',
            platform: 'mobile',
            title: 'Configurações',
            icon: 'fa-cog',
            path: 'settings.html',
            summary: 'Tema escuro, categorias, limites de gasto, notificações push, PIN/Biometria, backup e tutoriais.',
            steps: [
                {
                    target: ['#profileSection'],
                    title: 'Perfil e Foto da Conta',
                    description: 'Toque no avatar para alterar sua foto de perfil e confira o indicador de sincronização com a nuvem.'
                },
                {
                    target: ['section[aria-label="Preferências e Visual"]'],
                    title: 'Tema Escuro, Moeda e Menu',
                    description: 'Ative o Modo Escuro, mude a moeda, oculte saldos por padrão ou alterne o menu inferior entre nomes e apenas ícones.'
                },
                {
                    target: ['section[aria-label="Finanças e Limites"]'],
                    title: 'Categorias e Tetos de Gasto',
                    description: 'Personalize ícones e cores das categorias e configure o Teto Mensal Geral e os limites individuais por categoria.'
                },
                {
                    target: ['section[aria-label="Segurança e Notificações"]'],
                    title: 'Segurança e Notificações Push',
                    description: 'Ative lembretes Push, senha PIN de 4 dígitos, Biometria (Face ID / Digital) e autenticação em 2 etapas.'
                },
                {
                    target: ['section[aria-label="Dados, Aplicativo e Sessão"]'],
                    title: 'Backup, Sincronização e Tutoriais',
                    description: 'Sincronize com a nuvem, faça backup JSON, instale o PWA ou abra os tutoriais de todas as telas a qualquer momento.'
                }
            ]
        }
    };

    var activeState = {
        isOpen: false,
        hubOpen: false,
        mandatory: false,
        screenKey: null,
        stepIndex: 0,
        lastTrigger: null,
        backdropEl: null,
        spotlightEl: null,
        cardEl: null,
        hubOverlayEl: null
    };

    function detectContext(pathname) {
        var rawPath = typeof pathname === 'string'
            ? pathname
            : (typeof window !== 'undefined' && window.location ? window.location.pathname : '');
        var clean = String(rawPath || '').toLowerCase();
        var isMobile = clean.indexOf('/mobile/') !== -1 || clean.indexOf('mobile/') === 0;

        var screenId = 'dashboard';
        for (var i = 0; i < SCREEN_ORDER.length; i++) {
            var candidate = SCREEN_ORDER[i];
            if (clean.indexOf('/' + candidate) !== -1 || clean.endsWith(candidate + '.html') || clean.endsWith('/' + candidate)) {
                screenId = candidate;
                break;
            }
        }

        return {
            platform: isMobile ? 'mobile' : 'desktop',
            screenId: screenId,
            key: (isMobile ? 'mobile:' : 'desktop:') + screenId
        };
    }

    function getStorage() {
        try {
            return globalScope && globalScope.localStorage ? globalScope.localStorage : null;
        } catch (_) {
            return null;
        }
    }

    function isScreenSeen(screenKey) {
        var storage = getStorage();
        if (!storage || !screenKey) return false;
        try {
            return storage.getItem(STORAGE_PREFIX + screenKey) === 'true';
        } catch (_) {
            return false;
        }
    }

    function markScreenSeen(screenKey) {
        var storage = getStorage();
        if (!storage || !screenKey) return;
        try {
            storage.setItem(STORAGE_PREFIX + screenKey, 'true');
        } catch (_) {}
        syncHelpButtonState();
    }

    function resetProgress() {
        var storage = getStorage();
        if (!storage) return;
        var keys = Object.keys(SCREEN_CATALOG);
        for (var i = 0; i < keys.length; i++) {
            try {
                storage.removeItem(STORAGE_PREFIX + keys[i]);
            } catch (_) {}
        }
        syncHelpButtonState();
    }

    function getScreens(platform) {
        var targetPlatform = platform || detectContext().platform;
        return SCREEN_ORDER.map(function (id) {
            var spec = SCREEN_CATALOG[targetPlatform + ':' + id];
            return {
                key: spec.key,
                screenId: spec.screenId,
                platform: spec.platform,
                title: spec.title,
                icon: spec.icon,
                path: spec.path,
                summary: spec.summary,
                stepCount: spec.steps.length,
                seen: isScreenSeen(spec.key)
            };
        });
    }

    function isElementVisibleForTour(el) {
        if (!el || typeof el.getBoundingClientRect !== 'function') return false;
        if (el.classList && el.classList.contains('hidden')) return false;
        if (typeof el.hasAttribute === 'function' && el.hasAttribute('hidden')) return false;
        if (typeof globalScope.getComputedStyle === 'function') {
            try {
                var st = globalScope.getComputedStyle(el);
                if (st.display === 'none' || st.visibility === 'hidden') return false;
            } catch (_) {}
        }
        var rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    function resolveStepTarget(step) {
        if (!step || !step.target || typeof document === 'undefined') return null;
        var selectors = Array.isArray(step.target) ? step.target : [step.target];
        var fallbackEl = null;
        for (var i = 0; i < selectors.length; i++) {
            var el = null;
            try {
                el = document.querySelector(selectors[i]);
            } catch (_) {
                el = null;
            }
            if (!el) continue;
            if (!fallbackEl) fallbackEl = el;
            if (isElementVisibleForTour(el)) return el;
        }
        return fallbackEl;
    }

    function clamp(val, min, max) {
        return Math.max(min, Math.min(max, val));
    }

    function positionSpotlightAndCard(targetEl) {
        if (typeof window === 'undefined' || !activeState.cardEl) return;

        var vw = window.innerWidth || 1024;
        var vh = window.innerHeight || 768;
        var isMobileView = vw <= 768;
        var card = activeState.cardEl;

        card.classList.remove('is-docked-bottom', 'is-docked-top');

        if (!targetEl || typeof targetEl.getBoundingClientRect !== 'function') {
            if (activeState.spotlightEl) activeState.spotlightEl.classList.add('hidden');
            if (activeState.backdropEl) activeState.backdropEl.classList.add('is-dimmed');

            if (isMobileView) {
                card.classList.add('is-docked-bottom');
            } else {
                var cw0 = card.offsetWidth || 380;
                var ch0 = card.offsetHeight || 220;
                card.style.left = Math.round((vw - cw0) / 2) + 'px';
                card.style.top = Math.round((vh - ch0) / 2) + 'px';
            }
            return;
        }

        var rect = targetEl.getBoundingClientRect();
        var hasBox = rect.width > 0 && rect.height > 0;

        if (!hasBox) {
            if (activeState.spotlightEl) activeState.spotlightEl.classList.add('hidden');
            if (activeState.backdropEl) activeState.backdropEl.classList.add('is-dimmed');
        } else {
            var pad = 6;
            var sLeft = clamp(rect.left - pad, 4, vw - 16);
            var sTop = clamp(rect.top - pad, 4, vh - 16);
            var sWidth = clamp(rect.width + pad * 2, 24, vw - sLeft - 4);
            var sHeight = clamp(rect.height + pad * 2, 24, vh - sTop - 4);

            if (activeState.spotlightEl) {
                activeState.spotlightEl.classList.remove('hidden');
                activeState.spotlightEl.style.left = Math.round(sLeft) + 'px';
                activeState.spotlightEl.style.top = Math.round(sTop) + 'px';
                activeState.spotlightEl.style.width = Math.round(sWidth) + 'px';
                activeState.spotlightEl.style.height = Math.round(sHeight) + 'px';
            }
            if (activeState.backdropEl) {
                activeState.backdropEl.classList.remove('is-dimmed');
            }
        }

        if (isMobileView) {
            var targetMidY = hasBox ? (rect.top + rect.height / 2) : (vh * 0.4);
            if (targetMidY > vh * 0.56) {
                card.classList.add('is-docked-top');
            } else {
                card.classList.add('is-docked-bottom');
            }
            return;
        }

        var cw = card.offsetWidth || 390;
        var ch = card.offsetHeight || 220;
        var margin = 14;

        var topPos;
        if (!hasBox) {
            topPos = (vh - ch) / 2;
        } else if (rect.bottom + margin + ch <= vh - 12) {
            topPos = rect.bottom + margin;
        } else if (rect.top - margin - ch >= 12) {
            topPos = rect.top - margin - ch;
        } else {
            topPos = clamp(vh - ch - 20, 12, vh - 12);
        }

        var desiredLeft = hasBox ? (rect.left + rect.width / 2 - cw / 2) : ((vw - cw) / 2);
        var leftPos = clamp(desiredLeft, 12, Math.max(12, vw - cw - 12));

        card.style.left = Math.round(leftPos) + 'px';
        card.style.top = Math.round(clamp(topPos, 12, Math.max(12, vh - ch - 12))) + 'px';
    }

    function ensureOverlayDom() {
        if (typeof document === 'undefined' || !document.body) return;

        if (!activeState.backdropEl) {
            var backdrop = document.createElement('div');
            backdrop.className = 'tonu-tutorial-backdrop';
            backdrop.addEventListener('click', function () {
                if (activeState.mandatory) return;
                close();
            });
            document.body.appendChild(backdrop);
            activeState.backdropEl = backdrop;
        }

        if (!activeState.spotlightEl) {
            var spotlight = document.createElement('div');
            spotlight.className = 'tonu-tutorial-spotlight hidden';
            spotlight.setAttribute('aria-hidden', 'true');
            document.body.appendChild(spotlight);
            activeState.spotlightEl = spotlight;
        }

        if (!activeState.cardEl) {
            var card = document.createElement('div');
            card.className = 'tonu-tutorial-card active';
            card.setAttribute('role', 'dialog');
            card.setAttribute('aria-modal', 'true');
            card.setAttribute('aria-labelledby', 'tonuTutorialTitle');
            card.setAttribute('tabindex', '-1');

            card.innerHTML = [
                '<div class="tonu-tutorial-card-head">',
                '  <div class="tonu-tutorial-kicker" id="tonuTutorialKicker"></div>',
                '  <button type="button" class="tonu-tutorial-close" id="tonuTutorialCloseBtn" aria-label="Fechar tutorial">',
                '    <i class="fas fa-times" aria-hidden="true"></i>',
                '  </button>',
                '</div>',
                '<h3 class="tonu-tutorial-title" id="tonuTutorialTitle"></h3>',
                '<p class="tonu-tutorial-desc" id="tonuTutorialDesc"></p>',
                '<div class="tonu-tutorial-progress-track" aria-hidden="true">',
                '  <div class="tonu-tutorial-progress-fill" id="tonuTutorialProgressFill"></div>',
                '</div>',
                '<div class="tonu-tutorial-footer">',
                '  <button type="button" class="tonu-tutorial-link-btn" id="tonuTutorialHubBtn">',
                '    <i class="fas fa-th-large" aria-hidden="true"></i> Outras telas',
                '  </button>',
                '  <div class="tonu-tutorial-nav-actions">',
                '    <button type="button" class="tonu-tutorial-btn tonu-tutorial-btn-secondary" id="tonuTutorialPrevBtn">Anterior</button>',
                '    <button type="button" class="tonu-tutorial-btn tonu-tutorial-btn-primary" id="tonuTutorialNextBtn">Próximo</button>',
                '  </div>',
                '</div>'
            ].join('');

            document.body.appendChild(card);
            activeState.cardEl = card;

            var closeBtn = card.querySelector('#tonuTutorialCloseBtn');
            var prevBtn = card.querySelector('#tonuTutorialPrevBtn');
            var nextBtn = card.querySelector('#tonuTutorialNextBtn');
            var hubBtn = card.querySelector('#tonuTutorialHubBtn');

            if (closeBtn) closeBtn.addEventListener('click', function () { close(); });
            if (prevBtn) prevBtn.addEventListener('click', function () { prev(); });
            if (nextBtn) nextBtn.addEventListener('click', function () { next(); });
            if (hubBtn) {
                hubBtn.addEventListener('click', function () {
                    close({ restoreFocus: false });
                    openHub();
                });
            }
        }
    }

    function renderCurrentStep() {
        var spec = SCREEN_CATALOG[activeState.screenKey];
        if (!spec || !spec.steps || spec.steps.length === 0) return;

        ensureOverlayDom();

        var total = spec.steps.length;
        var idx = clamp(activeState.stepIndex, 0, total - 1);
        activeState.stepIndex = idx;
        var step = spec.steps[idx];

        var kickerEl = document.getElementById('tonuTutorialKicker');
        var titleEl = document.getElementById('tonuTutorialTitle');
        var descEl = document.getElementById('tonuTutorialDesc');
        var fillEl = document.getElementById('tonuTutorialProgressFill');
        var prevBtn = document.getElementById('tonuTutorialPrevBtn');
        var nextBtn = document.getElementById('tonuTutorialNextBtn');

        if (activeState.cardEl) {
            if (activeState.mandatory) {
                activeState.cardEl.classList.add('is-mandatory');
            } else {
                activeState.cardEl.classList.remove('is-mandatory');
            }
        }

        if (kickerEl) {
            kickerEl.textContent = spec.title + ' · Passo ' + (idx + 1) + ' de ' + total +
                (activeState.mandatory ? ' · Primeiro acesso' : '');
        }
        if (titleEl) titleEl.textContent = step.title;
        if (descEl) descEl.textContent = step.description;
        if (fillEl) fillEl.style.width = Math.round(((idx + 1) / total) * 100) + '%';

        if (prevBtn) {
            prevBtn.style.display = idx > 0 ? 'inline-flex' : 'none';
        }
        if (nextBtn) {
            nextBtn.textContent = (idx === total - 1) ? 'Concluir' : 'Próximo';
        }

        var targetEl = resolveStepTarget(step);
        if (targetEl && typeof targetEl.scrollIntoView === 'function') {
            try {
                targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
            } catch (_) {
                try { targetEl.scrollIntoView(); } catch (__) {}
            }
        }

        positionSpotlightAndCard(targetEl);
        if (typeof globalScope.requestAnimationFrame === 'function') {
            globalScope.requestAnimationFrame(function () {
                positionSpotlightAndCard(resolveStepTarget(step));
            });
        }
        setTimeout(function () {
            if (activeState.isOpen) {
                positionSpotlightAndCard(resolveStepTarget(step));
            }
        }, 260);
    }

    function start(screenKeyOrId, startIndex, options) {
        var ctx = detectContext();
        var opts = options || {};
        var resolvedKey = ctx.key;

        if (typeof screenKeyOrId === 'string' && screenKeyOrId.trim()) {
            if (SCREEN_CATALOG[screenKeyOrId]) {
                resolvedKey = screenKeyOrId;
            } else if (SCREEN_CATALOG[ctx.platform + ':' + screenKeyOrId]) {
                resolvedKey = ctx.platform + ':' + screenKeyOrId;
            }
        }

        if (!SCREEN_CATALOG[resolvedKey]) return false;

        if (activeState.hubOpen) closeHub();

        if (!activeState.lastTrigger && typeof document !== 'undefined') {
            activeState.lastTrigger = document.getElementById('tutorialHelpBtn') || document.activeElement;
        }

        activeState.screenKey = resolvedKey;
        activeState.mandatory = opts.mandatory === true;
        activeState.stepIndex = Number.isFinite(Number(startIndex)) ? Math.max(0, Number(startIndex)) : 0;
        activeState.isOpen = true;

        renderCurrentStep();

        if (globalScope.TonuA11y && typeof globalScope.TonuA11y.trapFocus === 'function' && activeState.cardEl) {
            globalScope.TonuA11y.trapFocus(activeState.cardEl, activeState.lastTrigger);
        } else if (activeState.cardEl && typeof activeState.cardEl.focus === 'function') {
            activeState.cardEl.focus();
        }
        return true;
    }

    function next() {
        if (!activeState.isOpen) return false;
        var spec = SCREEN_CATALOG[activeState.screenKey];
        if (!spec) return close({ force: true });

        if (activeState.stepIndex >= spec.steps.length - 1) {
            markScreenSeen(activeState.screenKey);
            return close({ completed: true, force: true });
        }

        activeState.stepIndex += 1;
        renderCurrentStep();
        return true;
    }

    function prev() {
        if (!activeState.isOpen) return false;
        if (activeState.stepIndex <= 0) return false;
        activeState.stepIndex -= 1;
        renderCurrentStep();
        return true;
    }

    function close(options) {
        var opts = options || {};
        var wasOpen = activeState.isOpen;
        if (activeState.mandatory && !opts.completed && !opts.force) {
            return false;
        }

        var cardRef = activeState.cardEl;
        var openerRef = activeState.lastTrigger;

        activeState.isOpen = false;
        activeState.mandatory = false;
        if (opts.completed && activeState.screenKey) {
            markScreenSeen(activeState.screenKey);
        }

        if (activeState.cardEl && activeState.cardEl.parentNode) {
            activeState.cardEl.parentNode.removeChild(activeState.cardEl);
        }
        if (activeState.spotlightEl && activeState.spotlightEl.parentNode) {
            activeState.spotlightEl.parentNode.removeChild(activeState.spotlightEl);
        }
        if (activeState.backdropEl && activeState.backdropEl.parentNode) {
            activeState.backdropEl.parentNode.removeChild(activeState.backdropEl);
        }

        activeState.cardEl = null;
        activeState.spotlightEl = null;
        activeState.backdropEl = null;
        activeState.lastTrigger = null;

        if (globalScope.TonuA11y && typeof globalScope.TonuA11y.releaseFocus === 'function' && cardRef) {
            globalScope.TonuA11y.releaseFocus(cardRef);
        } else if (opts.restoreFocus !== false && openerRef && typeof openerRef.focus === 'function') {
            try { openerRef.focus(); } catch (_) {}
        }

        return wasOpen;
    }

    function closeHub() {
        var wasOpen = activeState.hubOpen;
        var overlayRef = activeState.hubOverlayEl;
        activeState.hubOpen = false;

        if (overlayRef && overlayRef.parentNode) {
            overlayRef.parentNode.removeChild(overlayRef);
        }
        activeState.hubOverlayEl = null;

        if (globalScope.TonuA11y && typeof globalScope.TonuA11y.releaseFocus === 'function' && overlayRef) {
            globalScope.TonuA11y.releaseFocus(overlayRef);
        }
        return wasOpen;
    }

    function openScreenTutorial(screenIdOrKey) {
        var ctx = detectContext();
        var targetKey = SCREEN_CATALOG[screenIdOrKey]
            ? screenIdOrKey
            : (ctx.platform + ':' + screenIdOrKey);

        var spec = SCREEN_CATALOG[targetKey];
        if (!spec) return false;

        if (targetKey === ctx.key) {
            closeHub();
            return start(targetKey, 0);
        }

        var targetUrl = spec.path + '?tutorial=1';
        closeHub();
        if (typeof globalScope.location !== 'undefined') {
            globalScope.location.href = targetUrl;
        }
        return true;
    }

    function openHub() {
        if (typeof document === 'undefined' || !document.body) return false;
        if (activeState.isOpen) close({ restoreFocus: false });
        if (activeState.hubOpen) closeHub();

        var ctx = detectContext();
        var screens = getScreens(ctx.platform);
        var completedCount = screens.filter(function (s) { return s.seen; }).length;
        var opener = document.activeElement || document.getElementById('tutorialHelpBtn');

        var overlay = document.createElement('div');
        overlay.className = 'tonu-tutorial-hub-overlay active';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'tonuTutorialHubTitle');

        overlay.addEventListener('click', function (e) {
            if (e.target === overlay) closeHub();
        });

        var hub = document.createElement('div');
        hub.className = 'tonu-tutorial-hub';

        var header = document.createElement('div');
        header.className = 'tonu-tutorial-hub-header';

        var headerCopy = document.createElement('div');
        var kicker = document.createElement('div');
        kicker.className = 'tonu-tutorial-hub-kicker';
        kicker.textContent = 'Central de Tutoriais · ' + completedCount + ' de ' + screens.length + ' concluídas';

        var title = document.createElement('h3');
        title.className = 'tonu-tutorial-hub-title';
        title.id = 'tonuTutorialHubTitle';
        title.textContent = 'Aprenda cada tela passo a passo';

        var subtitle = document.createElement('p');
        subtitle.className = 'tonu-tutorial-hub-subtitle';
        subtitle.textContent = 'Escolha uma tela por vez para ver os destaques interativos direto nos botões e gráficos.';

        headerCopy.appendChild(kicker);
        headerCopy.appendChild(title);
        headerCopy.appendChild(subtitle);

        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'tonu-tutorial-close';
        closeBtn.setAttribute('aria-label', 'Fechar central de tutoriais');
        closeBtn.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i>';
        closeBtn.addEventListener('click', function () { closeHub(); });

        header.appendChild(headerCopy);
        header.appendChild(closeBtn);
        hub.appendChild(header);

        var body = document.createElement('div');
        body.className = 'tonu-tutorial-hub-body';

        for (var i = 0; i < screens.length; i++) {
            (function (item) {
                var isCurrent = item.key === ctx.key;
                var card = document.createElement('div');
                card.className = 'tonu-tutorial-screen-card' + (isCurrent ? ' is-current' : '');

                var top = document.createElement('div');
                top.className = 'tonu-tutorial-screen-top';

                var iconBox = document.createElement('div');
                iconBox.className = 'tonu-tutorial-screen-icon';
                iconBox.setAttribute('aria-hidden', 'true');
                iconBox.innerHTML = '<i class="fas ' + item.icon + '"></i>';

                var info = document.createElement('div');
                info.className = 'tonu-tutorial-screen-info';

                var h4 = document.createElement('h4');
                h4.textContent = item.title;

                var meta = document.createElement('div');
                meta.className = 'tonu-tutorial-screen-meta';
                var metaParts = [item.stepCount + ' passos'];
                if (isCurrent) metaParts.push('Tela atual');
                if (item.seen) {
                    var spanText = document.createElement('span');
                    spanText.textContent = metaParts.join(' · ') + ' · ';
                    var doneSpan = document.createElement('span');
                    doneSpan.className = 'is-done-text';
                    doneSpan.textContent = 'Concluído';
                    meta.appendChild(spanText);
                    meta.appendChild(doneSpan);
                } else {
                    meta.textContent = metaParts.join(' · ');
                }

                var summary = document.createElement('p');
                summary.className = 'tonu-tutorial-screen-summary';
                summary.textContent = item.summary;

                info.appendChild(h4);
                info.appendChild(meta);
                info.appendChild(summary);
                top.appendChild(iconBox);
                top.appendChild(info);

                var actions = document.createElement('div');
                actions.className = 'tonu-tutorial-screen-actions';

                var btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'tonu-tutorial-btn ' + (isCurrent ? 'tonu-tutorial-btn-primary' : 'tonu-tutorial-btn-secondary');
                btn.textContent = isCurrent ? 'Iniciar nesta tela' : 'Abrir tela e ver tutorial';
                btn.addEventListener('click', function () {
                    openScreenTutorial(item.key);
                });

                actions.appendChild(btn);
                card.appendChild(top);
                card.appendChild(actions);
                body.appendChild(card);
            })(screens[i]);
        }

        hub.appendChild(body);

        var footer = document.createElement('div');
        footer.className = 'tonu-tutorial-hub-footer';

        var note = document.createElement('span');
        note.className = 'tonu-tutorial-hub-note';
        note.textContent = 'Dica: você pode rever o guia desta tela pelo botão ? no topo.';

        var resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.className = 'tonu-tutorial-btn tonu-tutorial-btn-secondary';
        resetBtn.textContent = 'Reiniciar progresso';
        resetBtn.addEventListener('click', function () {
            resetProgress();
            openHub();
        });

        footer.appendChild(note);
        footer.appendChild(resetBtn);
        hub.appendChild(footer);

        overlay.appendChild(hub);
        document.body.appendChild(overlay);

        activeState.hubOpen = true;
        activeState.hubOverlayEl = overlay;

        if (globalScope.TonuA11y && typeof globalScope.TonuA11y.trapFocus === 'function') {
            globalScope.TonuA11y.trapFocus(overlay, opener);
        }
        return true;
    }

    function syncHelpButtonState() {
        if (typeof document === 'undefined') return;
        var btn = document.getElementById('tutorialHelpBtn');
        if (!btn) return;
        var ctx = detectContext();
        if (isScreenSeen(ctx.key)) {
            btn.classList.add('is-seen');
        } else {
            btn.classList.remove('is-seen');
        }
    }

    function injectTopbarButton() {
        if (typeof document === 'undefined') return null;
        var existing = document.getElementById('tutorialHelpBtn');
        if (existing) {
            syncHelpButtonState();
            return existing;
        }

        var topbarActions = document.querySelector('.topbar-actions');
        if (!topbarActions) return null;

        var ctx = detectContext();
        var spec = SCREEN_CATALOG[ctx.key];
        var isMobile = ctx.platform === 'mobile';

        var btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'tutorialHelpBtn';
        btn.className = isMobile ? 'topbar-btn tutorial-help-btn' : 'tutorial-help-btn';
        btn.title = 'Tutorial desta tela (' + (spec ? spec.title : 'Ajuda') + ')';
        btn.setAttribute('aria-label', 'Abrir tutorial desta tela');
        btn.innerHTML = '<i class="fas fa-question" aria-hidden="true"></i><span class="tutorial-help-dot" aria-hidden="true"></span>';

        btn.addEventListener('click', function () {
            activeState.lastTrigger = btn;
            start(ctx.key, 0);
        });

        var privacyBtn = topbarActions.querySelector('#toggleBalanceBtn, [data-privacy-toggle]');
        if (privacyBtn && privacyBtn.parentNode === topbarActions) {
            topbarActions.insertBefore(btn, privacyBtn);
        } else {
            var notifBtn = topbarActions.querySelector('#notifBellBtn');
            if (notifBtn && notifBtn.parentNode === topbarActions) {
                topbarActions.insertBefore(btn, notifBtn);
            } else {
                topbarActions.appendChild(btn);
            }
        }

        syncHelpButtonState();
        return btn;
    }

    function bindSettingsHubTriggers() {
        if (typeof document === 'undefined') return;
        var triggers = document.querySelectorAll('[data-tutorial-open-hub]');
        for (var i = 0; i < triggers.length; i++) {
            var el = triggers[i];
            if (el.__tonuTutorialBound) continue;
            el.__tonuTutorialBound = true;
            el.addEventListener('click', function () {
                openHub();
            });
        }
    }

    function handleGlobalKeydown(e) {
        if (!e || e.key !== 'Escape') return;
        if (activeState.hubOpen) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            closeHub();
        } else if (activeState.isOpen) {
            if (activeState.mandatory) return;
            if (typeof e.preventDefault === 'function') e.preventDefault();
            close();
        }
    }

    function handleViewportChange() {
        if (!activeState.isOpen) return;
        var spec = SCREEN_CATALOG[activeState.screenKey];
        if (!spec) return;
        var step = spec.steps[activeState.stepIndex];
        positionSpotlightAndCard(resolveStepTarget(step));
    }

    function isUiBlockedBySecurityOrTransition() {
        if (typeof document === 'undefined') return false;
        var pinOverlay = document.querySelector('#pinLockOverlay, .pin-lock-overlay');
        if (pinOverlay && isElementVisibleForTour(pinOverlay)) return true;
        if (document.body && document.body.classList && document.body.classList.contains('post-login-pending')) {
            return true;
        }
        return false;
    }

    function scheduleAutoStart(screenKey, mandatory, attempt) {
        var tries = Number(attempt) || 0;
        var delay = tries === 0 ? 320 : 500;
        setTimeout(function () {
            if (activeState.isOpen || activeState.hubOpen) return;
            if (isUiBlockedBySecurityOrTransition() && tries < 24) {
                scheduleAutoStart(screenKey, mandatory, tries + 1);
                return;
            }
            start(screenKey, 0, { mandatory: mandatory });
        }, delay);
    }

    function checkAutoStartParam() {
        var ctx = detectContext();
        var hasTutorialParam = false;

        if (typeof window !== 'undefined' && window.location) {
            try {
                var params = new URLSearchParams(window.location.search || '');
                if (params.get('tutorial') === '1') {
                    hasTutorialParam = true;
                    params.delete('tutorial');
                    if (window.history && typeof window.history.replaceState === 'function') {
                        var cleanSearch = params.toString();
                        var newUrl = window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + (window.location.hash || '');
                        window.history.replaceState({}, document.title, newUrl);
                    }
                }
            } catch (_) {}
        }

        var isFirstAccess = !isScreenSeen(ctx.key);
        if (isFirstAccess || hasTutorialParam) {
            scheduleAutoStart(ctx.key, isFirstAccess, 0);
            return true;
        }
        return false;
    }

    var isBootstrapped = false;

    function initTutorial() {
        if (typeof document === 'undefined') return;
        injectTopbarButton();
        bindSettingsHubTriggers();

        if (!isBootstrapped) {
            isBootstrapped = true;
            document.addEventListener('keydown', handleGlobalKeydown);
            if (typeof window !== 'undefined') {
                window.addEventListener('resize', handleViewportChange);
                window.addEventListener('scroll', handleViewportChange, true);
            }
        }

        checkAutoStartParam();
    }

    function getCatalog() {
        return SCREEN_CATALOG;
    }

    function getState() {
        return {
            isOpen: activeState.isOpen,
            hubOpen: activeState.hubOpen,
            mandatory: activeState.mandatory,
            screenKey: activeState.screenKey,
            stepIndex: activeState.stepIndex
        };
    }

    function resetStateForTests() {
        close({ restoreFocus: false, force: true });
        closeHub();
        activeState.mandatory = false;
        activeState.screenKey = null;
        activeState.stepIndex = 0;
        activeState.lastTrigger = null;
    }

    var api = {
        SCREEN_ORDER: SCREEN_ORDER,
        SCREEN_CATALOG: SCREEN_CATALOG,
        detectContext: detectContext,
        getScreens: getScreens,
        getCatalog: getCatalog,
        getState: getState,
        isScreenSeen: isScreenSeen,
        markScreenSeen: markScreenSeen,
        resetProgress: resetProgress,
        start: start,
        next: next,
        prev: prev,
        close: close,
        openHub: openHub,
        closeHub: closeHub,
        openScreenTutorial: openScreenTutorial,
        injectTopbarButton: injectTopbarButton,
        initTutorial: initTutorial,
        resetStateForTests: resetStateForTests
    };

    if (globalScope) {
        globalScope.TonuTutorial = api;
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initTutorial);
        } else {
            initTutorial();
        }
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
