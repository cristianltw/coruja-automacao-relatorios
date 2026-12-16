const { ipcRenderer } = require('electron');

const ROW_H = 26;
const COL_W = 82;
const WINDOW_ROWS = 40;

let configAtual = { arquivos: [], ultimoArquivoId: null };
let paginaAtual = 'dashboard';
let etapaRelAtual = 1;
let pastaLoteAtual = '';
let ultimoLoteGerado = [];
let dimensoesAbas = {};
let totalLinhasAba = 50;
let totalColsAba = 26;
let ultimoStartRow = -1;
let selecionando = false;
let selInicio = null;
let selFim = null;
let colunasExcluidasSel = new Set(); // Colunas desmarcadas via Ctrl+Clique ou no cabeçalho
let colsOcultasAbaAtual = new Set(); // Colunas atualmente ocultas na aba aberta
let presetEmEdicaoId = null; // ID do relatório sendo editado na Etapa 2 (null = criando novo)
let arquivoCarregadoPreviaId = null; // ID da planilha atualmente carregada na grade da Etapa 2
let ultimaFatiaCache = { startRow: 0, matriz: [] }; // Guarda textos visíveis para capturar âncora automática
let regrasFiltroRascunho = []; // Lista de regras [{ col, colIdx, rotuloCol, operador, valores: [] }]
let valoresUnicosColAtual = []; // Valores únicos lidos da planilha para os checkboxes
let scrollTimer = null;
let autoScrollInterval = null;
let ultimoMouse = { x: 0, y: 0 };
let timerLoading = null;
let inicioLoadingMs = 0;

// --- DIÁLOGOS NATIVOS ---
async function avisar(mensagem, titulo = 'Coruja', tipo = 'info') {
  await ipcRenderer.invoke('mostrar-dialogo', { tipo, titulo, mensagem, botoes: ['OK'] });
}

async function confirmar(mensagem, titulo = 'Confirmar') {
  const idx = await ipcRenderer.invoke('mostrar-dialogo', { tipo: 'question', titulo, mensagem, botoes: ['Sim', 'Não'] });
  return idx === 0;
}

// --- UTILITÁRIOS ---
const colLetra = (n) => {
  let s = '';
  for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(((n - 1) % 26) + 65) + s;
  return s;
};

const letraParaCol = (str) => {
  const limpo = String(str || 'A').toUpperCase().replace(/[^A-Z]/g, '') || 'A';
  let n = 0;
  for (let i = 0; i < limpo.length; i++) n = n * 26 + (limpo.charCodeAt(i) - 64);
  return Math.max(0, n - 1);
};

function setStatus(id, texto, tipo = '') {
  const el = document.getElementById(id);
  if (!el) return;
  el.style.display = 'block';
  el.className = 'status ' + tipo;
  el.textContent = texto;
}

function getArquivoAtivo() {
  return (configAtual.arquivos || []).find(a => a.id === configAtual.ultimoArquivoId) || null;
}

function formatarBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(2) + ' MB';
}

// --- NOTIFICAÇÕES FLUTUANTES (TOASTS) & MENU LATERAL RETRÁTIL ---
let sidebarAutoRecolhidaEtapa2 = false;

function mostrarToast(mensagem, tipo = 'info', duracaoMs = 3600) {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const item = document.createElement('div');
  item.className = `toast-item ${tipo}`;
  item.innerHTML = `
    <span>${String(mensagem).replace(/</g, '&lt;')}</span>
    <button type="button" class="ghost sm" style="height:22px; padding:0 7px; border:none;" onclick="this.parentElement.remove()">✕</button>
  `;
  container.appendChild(item);
  setTimeout(() => { if (item.parentElement) item.remove(); }, duracaoMs);
}

function aplicarEstadoMenuLateral() {
  const recolhido = localStorage.getItem('coruja_sidebar') === 'recolhido';
  document.body.classList.toggle('sidebar-collapsed', recolhido);
}

window.alternarMenuLateral = (forcarEstado = null) => {
  const atual = document.body.classList.contains('sidebar-collapsed');
  const novo = typeof forcarEstado === 'boolean' ? forcarEstado : !atual;
  sidebarAutoRecolhidaEtapa2 = false;
  document.body.classList.toggle('sidebar-collapsed', novo);
  localStorage.setItem('coruja_sidebar', novo ? 'recolhido' : 'expandido');
};

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    window.alternarMenuLateral();
  }
});

// --- TEMA CLARO / ESCURO ---
function aplicarTemaSalvo() {
  const tema = localStorage.getItem('coruja_tema') || 'claro';
  const dark = tema === 'escuro';
  document.body.classList.toggle('dark', dark);
  const btn = document.getElementById('btnTema');
  if (btn) btn.textContent = dark ? 'Modo Claro' : 'Modo Escuro';
}

window.alternarTema = () => {
  const dark = !document.body.classList.contains('dark');
  localStorage.setItem('coruja_tema', dark ? 'escuro' : 'claro');
  aplicarTemaSalvo();
};

// --- LOADING & CANCELAMENTO ---
function abrirLoading(titulo, etapaInicial = 'Preparando...') {
  inicioLoadingMs = Date.now();
  document.getElementById('loadingTitulo').textContent = titulo;
  document.getElementById('loadingEtapa').textContent = etapaInicial;
  document.getElementById('loadingBarra').style.width = '4%';
  document.getElementById('loadingPct').textContent = '4%';
  document.getElementById('loadingTempo').textContent = 'Tempo decorrido: 00:00';
  document.getElementById('loadingOverlay').style.display = 'flex';

  clearInterval(timerLoading);
  timerLoading = setInterval(() => {
    const segTotal = Math.floor((Date.now() - inicioLoadingMs) / 1000);
    const mm = String(Math.floor(segTotal / 60)).padStart(2, '0');
    const ss = String(segTotal % 60).padStart(2, '0');
    document.getElementById('loadingTempo').textContent = `Tempo decorrido: ${mm}:${ss}`;
  }, 500);
}

function fecharLoading() {
  clearInterval(timerLoading);
  timerLoading = null;
  document.getElementById('loadingOverlay').style.display = 'none';
  const btn = document.getElementById('btnCancelarOperacaoAtual');
  if (btn) {
    btn.disabled = false;
    btn.textContent = '✋ Cancelar Operação';
  }
}

window.solicitarCancelamentoOperacao = async () => {
  const btn = document.getElementById('btnCancelarOperacaoAtual');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Cancelando... aguarde';
  }
  await ipcRenderer.invoke('cancelar-operacao-atual');
};

ipcRenderer.on('progresso-tarefa', (event, { pct, etapa }) => {
  document.getElementById('loadingBarra').style.width = `${pct}%`;
  document.getElementById('loadingPct').textContent = `${pct}%`;
  if (etapa) document.getElementById('loadingEtapa').textContent = etapa;
});

// --- GAVETA "COMO USAR" CONTEXTUAL ---
const GUIAS_AJUDA = {
  dashboard: {
    titulo: 'Como usar: Visão Geral (Início)',
    html: `
      <div class="help-tip"><strong>Resumo em tempo real:</strong> Os 4 cartões no topo mostram quantas planilhas estão ativas, quantos relatórios serão gerados, quantos contatos recebem no WhatsApp e se o agendador está ligado.</div>
      <div class="help-tip"><strong>Executar Rotina Completa:</strong> Com 1 clique, gera todos os PDFs das planilhas ativas e já dispara no WhatsApp respeitando os relatórios de cada contato.</div>
      <div class="help-tip"><strong>Segundo plano:</strong> Se fechar a janela no "X", o Coruja continua rodando no ícone ao lado do relógio do Windows com consumo mínimo de memória.</div>
    `
  },
  relatorios: {
    titulo: 'Como usar: Planilhas & Relatórios (3 Etapas)',
    html: `
      <div class="help-tip"><strong>Etapa 1 — Planilha & Opções:</strong> Vincule seus arquivos Excel. O Coruja sempre cria uma cópia isolada e <em>nunca</em> altera sua planilha original.<br><em>Exemplo:</em> Marque "Manter formatação original" para sair idêntico ao Excel com as mesmas larguras de coluna.</div>
      <div class="help-tip"><strong>Etapa 2 — Prévia & Mapeamento:</strong> Clique e arraste na tabela para selecionar o intervalo (ou digite, ex: <code>A1:F50</code>). Colunas ocultas no Excel já ficam escondidas automaticamente.<br><em>Dica:</em> Marque <strong>Expandir até o fim</strong> quando a tabela cresce de linhas todo dia.</div>
      <div class="help-tip"><strong>Etapa 3 — Emissão & Envio:</strong> Gere os PDFs da planilha atual ou de todas. Você também pode clicar em <strong>+ Incluir PDF Pronto do PC</strong> para anexar arquivos manuais e escolher na hora quem vai recebê-los.</div>
    `
  },
  whatsapp: {
    titulo: 'Como usar: WhatsApp & Contatos',
    html: `
      <div class="help-tip"><strong>Conexão:</strong> Clique em "Conectar / Gerar QR Code" e leia pelo celular. A sessão fica salva e reconecta sozinha ao abrir o Coruja.</div>
      <div class="help-tip"><strong>Mensagem de Abertura (Opcional):</strong> É enviada solta antes dos PDFs. Use as tags inteligentes como <code>{nome}</code>, <code>{data}</code> e <code>{saudacao}</code>.<br><em>Exemplo:</em> "Olá {nome}, seguem os relatórios de hoje ({data})."</div>
      <div class="help-tip"><strong>Roteamento por Contato:</strong> Em cada contato, escolha se ele recebe <em>Todos os PDFs</em> ou <em>Escolher relatórios...</em> para marcar exatamente quais relatórios pertencem àquela pessoa.</div>
    `
  },
  agendamento: {
    titulo: 'Como usar: Agendamento & Automação',
    html: `
      <div class="help-tip"><strong>Disparo Diário:</strong> Escolha o horário (ex: <code>17:30</code>) e os dias da semana. Enquanto o Coruja estiver aberto ou na bandeja do relógio, ele impede o Windows de suspender e executa tudo sozinho.</div>
      <div class="help-tip"><strong>Desligamento Seguro:</strong> Se ativado, após concluir os envios ele verifica se há Excel, Word ou PowerPoint aberto no PC. Se não houver nada aberto, mostra um aviso gigante de 60 segundos com botão de Cancelar antes de desligar.</div>
    `
  },
  config: {
    titulo: 'Como usar: Sistema & Armazenamento',
    html: `
      <div class="help-tip"><strong>Iniciar com o Windows:</strong> Ative para o Coruja abrir sozinho após ligar o PC (aguardando os minutos configurados para o Windows e o Google Drive carregarem) e recolher para a bandeja após 20s sem uso.</div>
      <div class="help-tip"><strong>Limpeza Automática:</strong> Define por quantos dias os PDFs e backups ficam salvos no disco antes de serem limpos automaticamente.</div>
    `
  }
};

window.abrirAjuda = () => {
  const guia = typeof window.obterGuiaAjudaContextual === 'function'
    ? window.obterGuiaAjudaContextual(paginaAtual, etapaRelAtual)
    : (GUIAS_AJUDA[paginaAtual] || GUIAS_AJUDA.dashboard);
  document.getElementById('helpTitulo').textContent = guia.titulo;
  document.getElementById('helpConteudo').innerHTML = typeof window.montarHtmlGuiaAjuda === 'function'
    ? window.montarHtmlGuiaAjuda(guia)
    : guia.html;
  document.getElementById('helpBackdrop').style.display = 'block';
  document.getElementById('helpDrawer').classList.add('open');
};

window.fecharAjuda = () => {
  document.getElementById('helpBackdrop').style.display = 'none';
  document.getElementById('helpDrawer').classList.remove('open');
};

// --- NAVEGAÇÃO LATERAL E ETAPAS ---
const METADADOS_PAGINAS = {
  dashboard: { titulo: 'Visão Geral', sub: 'Resumo operacional da automação de relatórios' },
  relatorios: { titulo: 'Planilhas & Relatórios', sub: 'Fluxo guiado em 3 etapas: vincular, mapear e emitir lotes' },
  whatsapp: { titulo: 'WhatsApp & Contatos', sub: 'Conexão, saudação inteligente e roteamento por destinatário' },
  agendamento: { titulo: 'Agendamento & Automação', sub: 'Disparo automático diário e desligamento seguro do PC' },
  config: { titulo: 'Sistema & Armazenamento', sub: 'Inicialização com o Windows, retenção e gestão de PDFs' }
};

window.irParaPagina = (pagina) => {
  if (pagina !== 'relatorios' && sidebarAutoRecolhidaEtapa2) {
    document.body.classList.remove('sidebar-collapsed');
    sidebarAutoRecolhidaEtapa2 = false;
  }
  paginaAtual = pagina;
  const ids = ['dashboard', 'relatorios', 'whatsapp', 'agendamento', 'config'];
  ids.forEach(p => {
    const sec = document.getElementById('page' + p.charAt(0).toUpperCase() + p.slice(1));
    const nav = document.getElementById('nav' + p.charAt(0).toUpperCase() + p.slice(1));
    if (sec) sec.classList.toggle('active', p === pagina);
    if (nav) nav.classList.toggle('active', p === pagina);
  });
  document.querySelectorAll('.topnav-tab[data-top-nav]').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.topNav === pagina);
  });

  const meta = METADADOS_PAGINAS[pagina] || METADADOS_PAGINAS.dashboard;
  document.getElementById('lblTituloPagina').textContent = meta.titulo;
  document.getElementById('lblSubtituloPagina').textContent = meta.sub;

  if (pagina === 'dashboard') atualizarDashboard();
  if (pagina === 'whatsapp') carregarTelaWhatsapp();
  if (pagina === 'agendamento') renderizarTelaAgendamento();
  if (pagina === 'config') { sincronizarConfigSistemaUi(); carregarTelaArmazenamento(); }
};

window.irParaEtapaRel = (num) => {
  etapaRelAtual = num;
  [1, 2, 3].forEach(n => {
    const div = document.getElementById('etapaRel' + n);
    const btn = document.getElementById('stepBtn' + n);
    if (div) div.style.display = n === num ? 'block' : 'none';
    if (btn) btn.classList.toggle('active', n === num);
  });

  // Auto-recolhe o menu lateral na Etapa 2 (planilha) para aproveitar toda a largura do monitor
  const jaSalvoRecolhido = localStorage.getItem('coruja_sidebar') === 'recolhido';
  if (num === 2 && !jaSalvoRecolhido && !document.body.classList.contains('sidebar-collapsed')) {
    document.body.classList.add('sidebar-collapsed');
    sidebarAutoRecolhidaEtapa2 = true;
  } else if (num !== 2 && sidebarAutoRecolhidaEtapa2) {
    document.body.classList.remove('sidebar-collapsed');
    sidebarAutoRecolhidaEtapa2 = false;
  }

  atualizarResumoEtapas();
};

function atualizarResumoEtapas() {
  const arq = getArquivoAtivo();
  document.getElementById('resPlanilha').textContent = arq ? arq.nomeArquivo : 'Nenhuma';
  document.getElementById('resQtdPresets').textContent = arq ? `${(arq.presets || []).length} relatório(s)` : '0';
  document.getElementById('resQtdLote').textContent = `${ultimoLoteGerado.length} PDF(s)`;
}

function obterListaAgendamentosUi() {
  if (Array.isArray(configAtual.agendamentos) && configAtual.agendamentos.length > 0) {
    return configAtual.agendamentos;
  }
  if (configAtual.agendamento) {
    return [{
      id: 'ag_padrao',
      nome: 'Rotina Principal',
      ...configAtual.agendamento
    }];
  }
  return [{
    id: 'ag_' + Date.now(),
    nome: 'Rotina Principal',
    ativo: false,
    horario: '17:30',
    diasSemana: [1, 2, 3, 4, 5],
    enviarWhatsapp: true,
    desligarApos: false
  }];
}

