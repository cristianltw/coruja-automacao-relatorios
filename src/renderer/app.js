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

// --- TEMA CLARO / ESCURO ---
function aplicarTemaSalvo() {
  const tema = localStorage.getItem('coruja_tema') || 'claro';
  const dark = tema === 'escuro';
  document.body.classList.toggle('dark', dark);
  const btn = document.getElementById('btnTema');
  if (btn) btn.textContent = dark ? '☀️ Modo Claro' : '🌙 Modo Escuro';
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
  const guia = GUIAS_AJUDA[paginaAtual] || GUIAS_AJUDA.dashboard;
  document.getElementById('helpTitulo').textContent = guia.titulo;
  document.getElementById('helpConteudo').innerHTML = guia.html;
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
  paginaAtual = pagina;
  const ids = ['dashboard', 'relatorios', 'whatsapp', 'agendamento', 'config'];
  ids.forEach(p => {
    const sec = document.getElementById('page' + p.charAt(0).toUpperCase() + p.slice(1));
    const nav = document.getElementById('nav' + p.charAt(0).toUpperCase() + p.slice(1));
    if (sec) sec.classList.toggle('active', p === pagina);
    if (nav) nav.classList.toggle('active', p === pagina);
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
  atualizarResumoEtapas();
};

function atualizarResumoEtapas() {
  const arq = getArquivoAtivo();
  document.getElementById('resPlanilha').textContent = arq ? arq.nomeArquivo : 'Nenhuma selecionada';
  document.getElementById('resQtdPresets').textContent = arq ? `${(arq.presets || []).length} relatório(s)` : '0';
  document.getElementById('resQtdLote').textContent = `${ultimoLoteGerado.length} PDF(s)`;
}

function atualizarDashboard() {
  const arquivos = configAtual.arquivos || [];
  const ativos = arquivos.filter(a => a.ativoGlobal !== false);
  const totalRel = ativos.reduce((acc, a) => acc + (a.presets || []).filter(p => p.selecionado).length, 0);
  const contatosAtivos = (configAtual.contatos || []).filter(c => c.ativo).length;
  const ag = configAtual.agendamento || {};

  document.getElementById('kpiPlanilhas').textContent = ativos.length;
  document.getElementById('kpiRelatorios').textContent = totalRel;
  document.getElementById('kpiContatos').textContent = contatosAtivos;
  document.getElementById('kpiAgendador').textContent = ag.ativo ? ag.horario : 'Desativado';
  document.getElementById('kpiAgendadorSub').textContent = ag.ativo
    ? (ag.desligarApos ? 'Ativo • Desliga PC após envio' : 'Ativo • Disparo automático')
    : 'Configure em Agendamento';

  const ult = configAtual.ultimaExecucaoAuto;
  if (ult) {
    if (ult.erro) {
      setStatus('dashUltimaExec', `❌ [${ult.dataHora}] Falha (${ult.origem}): ${ult.erro}`, 'erro');
    } else if (ult.falhas && ult.falhas.length) {
      setStatus('dashUltimaExec', `⚠️ [${ult.dataHora}] ${ult.qtdPdfs} PDF(s) gerados, mas com ${ult.falhas.length} aviso(s).`, 'erro');
    } else {
      setStatus('dashUltimaExec', `✅ [${ult.dataHora}] Sucesso total (${ult.origem})! ${ult.qtdPdfs} PDF(s) gerados e enviados.`, 'sucesso');
    }
  }
}

// --- PLANILHAS & PRESETS ---
function renderizarInterfaceConfig() {
  const sel = document.getElementById('selArquivo');
  const arquivos = configAtual.arquivos || [];
  if (!arquivos.length) {
    sel.innerHTML = '<option value="">Nenhuma planilha vinculada</option>';
    document.getElementById('chkAtualizar').checked = false;
    document.getElementById('listaPresets').textContent = 'Vincule uma planilha na Etapa 1 para cadastrar relatórios.';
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
  setStatus('statusArquivo', `Planilha selecionada: ${arq.caminho}`);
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

function renderizarPresets(arq) {
  const div = document.getElementById('listaPresets');
  if (!arq || !arq.presets.length) {
    div.textContent = 'Nenhuma pré-definição salva para esta planilha. Volte à Etapa 1/2 para mapear.';
    return;
  }
  div.innerHTML = arq.presets.map(p => `
    <div class="preset-item">
      <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input type="checkbox" ${p.selecionado ? 'checked' : ''} onchange="togglePreset('${p.id}', this.checked)" />
        <span><strong>${p.nome}</strong> — Aba: <em>${p.aba}</em> | Intervalo: <code>${p.intervalo}</code> ${p.temCabecalho === false ? '(Sem cabeçalho)' : ''} ${p.expandirLinhas ? '(Expansível)' : ''}</span>
      </label>
      <div style="display:flex; gap:6px; align-items:center;">
        <select onchange="mudarOrientacaoPreset('${p.id}', this.value)" style="padding:4px 6px; font-size:12px;">
          <option value="auto" ${(!p.orientacao || p.orientacao === 'auto') ? 'selected' : ''}>Auto</option>
          <option value="paisagem" ${p.orientacao === 'paisagem' ? 'selected' : ''}>Paisagem</option>
          <option value="retrato" ${p.orientacao === 'retrato' ? 'selected' : ''}>Retrato</option>
        </select>
        <button class="ghost sm" title="Definir mensagem opcional fixa para este relatório" onclick="definirLegendaPreset('${p.id}')">💬 ${p.legendaPadrao ? 'Editar Msg' : '+ Msg'}</button>
        <button class="ok sm" onclick="gerarUnico('${p.id}')">Gerar Só Este</button>
        <button class="danger" onclick="removerPreset('${p.id}')">Excluir</button>
      </div>
    </div>
  `).join('');
}

// --- GRADE VIRTUAL DO EXCEL ---
function aplicarDestaqueVisual() {
  if (!selInicio || !selFim) return;
  const r1 = Math.min(selInicio.r, selFim.r), r2 = Math.max(selInicio.r, selFim.r);
  const c1 = Math.min(selInicio.c, selFim.c), c2 = Math.max(selInicio.c, selFim.c);
  document.querySelectorAll('#tblGrid td[data-r]').forEach(td => {
    const r = Number(td.dataset.r), c = Number(td.dataset.c);
    td.classList.toggle('sel', r >= r1 && r <= r2 && c >= c1 && c <= c2);
  });
}

async function renderizarFatiaVirtual(forcar = false) {
  const nomeAba = document.getElementById('selAba').value;
  if (!nomeAba) return;
  const wrap = document.getElementById('gridWrap');
  const startRow = Math.max(0, Math.floor(wrap.scrollTop / ROW_H) - 5);
  if (!forcar && Math.abs(startRow - ultimoStartRow) < 4) return;
  ultimoStartRow = startRow;

  const res = await ipcRenderer.invoke('obter-fatia-linhas', {
    nomeAba, linhaInicio: startRow, qtdLinhas: WINDOW_ROWS, totalColsRender: totalColsAba
  });

  const mostrarOcultas = document.getElementById('chkMostrarOcultas').checked;
  const setColsOcultas = new Set(res.colsOcultas || []);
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
    html += `<th class="${oculta ? 'col-oculta' : ''}" style="min-width:${w}px; max-width:${w}px;">${colLetra(c)}${oculta ? ' (oculta)' : ''}</th>`;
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
}

async function iniciarAbaNaGrade(nomeAba) {
  const dim = dimensoesAbas[nomeAba] || { totalLinhas: 20, totalCols: 26, qtdColsOcultas: 0 };
  totalLinhasAba = Math.max(20, dim.totalLinhas);
  totalColsAba = Math.max(26, dim.totalCols + 4);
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
  if (!selInicio || !selFim) return;
  const r1 = Math.min(selInicio.r, selFim.r), r2 = Math.max(selInicio.r, selFim.r);
  const c1 = Math.min(selInicio.c, selFim.c), c2 = Math.max(selInicio.c, selFim.c);
  document.getElementById('txtIntervalo').value = `${colLetra(c1)}${r1 + 1}:${colLetra(c2)}${r2 + 1}`;
  aplicarDestaqueVisual();
}

function atualizarCelulaSobCursor(clientX, clientY) {
  const el = document.elementFromPoint(clientX, clientY);
  if (el && el.tagName === 'TD' && el.dataset.r !== undefined) {
    selFim = { r: Number(el.dataset.r), c: Number(el.dataset.c) };
    atualizarTextoIntervalo();
  }
}

document.getElementById('tblGrid').addEventListener('mousedown', (e) => {
  if (e.target.tagName !== 'TD' || e.target.dataset.r === undefined) return;
  const clicada = { r: Number(e.target.dataset.r), c: Number(e.target.dataset.c) };
  if (e.shiftKey && selInicio) {
    selFim = clicada;
    atualizarTextoIntervalo();
    return;
  }
  selecionando = true;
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

document.getElementById('btnCarregar').addEventListener('click', async () => {
  const arq = getArquivoAtivo();
  if (!arq) return avisar('Vincule uma planilha primeiro.');
  const chk = await ipcRenderer.invoke('verificar-aberta', arq.caminho);
  if (chk.aberta) {
    const ok = await confirmar('Esta planilha parece estar ABERTA no Excel.\nSalve suas alterações antes de continuar.\n\nDeseja copiar e carregar mesmo assim?');
    if (!ok) return;
  }
  const atualizarExcel = document.getElementById('chkAtualizar').checked;
  abrirLoading(`Carregando ${arq.nomeArquivo}`, 'Iniciando leitura segura...');
  try {
    const dados = await ipcRenderer.invoke('carregar-planilha', { caminho: arq.caminho, atualizarExcel });
    dimensoesAbas = dados.dimensoes || {};
    const selAba = document.getElementById('selAba');
    selAba.innerHTML = dados.sheetNames.map(n => `<option value="${n}">${n}</option>`).join('');
    irParaEtapaRel(2);
    await iniciarAbaNaGrade(dados.sheetNames[0]);
    setStatus('statusArquivo', `Planilha carregada com segurança (original intacta): ${arq.caminho}`, 'sucesso');
  } catch (err) {
    setStatus('statusArquivo', `Erro: ${err.message}`, 'erro');
  } finally {
    fecharLoading();
  }
});

document.getElementById('selAba').addEventListener('change', (e) => iniciarAbaNaGrade(e.target.value));

document.getElementById('btnSalvarPreset').addEventListener('click', async () => {
  const arq = getArquivoAtivo();
  if (!arq) return;
  const nome = document.getElementById('txtNomePreset').value.trim();
  const aba = document.getElementById('selAba').value;
  const intervalo = document.getElementById('txtIntervalo').value.trim();
  const temCabecalho = document.getElementById('chkCabecalho').checked;
  const expandirLinhas = document.getElementById('chkExpandir').checked;
  const orientacao = document.getElementById('selOrientacao').value;
  if (!nome || !intervalo) return avisar('Preencha o nome do relatório e o intervalo.');
  configAtual = await ipcRenderer.invoke('salvar-preset', {
    arquivoId: arq.id,
    preset: { nome, aba, intervalo, temCabecalho, expandirLinhas, orientacao }
  });
  document.getElementById('txtNomePreset').value = '';
  renderizarPresets(getArquivoAtivo());
  atualizarResumoEtapas();
  atualizarResumoGlobal();
  atualizarDashboard();
  await avisar(`Relatório "${nome}" salvo com sucesso! Você já pode mapear outro ou avançar para a Etapa 3.`);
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

  if (estado.status === 'conectado') {
    if (boxQr) boxQr.style.display = 'none';
    setStatus('statusWa', `✅ WhatsApp Conectado (${estado.numeroConectado || 'Sessão ativa'}) — pronto para envios!`, 'sucesso');
    if (dot) dot.className = 'dot on';
    if (txtSide) txtSide.textContent = 'WhatsApp Conectado';
  } else if (estado.status === 'aguardando_qr' && estado.qrDataUrl) {
    if (imgQr) imgQr.src = estado.qrDataUrl;
    if (boxQr) boxQr.style.display = 'block';
    setStatus('statusWa', 'Aguardando leitura do QR Code pelo celular...');
    if (dot) dot.className = 'dot wait';
    if (txtSide) txtSide.textContent = 'Aguardando QR Code';
  } else if (estado.status === 'conectando') {
    if (boxQr) boxQr.style.display = 'none';
    setStatus('statusWa', 'Iniciando conexão com o WhatsApp (aguarde)...');
    if (dot) dot.className = 'dot wait';
    if (txtSide) txtSide.textContent = 'Conectando...';
  } else {
    if (boxQr) boxQr.style.display = 'none';
    setStatus('statusWa', 'Status: Desconectado. Clique em "Conectar / Gerar QR Code".');
    if (dot) dot.className = 'dot';
    if (txtSide) txtSide.textContent = 'WhatsApp Desconectado';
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
    div.innerHTML = '<div class="status">Nenhum contato cadastrado ainda.</div>';
    return;
  }

  const todosPresets = [];
  (configAtual.arquivos || []).forEach(a => {
    (a.presets || []).forEach(p => todosPresets.push({ id: p.id, rotulo: `${a.nomeArquivo} → ${p.nome}` }));
  });

  div.innerHTML = contatos.map(c => {
    const modoSel = c.modoRecebimento === 'selecionados';
    const permitidos = new Set(c.presetsPermitidos || []);
    return `
      <div class="preset-item" style="flex-direction:column; align-items:stretch; gap:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center;">
          <div>
            <strong>${c.nome}</strong> — <code>${c.numero}</code>
            ${c.ativo ? `<span style="color:var(--success); font-size:12px; margin-left:6px;">● ${modoSel ? `Recebe ${permitidos.size} relatório(s)` : 'Recebe TODOS'}</span>` : '<span style="color:var(--text-muted); font-size:12px; margin-left:6px;">○ Pausado</span>'}
            ${c.isAdmin ? '<span class="tag-admin" style="margin-left:6px;">ADMIN</span>' : ''}
          </div>
          <div style="display:flex; gap:8px; align-items:center;">
            <select onchange="alterarModoRelatoriosContato('${c.id}', this.value)" style="font-size:12px; padding:4px 6px;">
              <option value="todos" ${!modoSel ? 'selected' : ''}>Receber: Todos os PDFs</option>
              <option value="selecionados" ${modoSel ? 'selected' : ''}>Receber: Escolher relatórios...</option>
            </select>
            <label style="font-size:12px; cursor:pointer;"><input type="checkbox" ${c.ativo ? 'checked' : ''} onchange="alterarFlagContato('${c.id}', 'ativo', this.checked)" /> Ativo</label>
            <label style="font-size:12px; cursor:pointer;"><input type="checkbox" ${c.isAdmin ? 'checked' : ''} onchange="alterarFlagContato('${c.id}', 'isAdmin', this.checked)" /> Admin</label>
            <button class="danger" onclick="removerContatoWa('${c.id}')">Excluir</button>
          </div>
        </div>
        ${modoSel ? `
          <div style="background:var(--bg-surface); border:1px solid var(--border-strong); border-radius:6px; padding:8px 10px; display:flex; flex-wrap:wrap; gap:12px; font-size:12px;">
            ${todosPresets.length ? todosPresets.map(pr => `
              <label style="cursor:pointer; display:flex; align-items:center; gap:5px;">
                <input type="checkbox" ${permitidos.has(pr.id) ? 'checked' : ''} onchange="togglePresetDoContato('${c.id}', '${pr.id}', this.checked)" />
                <span>${pr.rotulo}</span>
              </label>
            `).join('') : '<span style="color:var(--text-muted);">Nenhum relatório cadastrado nas planilhas ainda.</span>'}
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
  await avisar('Preferência de mensagem inicial salva com sucesso!');
});

document.getElementById('btnAdicionarContato').addEventListener('click', async () => {
  const nome = document.getElementById('txtNomeContato').value.trim();
  const numero = document.getElementById('txtNumeroContato').value.replace(/\D/g, '');
  const ativo = document.getElementById('chkContatoAtivo').checked;
  const isAdmin = document.getElementById('chkContatoAdmin').checked;
  if (!nome || numero.length < 10) return avisar('Informe o nome e o telefone com DDD (ex: 15999998888).');

  const contatos = [...(configAtual.contatos || []), { id: 'ct_' + Date.now(), nome, numero, ativo, isAdmin, modoRecebimento: 'todos', presetsPermitidos: [] }];
  configAtual = await ipcRenderer.invoke('salvar-contatos', { contatos });
  document.getElementById('txtNomeContato').value = '';
  document.getElementById('txtNumeroContato').value = '';
  renderizarContatosWa();
  atualizarDashboard();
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

// --- AGENDAMENTO & DESLIGAMENTO ---
function renderizarTelaAgendamento() {
  const ag = configAtual.agendamento || { ativo: false, horario: '17:30', diasSemana: [1, 2, 3, 4, 5], enviarWhatsapp: true, desligarApos: false };
  document.getElementById('chkAgendamentoAtivo').checked = !!ag.ativo;
  document.getElementById('txtHorarioAgendamento').value = ag.horario || '17:30';
  document.getElementById('chkAgEnviarWa').checked = ag.enviarWhatsapp !== false;
  document.getElementById('chkAgDesligarPc').checked = !!ag.desligarApos;

  const diasSet = new Set(ag.diasSemana || [1, 2, 3, 4, 5]);
  document.querySelectorAll('.chkDiaSem').forEach(chk => { chk.checked = diasSet.has(Number(chk.value)); });

  if (ag.ativo) {
    setStatus('statusAgendamento', `⏰ Agendador ATIVO — Disparo programado às ${ag.horario} (Prevenção de suspensão ligada).`, 'sucesso');
  } else {
    setStatus('statusAgendamento', 'Status do Agendador: Desativado.');
  }

  const ult = configAtual.ultimaExecucaoAuto;
  if (ult) {
    if (ult.erro) setStatus('boxUltimaExecAuto', `❌ [${ult.dataHora}] Falha (${ult.origem}): ${ult.erro}`, 'erro');
    else if (ult.falhas && ult.falhas.length) setStatus('boxUltimaExecAuto', `⚠️ [${ult.dataHora}] ${ult.qtdPdfs} PDF(s) gerados com ${ult.falhas.length} aviso(s).`, 'erro');
    else setStatus('boxUltimaExecAuto', `✅ [${ult.dataHora}] Sucesso total (${ult.origem})! ${ult.qtdPdfs} PDF(s) processados.`, 'sucesso');
  }
}

document.getElementById('btnSalvarAgendamento').addEventListener('click', async () => {
  const diasSemana = [...document.querySelectorAll('.chkDiaSem:checked')].map(c => Number(c.value));
  const agendamento = {
    ativo: document.getElementById('chkAgendamentoAtivo').checked,
    horario: document.getElementById('txtHorarioAgendamento').value || '17:30',
    diasSemana,
    enviarWhatsapp: document.getElementById('chkAgEnviarWa').checked,
    desligarApos: document.getElementById('chkAgDesligarPc').checked
  };
  if (agendamento.ativo && !diasSemana.length) return avisar('Selecione pelo menos um dia da semana.');
  configAtual = await ipcRenderer.invoke('salvar-agendamento', agendamento);
  renderizarTelaAgendamento();
  atualizarDashboard();
  await avisar('Agendamento salvo com sucesso!');
});

window.executarRotinaCompletaDashboard = async () => {
  if (!(await confirmar('Executar agora a Rotina Completa (gerar PDFs de todas as planilhas ativas e enviar no WhatsApp)?'))) return;
  abrirLoading('Executando Rotina Completa', 'Gerando relatórios e preparando envio...');
  try {
    const res = await ipcRenderer.invoke('executar-rotina-completa-agora');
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
  if (dados.fase === 'iniciada' && dados.origem === 'agendador') {
    abrirLoading('⏰ Executando Rotina Agendada', 'Iniciando geração automática dos relatórios...');
  } else if (dados.fase === 'concluida' && dados.origem !== 'manual') {
    fecharLoading();
    configAtual = await ipcRenderer.invoke('obter-config');
    atualizarDashboard();
    renderizarTelaAgendamento();
    exibirResultadoLote(dados, `⏰ Rotina Agendada concluída às ${dados.ultimaExecucaoAuto?.dataHora}!`);
  } else if (dados.fase === 'erro' && dados.origem !== 'manual') {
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
    `PDFs salvos: ${formatarBytes(dados.totalBytesPdfs)} (${dados.lotes.length} lote/item)  |  Backups temporários: ${formatarBytes(dados.totalBytesBackups)} (${dados.qtdBackups} arq.)`;
  window._backupsDir = dados.backupsDir;

  const div = document.getElementById('listaArmazenamento');
  if (!dados.lotes.length) {
    div.innerHTML = '<div class="status">Nenhum PDF armazenado no momento.</div>';
    return;
  }
  div.innerHTML = dados.lotes.map(l => `
    <div style="border:1px solid var(--border); border-radius:8px; padding:10px 12px; margin-bottom:10px; background:var(--bg-subtle);">
      <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
        <div>
          <strong>📁 ${l.nomeLote}</strong>
          <span style="font-size:12px; color:var(--text-muted); margin-left:8px;">${new Date(l.dataMs).toLocaleString('pt-BR')} • ${formatarBytes(l.totalBytes)}</span>
        </div>
        <div style="display:flex; gap:6px;">
          ${!l.avulso ? `<button class="ghost sm" onclick="abrirArquivo('${l.caminhoLote.replace(/\\/g, '\\\\')}')">Abrir Pasta</button>` : ''}
          <button class="danger" onclick="excluirItemDisco('${l.caminhoLote.replace(/\\/g, '\\\\')}', '${l.nomeLote}')">Excluir ${l.avulso ? 'Arquivo' : 'Pasta'}</button>
        </div>
      </div>
      ${l.arquivos.map(a => `
        <div style="display:flex; justify-content:space-between; align-items:center; padding:6px 9px; background:var(--bg-surface); border:1px solid var(--border); border-radius:6px; margin-top:4px; font-size:12px;">
          <span>📄 ${a.nome} (${formatarBytes(a.tamanho)})</span>
          <div style="display:flex; gap:6px;">
            <button class="sm" onclick="abrirArquivo('${a.caminho.replace(/\\/g, '\\\\')}')">Visualizar</button>
            ${!l.avulso ? `<button class="danger" onclick="excluirItemDisco('${a.caminho.replace(/\\/g, '\\\\')}', '${a.nome}')">Excluir</button>` : ''}
          </div>
        </div>
      `).join('')}
    </div>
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
  if (!(await confirmar('Excluir TODOS os lotes e PDFs gerados até hoje?'))) return;
  const dados = await ipcRenderer.invoke('excluir-armazenamento', 'C:\\Coruja\\workspace\\pdfs');
  desenharListaArmazenamento(dados);
});

document.getElementById('btnLimparBackups').addEventListener('click', async () => {
  if (!(await confirmar('Limpar todas as cópias temporárias da pasta de Backups?'))) return;
  const dados = await ipcRenderer.invoke('excluir-armazenamento', window._backupsDir || 'C:\\Coruja\\backups');
  desenharListaArmazenamento(dados);
});

// --- INICIALIZAÇÃO ---
(async () => {
  aplicarTemaSalvo();
  configAtual = await ipcRenderer.invoke('obter-config');
  renderizarInterfaceConfig();
  sincronizarConfigSistemaUi();
  const estadoWa = await ipcRenderer.invoke('wa-estado');
  atualizarVisualStatusWa(estadoWa);
  atualizarDashboard();
})();