function atualizarDashboard() {
  const arquivos = configAtual.arquivos || [];
  const ativos = arquivos.filter(a => a.ativoGlobal !== false);
  const totalRel = ativos.reduce((acc, a) => acc + (a.presets || []).filter(p => p.selecionado).length, 0);
  const contatosAtivos = (configAtual.contatos || []).filter(c => c.ativo).length;

  const listaAg = obterListaAgendamentosUi();
  const agsAtivos = listaAg.filter(a => a && a.ativo).sort((a, b) => String(a.horario || '').localeCompare(String(b.horario || '')));
  const agoraHHMM = new Date().toTimeString().slice(0, 5);
  const proxHoje = agsAtivos.find(a => a.horario >= agoraHHMM) || agsAtivos[0] || null;

  document.getElementById('kpiPlanilhas').textContent = ativos.length;
  document.getElementById('kpiRelatorios').textContent = totalRel;
  document.getElementById('kpiContatos').textContent = contatosAtivos;

  if (!agsAtivos.length) {
    document.getElementById('kpiAgendador').textContent = 'Desativado';
    document.getElementById('kpiAgendadorSub').textContent = `${listaAg.length} programação(ões) cadastrada(s)`;
  } else if (agsAtivos.length === 1) {
    document.getElementById('kpiAgendador').textContent = agsAtivos[0].horario;
    document.getElementById('kpiAgendadorSub').textContent = `${agsAtivos[0].nome || 'Rotina'} • ${agsAtivos[0].desligarApos ? 'Desliga PC após' : 'Ativo'}`;
  } else {
    document.getElementById('kpiAgendador').textContent = `${agsAtivos.length} Horários`;
    document.getElementById('kpiAgendadorSub').textContent = `Próximo: ${proxHoje.horario} (${agsAtivos.map(a => a.horario).join(', ')})`;
  }

  const txtAgTop = document.getElementById('txtAgTop');
  if (txtAgTop) {
    txtAgTop.textContent = !agsAtivos.length
      ? 'Agendador Off'
      : (agsAtivos.length === 1 ? agsAtivos[0].horario : `${agsAtivos.length} rotinas (${proxHoje.horario})`);
  }

  const ult = configAtual.ultimaExecucaoAuto;
  if (ult) {
    if (ult.erro) {
      setStatus('dashUltimaExec', `[${ult.dataHora}] Falha (${ult.origem}): ${ult.erro}`, 'erro');
    } else if (ult.falhas && ult.falhas.length) {
      setStatus('dashUltimaExec', `[${ult.dataHora}] ${ult.qtdPdfs} PDF(s) gerados com ${ult.falhas.length} aviso(s).`, 'erro');
    } else {
      setStatus('dashUltimaExec', `[${ult.dataHora}] Sucesso (${ult.origem}) — ${ult.qtdPdfs} PDF(s) gerados e enviados.`, 'sucesso');
    }
  }
}

// --- PLANILHAS & PRESETS ---
window.selecionarPlanilhaCard = async (arquivoId, acaoExtra = '') => {
  if (configAtual.ultimoArquivoId !== arquivoId) {
    configAtual = await ipcRenderer.invoke('selecionar-arquivo-ativo', arquivoId);
    renderizarInterfaceConfig();
  }
  if (acaoExtra === 'mapear') {
    document.getElementById('btnCarregar')?.click();
  } else if (acaoExtra === 'emitir') {
    irParaEtapaRel(3);
  }
};

function renderizarGaleriaPlanilhasEtapa1(arquivos, ativoId) {
  const galeria = document.getElementById('galeriaPlanilhas');
  if (!galeria) return;

  if (!arquivos.length) {
    galeria.innerHTML = `
      <div class="status" style="grid-column: 1 / -1; margin-top: 0;">
        Nenhuma planilha vinculada ainda. Clique em <strong>Vincular Nova Planilha</strong> no canto superior direito para começar.
      </div>
    `;
    return;
  }

  galeria.innerHTML = arquivos.map(a => {
    const isAtiva = a.id === ativoId;
    const qtdPresets = (a.presets || []).length;
    const qtdMarcados = (a.presets || []).filter(p => p.selecionado).length;
    const naRotina = a.ativoGlobal !== false;
    const ext = (a.nomeArquivo.split('.').pop() || 'XLSX').toUpperCase();

    return `
      <div class="workbook-card ${isAtiva ? 'active' : ''}" onclick="selecionarPlanilhaCard('${a.id}')">
        <div class="wb-card-top">
          <div class="wb-ico">${ext}</div>
          <div class="wb-info">
            <div class="wb-title" title="${a.nomeArquivo.replace(/"/g, '&quot;')}">${a.nomeArquivo}</div>
            <div class="wb-path" title="${a.caminho.replace(/"/g, '&quot;')}">${a.caminho}</div>
          </div>
          ${isAtiva ? '<span class="tag-admin">Selecionada</span>' : ''}
        </div>
        <div class="wb-meta-row">
          <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
            <span class="${qtdPresets > 0 ? 'tag-gerado' : 'tag-manual'}">${qtdPresets} relatório(s) (${qtdMarcados} ativo${qtdMarcados === 1 ? '' : 's'})</span>
            <span style="font-size:11.5px; color:var(--text-muted); font-weight:600;">${naRotina ? '• Rotina Global' : '• Fora da Rotina'}</span>
          </div>
          <div style="display:flex; gap:6px;" onclick="event.stopPropagation();">
            <button type="button" class="sec sm" onclick="selecionarPlanilhaCard('${a.id}', 'mapear')">Mapear</button>
            ${qtdPresets > 0 ? `<button type="button" class="ok sm" onclick="selecionarPlanilhaCard('${a.id}', 'emitir')">Emitir (${qtdPresets})</button>` : ''}
          </div>
        </div>
      </div>
    `;
  }).join('');
}

function renderizarResumoPresetsEtapa1(arq) {
  const box = document.getElementById('listaPresetsResumoEtapa1');
  if (!box) return;

  if (!arq || !(arq.presets || []).length) {
    box.innerHTML = `
      <div class="status" style="margin-top:0; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <span>Esta planilha ainda não possui relatórios mapeados. Carregue a prévia para selecionar intervalos, âncoras ou filtros.</span>
        <button type="button" class="ok sm" onclick="document.getElementById('btnCarregar').click()">Carregar Prévia Agora →</button>
      </div>
    `;
    return;
  }

  box.innerHTML = arq.presets.map(p => `
    <div class="preset-item" style="margin-bottom:6px; padding:10px 14px;">
      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
        <span class="dot ${p.selecionado ? 'on' : ''}" title="${p.selecionado ? 'Marcado para emissão em lote' : 'Desmarcado do lote'}"></span>
        <strong>${p.nome}</strong>
        <span class="tag-admin">Aba: ${p.aba} • ${p.intervalo}</span>
        ${Array.isArray(p.colunasAtivas) && p.colunasAtivas.length ? `<span class="tag-admin">Cols: ${p.colunasAtivas.join(', ')}</span>` : ''}
        ${p.ancoraDinamica?.ativo ? '<span class="tag-gerado">Âncora 2D</span>' : ''}
        ${p.repetirCabecalhoPaginas === false ? '<span class="tag-admin">Sem repetir topo</span>' : ''}
        ${p.filtroLinhas?.ativo && (p.filtroLinhas.regras || []).length ? `<span class="tag-manual">Filtro (${p.filtroLinhas.regras.length})</span>` : ''}
      </div>
      <div style="display:flex; gap:6px; align-items:center;">
        <button type="button" class="ghost sm" onclick="editarPresetExistente('${p.id}')">Editar</button>
        <button type="button" class="sec sm" onclick="irParaEtapaRel(3); gerarUnico('${p.id}')">Gerar PDF</button>
      </div>
    </div>
  `).join('');
}

function renderizarInterfaceConfig() {
  const sel = document.getElementById('selArquivo');
  const arquivos = configAtual.arquivos || [];
  if (!arquivos.length) {
    sel.innerHTML = '<option value="">Nenhuma planilha vinculada</option>';
    document.getElementById('chkAtualizar').checked = false;
    document.getElementById('listaPresets').innerHTML = '<div class="status" style="margin-top:0;">Vincule uma planilha na Etapa 1 para cadastrar relatórios.</div>';
    renderizarGaleriaPlanilhasEtapa1([], null);
    renderizarResumoPresetsEtapa1(null);
    atualizarResumoEtapas();
    atualizarResumoGlobal();
    atualizarDashboard();
    return;
  }
  if (!getArquivoAtivo()) configAtual.ultimoArquivoId = arquivos[0].id;
  sel.innerHTML = arquivos.map(a => `<option value="${a.id}" ${a.id === configAtual.ultimoArquivoId ? 'selected' : ''}>${a.nomeArquivo} — ${a.caminho}</option>`).join('');

  const arq = getArquivoAtivo();
  document.getElementById('chkAtualizar').checked = !!arq.atualizarExcel;
  document.getElementById('chkAtivoGlobal').checked = arq.ativoGlobal !== false;
  document.getElementById('chkFormatoOriginal').checked = arq.usarFormatoOriginal !== false;
  setStatus('statusArquivo', `Caminho ativo: ${arq.caminho}`);

  renderizarGaleriaPlanilhasEtapa1(arquivos, arq.id);
  renderizarResumoPresetsEtapa1(arq);
  renderizarPresets(arq);
  atualizarResumoEtapas();
  atualizarResumoGlobal();
  atualizarDashboard();
}

function atualizarResumoGlobal() {
  const ativos = (configAtual.arquivos || []).filter(a => a.ativoGlobal !== false);
  const totalRel = ativos.reduce((acc, a) => acc + (a.presets || []).filter(p => p.selecionado).length, 0);
  const btn = document.getElementById('btnGerarGlobal');
  if (btn) btn.textContent = `Gerar TODAS as Planilhas Ativas (${ativos.length} arq • ${totalRel} relatórios)`;
}

function descreverModoFimAncora(anc) {
  if (!anc) return '';
  if (anc.modoFim === 'palavra') return 'até ' + anc.palavraFim;
  if (anc.modoFim === 'ultima_aba') return 'até fim da aba';
  if (anc.modoFim === 'tolerar_vazias') return `tolera ${anc.toleranciaLinhasVazias || 2} vazias`;
  if (anc.modoFim === 'vazia') return 'até 1ª vazia';
  return (anc.qtdLinhasFixas || '') + ' lin';
}

function renderizarPresets(arq) {
  renderizarGaleriaPlanilhasEtapa1(configAtual.arquivos || [], configAtual.ultimoArquivoId);
  renderizarResumoPresetsEtapa1(arq);
  const div = document.getElementById('listaPresets');
  if (!arq || !arq.presets.length) {
    div.innerHTML = '<div class="status" style="margin-top:0;">Nenhum relatório mapeado para esta planilha ainda. Volte à Etapa 2 para selecionar um intervalo.</div>';
    return;
  }
  div.innerHTML = arq.presets.map(p => `
    <div class="preset-item" style="flex-wrap:wrap;">
      <label style="display:flex; align-items:center; gap:10px; cursor:pointer; flex:1; min-width:260px;">
        <input type="checkbox" class="switch-input" ${p.selecionado ? 'checked' : ''} onchange="togglePreset('${p.id}', this.checked)" />
        <div style="display:flex; flex-direction:column; gap:3px;">
          <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap;">
            <strong style="font-size:13.5px;">${p.nome}</strong>
            <span class="tag-admin">Aba: ${p.aba} • ${p.intervalo}</span>
            ${Array.isArray(p.colunasAtivas) && p.colunasAtivas.length ? `<span class="tag-admin">Colunas: ${p.colunasAtivas.join(', ')}</span>` : ''}
            ${p.ancoraDinamica?.ativo ? `<span class="tag-gerado" title="Âncora: ${(p.ancoraDinamica.textosLinha || []).filter(Boolean).join(' | ')}">Âncora 2D (${descreverModoFimAncora(p.ancoraDinamica)})</span>` : ''}
            ${p.repetirCabecalhoPaginas === false ? '<span class="tag-admin">Sem repetir cabeçalho</span>' : ''}
            ${p.filtroLinhas?.ativo && (p.filtroLinhas.regras || []).length ? `<span class="tag-manual">Filtro: ${p.filtroLinhas.regras.map(r => `${r.col} ${(r.valores || []).join('/') || r.operador}`).join(' + ')}</span>` : ''}
            ${(!p.ancoraDinamica?.ativo && p.expandirLinhas) ? '<span class="tag-gerado">Expansível até o fim</span>' : ''}
          </div>
          ${p.legendaPadrao ? `<span style="font-size:11.5px; color:var(--text-muted);">Mensagem do anexo: "${p.legendaPadrao}"</span>` : ''}
        </div>
      </label>
      <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
        <select onchange="mudarOrientacaoPreset('${p.id}', this.value)" style="height:31px; padding:0 8px; font-size:12px;">
          <option value="auto" ${(!p.orientacao || p.orientacao === 'auto') ? 'selected' : ''}>Orientação: Auto</option>
          <option value="paisagem" ${p.orientacao === 'paisagem' ? 'selected' : ''}>Paisagem</option>
          <option value="retrato" ${p.orientacao === 'retrato' ? 'selected' : ''}>Retrato</option>
        </select>
        <button class="ghost sm" title="Editar intervalo, colunas, âncora ou filtros deste relatório" onclick="editarPresetExistente('${p.id}')">Editar</button>
        <button class="ghost sm" title="Definir mensagem opcional fixa para este relatório" onclick="definirLegendaPreset('${p.id}')">${p.legendaPadrao ? 'Editar Msg' : '+ Mensagem'}</button>
        <button class="sec sm" onclick="gerarUnico('${p.id}')">Gerar Avulso</button>
        <button class="danger" onclick="removerPreset('${p.id}')">Excluir</button>
      </div>
    </div>
  `).join('');
}

// --- GRADE VIRTUAL DO EXCEL + SELEÇÃO DINÂMICA (CTRL + ÂNCORA) ---
function obterLimitesSelecao() {
  if (!selInicio || !selFim) return null;
  const r1 = Math.min(selInicio.r, selFim.r), r2 = Math.max(selInicio.r, selFim.r);
  const c1 = Math.min(selInicio.c, selFim.c), c2 = Math.max(selInicio.c, selFim.c);
  const colsAtivasIdx = [];
  for (let c = c1; c <= c2; c++) {
    if (!colunasExcluidasSel.has(c)) colsAtivasIdx.push(c);
  }
  return { r1, r2, c1, c2, colsAtivasIdx };
}

function garantirPainelMapeamentoAvancado() {
  if (document.getElementById('boxMapeamentoDinamico')) return;
  const inpIntervalo = document.getElementById('txtIntervalo');
  if (!inpIntervalo) return;
  const alvoPai = inpIntervalo.closest('.card') || inpIntervalo.parentElement?.parentElement || inpIntervalo.parentElement;
  if (!alvoPai) return;

  const painel = document.createElement('div');
  painel.id = 'boxMapeamentoDinamico';
  painel.style.cssText = 'margin-top:10px; padding:10px 12px; border:1px dashed var(--primary); border-radius:8px; background:var(--bg-subtle); font-size:12.5px; display:flex; flex-direction:column; gap:8px;';
  painel.innerHTML = `
    <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:8px;">
      <div>
        <strong>🎯 Colunas do Relatório:</strong>
        <span id="lblResumoColunasAtivas" style="color:var(--primary); font-weight:600; margin-left:4px;">Selecione na grade (use Shift p/ bloco e Ctrl+Clique p/ ligar/desligar colunas)</span>
      </div>
      <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
        <label style="display:inline-flex; align-items:center; gap:5px; cursor:pointer; font-size:12px;" title="Se alguém ocultar no Excel uma coluna que você incluiu neste mapeamento, o Coruja força a exibição dela na cópia temporária para o PDF sair completo.">
          <input type="checkbox" id="chkForcarColunasMapeadas" checked />
          <span>Forçar exibição das colunas mapeadas (mesmo se ocultarem no Excel depois)</span>
        </label>
        <button type="button" class="ghost sm" onclick="resetarColunasExcluidas()" style="font-size:11.5px; padding:3px 8px;">Reativar todas no bloco</button>
      </div>
    </div>

    <div style="display:flex; flex-wrap:wrap; align-items:center; gap:10px; padding-top:6px; border-top:1px solid var(--border);">
      <label style="display:flex; align-items:center; gap:6px; cursor:pointer; font-weight:600;">
        <input type="checkbox" id="chkAncoraDinamica" onchange="atualizarPreviaAncoraUi()" />
        <span>⚓ Modo Dinâmico (acompanhar se inserirem linhas acima)</span>
      </label>
      <select id="selModoFimAncora" onchange="aoTrocarModoFimAncora()" style="font-size:12px; padding:4px 8px; display:none;">
        <option value="vazia">Descer até a 1ª linha vazia</option>
        <option value="ultima_aba">Ir até a última linha preenchida da aba (inclui tabelas após linha vazia)</option>
        <option value="tolerar_vazias">Tolerar até X linhas em branco seguidas entre blocos</option>
        <option value="palavra">Parar na palavra de fechamento (ex: TOTAL)</option>
        <option value="fixa">Manter altura exata de linhas selecionadas</option>
      </select>
      <label id="lblWrapToleranciaVazias" style="display:none; align-items:center; gap:5px; font-size:12px;">
        <span>Máx. vazias:</span>
        <input type="number" id="numToleranciaVazias" value="2" min="1" max="50" style="font-size:12px; padding:4px 6px; width:58px;" />
      </label>
      <input type="text" id="txtPalavraFimAncora" placeholder="Ex: TOTAL" value="TOTAL" style="font-size:12px; padding:4px 8px; width:120px; display:none;" />
      <select id="selOcorrenciaAncora" title="Caso existam duas tabelas com o mesmo cabeçalho na aba" style="font-size:12px; padding:4px 8px; display:none;">
        <option value="1">1ª ocorrência na aba</option>
        <option value="2">2ª ocorrência na aba</option>
        <option value="3">3ª ocorrência na aba</option>
      </select>
    </div>
    <div id="lblPreviaAncora" style="display:none; font-size:12px; color:var(--text-muted);"></div>

    <div style="display:flex; flex-direction:column; gap:8px; padding-top:6px; border-top:1px solid var(--border);">
      <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px;">
        <label style="display:flex; align-items:center; gap:6px; cursor:pointer; font-weight:600;">
          <input type="checkbox" id="chkFiltroLinhasAtivo" onchange="alternarPainelFiltroUi()" />
          <span>🌪️ Filtrar linhas deste relatório (ex: gerar 1 p/ "Ativos" e outro p/ "Desativados")</span>
        </label>
      </div>

      <div id="areaConfigFiltroLinhas" style="display:none; background:var(--bg-surface); border:1px solid var(--border); border-radius:8px; padding:10px; flex-direction:column; gap:8px;">
        <div style="display:flex; flex-wrap:wrap; gap:8px; align-items:center;">
          <span style="font-weight:600;">Coluna p/ filtrar:</span>
          <select id="selColunaFiltro" onchange="carregarValoresUnicosParaFiltro()" style="font-size:12px; padding:4px 8px; min-width:170px;"></select>
          <select id="selOperadorFiltro" onchange="atualizarVisibilidadeValoresFiltro()" style="font-size:12px; padding:4px 8px;">
            <optgroup label="Texto / Categorias">
              <option value="em">É igual a (marcar abaixo)</option>
              <option value="nao_em">É diferente de</option>
              <option value="contem">Contém o texto</option>
              <option value="nao_contem">Não contém o texto</option>
              <option value="nao_vazio">Não está vazio</option>
              <option value="vazio">Está em branco / vazio</option>
            </optgroup>
            <optgroup label="Números / Estoque / Valores (Inteligente)">
              <option value="num_negativo">📉 Apenas Negativos (&lt; 0)</option>
              <option value="num_positivo">📈 Apenas Positivos (&gt; 0)</option>
              <option value="num_zero">0️⃣ Igual a Zero (= 0)</option>
              <option value="num_nao_zero">≠ Diferente de Zero (≠ 0)</option>
              <option value="num_menor">Menor que (&lt; valor)</option>
              <option value="num_menor_igual">Menor ou igual a (&lt;= valor)</option>
              <option value="num_maior">Maior que (&gt; valor)</option>
              <option value="num_maior_igual">Maior ou igual a (&gt;= valor)</option>
              <option value="num_entre">Entre dois valores (Mín e Máx)</option>
            </optgroup>
          </select>
          <input type="text" id="txtValorExtraFiltro" placeholder="+ Valor manual (opcional, ex: Pendente)" style="font-size:12px; padding:4px 8px; flex:1; min-width:175px;" />
          <input type="text" id="txtValorNumMaxFiltro" placeholder="Valor Máximo (ex: 100)" style="font-size:12px; padding:4px 8px; width:150px; display:none;" />
          <button type="button" class="ok sm" onclick="adicionarOuAtualizarRegraFiltro()">+ Aplicar Regra</button>
        </div>

        <div id="boxCheckboxesValoresFiltro" style="max-height:115px; overflow-y:auto; padding:6px 8px; border:1px solid var(--border); border-radius:6px; background:var(--bg-subtle); display:flex; flex-wrap:wrap; gap:10px; font-size:12px;">
          <span style="color:var(--text-muted);">Selecione um intervalo na tabela acima para listar os valores existentes na coluna.</span>
        </div>

        <div id="listaRegrasFiltroAtivas" style="display:flex; flex-wrap:wrap; gap:6px;"></div>

        <div style="display:flex; flex-wrap:wrap; gap:14px; align-items:center; font-size:11.5px; color:var(--text-muted); padding-top:4px; border-top:1px dashed var(--border);">
          <label style="display:flex; align-items:center; gap:5px; cursor:pointer;" title="Se alguém deixou a planilha original filtrada no Excel, o Coruja reabre todas as linhas em memória antes de aplicar o filtro certo deste relatório.">
            <input type="checkbox" id="chkIgnorarFiltroSalvo" checked />
            <span>Ignorar filtros já esquecidos na planilha original</span>
          </label>
          <label style="display:flex; align-items:center; gap:5px; cursor:pointer;" title="Preserva a última linha caso ela comece com TOTAL/SUBTOTAL.">
            <input type="checkbox" id="chkManterLinhaTotalFiltro" />
            <span>Manter linha final de TOTAL</span>
          </label>
          <label style="display:flex; align-items:center; gap:5px;">
            <span>Se o filtro der 0 linhas no dia:</span>
            <select id="selAcaoFiltroVazio" style="font-size:11.5px; padding:2px 6px;">
              <option value="pular">Pular geração deste PDF vazio</option>
              <option value="gerar">Gerar PDF só com o cabeçalho</option>
            </select>
          </label>
        </div>
      </div>
    </div>
  `;
  const gridWrap = document.getElementById('gridWrap');
  if (gridWrap && gridWrap.parentElement === alvoPai) {
    alvoPai.insertBefore(painel, gridWrap);
  } else {
    alvoPai.appendChild(painel);
  }
}

window.alternarPainelFiltroUi = () => {
  const chk = document.getElementById('chkFiltroLinhasAtivo');
  const area = document.getElementById('areaConfigFiltroLinhas');
  if (!chk || !area) return;
  area.style.display = chk.checked ? 'flex' : 'none';
  if (chk.checked) popularColunasSeletorFiltro(true);
};

window.atualizarVisibilidadeValoresFiltro = () => {
  const op = document.getElementById('selOperadorFiltro')?.value || 'em';
  const semInput = ['vazio', 'nao_vazio', 'num_negativo', 'num_positivo', 'num_zero', 'num_nao_zero'].includes(op);
  const ehNumComParam = ['num_menor', 'num_menor_igual', 'num_maior', 'num_maior_igual', 'num_entre'].includes(op);
  const box = document.getElementById('boxCheckboxesValoresFiltro');
  const inp = document.getElementById('txtValorExtraFiltro');
  const inpMax = document.getElementById('txtValorNumMaxFiltro');

  if (box) box.style.display = (!semInput && !ehNumComParam) ? 'flex' : 'none';
  if (inp) {
    inp.style.display = semInput ? 'none' : 'inline-block';
    inp.placeholder = op === 'num_entre'
      ? 'Valor Mínimo (ex: -50 ou 10)'
      : (ehNumComParam ? 'Informe o número (ex: 0 ou 150,50)' : '+ Valor manual (opcional, ex: Pendente)');
  }
  if (inpMax) inpMax.style.display = op === 'num_entre' ? 'inline-block' : 'none';
};

function popularColunasSeletorFiltro(recarregarValores = false) {
  const sel = document.getElementById('selColunaFiltro');
  const chk = document.getElementById('chkFiltroLinhasAtivo');
  if (!sel || !chk || !chk.checked) return;

  const lim = obterLimitesSelecao();
  const cIni = lim ? Math.max(0, lim.c1) : 0;
  const cFim = lim ? Math.max(lim.c2, Math.min(totalColsAba - 1, lim.c2 + 4)) : Math.min(15, totalColsAba - 1);

  const offset = lim ? (lim.r1 - ultimaFatiaCache.startRow) : 0;
  const linhaCab = ultimaFatiaCache.matriz[offset] || [];
  const anterior = sel.value;

  const opts = [];
  for (let c = cIni; c <= cFim; c++) {
    const letra = colLetra(c);
    const titulo = String(linhaCab[c] || '').trim();
    const rotulo = titulo ? `Coluna ${letra} — ${titulo.slice(0, 28)}` : `Coluna ${letra}`;
    opts.push(`<option value="${c}" ${String(c) === String(anterior) ? 'selected' : ''}>${rotulo.replace(/</g, '&lt;')}</option>`);
  }
  sel.innerHTML = opts.join('');
  if (recarregarValores || anterior !== sel.value) {
    window.carregarValoresUnicosParaFiltro();
  }
}

window.carregarValoresUnicosParaFiltro = async () => {
  const chk = document.getElementById('chkFiltroLinhasAtivo');
  const sel = document.getElementById('selColunaFiltro');
  const box = document.getElementById('boxCheckboxesValoresFiltro');
  const nomeAba = document.getElementById('selAba')?.value;
  if (!chk?.checked || !sel || !box || !nomeAba || sel.value === '') return;

  const colIdx = Number(sel.value);
  const lim = obterLimitesSelecao();
  const temCab = document.getElementById('chkCabecalho')?.checked !== false;
  const rIni = lim ? (temCab ? lim.r1 + 1 : lim.r1) : 1;
  const rFim = lim ? lim.r2 : 200;
  const expandirAteFim = !!(document.getElementById('chkExpandir')?.checked || document.getElementById('chkAncoraDinamica')?.checked);

  box.innerHTML = '<span style="color:var(--text-muted);">Lendo valores da coluna...</span>';
  try {
    const res = await ipcRenderer.invoke('obter-valores-coluna', {
      nomeAba, colIdx, linhaDadosIni: rIni, linhaFim: Math.max(rIni, rFim), expandirAteFim
    });
    valoresUnicosColAtual = res.valores || [];

    const regraExistente = regrasFiltroRascunho.find(r => r.colIdx === colIdx);
    const jaMarcados = new Set((regraExistente?.valores || []).map(v => v.toUpperCase()));

    if (!valoresUnicosColAtual.length) {
      box.innerHTML = '<span style="color:var(--text-muted);">Nenhum valor preenchido encontrado nesta coluna no intervalo atual (você pode digitar manualmente acima).</span>';
      return;
    }

    box.innerHTML = valoresUnicosColAtual.map((it, idx) => `
      <label style="display:inline-flex; align-items:center; gap:4px; cursor:pointer; background:var(--bg-surface); border:1px solid var(--border); padding:2px 7px; border-radius:5px;">
        <input type="checkbox" class="chkValUnicoFiltro" value="${it.valor.replace(/"/g, '&quot;')}" ${jaMarcados.has(it.valor.toUpperCase()) ? 'checked' : ''} />
        <span>${it.valor.replace(/</g, '&lt;')} <small style="color:var(--text-muted);">(${it.qtd})</small></span>
      </label>
    `).join('');
  } catch (err) {
    box.innerHTML = `<span style="color:var(--danger);">Erro ao ler valores: ${err.message}</span>`;
  }
};

window.adicionarOuAtualizarRegraFiltro = () => {
  const selCol = document.getElementById('selColunaFiltro');
  const selOp = document.getElementById('selOperadorFiltro');
  const inpExtra = document.getElementById('txtValorExtraFiltro');
  const inpMax = document.getElementById('txtValorNumMaxFiltro');
  if (!selCol || selCol.value === '') return;

  const colIdx = Number(selCol.value);
  const col = colLetra(colIdx);
  const rotuloCol = selCol.options[selCol.selectedIndex]?.text || `Coluna ${col}`;
  const operador = selOp.value;

  // Memoriza também o nome do cabeçalho da coluna do filtro para acompanhar caso insiram colunas à esquerda!
  const lim = obterLimitesSelecao();
  const offset = lim ? (lim.r1 - ultimaFatiaCache.startRow) : 0;
  const nomeCabecalhoCol = String((ultimaFatiaCache.matriz[offset] || [])[colIdx] || '').trim();

  const opsSemValor = ['vazio', 'nao_vazio', 'num_negativo', 'num_positivo', 'num_zero', 'num_nao_zero'];
  const opsNumParam = ['num_menor', 'num_menor_igual', 'num_maior', 'num_maior_igual', 'num_entre'];

  let valores = [];
  if (opsNumParam.includes(operador)) {
    const v1 = (inpExtra.value || '').trim();
    if (!v1) return avisar('Digite o valor numérico de referência para o filtro (ex: 0, -10 ou 500).');
    if (operador === 'num_entre') {
      const v2 = (inpMax?.value || '').trim();
      if (!v2) return avisar('Digite também o Valor Máximo para o filtro "Entre dois valores".');
      valores = [v1, v2];
    } else {
      valores = [v1];
    }
  } else if (!opsSemValor.includes(operador)) {
    valores = [...document.querySelectorAll('.chkValUnicoFiltro:checked')].map(c => c.value.trim()).filter(Boolean);
    const extras = (inpExtra.value || '').split(',').map(s => s.trim()).filter(Boolean);
    for (const ex of extras) {
      if (!valores.some(v => v.toUpperCase() === ex.toUpperCase())) valores.push(ex);
    }
    if (!valores.length) {
      return avisar('Marque pelo menos um valor na caixinha abaixo (ou digite no campo "+ Valor manual") antes de clicar em "+ Aplicar Regra".');
    }
  }

  // Permite até 2 regras na mesma coluna se forem numéricas (ex: > 0 e < 100), ou substitui se for mesmo operador/texto
  const idxExistente = regrasFiltroRascunho.findIndex(r => r.colIdx === colIdx && r.operador === operador);
  const novaRegra = { col, colIdx, nomeCabecalhoCol, rotuloCol, operador, valores };
  if (idxExistente >= 0) regrasFiltroRascunho[idxExistente] = novaRegra;
  else regrasFiltroRascunho.push(novaRegra);

  inpExtra.value = '';
  if (inpMax) inpMax.value = '';
  desenharRegrasFiltroAtivas();
};

window.removerRegraFiltroRascunho = (idx) => {
  regrasFiltroRascunho.splice(idx, 1);
  desenharRegrasFiltroAtivas();
};

function desenharRegrasFiltroAtivas() {
  const div = document.getElementById('listaRegrasFiltroAtivas');
  if (!div) return;
  if (!regrasFiltroRascunho.length) {
    div.innerHTML = '<span style="font-size:11.5px; color:var(--text-muted);">Nenhuma regra aplicada ainda (escolha a opção desejada e clique em "+ Aplicar Regra").</span>';
    return;
  }
  const nomesOp = {
    em: 'igual a',
    nao_em: 'diferente de',
    contem: 'contém',
    nao_contem: 'não contém',
    nao_vazio: 'não vazio',
    vazio: 'vazio',
    num_negativo: '< 0 (Negativos)',
    num_positivo: '> 0 (Positivos)',
    num_zero: '= 0 (Zerados)',
    num_nao_zero: '≠ 0 (Não zerados)',
    num_menor: '<',
    num_menor_igual: '<=',
    num_maior: '>',
    num_maior_igual: '>=',
    num_entre: 'entre'
  };
  div.innerHTML = regrasFiltroRascunho.map((r, i) => {
    const detalheVal = r.operador === 'num_entre'
      ? `[${r.valores[0]} e ${r.valores[1]}]`
      : (r.valores.length ? `[${r.valores.join(' OU ').replace(/</g, '&lt;')}]` : '');
    return `
      <span style="display:inline-flex; align-items:center; gap:6px; background:rgba(217,119,6,0.14); color:#b45309; border:1px solid rgba(217,119,6,0.4); padding:3px 9px; border-radius:999px; font-size:12px; font-weight:600;">
        🌪️ ${r.rotuloCol.replace(/</g, '&lt;')} ${nomesOp[r.operador] || r.operador} ${detalheVal}
        <button type="button" onclick="removerRegraFiltroRascunho(${i})" style="border:none; background:transparent; color:#b45309; cursor:pointer; font-weight:bold; padding:0 2px;">✕</button>
      </span>
    `;
  }).join('');
}

window.resetarColunasExcluidas = () => {
  colunasExcluidasSel.clear();
  regrasFiltroRascunho = [];
  desenharRegrasFiltroAtivas();
  atualizarTextoIntervalo();
};

function capturarTextosPrimeiraLinhaSelecao() {
  const lim = obterLimitesSelecao();
  if (!lim) return [];
  const offset = lim.r1 - ultimaFatiaCache.startRow;
  const linhaArr = ultimaFatiaCache.matriz[offset];
  if (!linhaArr) return [];
  const pares = [];
  for (const c of lim.colsAtivasIdx) {
    const txt = String(linhaArr[c] ?? '').trim();
    if (txt) pares.push({ col: colLetra(c), colIdx: c, texto: txt });
  }
  return pares;
}

window.aoTrocarModoFimAncora = () => {
  const modo = document.getElementById('selModoFimAncora')?.value;
  // Quando o usuário escolhe incluir múltiplos blocos após linhas em branco, sugere desmarcar a repetição de cabeçalho
  if (modo === 'ultima_aba' || modo === 'tolerar_vazias') {
    const chkRep = document.getElementById('chkRepetirCabecalho');
    if (chkRep && chkRep.checked) {
      chkRep.checked = false;
      mostrarToast('Dica: desmarcamos "Repetir cabeçalho nas págs." para não sobrepor uma 2ª tabela abaixo (você pode remarcar se quiser).', 'info', 4500);
    }
  }
  window.atualizarPreviaAncoraUi();
};

window.atualizarPreviaAncoraUi = () => {
  const chk = document.getElementById('chkAncoraDinamica');
  if (!chk) return;
  const ativo = chk.checked;
  const selFimModo = document.getElementById('selModoFimAncora');
  const inpPalavra = document.getElementById('txtPalavraFimAncora');
  const wrapTol = document.getElementById('lblWrapToleranciaVazias');
  const selOcorr = document.getElementById('selOcorrenciaAncora');
  const lbl = document.getElementById('lblPreviaAncora');

  selFimModo.style.display = ativo ? 'inline-block' : 'none';
  selOcorr.style.display = ativo ? 'inline-block' : 'none';
  inpPalavra.style.display = (ativo && selFimModo.value === 'palavra') ? 'inline-block' : 'none';
  if (wrapTol) wrapTol.style.display = (ativo && selFimModo.value === 'tolerar_vazias') ? 'inline-flex' : 'none';
  lbl.style.display = ativo ? 'block' : 'none';

  if (ativo) {
    const pares = capturarTextosPrimeiraLinhaSelecao();
    if (!pares.length) {
      lbl.innerHTML = 'ℹ️ <em>Ao clicar em Salvar, o Coruja lerá automaticamente os títulos da 1ª linha do intervalo selecionado para gravar a âncora.</em>';
    } else {
      const resumo = pares.slice(0, 5).map(p => `<code>${p.col}="${p.texto}"</code>`).join(', ') + (pares.length > 5 ? '...' : '');
      lbl.innerHTML = `✅ Âncora memorizada na linha inicial: ${resumo}. Mesmo que insiram linhas acima na planilha, o relatório localizará este cabeçalho automaticamente.`;
    }
  }
};

window.alternarColunaNoIntervalo = (colIdx) => {
  if (!selInicio || !selFim) {
    selInicio = { r: 0, c: colIdx };
    selFim = { r: Math.min(20, totalLinhasAba - 1), c: colIdx };
    colunasExcluidasSel.clear();
    atualizarTextoIntervalo();
    return;
  }
  let c1 = Math.min(selInicio.c, selFim.c);
  let c2 = Math.max(selInicio.c, selFim.c);

  if (colIdx < c1) {
    for (let c = colIdx + 1; c < c1; c++) colunasExcluidasSel.add(c);
    if (selInicio.c <= selFim.c) selInicio.c = colIdx; else selFim.c = colIdx;
    colunasExcluidasSel.delete(colIdx);
  } else if (colIdx > c2) {
    for (let c = c2 + 1; c < colIdx; c++) colunasExcluidasSel.add(c);
    if (selFim.c >= selInicio.c) selFim.c = colIdx; else selInicio.c = colIdx;
    colunasExcluidasSel.delete(colIdx);
  } else {
    if (colunasExcluidasSel.has(colIdx)) {
      colunasExcluidasSel.delete(colIdx);
    } else {
      const restam = (c2 - c1 + 1) - colunasExcluidasSel.size;
      if (restam <= 1) return; // Mantém pelo menos 1 coluna ativa
      colunasExcluidasSel.add(colIdx);
    }
  }
  atualizarTextoIntervalo();
};

function aplicarDestaqueVisual() {
  const lim = obterLimitesSelecao();
  if (!lim) return;
  const { r1, r2, c1, c2 } = lim;

  document.querySelectorAll('#tblGrid th[data-col-hdr]').forEach(th => {
    const c = Number(th.dataset.colHdr);
    const dentro = c >= c1 && c <= c2;
    const ativa = dentro && !colunasExcluidasSel.has(c);
    th.style.background = ativa ? 'var(--primary)' : (dentro ? 'rgba(239,68,68,0.18)' : '');
    th.style.color = ativa ? '#fff' : '';
    th.style.textDecoration = (dentro && !ativa) ? 'line-through' : 'none';
  });

  document.querySelectorAll('#tblGrid td[data-r]').forEach(td => {
    const r = Number(td.dataset.r), c = Number(td.dataset.c);
    const selecionada = r >= r1 && r <= r2 && c >= c1 && c <= c2 && !colunasExcluidasSel.has(c);
    td.classList.toggle('sel', selecionada);
    td.style.opacity = (r >= r1 && r <= r2 && c >= c1 && c <= c2 && colunasExcluidasSel.has(c)) ? '0.38' : '';
  });
}

async function renderizarFatiaVirtual(forcar = false) {
  garantirPainelMapeamentoAvancado();
  const nomeAba = document.getElementById('selAba').value;
  if (!nomeAba) return;
  const wrap = document.getElementById('gridWrap');
  const startRow = Math.max(0, Math.floor(wrap.scrollTop / ROW_H) - 5);
  if (!forcar && Math.abs(startRow - ultimoStartRow) < 4) return;
  ultimoStartRow = startRow;

  const res = await ipcRenderer.invoke('obter-fatia-linhas', {
    nomeAba, linhaInicio: startRow, qtdLinhas: WINDOW_ROWS, totalColsRender: totalColsAba
  });

  ultimaFatiaCache = { startRow, matriz: res.matriz || [] };

  const mostrarOcultas = document.getElementById('chkMostrarOcultas').checked;
  const setColsOcultas = new Set(res.colsOcultas || []);
  colsOcultasAbaAtual = setColsOcultas;
  const setRowsOcultas = new Set(res.linhasOcultas || []);
  const larguras = res.largurasPx || {};

  const linhasTotaisVirtuais = Math.max(20, res.totalLinhas + 5);
  const cols = res.colsRender;
  const topHeight = startRow * ROW_H;
  const renderedRows = res.matriz.length;
  const bottomHeight = Math.max(0, (linhasTotaisVirtuais - startRow - renderedRows) * ROW_H);

  let colsVisiveisCount = 0;
  let html = '<thead><tr><th style="min-width:44px; left:0; z-index:3;">#</th>';
  for (let c = 0; c < cols; c++) {
    const oculta = setColsOcultas.has(c);
    if (oculta && !mostrarOcultas) continue;
    colsVisiveisCount++;
    const w = larguras[c] || COL_W;
    html += `<th data-col-hdr="${c}" title="Clique com Ctrl (ou clique aqui) para incluir/pular a coluna ${colLetra(c)}" class="${oculta ? 'col-oculta' : ''}" style="min-width:${w}px; max-width:${w}px; cursor:pointer; user-select:none;">${colLetra(c)}${oculta ? ' (oculta)' : ''}</th>`;
  }
  html += '</tr></thead><tbody>';

  if (topHeight > 0) html += `<tr style="height:${topHeight}px;"><td colspan="${colsVisiveisCount + 1}" style="border:none; padding:0;"></td></tr>`;
  for (let r = 0; r < renderedRows; r++) {
    const realR = startRow + r;
    const rowOculta = setRowsOcultas.has(realR);
    if (rowOculta && !mostrarOcultas) continue;

    html += `<tr><th class="${rowOculta ? 'col-oculta' : ''}">${realR + 1}</th>`;
    for (let c = 0; c < cols; c++) {
      const colOculta = setColsOcultas.has(c);
      if (colOculta && !mostrarOcultas) continue;
      const w = larguras[c] || COL_W;
      const val = res.matriz[r][c] || '';
      html += `<td class="${(colOculta || rowOculta) ? 'cel-oculta' : ''}" style="min-width:${w}px; max-width:${w}px;" data-r="${realR}" data-c="${c}" title="${val.replace(/"/g, '&quot;')}">${val.replace(/</g, '&lt;')}</td>`;
    }
    html += '</tr>';
  }
  if (bottomHeight > 0) html += `<tr style="height:${bottomHeight}px;"><td colspan="${colsVisiveisCount + 1}" style="border:none; padding:0;"></td></tr>`;
  html += '</tbody>';

  document.getElementById('tblGrid').innerHTML = html;
  aplicarDestaqueVisual();
  atualizarPreviaAncoraUi();
  popularColunasSeletorFiltro(false);
}

async function iniciarAbaNaGrade(nomeAba) {
  const dim = dimensoesAbas[nomeAba] || { totalLinhas: 20, totalCols: 26, qtdColsOcultas: 0 };
  totalLinhasAba = Math.max(20, dim.totalLinhas);
  totalColsAba = Math.max(26, dim.totalCols + 4);
  colunasExcluidasSel.clear();
  document.getElementById('lblDimensoes').textContent = `Total: ${dim.totalLinhas.toLocaleString('pt-BR')} lin × ${dim.totalCols} col (até ${colLetra(Math.max(0, dim.totalCols - 1))})`;
  document.getElementById('lblMostrarOcultas').textContent = dim.qtdColsOcultas > 0
    ? `Mostrar colunas/linhas ocultas (${dim.qtdColsOcultas} col. ocultas)`
    : 'Mostrar colunas/linhas ocultas';
  const wrap = document.getElementById('gridWrap');
  wrap.scrollTop = 0;
  wrap.scrollLeft = 0;
  ultimoStartRow = -1;
  await renderizarFatiaVirtual(true);
}

document.getElementById('chkMostrarOcultas').addEventListener('change', () => renderizarFatiaVirtual(true));

document.getElementById('gridWrap').addEventListener('scroll', () => {
  const wrap = document.getElementById('gridWrap');
  if (wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 40) {
    totalColsAba += 15;
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => renderizarFatiaVirtual(true), 20);
    return;
  }
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => renderizarFatiaVirtual(false), 30);
});

function atualizarTextoIntervalo() {
  const lim = obterLimitesSelecao();
  if (!lim) return;
  const { r1, r2, c1, c2, colsAtivasIdx } = lim;
  document.getElementById('txtIntervalo').value = `${colLetra(c1)}${r1 + 1}:${colLetra(c2)}${r2 + 1}`;

  const lblCols = document.getElementById('lblResumoColunasAtivas');
  if (lblCols) {
    const letrasAtivas = colsAtivasIdx.map(colLetra);
    const puladas = [];
    for (let c = c1; c <= c2; c++) if (colunasExcluidasSel.has(c)) puladas.push(colLetra(c));
    lblCols.textContent = puladas.length
      ? `${letrasAtivas.join(', ')}  (pulando: ${puladas.join(', ')})`
      : `${colLetra(c1)} até ${colLetra(c2)} (todas incluídas — segure Ctrl e clique numa coluna p/ pular ou adicionar)`;
  }

  aplicarDestaqueVisual();
  atualizarPreviaAncoraUi();
}

function sincronizarOcultasNoArrasto() {
  if (!selInicio || !selFim) return;
  const mostrarOcultas = document.getElementById('chkMostrarOcultas')?.checked;
  if (mostrarOcultas) return;
  // Se colunas ocultas não estavam visíveis na prévia durante o arrasto, pula elas por padrão
  colunasExcluidasSel.clear();
  const c1 = Math.min(selInicio.c, selFim.c);
  const c2 = Math.max(selInicio.c, selFim.c);
  for (let c = c1; c <= c2; c++) {
    if (colsOcultasAbaAtual.has(c)) colunasExcluidasSel.add(c);
  }
}

function atualizarCelulaSobCursor(clientX, clientY) {
  const el = document.elementFromPoint(clientX, clientY);
  if (el && el.tagName === 'TD' && el.dataset.r !== undefined) {
    selFim = { r: Number(el.dataset.r), c: Number(el.dataset.c) };
    sincronizarOcultasNoArrasto();
    atualizarTextoIntervalo();
  }
}

document.getElementById('txtIntervalo').addEventListener('change', (e) => {
  const val = String(e.target.value || '').toUpperCase().trim();
  const m = val.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!m) return;
  const c1 = letraParaCol(m[1]);
  const r1 = Math.max(0, parseInt(m[2], 10) - 1);
  const c2 = m[3] ? letraParaCol(m[3]) : c1;
  const r2 = m[4] ? Math.max(0, parseInt(m[4], 10) - 1) : r1;
  selInicio = { r: Math.min(r1, r2), c: Math.min(c1, c2) };
  selFim = { r: Math.max(r1, r2), c: Math.max(c1, c2) };
  sincronizarOcultasNoArrasto();
  atualizarTextoIntervalo();
});

document.getElementById('chkCabecalho').addEventListener('change', (e) => {
  const chkRep = document.getElementById('chkRepetirCabecalho');
  if (!chkRep) return;
  if (!e.target.checked) {
    chkRep.checked = false;
    chkRep.disabled = true;
  } else {
    chkRep.disabled = false;
  }
});

document.getElementById('tblGrid').addEventListener('mousedown', (e) => {
  // Clique no cabeçalho da coluna (A, B, C...) -> alterna a coluna se já houver seleção ou com Ctrl
  if (e.target.tagName === 'TH' && e.target.dataset.colHdr !== undefined) {
    const colClicada = Number(e.target.dataset.colHdr);
    window.alternarColunaNoIntervalo(colClicada);
    return;
  }

  if (e.target.tagName !== 'TD' || e.target.dataset.r === undefined) return;
  const clicada = { r: Number(e.target.dataset.r), c: Number(e.target.dataset.c) };

  // Ctrl + Clique em qualquer célula: adiciona ou remove aquela coluna sem perder a faixa de linhas!
  if ((e.ctrlKey || e.metaKey) && selInicio && selFim) {
    window.alternarColunaNoIntervalo(clicada.c);
    return;
  }

  if (e.shiftKey && selInicio) {
    selFim = clicada;
    atualizarTextoIntervalo();
    return;
  }
  selecionando = true;
  colunasExcluidasSel.clear();
  selInicio = clicada;
  selFim = { ...clicada };
  atualizarTextoIntervalo();
});

window.addEventListener('mousemove', (e) => {
  if (!selecionando) return;
  ultimoMouse = { x: e.clientX, y: e.clientY };
  atualizarCelulaSobCursor(e.clientX, e.clientY);

  const wrap = document.getElementById('gridWrap');
  const rect = wrap.getBoundingClientRect();
  const margem = 38;
  let dx = 0, dy = 0;

  if (e.clientY < rect.top + margem) dy = -Math.min(45, Math.max(10, (rect.top + margem - e.clientY)));
  else if (e.clientY > rect.bottom - margem) dy = Math.min(45, Math.max(10, (e.clientY - (rect.bottom - margem))));

  if (e.clientX < rect.left + 60) dx = -Math.min(55, Math.max(12, (rect.left + 60 - e.clientX)));
  else if (e.clientX > rect.right - margem) dx = Math.min(55, Math.max(12, (e.clientX - (rect.right - margem))));

  if (dx !== 0 || dy !== 0) {
    if (!autoScrollInterval) {
      autoScrollInterval = setInterval(() => {
        if (!selecionando) { clearInterval(autoScrollInterval); autoScrollInterval = null; return; }
        const w = document.getElementById('gridWrap');
        const r = w.getBoundingClientRect();
        let stepX = 0, stepY = 0;
        if (ultimoMouse.y < r.top + margem) stepY = -28;
        else if (ultimoMouse.y > r.bottom - margem) stepY = 28;
        if (ultimoMouse.x < r.left + 60) stepX = -45;
        else if (ultimoMouse.x > r.right - margem) stepX = 45;

        if (stepX === 0 && stepY === 0) { clearInterval(autoScrollInterval); autoScrollInterval = null; return; }
        w.scrollTop += stepY;
        w.scrollLeft += stepX;
        atualizarCelulaSobCursor(ultimoMouse.x, ultimoMouse.y);
      }, 45);
    }
  } else if (autoScrollInterval) {
    clearInterval(autoScrollInterval);
    autoScrollInterval = null;
  }
});

window.addEventListener('mouseup', () => {
  selecionando = false;
  if (autoScrollInterval) { clearInterval(autoScrollInterval); autoScrollInterval = null; }
});

document.getElementById('btnIrJanela').addEventListener('click', async () => {
  const linhaAlvo = Math.max(1, parseInt(document.getElementById('numLinhaIni').value, 10) || 1);
  const colAlvo = letraParaCol(document.getElementById('txtColIni').value);
  if (colAlvo + 10 > totalColsAba) totalColsAba = colAlvo + 15;
  await renderizarFatiaVirtual(true);
  const wrap = document.getElementById('gridWrap');
  wrap.scrollTop = (linhaAlvo - 1) * ROW_H;
  wrap.scrollLeft = colAlvo * COL_W;
});

// --- EVENTOS DE ARQUIVOS E PRESETS ---
document.getElementById('selArquivo').addEventListener('change', async (e) => {
  configAtual = await ipcRenderer.invoke('selecionar-arquivo-ativo', e.target.value);
  renderizarInterfaceConfig();
});

async function salvarOpcoesArquivoAtual() {
  const arq = getArquivoAtivo();
  if (!arq) return;
  configAtual = await ipcRenderer.invoke('atualizar-opcoes-arquivo', {
    arquivoId: arq.id,
    atualizarExcel: document.getElementById('chkAtualizar').checked,
    ativoGlobal: document.getElementById('chkAtivoGlobal').checked,
    usarFormatoOriginal: document.getElementById('chkFormatoOriginal').checked
  });
  renderizarGaleriaPlanilhasEtapa1(configAtual.arquivos || [], configAtual.ultimoArquivoId);
  atualizarResumoGlobal();
  atualizarDashboard();
}
document.getElementById('chkAtualizar').addEventListener('change', salvarOpcoesArquivoAtual);
document.getElementById('chkAtivoGlobal').addEventListener('change', salvarOpcoesArquivoAtual);
document.getElementById('chkFormatoOriginal').addEventListener('change', salvarOpcoesArquivoAtual);

document.getElementById('btnNovoArquivo').addEventListener('click', async () => {
  const res = await ipcRenderer.invoke('vincular-novo-excel');
  if (res.cancelado) return;
  configAtual = res.config;
  renderizarInterfaceConfig();
  document.getElementById('btnCarregar').click();
});

document.getElementById('btnRemoverArquivo').addEventListener('click', async () => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  const ok = await confirmar(`Remover "${arq.nomeArquivo}" e suas pré-definições do Coruja?\n(O arquivo original no disco NÃO será apagado)`);
  if (!ok) return;
  configAtual = await ipcRenderer.invoke('remover-arquivo', arq.id);
  renderizarInterfaceConfig();
});

function atualizarEstadoUiEdicaoPreset(nomeRelatorio = '') {
  const emEdicao = !!presetEmEdicaoId;
  const banner = document.getElementById('bannerEdicaoPreset');
  const lblNome = document.getElementById('lblNomePresetEditando');
  const btnCanc = document.getElementById('btnCancelarEdicaoInline');
  const lblBtn = document.getElementById('lblBtnSalvarPreset');

  if (banner) banner.style.display = emEdicao ? 'flex' : 'none';
  if (lblNome) lblNome.textContent = nomeRelatorio || '';
  if (btnCanc) btnCanc.style.display = emEdicao ? 'inline-flex' : 'none';
  if (lblBtn) lblBtn.textContent = emEdicao ? 'Salvar Alterações' : 'Salvar Relatório';
}

window.cancelarEdicaoPreset = () => {
  presetEmEdicaoId = null;
  atualizarEstadoUiEdicaoPreset('');
  document.getElementById('txtNomePreset').value = '';
  mostrarToast('Modo de edição encerrado — pronto para criar um novo relatório.', 'info');
};

async function carregarPlanilhaNaPrevia(abaInicialPreferida = null) {
  const arq = getArquivoAtivo();
  if (!arq) {
    await avisar('Vincule uma planilha primeiro.');
    return false;
  }
  const chk = await ipcRenderer.invoke('verificar-aberta', arq.caminho);
  if (chk.aberta) {
    const ok = await confirmar('Esta planilha parece estar ABERTA no Excel.\nSalve suas alterações antes de continuar.\n\nDeseja copiar e carregar mesmo assim?');
    if (!ok) return false;
  }
  const atualizarExcel = document.getElementById('chkAtualizar').checked;
  abrirLoading(`Carregando ${arq.nomeArquivo}`, 'Iniciando leitura segura...');
  try {
    const dados = await ipcRenderer.invoke('carregar-planilha', { caminho: arq.caminho, atualizarExcel });
    dimensoesAbas = dados.dimensoes || {};
    arquivoCarregadoPreviaId = arq.id;
    const selAba = document.getElementById('selAba');
    selAba.innerHTML = dados.sheetNames.map(n => `<option value="${n}">${n}</option>`).join('');
    const abaEscolhida = (abaInicialPreferida && dados.sheetNames.includes(abaInicialPreferida))
      ? abaInicialPreferida
      : dados.sheetNames[0];
    selAba.value = abaEscolhida;
    irParaEtapaRel(2);
    await iniciarAbaNaGrade(abaEscolhida);
    setStatus('statusArquivo', `Planilha carregada com segurança (original intacta): ${arq.caminho}`, 'sucesso');
    return true;
  } catch (err) {
    setStatus('statusArquivo', `Erro: ${err.message}`, 'erro');
    await avisar(`Não foi possível carregar a planilha: ${err.message}`, 'Erro', 'error');
    return false;
  } finally {
    fecharLoading();
  }
}

document.getElementById('btnCarregar').addEventListener('click', async () => {
  presetEmEdicaoId = null;
  atualizarEstadoUiEdicaoPreset('');
  await carregarPlanilhaNaPrevia(null);
});

window.editarPresetExistente = async (presetId) => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  const p = (arq.presets || []).find(x => x.id === presetId);
  if (!p) return;

  // Se a planilha ainda não estiver carregada na prévia da Etapa 2, carrega automaticamente já na aba do relatório
  const selAba = document.getElementById('selAba');
  const abaJaExisteNoSelect = selAba && [...selAba.options].some(o => o.value === p.aba);
  if (arquivoCarregadoPreviaId !== arq.id || !abaJaExisteNoSelect) {
    const ok = await carregarPlanilhaNaPrevia(p.aba);
    if (!ok) return;
  } else {
    irParaEtapaRel(2);
    if (selAba.value !== p.aba) {
      selAba.value = p.aba;
      await iniciarAbaNaGrade(p.aba);
    }
  }

  garantirPainelMapeamentoAvancado();
  presetEmEdicaoId = p.id;
  atualizarEstadoUiEdicaoPreset(p.nome);

  // Restaura campos principais da barra
  document.getElementById('txtNomePreset').value = p.nome || '';
  document.getElementById('txtIntervalo').value = p.intervalo || '';
  const temCab = p.temCabecalho !== false;
  document.getElementById('chkCabecalho').checked = temCab;
  const chkRep = document.getElementById('chkRepetirCabecalho');
  if (chkRep) {
    chkRep.disabled = !temCab;
    chkRep.checked = temCab && (p.repetirCabecalhoPaginas !== false);
  }
  document.getElementById('chkExpandir').checked = !!p.expandirLinhas;
  document.getElementById('selOrientacao').value = p.orientacao || 'auto';

  // Restaura seleção de intervalo e colunas ativas/puladas
  const m = String(p.intervalo || '').toUpperCase().trim().match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (m) {
    const c1 = letraParaCol(m[1]);
    const r1 = Math.max(0, parseInt(m[2], 10) - 1);
    const c2 = m[3] ? letraParaCol(m[3]) : c1;
    const r2 = m[4] ? Math.max(0, parseInt(m[4], 10) - 1) : r1;
    selInicio = { r: Math.min(r1, r2), c: Math.min(c1, c2) };
    selFim = { r: Math.max(r1, r2), c: Math.max(c1, c2) };
    if (selFim.c + 6 > totalColsAba) totalColsAba = selFim.c + 12;

    colunasExcluidasSel.clear();
    if (Array.isArray(p.colunasAtivas) && p.colunasAtivas.length > 0) {
      const setAtivas = new Set(p.colunasAtivas.map(letraParaCol));
      for (let c = selInicio.c; c <= selFim.c; c++) {
        if (!setAtivas.has(c)) colunasExcluidasSel.add(c);
      }
      // Se alguma coluna ativa estiver oculta hoje no Excel, liga "Mostrar ocultas" para o usuário vê-la na grade
      if ([...setAtivas].some(c => colsOcultasAbaAtual.has(c))) {
        document.getElementById('chkMostrarOcultas').checked = true;
      }
    }

    const wrap = document.getElementById('gridWrap');
    wrap.scrollTop = Math.max(0, selInicio.r - 1) * ROW_H;
    wrap.scrollLeft = Math.max(0, selInicio.c - 1) * COL_W;
    await renderizarFatiaVirtual(true);
  }

  // Restaura opções avançadas (Forçar Colunas, Âncora 2D e Filtros)
  const chkForcar = document.getElementById('chkForcarColunasMapeadas');
  if (chkForcar) chkForcar.checked = p.forcarColunasMapeadas !== false;

  const chkAnc = document.getElementById('chkAncoraDinamica');
  if (chkAnc) {
    const anc = p.ancoraDinamica;
    chkAnc.checked = !!(anc && anc.ativo);
    document.getElementById('selModoFimAncora').value = anc?.modoFim || 'vazia';
    document.getElementById('txtPalavraFimAncora').value = anc?.palavraFim || 'TOTAL';
    const inpTol = document.getElementById('numToleranciaVazias');
    if (inpTol) inpTol.value = anc?.toleranciaLinhasVazias || 2;
    document.getElementById('selOcorrenciaAncora').value = String(anc?.ocorrencia || 1);
  }

  const chkFlt = document.getElementById('chkFiltroLinhasAtivo');
  if (chkFlt) {
    const flt = p.filtroLinhas;
    chkFlt.checked = !!(flt && flt.ativo);
    regrasFiltroRascunho = (flt?.ativo && Array.isArray(flt.regras))
      ? JSON.parse(JSON.stringify(flt.regras))
      : [];
    const chkIgn = document.getElementById('chkIgnorarFiltroSalvo');
    if (chkIgn) chkIgn.checked = flt ? (flt.ignorarOcultasOriginais !== false) : true;
    const chkTot = document.getElementById('chkManterLinhaTotalFiltro');
    if (chkTot) chkTot.checked = !!(flt && flt.manterLinhaTotal);
    const selVazio = document.getElementById('selAcaoFiltroVazio');
    if (selVazio) selVazio.value = flt?.acaoSeVazio || 'pular';
    window.alternarPainelFiltroUi();
    desenharRegrasFiltroAtivas();
  }

  atualizarTextoIntervalo();
  mostrarToast(`Editando "${p.nome}" — ajuste o que desejar e clique em Salvar Alterações.`, 'info', 4200);
};

document.getElementById('selAba').addEventListener('change', (e) => iniciarAbaNaGrade(e.target.value));

document.getElementById('btnSalvarPreset').addEventListener('click', async () => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  const nome = document.getElementById('txtNomePreset').value.trim();
  const aba = document.getElementById('selAba').value;
  const intervalo = document.getElementById('txtIntervalo').value.trim().toUpperCase();
  const temCabecalho = document.getElementById('chkCabecalho').checked;
  const repetirCabecalhoPaginas = temCabecalho && (document.getElementById('chkRepetirCabecalho')?.checked !== false);
  const expandirLinhas = document.getElementById('chkExpandir').checked;
  const orientacao = document.getElementById('selOrientacao').value;
  const forcarColunasMapeadas = document.getElementById('chkForcarColunasMapeadas')?.checked !== false;
  if (!nome || !intervalo) return avisar('Preencha o nome do relatório e o intervalo.');

  // Se o usuário digitou o intervalo manualmente sem clicar na grade, sincroniza os limites agora
  if (!obterLimitesSelecao()) {
    document.getElementById('txtIntervalo').dispatchEvent(new Event('change'));
  }
  const lim = obterLimitesSelecao();

  // Grava explicitamente as colunas ativas do mapeamento para protegê-las caso alguém oculte alguma coluna no Excel depois
  let colunasAtivas = null;
  if (lim && lim.colsAtivasIdx.length > 0) {
    colunasAtivas = lim.colsAtivasIdx.map(colLetra);
  }

  let ancoraDinamica = null;
  const chkAnc = document.getElementById('chkAncoraDinamica');
  if (chkAnc && chkAnc.checked) {
    let pares = capturarTextosPrimeiraLinhaSelecao();
    // Se o usuário rolou a tela para baixo e a 1ª linha saiu da visão, busca essa linha diretamente no Worker!
    if (!pares.length && lim) {
      try {
        const fatiaTopo = await ipcRenderer.invoke('obter-fatia-linhas', {
          nomeAba: aba,
          linhaInicio: lim.r1,
          qtdLinhas: 1,
          totalColsRender: lim.c2 + 2
        });
        const linhaArr = (fatiaTopo.matriz || [])[0] || [];
        for (const c of lim.colsAtivasIdx) {
          const txt = String(linhaArr[c] ?? '').trim();
          if (txt) pares.push({ col: colLetra(c), colIdx: c, texto: txt });
        }
      } catch {}
    }
    if (!pares.length) {
      return avisar('Para usar o Modo Dinâmico (Âncora), a primeira linha do intervalo selecionado precisa conter pelo menos um título ou texto preenchido.');
    }
    const modoFim = document.getElementById('selModoFimAncora').value;
    const palavraFim = document.getElementById('txtPalavraFimAncora').value.trim() || 'TOTAL';
    const toleranciaLinhasVazias = Math.max(1, parseInt(document.getElementById('numToleranciaVazias')?.value, 10) || 2);
    const ocorrencia = Number(document.getElementById('selOcorrenciaAncora').value) || 1;
    const qtdLinhasFixas = lim ? (lim.r2 - lim.r1 + 1) : 10;
    ancoraDinamica = {
      ativo: true,
      paresCabecalho: pares,
      textosLinha: pares.map(p => p.texto),
      modoFim,
      palavraFim,
      toleranciaLinhasVazias,
      ocorrencia,
      qtdLinhasFixas
    };
  }

  let filtroLinhas = null;
  const chkFlt = document.getElementById('chkFiltroLinhasAtivo');
  if (chkFlt && chkFlt.checked) {
    if (!regrasFiltroRascunho.length) {
      const marcadosAgora = [...document.querySelectorAll('.chkValUnicoFiltro:checked')];
      const extraAgora = (document.getElementById('txtValorExtraFiltro')?.value || '').trim();
      const opAgora = document.getElementById('selOperadorFiltro')?.value;
      if (marcadosAgora.length || extraAgora || ['vazio', 'nao_vazio', 'num_negativo', 'num_positivo', 'num_zero', 'num_nao_zero'].includes(opAgora)) {
        window.adicionarOuAtualizarRegraFiltro();
      }
    }
    if (!regrasFiltroRascunho.length) {
      return avisar('Você ativou "Filtrar linhas deste relatório", mas não selecionou nenhum valor. Marque os valores desejados (ex: Ativo) ou desmarque a opção de filtro.');
    }
    filtroLinhas = {
      ativo: true,
      regras: JSON.parse(JSON.stringify(regrasFiltroRascunho)),
      ignorarOcultasOriginais: document.getElementById('chkIgnorarFiltroSalvo')?.checked !== false,
      manterLinhaTotal: !!document.getElementById('chkManterLinhaTotalFiltro')?.checked,
      acaoSeVazio: document.getElementById('selAcaoFiltroVazio')?.value || 'pular'
    };
  }

  const editandoAgora = presetEmEdicaoId;
  configAtual = await ipcRenderer.invoke('salvar-preset', {
    arquivoId: arq.id,
    presetId: editandoAgora,
    preset: {
      nome,
      aba,
      intervalo,
      temCabecalho,
      repetirCabecalhoPaginas,
      expandirLinhas,
      orientacao,
      forcarColunasMapeadas,
      colunasAtivas,
      ancoraDinamica,
      filtroLinhas
    }
  });

  presetEmEdicaoId = null;
  atualizarEstadoUiEdicaoPreset('');
  document.getElementById('txtNomePreset').value = '';
  renderizarPresets(getArquivoAtivo());
  atualizarResumoEtapas();
  atualizarResumoGlobal();
  atualizarDashboard();
  mostrarToast(editandoAgora ? `Alterações em "${nome}" salvas com sucesso!` : `Relatório "${nome}" salvo com sucesso!`, 'sucesso');
});

window.togglePreset = async (presetId, selecionado) => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  configAtual = await ipcRenderer.invoke('toggle-preset-selecionado', { arquivoId: arq.id, presetId, selecionado });
  atualizarResumoGlobal();
  atualizarDashboard();
};

window.mudarOrientacaoPreset = async (presetId, orientacao) => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  configAtual = await ipcRenderer.invoke('toggle-preset-selecionado', { arquivoId: arq.id, presetId, orientacao });
};

window.definirLegendaPreset = async (presetId) => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  const p = arq.presets.find(x => x.id === presetId);
  if (!p) return;
  const boxExistente = document.getElementById('boxLegendaPreset_' + presetId);
  if (boxExistente) { boxExistente.remove(); return; }
  const container = document.createElement('div');
  container.id = 'boxLegendaPreset_' + presetId;
  container.style.cssText = 'margin: -4px 0 10px 0; padding: 8px 12px; background: var(--bg-subtle); border: 1px solid var(--primary); border-radius: 8px; display:flex; gap:8px; align-items:center;';
  container.innerHTML = `
    <span style="font-size:12px; font-weight:600;">Msg opcional de "${p.nome}":</span>
    <input type="text" id="inpLegPreset_${presetId}" value="${(p.legendaPadrao || '').replace(/"/g, '&quot;')}" placeholder="Deixe vazio p/ enviar sem texto (aceita {nome}, {data})" style="flex:1;" />
    <button class="ok sm" onclick="salvarLegendaPreset('${presetId}')">Salvar</button>
  `;
  document.getElementById('listaPresets').prepend(container);
  document.getElementById('inpLegPreset_' + presetId).focus();
};

window.salvarLegendaPreset = async (presetId) => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  const val = document.getElementById('inpLegPreset_' + presetId).value.trim();
  configAtual = await ipcRenderer.invoke('toggle-preset-selecionado', { arquivoId: arq.id, presetId, legendaPadrao: val });
  renderizarPresets(getArquivoAtivo());
};

window.removerPreset = async (presetId) => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  configAtual = await ipcRenderer.invoke('remover-preset', { arquivoId: arq.id, presetId });
  renderizarPresets(getArquivoAtivo());
  atualizarResumoEtapas();
  atualizarResumoGlobal();
  atualizarDashboard();
};

// --- LOTE DE PDFs E ANEXOS MANUAIS ---
function desenharItensLote() {
  const box = document.getElementById('boxLote');
  atualizarResumoEtapas();
  if (!ultimoLoteGerado.length) {
    box.style.display = 'none';
    return;
  }
  box.style.display = 'block';
  document.getElementById('btnAbrirPastaLote').style.display = pastaLoteAtual ? 'inline-block' : 'none';

  const contatosAtivos = (configAtual.contatos || []).filter(c => c.ativo);

  document.getElementById('listaLote').innerHTML = ultimoLoteGerado.map((g, idx) => {
    const ehManual = !!(g.origem === 'manual_pc' || g.avulsoPc);
    const idsSel = new Set(g.destinatariosIds || []);
    return `
      <div class="lote-item" style="flex-direction:column; align-items:stretch; gap:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div>
            <strong>📄 ${g.arquivoPdf}</strong>
            ${ehManual
              ? '<span class="tag-manual" style="margin-left:6px;">📎 INCLUÍDO MANUALMENTE</span>'
              : '<span class="tag-gerado" style="margin-left:6px;">⚡ GERADO AGORA PELO APP</span>'}
            <span style="color:var(--text-muted); font-size:12px; margin-left:4px;">[${g.modoGeracao}${g.totalLinhas ? ` • ${g.totalLinhas} lin × ${g.totalCols} col • ${g.paisagem ? 'Paisagem' : 'Retrato'}` : ''}]</span>
          </div>
          <div style="display:flex; gap:6px;">
            <button class="sm" onclick="abrirArquivo('${g.caminhoPdf.replace(/\\/g, '\\\\')}')">Visualizar PDF</button>
            <button class="danger" title="Remover deste envio" onclick="removerItemDoLote(${idx})">✕</button>
          </div>
        </div>
        <div style="display:flex; gap:8px; align-items:center;">
          <input type="text" value="${(g.legenda || '').replace(/"/g, '&quot;')}"
            oninput="atualizarLegendaItemLote(${idx}, this.value)"
            placeholder="Mensagem opcional só para este anexo (deixe vazio p/ enviar sem legenda)"
            style="flex:1; font-size:12px; padding:6px 9px;" />
          <select onchange="aplicarFraseProntaAnexo(${idx}, this.value); this.value='';" style="font-size:12px; padding:6px 8px; width:175px;">
            <option value="">Frase pronta (opcional)...</option>
            <option value="Segue relatório {relatorio} ({data}).">Segue relatório + Data</option>
            <option value="Olá {primeiro_nome}, favor conferir este anexo ({arquivo}).">Pedir conferência</option>
            <option value="Versão atualizada em {data} às {hora}.">Atualizado Data/Hora</option>
            <option value="__LIMPAR__">Limpar mensagem</option>
          </select>
        </div>
        ${ehManual ? `
          <div style="background:var(--warning-bg); color:var(--warning-text); border-radius:6px; padding:7px 10px; display:flex; flex-wrap:wrap; align-items:center; gap:10px; font-size:12px;">
            <strong>Enviar este anexo manual para:</strong>
            <label style="cursor:pointer;">
              <input type="checkbox" ${!g.destinatariosIds || !g.destinatariosIds.length ? 'checked' : ''} onchange="alternarTodosDestManual(${idx}, this.checked)" />
              <span>Todos os contatos ativos</span>
            </label>
            ${contatosAtivos.map(c => `
              <label style="cursor:pointer;">
                <input type="checkbox" ${idsSel.has(c.id) ? 'checked' : ''} onchange="toggleDestManual(${idx}, '${c.id}', this.checked)" />
                <span>${c.nome}</span>
              </label>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

window.alternarTodosDestManual = (idx, marcarTodos) => {
  if (!ultimoLoteGerado[idx]) return;
  ultimoLoteGerado[idx].destinatariosIds = marcarTodos ? null : [];
  desenharItensLote();
};

window.toggleDestManual = (idx, contatoId, marcado) => {
  if (!ultimoLoteGerado[idx]) return;
  const atual = new Set(ultimoLoteGerado[idx].destinatariosIds || []);
  if (marcado) atual.add(contatoId); else atual.delete(contatoId);
  ultimoLoteGerado[idx].destinatariosIds = atual.size > 0 ? [...atual] : null;
  desenharItensLote();
};

window.atualizarLegendaItemLote = (idx, texto) => {
  if (ultimoLoteGerado[idx]) ultimoLoteGerado[idx].legenda = texto;
};

window.aplicarFraseProntaAnexo = (idx, frase) => {
  if (!ultimoLoteGerado[idx] || !frase) return;
  ultimoLoteGerado[idx].legenda = frase === '__LIMPAR__' ? '' : frase;
  desenharItensLote();
};

window.removerItemDoLote = (idx) => {
  ultimoLoteGerado.splice(idx, 1);
  desenharItensLote();
};

function exibirResultadoLote(res, tituloMsg) {
  pastaLoteAtual = res.pastaLote || '';
  ultimoLoteGerado = res.gerados || [];
  setStatus('statusPdf', tituloMsg, 'sucesso');
  desenharItensLote();
}

async function executarGeracao(presetIds) {
  const arq = getArquivoAtivo();
  if (!arq) return;
  const atualizarExcel = document.getElementById('chkAtualizar').checked;
  const usarFormatoOriginal = document.getElementById('chkFormatoOriginal').checked;
  abrirLoading(`Gerando ${presetIds.length} Relatório(s)`, 'Preparando exportação fiel...');
  try {
    const res = await ipcRenderer.invoke('gerar-lote-pdfs', { arquivoId: arq.id, presetIds, atualizarExcel, usarFormatoOriginal });
    exibirResultadoLote(res, `Lote concluído! ${res.gerados.length} PDF(s) prontos.`);
  } catch (err) {
    setStatus('statusPdf', `Aviso: ${err.message}`, 'erro');
  } finally {
    fecharLoading();
  }
}

document.getElementById('btnGerarLote').addEventListener('click', () => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  const ids = arq.presets.filter(p => p.selecionado).map(p => p.id);
  if (!ids.length) return avisar('Marque pelo menos uma pré-definição na lista.');
  executarGeracao(ids);
});

document.getElementById('btnGerarGlobal').addEventListener('click', async () => {
  abrirLoading('Executando Rotina Global', 'Processando todas as planilhas ativas...');
  try {
    const res = await ipcRenderer.invoke('gerar-lote-global');
    exibirResultadoLote(res, `Rotina Global concluída! ${res.gerados.length} PDF(s) gerados de ${res.totalPlanilhas} planilha(s).`);
  } catch (err) {
    setStatus('statusPdf', `Aviso na Rotina Global: ${err.message}`, 'erro');
  } finally {
    fecharLoading();
  }
});

document.getElementById('btnAnexarPdfPronto').addEventListener('click', async () => {
  const escolhidos = await ipcRenderer.invoke('selecionar-pdfs-prontos');
  if (!escolhidos || !escolhidos.length) return;
  ultimoLoteGerado.push(...escolhidos);
  setStatus('statusPdf', `${escolhidos.length} PDF(s) pronto(s) do PC adicionado(s) à fila abaixo!`, 'sucesso');
  desenharItensLote();
});

window.gerarUnico = (presetId) => executarGeracao([presetId]);
window.abrirArquivo = (caminho) => ipcRenderer.invoke('abrir-caminho', caminho);
document.getElementById('btnAbrirPastaLote').addEventListener('click', () => ipcRenderer.invoke('abrir-caminho', pastaLoteAtual));
document.getElementById('btnAbrirPastaGeral').addEventListener('click', () => ipcRenderer.invoke('abrir-caminho', ''));

// --- WHATSAPP & CONTATOS ---
function atualizarVisualStatusWa(estado) {
  const boxQr = document.getElementById('boxQrWa');
  const imgQr = document.getElementById('imgQrWa');
  const dot = document.getElementById('dotWaSide');
  const txtSide = document.getElementById('txtWaSide');
  const dotTop = document.getElementById('dotWaTop');
  const txtTop = document.getElementById('txtWaTop');

  if (estado.status === 'conectado') {
    if (boxQr) boxQr.style.display = 'none';
    setStatus('statusWa', `WhatsApp Conectado (${estado.numeroConectado || 'Sessão ativa'}) — pronto para envios.`, 'sucesso');
    if (dot) dot.className = 'dot on';
    if (txtSide) txtSide.textContent = 'WhatsApp Conectado';
    if (dotTop) dotTop.className = 'dot on';
    if (txtTop) txtTop.textContent = 'WA Online';
  } else if (estado.status === 'aguardando_qr' && estado.qrDataUrl) {
    if (imgQr) imgQr.src = estado.qrDataUrl;
    if (boxQr) boxQr.style.display = 'block';
    setStatus('statusWa', 'Aguardando leitura do QR Code pelo celular...');
    if (dot) dot.className = 'dot wait';
    if (txtSide) txtSide.textContent = 'Aguardando QR Code';
    if (dotTop) dotTop.className = 'dot wait';
    if (txtTop) txtTop.textContent = 'Ler QR Code';
  } else if (estado.status === 'conectando') {
    if (boxQr) boxQr.style.display = 'none';
    setStatus('statusWa', 'Iniciando conexão com o WhatsApp (aguarde)...');
    if (dot) dot.className = 'dot wait';
    if (txtSide) txtSide.textContent = 'Conectando...';
    if (dotTop) dotTop.className = 'dot wait';
    if (txtTop) txtTop.textContent = 'Conectando...';
  } else {
    if (boxQr) boxQr.style.display = 'none';
    setStatus('statusWa', 'Status: Desconectado. Clique em "Conectar / Gerar QR Code".');
    if (dot) dot.className = 'dot';
    if (txtSide) txtSide.textContent = 'WhatsApp Desconectado';
    if (dotTop) dotTop.className = 'dot';
    if (txtTop) txtTop.textContent = 'WA Offline';
  }
}

ipcRenderer.on('wa-status-atualizado', (event, dados) => atualizarVisualStatusWa(dados));

function atualizarPreviaMsgWa() {
  const ativo = document.getElementById('chkEnviarMsgInicial').checked;
  const txt = document.getElementById('txtMensagemWa').value.trim();
  const el = document.getElementById('previaMsgWa');
  if (!ativo || !txt) {
    el.textContent = 'Prévia: (Nenhuma mensagem solta será enviada antes dos PDFs)';
    return;
  }
  const exContato = (configAtual.contatos || []).find(c => c.ativo)?.nome || 'Andressa';
  const primeiro = exContato.split(/\s+/)[0];
  const agora = new Date();
  const h = agora.getHours();
  const saud = h < 12 ? 'Bom dia' : (h < 18 ? 'Boa tarde' : 'Boa noite');
  const previa = txt
    .replace(/\{saudacao\}/gi, saud)
    .replace(/\{nome\}/gi, exContato)
    .replace(/\{primeiro_nome\}/gi, primeiro)
    .replace(/\{data\}/gi, agora.toLocaleDateString('pt-BR'))
    .replace(/\{hora\}/gi, agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }))
    .replace(/\{qtd\}/gi, '2');
  el.textContent = `Prévia: "${previa}"`;
}

window.inserirTagMsg = (tag) => {
  const inp = document.getElementById('txtMensagemWa');
  const ini = inp.selectionStart ?? inp.value.length;
  const fim = inp.selectionEnd ?? inp.value.length;
  inp.value = inp.value.slice(0, ini) + tag + inp.value.slice(fim);
  inp.focus();
  inp.selectionStart = inp.selectionEnd = ini + tag.length;
  atualizarPreviaMsgWa();
};

document.getElementById('txtMensagemWa').addEventListener('input', atualizarPreviaMsgWa);
document.getElementById('chkEnviarMsgInicial').addEventListener('change', atualizarPreviaMsgWa);
document.getElementById('selModeloMsgWa').addEventListener('change', (e) => {
  if (!e.target.value) return;
  document.getElementById('txtMensagemWa').value = e.target.value;
  document.getElementById('chkEnviarMsgInicial').checked = true;
  e.target.value = '';
  atualizarPreviaMsgWa();
});

function renderizarContatosWa() {
  const contatos = configAtual.contatos || [];
  document.getElementById('chkEnviarMsgInicial').checked = configAtual.enviarMsgInicial !== false;
  document.getElementById('txtMensagemWa').value = configAtual.mensagemPadrao ?? 'Olá {nome}, seguem os relatórios gerados hoje ({data}).';
  atualizarPreviaMsgWa();

  const div = document.getElementById('listaContatosWa');
  if (!contatos.length) {
    div.innerHTML = '<div class="status" style="margin-top:0;">Nenhum destinatário cadastrado ainda.</div>';
    return;
  }

  const gruposPlanilhas = (configAtual.arquivos || [])
    .filter(a => (a.presets || []).length > 0)
    .map(a => ({ nomeArquivo: a.nomeArquivo, presets: a.presets }));

  const listaAgendamentos = obterListaAgendamentosUi();

  div.innerHTML = contatos.map(c => {
    const modoSel = c.modoRecebimento === 'selecionados';
    const permitidos = new Set(c.presetsPermitidos || []);
    const modoAgSel = c.modoAgendamentos === 'selecionados';
    const agsPermitidos = new Set(c.agendamentosPermitidos || []);

    return `
      <div class="preset-item" style="flex-direction:column; align-items:stretch; gap:10px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <strong style="font-size:14px;">${c.nome}</strong>
            <code style="background:var(--bg-surface); padding:2px 7px; border-radius:5px; border:1px solid var(--border);">${c.numero}</code>
            ${c.ativo ? `<span class="tag-gerado">${modoSel ? `${permitidos.size} relatório(s)` : 'Todos os PDFs'}</span>` : '<span class="tag-manual">Pausado</span>'}
            ${c.ativo ? `<span class="tag-admin">${modoAgSel ? `${agsPermitidos.size} rotina(s)` : 'Todas as rotinas'}</span>` : ''}
            ${c.isAdmin ? '<span class="tag-admin">ADMIN</span>' : ''}
          </div>
          <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
            <select onchange="alterarModoRelatoriosContato('${c.id}', this.value)" style="height:32px; font-size:12px; padding:0 8px;">
              <option value="todos" ${!modoSel ? 'selected' : ''}>PDFs: Receber Todos</option>
              <option value="selecionados" ${modoSel ? 'selected' : ''}>PDFs: Escolher relatórios...</option>
            </select>
            <select onchange="alterarModoAgendamentosContato('${c.id}', this.value)" style="height:32px; font-size:12px; padding:0 8px;">
              <option value="todos" ${!modoAgSel ? 'selected' : ''}>Rotinas: Todas as agendadas</option>
              <option value="selecionados" ${modoAgSel ? 'selected' : ''}>Rotinas: Escolher horários...</option>
            </select>
            <label class="field-inline" style="cursor:pointer;"><input type="checkbox" class="switch-input" ${c.ativo ? 'checked' : ''} onchange="alterarFlagContato('${c.id}', 'ativo', this.checked)" /> Ativo</label>
            <label class="field-inline" style="cursor:pointer;"><input type="checkbox" ${c.isAdmin ? 'checked' : ''} onchange="alterarFlagContato('${c.id}', 'isAdmin', this.checked)" /> Admin</label>
            <button class="danger" onclick="removerContatoWa('${c.id}')">Excluir</button>
          </div>
        </div>

        ${modoAgSel ? `
          <div style="background:var(--bg-surface); border:1px solid var(--border); border-radius:8px; padding:10px 12px; display:flex; flex-direction:column; gap:6px;">
            <strong style="font-size:11.5px; color:var(--primary); text-transform:uppercase; letter-spacing:0.4px;">Rotinas Agendadas que Disparam para ${c.nome}:</strong>
            <div style="display:flex; flex-wrap:wrap; gap:12px; font-size:12.5px;">
              ${listaAgendamentos.map(ag => `
                <label style="cursor:pointer; display:inline-flex; align-items:center; gap:6px; background:var(--bg-subtle); padding:4px 10px; border-radius:6px; border:1px solid var(--border);">
                  <input type="checkbox" ${agsPermitidos.has(ag.id) ? 'checked' : ''} onchange="toggleAgendamentoDoContato('${c.id}', '${ag.id}', this.checked)" />
                  <span><strong>${ag.nome || 'Rotina'}</strong> (${ag.horario || '--:--'}${ag.ativo ? '' : ' • off'})</span>
                </label>
              `).join('')}
            </div>
          </div>
        ` : ''}

        ${modoSel ? `
          <div style="background:var(--bg-surface); border:1px solid var(--border); border-radius:8px; padding:10px 12px; display:flex; flex-direction:column; gap:8px;">
            ${gruposPlanilhas.length ? gruposPlanilhas.map(gr => `
              <div style="display:flex; flex-direction:column; gap:5px; padding-bottom:6px; border-bottom:1px dashed var(--border);">
                <strong style="font-size:11.5px; color:var(--primary); text-transform:uppercase; letter-spacing:0.4px;">${gr.nomeArquivo}</strong>
                <div style="display:flex; flex-wrap:wrap; gap:12px; font-size:12.5px;">
                  ${gr.presets.map(pr => `
                    <label style="cursor:pointer; display:inline-flex; align-items:center; gap:5px;">
                      <input type="checkbox" ${permitidos.has(pr.id) ? 'checked' : ''} onchange="togglePresetDoContato('${c.id}', '${pr.id}', this.checked)" />
                      <span>${pr.nome}</span>
                    </label>
                  `).join('')}
                </div>
              </div>
            `).join('') : '<span style="color:var(--text-muted); font-size:12px;">Nenhum relatório cadastrado nas planilhas ainda.</span>'}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

async function carregarTelaWhatsapp() {
  const estado = await ipcRenderer.invoke('wa-estado');
  atualizarVisualStatusWa(estado);
  renderizarContatosWa();
}

document.getElementById('btnConectarWa').addEventListener('click', async () => {
  const estado = await ipcRenderer.invoke('wa-iniciar');
  atualizarVisualStatusWa(estado);
});

document.getElementById('btnDesconectarWa').addEventListener('click', async () => {
  if (!(await confirmar('Desconectar a conta atual do WhatsApp deste computador?'))) return;
  const estado = await ipcRenderer.invoke('wa-desconectar');
  atualizarVisualStatusWa(estado);
});

document.getElementById('btnSalvarMsgWa').addEventListener('click', async () => {
  const mensagemPadrao = document.getElementById('txtMensagemWa').value.trim();
  const enviarMsgInicial = document.getElementById('chkEnviarMsgInicial').checked;
  configAtual = await ipcRenderer.invoke('salvar-contatos', {
    contatos: configAtual.contatos || [],
    mensagemPadrao,
    enviarMsgInicial
  });
  atualizarPreviaMsgWa();
  mostrarToast('Mensagem inicial salva com sucesso!', 'sucesso');
});

document.getElementById('btnAdicionarContato').addEventListener('click', async () => {
  const nome = document.getElementById('txtNomeContato').value.trim();
  const numero = document.getElementById('txtNumeroContato').value.replace(/\D/g, '');
  const ativo = document.getElementById('chkContatoAtivo').checked;
  const isAdmin = document.getElementById('chkContatoAdmin').checked;
  if (!nome || numero.length < 10) return avisar('Informe o nome e o telefone com DDD (ex: 15999998888).');

  const contatos = [...(configAtual.contatos || []), {
    id: 'ct_' + Date.now(),
    nome,
    numero,
    ativo,
    isAdmin,
    modoRecebimento: 'todos',
    presetsPermitidos: [],
    modoAgendamentos: 'todos',
    agendamentosPermitidos: []
  }];
  configAtual = await ipcRenderer.invoke('salvar-contatos', { contatos });
  document.getElementById('txtNomeContato').value = '';
  document.getElementById('txtNumeroContato').value = '';
  renderizarContatosWa();
  atualizarDashboard();
  mostrarToast(`Contato "${nome}" cadastrado!`, 'sucesso');
});

window.alterarFlagContato = async (id, campo, valor) => {
  const contatos = (configAtual.contatos || []).map(c => c.id === id ? { ...c, [campo]: valor } : c);
  configAtual = await ipcRenderer.invoke('salvar-contatos', { contatos });
  renderizarContatosWa();
  atualizarDashboard();
};

window.alterarModoRelatoriosContato = async (id, modoRecebimento) => {
  const contatos = (configAtual.contatos || []).map(c => c.id === id ? { ...c, modoRecebimento } : c);
  configAtual = await ipcRenderer.invoke('salvar-contatos', { contatos });
  renderizarContatosWa();
};

window.togglePresetDoContato = async (contatoId, presetId, marcado) => {
  const contatos = (configAtual.contatos || []).map(c => {
    if (c.id !== contatoId) return c;
    const atual = new Set(c.presetsPermitidos || []);
    if (marcado) atual.add(presetId); else atual.delete(presetId);
    return { ...c, presetsPermitidos: [...atual] };
  });
  configAtual = await ipcRenderer.invoke('salvar-contatos', { contatos });
  renderizarContatosWa();
};

window.alterarModoAgendamentosContato = async (id, modoAgendamentos) => {
  const contatos = (configAtual.contatos || []).map(c => c.id === id ? { ...c, modoAgendamentos } : c);
  configAtual = await ipcRenderer.invoke('salvar-contatos', { contatos });
  renderizarContatosWa();
};

window.toggleAgendamentoDoContato = async (contatoId, agendamentoId, marcado) => {
  const contatos = (configAtual.contatos || []).map(c => {
    if (c.id !== contatoId) return c;
    const atual = new Set(c.agendamentosPermitidos || []);
    if (marcado) atual.add(agendamentoId); else atual.delete(agendamentoId);
    return { ...c, agendamentosPermitidos: [...atual] };
  });
  configAtual = await ipcRenderer.invoke('salvar-contatos', { contatos });
  renderizarContatosWa();
};

window.removerContatoWa = async (id) => {
  const contatos = (configAtual.contatos || []).filter(c => c.id !== id);
  configAtual = await ipcRenderer.invoke('salvar-contatos', { contatos });
  renderizarContatosWa();
  atualizarDashboard();
};

document.getElementById('btnEnviarLoteWa').addEventListener('click', async () => {
  if (!ultimoLoteGerado.length) return avisar('Gere ou anexe pelo menos um PDF primeiro.');
  const estado = await ipcRenderer.invoke('wa-estado');
  if (estado.status !== 'conectado') {
    irParaPagina('whatsapp');
    return avisar('Conecte o WhatsApp primeiro escaneando o QR Code.');
  }
  const ativos = (configAtual.contatos || []).filter(c => c.ativo);
  if (!ativos.length) {
    irParaPagina('whatsapp');
    return avisar('Cadastre e ative pelo menos um contato para receber os PDFs.');
  }
  if (!(await confirmar(`Enviar os ${ultimoLoteGerado.length} arquivo(s) da fila agora respeitando o roteamento de cada contato?`))) return;

  abrirLoading('Enviando Relatórios no WhatsApp', 'Iniciando fila segura com cadência humanizada...');
  try {
    const res = await ipcRenderer.invoke('enviar-lote-whatsapp', { arquivosPdf: ultimoLoteGerado });
    if (res.cancelado) {
      setStatus('statusPdf', `✋ Envio interrompido! Entregues antes de parar: ${res.entreguesComSucesso}/${res.totalEnvios} (${res.entreguesPorContato.join(', ') || 'nenhum'}).`, 'erro');
    } else if (res.falhas.length > 0) {
      setStatus('statusPdf', `Envio concluído com ${res.falhas.length} falha(s): ${res.falhas.join(' | ')}`, 'erro');
    } else {
      setStatus('statusPdf', `✅ Envio concluído! ${res.entreguesComSucesso} arquivo(s) entregues (${res.entreguesPorContato.join(', ')}).`, 'sucesso');
    }
  } catch (err) {
    setStatus('statusPdf', `Erro no envio WhatsApp: ${err.message}`, 'erro');
  } finally {
    fecharLoading();
  }
});

// --- AGENDAMENTO MULTI-ROTINAS & DESLIGAMENTO ---
let rascunhoAgendamentos = null;

function sincronizarRascunhoAgendamentos() {
  rascunhoAgendamentos = JSON.parse(JSON.stringify(obterListaAgendamentosUi()));
}

function desenharCartoesProgramacoes() {
  if (!rascunhoAgendamentos) sincronizarRascunhoAgendamentos();
  const container = document.getElementById('listaProgramacoesAg');
  if (!container) return;

  const diasOpcoes = [
    { v: 1, lbl: 'Seg' }, { v: 2, lbl: 'Ter' }, { v: 3, lbl: 'Qua' },
    { v: 4, lbl: 'Qui' }, { v: 5, lbl: 'Sex' }, { v: 6, lbl: 'Sáb' }, { v: 0, lbl: 'Dom' }
  ];

  container.innerHTML = rascunhoAgendamentos.map((ag, idx) => {
    const diasSet = new Set(Array.isArray(ag.diasSemana) ? ag.diasSemana : [1, 2, 3, 4, 5]);
    return `
      <div style="border: 1.5px solid ${ag.ativo ? 'var(--primary)' : 'var(--border-strong)'}; border-radius: var(--radius-md); padding: 15px 16px; background: var(--bg-subtle); display: flex; flex-direction: column; gap: 12px;">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;">
          <div style="display: flex; align-items: center; gap: 10px; flex: 1; min-width: 240px;">
            <input type="checkbox" class="switch-input" ${ag.ativo ? 'checked' : ''} onchange="atualizarCampoRascunhoAg(${idx}, 'ativo', this.checked)" title="Ativar ou pausar esta programação" />
            <input type="text" value="${(ag.nome || `Programação ${idx + 1}`).replace(/"/g, '&quot;')}" oninput="atualizarCampoRascunhoAg(${idx}, 'nome', this.value, false)" placeholder="Nome da rotina (Ex: Manhã / Fechamento)" style="font-weight: 700; flex: 1; max-width: 280px;" />
            <span class="${ag.ativo ? 'tag-gerado' : 'tag-manual'}">${ag.ativo ? 'Ativa' : 'Pausada'}</span>
          </div>

          <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
            <label class="field-inline">
              Horário:
              <input type="time" value="${ag.horario || '17:30'}" onchange="atualizarCampoRascunhoAg(${idx}, 'horario', this.value, false)" style="font-size: 15px; font-weight: 800; height: 36px;" />
            </label>
            <button type="button" class="sec sm" onclick="testarProgramacaoEspecifica('${ag.id}', '${(ag.nome || `Programação ${idx + 1}`).replace(/'/g, '')}')" title="Testar disparo respeitando os contatos vinculados a esta rotina">Testar Esta</button>
            ${rascunhoAgendamentos.length > 1 ? `<button type="button" class="danger" onclick="removerProgramacaoAg(${idx})">Remover</button>` : ''}
          </div>
        </div>

        <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
          <div class="day-pills">
            ${diasOpcoes.map(d => `
              <label class="day-pill">
                <input type="checkbox" ${diasSet.has(d.v) ? 'checked' : ''} onchange="toggleDiaRascunhoAg(${idx}, ${d.v}, this.checked)" />
                <span>${d.lbl}</span>
              </label>
            `).join('')}
          </div>

          <div style="display: flex; align-items: center; gap: 14px; flex-wrap: wrap;">
            <label class="field-inline" style="cursor: pointer;">
              <input type="checkbox" class="switch-input" ${ag.enviarWhatsapp !== false ? 'checked' : ''} onchange="atualizarCampoRascunhoAg(${idx}, 'enviarWhatsapp', this.checked, false)" />
              <span>Enviar no WhatsApp</span>
            </label>
            <label class="field-inline" style="cursor: pointer; color: var(--warning-text);">
              <input type="checkbox" class="switch-input" ${ag.desligarApos ? 'checked' : ''} onchange="atualizarCampoRascunhoAg(${idx}, 'desligarApos', this.checked, false)" />
              <span>Desligar PC após concluir</span>
            </label>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

window.atualizarCampoRascunhoAg = (idx, campo, valor, redesenhar = true) => {
  if (!rascunhoAgendamentos || !rascunhoAgendamentos[idx]) return;
  rascunhoAgendamentos[idx][campo] = valor;
  if (redesenhar) desenharCartoesProgramacoes();
};

window.toggleDiaRascunhoAg = (idx, diaNum, marcado) => {
  if (!rascunhoAgendamentos || !rascunhoAgendamentos[idx]) return;
  const setDias = new Set(rascunhoAgendamentos[idx].diasSemana || []);
  if (marcado) setDias.add(diaNum); else setDias.delete(diaNum);
  rascunhoAgendamentos[idx].diasSemana = [...setDias];
};

window.adicionarNovaProgramacao = () => {
  if (!rascunhoAgendamentos) sincronizarRascunhoAgendamentos();
  const num = rascunhoAgendamentos.length + 1;
  rascunhoAgendamentos.push({
    id: 'ag_' + Date.now() + '_' + num,
    nome: `Rotina ${num}`,
    ativo: true,
    horario: '08:30',
    diasSemana: [1, 2, 3, 4, 5],
    enviarWhatsapp: true,
    desligarApos: false
  });
  desenharCartoesProgramacoes();
  mostrarToast('Nova programação adicionada — ajuste o horário e clique em Salvar!', 'info');
};

window.removerProgramacaoAg = async (idx) => {
  if (!rascunhoAgendamentos || rascunhoAgendamentos.length <= 1) return;
  const alvo = rascunhoAgendamentos[idx];
  if (!(await confirmar(`Remover a programação "${alvo.nome || 'Rotina'}" (${alvo.horario})?`))) return;
  rascunhoAgendamentos.splice(idx, 1);
  desenharCartoesProgramacoes();
};

function renderizarTelaAgendamento() {
  sincronizarRascunhoAgendamentos();
  desenharCartoesProgramacoes();

  const ativos = rascunhoAgendamentos.filter(a => a.ativo);
  if (ativos.length > 0) {
    const resumoHorarios = ativos
      .sort((a, b) => String(a.horario).localeCompare(String(b.horario)))
      .map(a => `${a.nome || 'Rotina'} às ${a.horario}`)
      .join('  •  ');
    setStatus('statusAgendamento', `Agendador ATIVO (${ativos.length} programação(ões)): ${resumoHorarios}. Fila anti-atropelo e prevenção de suspensão ligadas.`, 'sucesso');
  } else {
    setStatus('statusAgendamento', 'Status do Agendador: Nenhuma programação ativa no momento.');
  }

  const ult = configAtual.ultimaExecucaoAuto;
  if (ult) {
    if (ult.erro) setStatus('boxUltimaExecAuto', `[${ult.dataHora}] Falha (${ult.origem}): ${ult.erro}`, 'erro');
    else if (ult.falhas && ult.falhas.length) setStatus('boxUltimaExecAuto', `[${ult.dataHora}] ${ult.qtdPdfs} PDF(s) gerados com ${ult.falhas.length} aviso(s) (${ult.origem}).`, 'erro');
    else setStatus('boxUltimaExecAuto', `[${ult.dataHora}] Sucesso total (${ult.origem}) — ${ult.qtdPdfs} PDF(s) processados.`, 'sucesso');
  }
}

document.getElementById('btnSalvarAgendamento').addEventListener('click', async () => {
  if (!rascunhoAgendamentos || !rascunhoAgendamentos.length) return;
  for (const ag of rascunhoAgendamentos) {
    ag.nome = String(ag.nome || '').trim() || 'Rotina Programada';
    ag.horario = ag.horario || '17:30';
    if (ag.ativo && (!Array.isArray(ag.diasSemana) || ag.diasSemana.length === 0)) {
      return avisar(`Selecione pelo menos um dia da semana na programação "${ag.nome}".`);
    }
  }
  configAtual = await ipcRenderer.invoke('salvar-agendamento', rascunhoAgendamentos);
  renderizarTelaAgendamento();
  atualizarDashboard();
  mostrarToast('Todas as programações foram salvas com sucesso!', 'sucesso');
});

window.testarProgramacaoEspecifica = async (agendamentoId, nomeRotina) => {
  // Garante que as alterações em tela sejam salvas antes de testar o vínculo de contatos
  if (rascunhoAgendamentos) {
    configAtual = await ipcRenderer.invoke('salvar-agendamento', rascunhoAgendamentos);
    atualizarDashboard();
  }
  if (!(await confirmar(`Testar agora a rotina "${nomeRotina}" (enviando apenas para os contatos vinculados a ela)?`))) return;
  abrirLoading(`Testando: ${nomeRotina}`, 'Gerando relatórios e filtrando destinatários desta rotina...');
  try {
    const res = await ipcRenderer.invoke('executar-rotina-completa-agora', agendamentoId);
    configAtual = await ipcRenderer.invoke('obter-config');
    atualizarDashboard();
    renderizarTelaAgendamento();
    exibirResultadoLote(res, `Rotina "${nomeRotina}" finalizada! ${res.gerados.length} PDF(s) processados.`);
  } catch (err) {
    configAtual = await ipcRenderer.invoke('obter-config');
    atualizarDashboard();
    renderizarTelaAgendamento();
    await avisar(`Erro na rotina "${nomeRotina}": ${err.message}`, 'Erro', 'error');
  } finally {
    fecharLoading();
  }
};

window.executarRotinaCompletaDashboard = async () => {
  if (!(await confirmar('Executar agora a Rotina Completa Geral (gerar PDFs de todas as planilhas ativas e enviar no WhatsApp)?'))) return;
  abrirLoading('Executando Rotina Completa', 'Gerando relatórios e preparando envio...');
  try {
    const res = await ipcRenderer.invoke('executar-rotina-completa-agora', null);
    configAtual = await ipcRenderer.invoke('obter-config');
    atualizarDashboard();
    renderizarTelaAgendamento();
    exibirResultadoLote(res, `Rotina Completa finalizada! ${res.gerados.length} PDF(s) processados.`);
  } catch (err) {
    configAtual = await ipcRenderer.invoke('obter-config');
    atualizarDashboard();
    renderizarTelaAgendamento();
    await avisar(`Erro na rotina: ${err.message}`, 'Erro', 'error');
  } finally {
    fecharLoading();
  }
};

document.getElementById('btnExecutarRotinaAgora').addEventListener('click', window.executarRotinaCompletaDashboard);

ipcRenderer.on('rotina-auto-status', async (event, dados) => {
  const ehAgendador = String(dados.origem || '').startsWith('agendador');
  const naoEhManual = !String(dados.origem || '').startsWith('manual');
  if (dados.fase === 'iniciada' && ehAgendador) {
    abrirLoading(`Executando ${dados.origem}`, 'Iniciando geração automática na fila...');
  } else if (dados.fase === 'concluida' && naoEhManual) {
    fecharLoading();
    configAtual = await ipcRenderer.invoke('obter-config');
    atualizarDashboard();
    renderizarTelaAgendamento();
    exibirResultadoLote(dados, `Rotina automática concluída às ${dados.ultimaExecucaoAuto?.dataHora}!`);
  } else if (dados.fase === 'erro' && naoEhManual) {
    fecharLoading();
    configAtual = await ipcRenderer.invoke('obter-config');
    atualizarDashboard();
    renderizarTelaAgendamento();
  }
});

ipcRenderer.on('desligamento-contagem', (event, { ativo, restante }) => {
  const ov = document.getElementById('shutdownOverlay');
  ov.style.display = ativo ? 'flex' : 'none';
  if (ativo) document.getElementById('lblSegundosShutdown').textContent = `${restante}s`;
});

document.getElementById('btnCancelarShutdown').addEventListener('click', async () => {
  await ipcRenderer.invoke('cancelar-desligamento');
});

ipcRenderer.on('desligamento-bloqueado-seguranca', async (event, { motivo }) => {
  await avisar(motivo, 'Desligamento Seguro Adiado', 'warning');
});

// --- SISTEMA & ARMAZENAMENTO ---
function sincronizarConfigSistemaUi() {
  const sis = configAtual.sistema || { iniciarWindows: false, delayStartupMin: 5 };
  document.getElementById('chkIniciarWindows').checked = !!sis.iniciarWindows;
  document.getElementById('numDelayStartup').value = sis.delayStartupMin ?? 5;
}

document.getElementById('btnSalvarSistema').addEventListener('click', async () => {
  const iniciarWindows = document.getElementById('chkIniciarWindows').checked;
  const delayStartupMin = parseInt(document.getElementById('numDelayStartup').value, 10) || 0;
  configAtual = await ipcRenderer.invoke('salvar-config-sistema', { iniciarWindows, delayStartupMin });
  setStatus('statusSistema', iniciarWindows
    ? `✅ Inicialização com o Windows ATIVADA (aguarda ${delayStartupMin} min e recolhe em 20s).`
    : 'Inicialização automática com o Windows DESATIVADA.', 'sucesso');
});

function desenharListaArmazenamento(dados) {
  document.getElementById('resumoEspaco').textContent =
    `PDFs emitidos: ${formatarBytes(dados.totalBytesPdfs)} (${dados.lotes.length} lote/item)  •  Backups isolados: ${formatarBytes(dados.totalBytesBackups)} (${dados.qtdBackups} arq.)`;
  if (dados.backupsDir) window._backupsDir = dados.backupsDir;
  if (dados.pdfsDir) window._pdfsDir = dados.pdfsDir;

  const div = document.getElementById('listaArmazenamento');
  if (!dados.lotes.length) {
    div.innerHTML = '<div class="status" style="margin-top:0;">Nenhum PDF armazenado no momento.</div>';
    return;
  }
  div.innerHTML = dados.lotes.map((l, idx) => `
    <details class="lote-accordion" ${idx === 0 ? 'open' : ''}>
      <summary>
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <strong style="font-size:13.5px;">${l.nomeLote}</strong>
          <span class="tag-admin">${l.arquivos.length} PDF(s) • ${formatarBytes(l.totalBytes)}</span>
          <span style="font-size:12px; color:var(--text-muted);">${new Date(l.dataMs).toLocaleString('pt-BR')}</span>
        </div>
        <div style="display:flex; gap:6px;" onclick="event.stopPropagation();">
          ${!l.avulso ? `<button class="ghost sm" onclick="abrirArquivo('${l.caminhoLote.replace(/\\/g, '\\\\')}')">Abrir Pasta</button>` : ''}
          <button class="danger" onclick="excluirItemDisco('${l.caminhoLote.replace(/\\/g, '\\\\')}', '${l.nomeLote}')">Excluir ${l.avulso ? 'Item' : 'Lote'}</button>
        </div>
      </summary>
      <div class="lote-acc-body">
        ${l.arquivos.map(a => `
          <div style="display:flex; justify-content:space-between; align-items:center; padding:7px 11px; background:var(--bg-surface); border:1px solid var(--border); border-radius:7px; margin-top:5px; font-size:12.5px;">
            <span><strong>${a.nome}</strong> <span style="color:var(--text-muted);">(${formatarBytes(a.tamanho)})</span></span>
            <div style="display:flex; gap:6px;">
              <button class="sec sm" onclick="abrirArquivo('${a.caminho.replace(/\\/g, '\\\\')}')">Visualizar PDF</button>
              ${!l.avulso ? `<button class="danger" onclick="excluirItemDisco('${a.caminho.replace(/\\/g, '\\\\')}', '${a.nome}')">Excluir</button>` : ''}
            </div>
          </div>
        `).join('')}
      </div>
    </details>
  `).join('');
}

async function carregarTelaArmazenamento() {
  const dados = await ipcRenderer.invoke('obter-armazenamento');
  const dias = String(dados.diasRetencao ?? 30);
  const sel = document.getElementById('selDiasRetencao');
  if ([...sel.options].some(o => o.value === dias)) {
    sel.value = dias;
    document.getElementById('numDiasCustom').value = '';
  } else {
    document.getElementById('numDiasCustom').value = dias;
  }
  desenharListaArmazenamento(dados);
}

document.getElementById('selDiasRetencao').addEventListener('change', () => {
  document.getElementById('numDiasCustom').value = '';
});

document.getElementById('btnSalvarRetencao').addEventListener('click', async () => {
  const custom = document.getElementById('numDiasCustom').value.trim();
  const dias = custom !== '' ? parseInt(custom, 10) : parseInt(document.getElementById('selDiasRetencao').value, 10);
  const res = await ipcRenderer.invoke('salvar-retencao', dias);
  setStatus('statusRetencao', `Regra salva (${res.diasRetencao === 0 ? 'Sem exclusão automática' : res.diasRetencao + ' dias'}). Removidos agora: ${res.removidos}.`, 'sucesso');
  desenharListaArmazenamento(res);
});

window.excluirItemDisco = async (caminho, nome) => {
  if (!(await confirmar(`Deseja excluir permanentemente "${nome}" do computador?`))) return;
  const dados = await ipcRenderer.invoke('excluir-armazenamento', caminho);
  desenharListaArmazenamento(dados);
};

document.getElementById('btnLimparTodosPdfs').addEventListener('click', async () => {
  if (!window._pdfsDir) return;
  if (!(await confirmar('Excluir TODOS os lotes e PDFs gerados até hoje?'))) return;
  const dados = await ipcRenderer.invoke('excluir-armazenamento', window._pdfsDir);
  desenharListaArmazenamento(dados);
});

document.getElementById('btnLimparBackups').addEventListener('click', async () => {
  if (!window._backupsDir) return;
  if (!(await confirmar('Limpar todas as cópias temporárias da pasta de Backups?'))) return;
  const dados = await ipcRenderer.invoke('excluir-armazenamento', window._backupsDir);
  desenharListaArmazenamento(dados);
});

// --- ATUALIZAÇÕES AUTOMÁTICAS (ELECTRON-UPDATER) ---
let versaoAppAtual = '';

async function carregarVersaoAppUi() {
  try {
    const info = await ipcRenderer.invoke('obter-versao-app');
    versaoAppAtual = info.versao || '';
    const lblSide = document.getElementById('lblVersaoSidebar');
    const lblCfg = document.getElementById('lblVersaoAtualConfig');
    if (lblSide && versaoAppAtual) lblSide.textContent = `Coruja v${versaoAppAtual} • LightWay`;
    if (lblCfg && versaoAppAtual) lblCfg.textContent = `v${versaoAppAtual}${info.empacotado ? '' : ' (Modo Desenvolvimento)'}`;
  } catch {}
}

document.getElementById('btnVerificarAtualizacao')?.addEventListener('click', async () => {
  const btn = document.getElementById('btnVerificarAtualizacao');
  if (btn) btn.disabled = true;
  setStatus('statusAtualizacao', 'Consultando novas versões no GitHub...');
  try {
    const res = await ipcRenderer.invoke('verificar-atualizacao');
    if (res?.modoDev) {
      setStatus('statusAtualizacao', `Versão atual: v${res.versao}. A atualização automática funciona na versão instalada (.exe).`);
      if (btn) btn.disabled = false;
    }
  } catch (err) {
    setStatus('statusAtualizacao', `Erro ao verificar atualizações: ${err.message}`, 'erro');
    if (btn) btn.disabled = false;
  }
});

document.getElementById('btnBaixarAtualizacao')?.addEventListener('click', async () => {
  const btn = document.getElementById('btnBaixarAtualizacao');
  if (btn) btn.disabled = true;
  setStatus('statusAtualizacao', 'Iniciando download da atualização...');
  try {
    await ipcRenderer.invoke('baixar-atualizacao');
  } catch (err) {
    setStatus('statusAtualizacao', `Erro ao baixar atualização: ${err.message}`, 'erro');
    if (btn) btn.disabled = false;
  }
});

document.getElementById('btnInstalarAtualizacao')?.addEventListener('click', async () => {
  if (!(await confirmar('O Coruja será fechado agora para instalar a atualização e reabrir automaticamente.\n\nDeseja continuar?'))) return;
  await ipcRenderer.invoke('instalar-atualizacao');
});

ipcRenderer.on('atualizacao-status', async (event, dados) => {
  const btnVerif = document.getElementById('btnVerificarAtualizacao');
  const btnBaixar = document.getElementById('btnBaixarAtualizacao');
  const btnInstalar = document.getElementById('btnInstalarAtualizacao');

  if (dados.fase === 'verificando') {
    if (dados.manual) setStatus('statusAtualizacao', 'Consultando novas versões no GitHub...');
  } else if (dados.fase === 'disponivel') {
    if (btnVerif) btnVerif.disabled = false;
    if (btnBaixar) { btnBaixar.style.display = 'inline-flex'; btnBaixar.disabled = false; }
    setStatus('statusAtualizacao', `Nova versão disponível: v${dados.versao} (atual: v${versaoAppAtual}). Clique em "Baixar Nova Versão".`, 'sucesso');
    mostrarToast(`Nova atualização v${dados.versao} disponível!`, 'sucesso', 5000);

    const querBaixar = await confirmar(
      `Uma nova versão do Coruja (v${dados.versao}) está disponível!\n\nSuas planilhas, contatos, agendamentos e sessão do WhatsApp serão mantidos intactos.\n\nDeseja baixar a atualização agora?`,
      'Nova Atualização Disponível'
    );
    if (querBaixar) {
      if (btnBaixar) btnBaixar.disabled = true;
      setStatus('statusAtualizacao', `Baixando versão v${dados.versao}...`);
      ipcRenderer.invoke('baixar-atualizacao').catch(err => {
        setStatus('statusAtualizacao', `Erro ao baixar: ${err.message}`, 'erro');
        if (btnBaixar) btnBaixar.disabled = false;
      });
    }
  } else if (dados.fase === 'baixando') {
    setStatus('statusAtualizacao', `Baixando atualização... ${dados.pct}%`);
  } else if (dados.fase === 'pronta') {
    if (btnBaixar) btnBaixar.style.display = 'none';
    if (btnInstalar) btnInstalar.style.display = 'inline-flex';
    setStatus('statusAtualizacao', `Atualização v${dados.versao} baixada e pronta para instalar!`, 'sucesso');
    const querInstalar = await confirmar(
      `A versão v${dados.versao} foi baixada com sucesso!\n\nDeseja reiniciar o Coruja agora para aplicar a atualização?`,
      'Atualização Pronta'
    );
    if (querInstalar) {
      await ipcRenderer.invoke('instalar-atualizacao');
    }
  } else if (dados.fase === 'atualizado') {
    if (btnVerif) btnVerif.disabled = false;
    if (dados.manual) {
      setStatus('statusAtualizacao', `Você já está utilizando a versão mais recente (v${dados.versao}).`, 'sucesso');
      mostrarToast('O Coruja já está atualizado!', 'sucesso');
    }
  } else if (dados.fase === 'erro') {
    if (btnVerif) btnVerif.disabled = false;
    if (btnBaixar) btnBaixar.disabled = false;
    if (dados.manual) {
      setStatus('statusAtualizacao', `Não foi possível verificar atualizações: ${dados.erro}`, 'erro');
    }
  }
});

// --- INICIALIZAÇÃO ---
(async () => {
  aplicarTemaSalvo();
  aplicarEstadoMenuLateral();
  await carregarVersaoAppUi();
  configAtual = await ipcRenderer.invoke('obter-config');
  renderizarInterfaceConfig();
  sincronizarConfigSistemaUi();
  const estadoWa = await ipcRenderer.invoke('wa-estado');
  atualizarVisualStatusWa(estadoWa);
  atualizarDashboard();
})();