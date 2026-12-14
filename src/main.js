const { app, BrowserWindow, Tray, Menu, nativeImage, powerSaveBlocker, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { exec, execFile } = require('child_process');
const excelEngine = require('./excelEngine');
const whatsappEngine = require('./whatsappEngine');

const CONFIG_PATH = path.join('C:\\Coruja', 'config.json');
let mainWindow = null;
let trayIcon = null;
let saindoDefinitivamente = false;
let blockerId = null;
let cancelamentoSolicitado = false;
let timerAutoRecolher = null;

function criarImagemIconeBandeja() {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  const cx = 15.5, cy = 15.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);
      let b = 0, g = 0, r = 0, a = 0;

      if (dist <= 15) {
        // Fundo circular azul-marinho (#0f172a) com borda ciano (#38bdf8)
        if (dist >= 12.2) { b = 248; g = 189; r = 56; a = 255; }
        else { b = 42; g = 23; r = 15; a = 255; }

        // Dois olhos luminosos da coruja no centro
        const olhoEsq = Math.hypot(x - 11.5, y - 14.5) <= 2.4;
        const olhoDir = Math.hypot(x - 19.5, y - 14.5) <= 2.4;
        if (olhoEsq || olhoDir) { b = 255; g = 245; r = 220; a = 255; }
      }
      buf[idx] = b; buf[idx + 1] = g; buf[idx + 2] = r; buf[idx + 3] = a;
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function criarIconeBandeja() {
  if (trayIcon) return;
  try {
    trayIcon = new Tray(criarImagemIconeBandeja());
    trayIcon.setToolTip('Coruja — Automação de Relatórios (Segundo Plano)');
    const menuCtx = Menu.buildFromTemplate([
      {
        label: 'Abrir Coruja',
        click: () => {
          saindoDefinitivamente = false;
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          }
        }
      },
      {
        label: 'Executar Rotina Completa Agora',
        click: () => {
          if (mainWindow) mainWindow.show();
          executarRotinaCompletaAutomatica('manual').catch(() => {});
        }
      },
      { type: 'separator' },
      {
        label: 'Encerrar Coruja Completamente',
        click: () => {
          saindoDefinitivamente = true;
          app.quit();
        }
      }
    ]);
    trayIcon.setContextMenu(menuCtx);
    trayIcon.on('double-click', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (e) {
    console.warn('[Coruja] Aviso ao criar bandeja:', e.message);
  }
}

function verificarProgramasOfficeAbertos() {
  return new Promise((resolve) => {
    const cmd = `Get-Process -Name EXCEL,WINWORD,POWERPNT -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -ExpandProperty ProcessName`;
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { timeout: 6000 }, (err, stdout) => {
      if (err) return resolve([]);
      const nomes = String(stdout || '')
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
      resolve([...new Set(nomes)]);
    });
  });
}

function obterCaminhoAtalhoStartup() {
  const startupDir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  return path.join(startupDir, 'Coruja-LightWay.vbs');
}

function configurarIniciarComWindows(ativar, delayMinutos = 5) {
  const vbsPath = obterCaminhoAtalhoStartup();
  if (!ativar) {
    try { if (fs.existsSync(vbsPath)) fs.unlinkSync(vbsPath); } catch {}
    return { ativo: false, delayMinutos };
  }
  const segAtraso = Math.max(0, Number(delayMinutos) || 0) * 60;
  const alvoCmd = app.isPackaged
    ? `"${process.execPath}" --autostart`
    : `cmd /c cd /d "${path.resolve(__dirname, '..')}" && npm start`;

  const vbsConteudo = [
    'Set WshShell = CreateObject("WScript.Shell")',
    segAtraso > 0 ? `WScript.Sleep ${segAtraso * 1000}` : '',
    `WshShell.Run "${alvoCmd.replace(/"/g, '""')}", 0, False`
  ].filter(Boolean).join('\r\n');

  fs.mkdirSync(path.dirname(vbsPath), { recursive: true });
  fs.writeFileSync(vbsPath, vbsConteudo, 'utf8');
  return { ativo: true, delayMinutos: Math.max(0, Number(delayMinutos) || 0) };
}

ipcMain.handle('salvar-config-sistema', (event, { iniciarWindows, delayStartupMin }) => {
  const cfg = carregarConfig();
  const min = Math.max(0, parseInt(delayStartupMin, 10) || 0);
  const st = configurarIniciarComWindows(!!iniciarWindows, min);
  cfg.sistema = { iniciarWindows: st.ativo, delayStartupMin: st.delayMinutos };
  salvarConfig(cfg);
  return cfg;
});

function checarCancelamento() {
  if (cancelamentoSolicitado) {
    const err = new Error('Operação cancelada pelo usuário.');
    err.cancelado = true;
    throw err;
  }
}

ipcMain.handle('cancelar-operacao-atual', () => {
  cancelamentoSolicitado = true;
  excelEngine.cancelarOperacaoExcelAtiva();
  enviarProgresso(100, 'Cancelando operação com segurança...');
  return { ok: true };
});

function carregarConfig() {
  if (!fs.existsSync(CONFIG_PATH)) return { arquivos: [], ultimoArquivoId: null };
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    raw.arquivos = raw.arquivos || [];
    return raw;
  } catch {
    return { arquivos: [], ultimoArquivoId: null };
  }
}

function salvarConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
}

function criarJanelaPrincipal() {
  const splashWin = new BrowserWindow({
    width: 480,
    height: 350,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    center: true,
    icon: criarImagemIconeBandeja(),
    webPreferences: { nodeIntegration: false }
  });
  splashWin.loadFile(path.join(__dirname, 'renderer', 'splash.html'));

  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 1000,
    minHeight: 660,
    show: false,
    autoHideMenuBar: true,
    icon: criarImagemIconeBandeja(),
    title: 'Coruja — LightWay',
    webPreferences: { nodeIntegration: true, contextIsolation: false }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  mainWindow.once('ready-to-show', () => {
    setTimeout(() => {
      if (splashWin && !splashWin.isDestroyed()) splashWin.close();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    }, 4600);
  });

  // Ao clicar no X, recolhe para segundo plano na bandeja e libera a RAM do Excel Worker
  mainWindow.on('close', (e) => {
    if (!saindoDefinitivamente) {
      e.preventDefault();
      mainWindow.hide();
      excelEngine.liberarMemoriaWorker();
    }
  });

  // Se aberto automaticamente no boot do Windows, recolhe para 2º plano após 20s sem interação
  if (process.argv.includes('--autostart')) {
    const agendarRecolhimento = () => {
      clearTimeout(timerAutoRecolher);
      timerAutoRecolher = setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
          mainWindow.hide();
        }
      }, 20000);
    };
    agendarRecolhimento();
    mainWindow.webContents.once('dom-ready', () => {
      mainWindow.webContents.executeJavaScript(`
        ['mousemove','keydown','mousedown','click'].forEach(ev => {
          window.addEventListener(ev, () => require('electron').ipcRenderer.send('atividade-usuario-autostart'), { passive: true });
        });
      `).catch(() => {});
    });
    ipcMain.on('atividade-usuario-autostart', () => clearTimeout(timerAutoRecolher));
  }
}

function enviarProgresso(pct, etapa) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('progresso-tarefa', { pct: Math.min(100, Math.max(0, Math.round(pct))), etapa });
  }
}

ipcMain.handle('mostrar-dialogo', async (event, { tipo, titulo, mensagem, botoes }) => {
  const res = await dialog.showMessageBox(mainWindow, {
    type: tipo || 'info',
    title: titulo || 'Coruja',
    message: mensagem || '',
    buttons: botoes || ['OK'],
    defaultId: 0
  });
  return res.response;
});

ipcMain.handle('toggle-prevencao-suspensao', (event, ativar) => {
  if (ativar && blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
  else if (!ativar && blockerId !== null) {
    if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
  return { ativo: blockerId !== null };
});

ipcMain.handle('obter-config', () => carregarConfig());

ipcMain.handle('vincular-novo-excel', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Vincular Planilha Excel ao Coruja',
    filters: [{ name: 'Planilhas Excel', extensions: ['xlsx', 'xlsm', 'xls'] }],
    properties: ['openFile']
  });
  if (res.canceled || res.filePaths.length === 0) return { cancelado: true };

  const caminho = res.filePaths[0];
  const cfg = carregarConfig();
  let arq = cfg.arquivos.find(a => a.caminho.toLowerCase() === caminho.toLowerCase());
  if (!arq) {
    arq = {
      id: 'arq_' + Date.now(),
      nomeArquivo: path.basename(caminho),
      caminho,
      atualizarExcel: false,
      presets: []
    };
    cfg.arquivos.push(arq);
  }
  cfg.ultimoArquivoId = arq.id;
  salvarConfig(cfg);
  return { cancelado: false, arquivo: arq, config: cfg };
});

ipcMain.handle('selecionar-arquivo-ativo', (event, arquivoId) => {
  const cfg = carregarConfig();
  cfg.ultimoArquivoId = arquivoId;
  salvarConfig(cfg);
  return cfg;
});

ipcMain.handle('atualizar-opcoes-arquivo', (event, { arquivoId, atualizarExcel, ativoGlobal, usarFormatoOriginal }) => {
  const cfg = carregarConfig();
  const arq = cfg.arquivos.find(a => a.id === arquivoId);
  if (arq) {
    if (atualizarExcel !== undefined) arq.atualizarExcel = !!atualizarExcel;
    if (ativoGlobal !== undefined) arq.ativoGlobal = !!ativoGlobal;
    if (usarFormatoOriginal !== undefined) arq.usarFormatoOriginal = !!usarFormatoOriginal;
    salvarConfig(cfg);
  }
  return cfg;
});

ipcMain.handle('remover-arquivo', (event, arquivoId) => {
  const cfg = carregarConfig();
  cfg.arquivos = cfg.arquivos.filter(a => a.id !== arquivoId);
  if (cfg.ultimoArquivoId === arquivoId) cfg.ultimoArquivoId = cfg.arquivos[0]?.id || null;
  salvarConfig(cfg);
  return cfg;
});

ipcMain.handle('verificar-aberta', (event, caminho) => {
  return { aberta: excelEngine.verificarPlanilhaAberta(caminho) };
});

ipcMain.handle('carregar-planilha', async (event, { caminho, atualizarExcel }) => {
  cancelamentoSolicitado = false;
  enviarProgresso(10, 'Criando cópia segura na área isolada...');
  const copia = await excelEngine.copiarParaAreaIsolada(caminho, true, atualizarExcel);
  checarCancelamento();

  if (atualizarExcel) {
    enviarProgresso(35, 'Atualizando fórmulas e Power Query no Excel...');
    await excelEngine.atualizarCopiaViaExcel(copia);
    checarCancelamento();
  }

  enviarProgresso(65, 'Lendo abas, células e colunas ocultas em segundo plano...');
  const info = await excelEngine.carregarWorkbookCache(copia);
  checarCancelamento();

  enviarProgresso(100, 'Planilha pronta!');
  return { copia, ...info };
});
ipcMain.handle('obter-fatia-linhas', async (event, params) => {
  return await excelEngine.lerFatiasLinhas(
    params.nomeAba, params.linhaInicio, params.qtdLinhas, params.totalColsRender
  );
});

ipcMain.handle('obter-valores-coluna', async (event, params) => {
  return await excelEngine.obterValoresUnicosColuna(params);
});

ipcMain.handle('salvar-preset', (event, { arquivoId, preset }) => {
  const cfg = carregarConfig();
  const arq = cfg.arquivos.find(a => a.id === arquivoId);
  if (!arq) throw new Error('Arquivo não encontrado na configuração.');
  arq.presets.push({ id: 'pre_' + Date.now(), selecionado: true, ...preset });
  salvarConfig(cfg);
  return cfg;
});

ipcMain.handle('toggle-preset-selecionado', (event, { arquivoId, presetId, selecionado, orientacao, legendaPadrao }) => {
  const cfg = carregarConfig();
  const arq = cfg.arquivos.find(a => a.id === arquivoId);
  if (arq) {
    const p = arq.presets.find(x => x.id === presetId);
    if (p) {
      if (selecionado !== undefined) p.selecionado = !!selecionado;
      if (orientacao !== undefined) p.orientacao = orientacao;
      if (legendaPadrao !== undefined) p.legendaPadrao = legendaPadrao;
    }
    salvarConfig(cfg);
  }
  return cfg;
});

ipcMain.handle('remover-preset', (event, { arquivoId, presetId }) => {
  const cfg = carregarConfig();
  const arq = cfg.arquivos.find(a => a.id === arquivoId);
  if (arq) {
    arq.presets = arq.presets.filter(p => p.id !== presetId);
    salvarConfig(cfg);
  }
  return cfg;
});

async function processarPlanilhaNoLote(arq, presetsAlvo, pastaLote, usarMultiPrefixo = false, faixaPct = { ini: 5, fim: 95 }) {
  const XLSX = require('xlsx');
  const usarOriginal = arq.usarFormatoOriginal !== false;
  const span = faixaPct.fim - faixaPct.ini;

  enviarProgresso(faixaPct.ini + span * 0.05, `[${arq.nomeArquivo}] Preparando cópia isolada...`);
  const copia = await excelEngine.copiarParaAreaIsolada(arq.caminho, true, !!arq.atualizarExcel);

  if (arq.atualizarExcel) {
    enviarProgresso(faixaPct.ini + span * 0.15, `[${arq.nomeArquivo}] Atualizando conexões no Excel...`);
    await excelEngine.atualizarCopiaViaExcel(copia);
  }

  enviarProgresso(faixaPct.ini + span * 0.25, `[${arq.nomeArquivo}] Auditando intervalos e fórmulas...`);
  await excelEngine.carregarWorkbookCache(copia);

  const preparados = [];
  const nomesUsados = new Set();

  for (const preset of presetsAlvo) {
    const audit = await excelEngine.extrairIntervaloEAuditar(
      copia,
      preset.aba,
      preset.intervalo,
      preset.expandirLinhas,
      {
        temCabecalho: preset.temCabecalho !== false,
        colunasAtivas: preset.colunasAtivas || null,
        ancoraDinamica: preset.ancoraDinamica || null,
        filtroLinhas: preset.filtroLinhas || null
      }
    );
    if (audit.errosEncontrados.length > 0) {
      throw new Error(`Erros de fórmula em "${arq.nomeArquivo} -> ${preset.nome}": ${audit.errosEncontrados.slice(0, 5).join(', ')}`);
    }

    // Se o filtro estiver ativo, deu 0 resultados hoje e estiver configurado para "pular", não gera PDF vazio
    if (audit.filtroAtivo && audit.qtdLinhasDadosAprovadas === 0 && audit.acaoSeVazio === 'pular') {
      continue;
    }

    const colIni = XLSX.utils.encode_col(audit.range.s.c);
    const colFim = XLSX.utils.encode_col(audit.range.e.c);
    const linIni = audit.range.s.r + 1;
    const linFim = audit.linhaFinal;
    const intervaloFinal = `${colIni}${linIni}:${colFim}${linFim}`;

    let paisagem = false;
    if (preset.orientacao === 'paisagem') paisagem = true;
    else if (preset.orientacao === 'retrato') paisagem = false;
    else paisagem = (audit.totalCols > 6 || (audit.larguraOriginalSomadaPx || 0) > 700 || (audit.somaCaracteresLargura || 0) > 78);

    const prefixo = usarMultiPrefixo ? `${excelEngine.normalizarNomeArquivo(path.parse(arq.nomeArquivo).name)}_` : '';
    let baseNome = `${prefixo}${excelEngine.normalizarNomeArquivo(preset.nome)}`;
    if (nomesUsados.has(baseNome)) baseNome = `${baseNome}_${Date.now().toString().slice(-4)}`;
    nomesUsados.add(baseNome);

    const arquivoPdf = `${baseNome}.pdf`;
    const caminhoPdf = path.join(pastaLote, arquivoPdf);

    preparados.push({
      preset,
      aba: preset.aba,
      intervaloFinal,
      linhaCabecalho: preset.temCabecalho !== false ? linIni : 0,
      paisagem,
      colunasOcultarTemp: audit.colunasOcultarTemp || [],
      linhasOcultarTemp: audit.linhasOcultarTemp || [],
      linhasExibirTemp: audit.linhasExibirTemp || [],
      arquivoPdf,
      caminhoPdf,
      linhas: audit.linhas,
      totalLinhas: audit.linhas.length,
      totalCols: audit.totalCols
    });
  }

  if (!preparados.length) {
    return [];
  }

  let modoGeracao = 'HTML';
  if (usarOriginal) {
    try {
      await excelEngine.exportarPdfsNativosExcel(copia, preparados, ({ subPct, detalhe }) => {
        enviarProgresso(faixaPct.ini + span * (0.35 + 0.65 * subPct), `[${arq.nomeArquivo}] ${detalhe}`);
      });
      modoGeracao = 'Excel Original';
    } catch (errCom) {
      if (cancelamentoSolicitado || errCom.message === 'OPERACAO_CANCELADA') {
        checarCancelamento();
      }
      for (const item of preparados) {
        checarCancelamento();
        const html = excelEngine.gerarHtmlRelatorio(item.preset.nome, item.aba, item.linhas, item.preset.temCabecalho !== false);
        const printWin = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
        await printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
        const pdfBuffer = await printWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4', landscape: item.paisagem });
        printWin.close();
        fs.writeFileSync(item.caminhoPdf, pdfBuffer);
      }
      modoGeracao = 'Tabela Padrão (Fallback)';
    }
  } else {
    for (let i = 0; i < preparados.length; i++) {
      checarCancelamento();
      const item = preparados[i];
      enviarProgresso(faixaPct.ini + span * (0.4 + 0.55 * (i / preparados.length)), `Renderizando PDF ${item.arquivoPdf}...`);
      const html = excelEngine.gerarHtmlRelatorio(item.preset.nome, item.aba, item.linhas, item.preset.temCabecalho !== false);
      const printWin = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
      await printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
      const pdfBuffer = await printWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4', landscape: item.paisagem });
      printWin.close();
      fs.writeFileSync(item.caminhoPdf, pdfBuffer);
    }
  }

  checarCancelamento();

  return preparados.map(p => ({
    origem: 'gerado',
    arquivoId: arq.id,
    presetId: p.preset.id,
    planilha: arq.nomeArquivo,
    nome: p.preset.nome,
    arquivoPdf: p.arquivoPdf,
    caminhoPdf: p.caminhoPdf,
    legenda: p.preset.legendaPadrao || '',
    totalLinhas: p.totalLinhas,
    totalCols: p.totalCols,
    paisagem: p.paisagem,
    modoGeracao
  }));
}

function apagarPastaLoteAbortado(pastaLote) {
  try {
    if (pastaLote && fs.existsSync(pastaLote)) {
      excelEngine.excluirItemArmazenado(pastaLote);
    }
  } catch {}
}

ipcMain.handle('gerar-lote-pdfs', async (event, { arquivoId, presetIds, atualizarExcel, usarFormatoOriginal }) => {
  cancelamentoSolicitado = false;
  const cfg = carregarConfig();
  const arq = cfg.arquivos.find(a => a.id === arquivoId);
  if (!arq) throw new Error('Arquivo não encontrado.');
  if (atualizarExcel !== undefined) arq.atualizarExcel = !!atualizarExcel;
  if (usarFormatoOriginal !== undefined) arq.usarFormatoOriginal = !!usarFormatoOriginal;
  salvarConfig(cfg);

  const selecionados = arq.presets.filter(p => presetIds.includes(p.id));
  if (!selecionados.length) throw new Error('Selecione pelo menos um relatório para gerar.');

  const pastaLote = excelEngine.criarPastaLote();
  try {
    const gerados = await processarPlanilhaNoLote(arq, selecionados, pastaLote, false, { ini: 5, fim: 98 });
    enviarProgresso(100, 'Lote concluído!');
    return { pastaLote, gerados };
  } catch (err) {
    if (cancelamentoSolicitado || err.cancelado || err.message === 'OPERACAO_CANCELADA') {
      apagarPastaLoteAbortado(pastaLote);
      throw new Error('Geração cancelada pelo usuário. Os arquivos parciais deste lote foram removidos.');
    }
    throw err;
  }
});

ipcMain.handle('gerar-lote-global', async () => {
  cancelamentoSolicitado = false;
  const cfg = carregarConfig();
  const planilhasAtivas = (cfg.arquivos || []).filter(a => a.ativoGlobal !== false && (a.presets || []).some(p => p.selecionado));
  if (!planilhasAtivas.length) {
    throw new Error('Nenhuma planilha ativa possui relatórios marcados para a rotina global.');
  }

  const pastaLote = excelEngine.criarPastaLote();
  const todosGerados = [];
  const usarPrefixo = planilhasAtivas.length > 1;

  try {
    for (let i = 0; i < planilhasAtivas.length; i++) {
      checarCancelamento();
      const arq = planilhasAtivas[i];
      const selecionados = arq.presets.filter(p => p.selecionado);
      const fatiaIni = 5 + Math.round((i / planilhasAtivas.length) * 92);
      const fatiaFim = 5 + Math.round(((i + 1) / planilhasAtivas.length) * 92);
      const geradosArq = await processarPlanilhaNoLote(arq, selecionados, pastaLote, usarPrefixo, { ini: fatiaIni, fim: fatiaFim });
      todosGerados.push(...geradosArq);
    }
    enviarProgresso(100, 'Rotina Global finalizada!');
    return { pastaLote, totalPlanilhas: planilhasAtivas.length, gerados: todosGerados };
  } catch (err) {
    if (cancelamentoSolicitado || err.cancelado || err.message === 'OPERACAO_CANCELADA') {
      apagarPastaLoteAbortado(pastaLote);
      throw new Error('Rotina Global cancelada pelo usuário. Os arquivos parciais deste lote foram removidos.');
    }
    throw err;
  }
});

ipcMain.handle('abrir-caminho', (event, alvo) => {
  shell.openPath(alvo || excelEngine.PDFS_DIR);
});

ipcMain.handle('obter-armazenamento', () => {
  const cfg = carregarConfig();
  return {
    diasRetencao: cfg.diasRetencao ?? 30,
    ...excelEngine.listarArquivosArmazenados()
  };
});

ipcMain.handle('salvar-retencao', (event, dias) => {
  const cfg = carregarConfig();
  cfg.diasRetencao = Math.max(0, parseInt(dias, 10) || 0);
  salvarConfig(cfg);
  const limpeza = excelEngine.limparAntigosAutomatico(cfg.diasRetencao);
  return { diasRetencao: cfg.diasRetencao, ...limpeza, ...excelEngine.listarArquivosArmazenados() };
});

ipcMain.handle('excluir-armazenamento', (event, caminhoAlvo) => {
  excelEngine.excluirItemArmazenado(caminhoAlvo);
  return excelEngine.listarArquivosArmazenados();
});

// --- MOTOR WHATSAPP & CONTATOS ---
ipcMain.handle('wa-estado', () => whatsappEngine.obterEstado());

ipcMain.handle('wa-iniciar', async () => {
  return await whatsappEngine.iniciarWhatsApp((evento, dados) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('wa-status-atualizado', dados);
    }
  });
});

ipcMain.handle('wa-desconectar', async () => {
  return await whatsappEngine.desconectarWhatsApp();
});

ipcMain.handle('selecionar-pdfs-prontos', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Selecionar PDF(s) Prontos do Computador',
    filters: [{ name: 'Arquivos PDF', extensions: ['pdf'] }],
    properties: ['openFile', 'multiSelections']
  });
  if (res.canceled || !res.filePaths.length) return [];
  return res.filePaths.map(p => ({
    origem: 'manual_pc',
    planilha: 'Anexo Manual do PC',
    nome: path.basename(p, '.pdf'),
    arquivoPdf: path.basename(p),
    caminhoPdf: p,
    legenda: '',
    destinatariosIds: null, // null = todos os contatos ativos (ou array de IDs específicos)
    avulsoPc: true,
    modoGeracao: 'Anexo Manual (PC)'
  }));
});

ipcMain.handle('salvar-contatos', (event, { contatos, mensagemPadrao, enviarMsgInicial }) => {
  const cfg = carregarConfig();
  if (contatos !== undefined) cfg.contatos = contatos;
  if (mensagemPadrao !== undefined) cfg.mensagemPadrao = mensagemPadrao;
  if (enviarMsgInicial !== undefined) cfg.enviarMsgInicial = !!enviarMsgInicial;
  salvarConfig(cfg);
  return cfg;
});

function formatarVariaveisMensagem(modelo, { contato, qtd, nomeRelatorio, nomeArquivo }) {
  if (!modelo) return '';
  const agora = new Date();
  const h = agora.getHours();
  const saudacao = h < 12 ? 'Bom dia' : (h < 18 ? 'Boa tarde' : 'Boa noite');
  const dataHoje = agora.toLocaleDateString('pt-BR');
  const horaAgora = agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const nomeCompleto = (contato?.nome || '').trim();
  const primeiroNome = nomeCompleto.split(/\s+/)[0] || nomeCompleto;

  return String(modelo)
    .replace(/\{saudacao\}/gi, saudacao)
    .replace(/\{nome\}/gi, nomeCompleto)
    .replace(/\{primeiro_nome\}/gi, primeiroNome)
    .replace(/\{data\}/gi, dataHoje)
    .replace(/\{hora\}/gi, horaAgora)
    .replace(/\{qtd\}/gi, String(qtd || 1))
    .replace(/\{relatorio\}/gi, nomeRelatorio || '')
    .replace(/\{arquivo\}/gi, nomeArquivo || '');
}

function filtrarPdfsParaContato(contato, arquivosPdf) {
  return arquivosPdf.filter(pdf => {
    // 1. Anexo incluído manualmente do PC
    if (pdf.origem === 'manual_pc' || pdf.avulsoPc) {
      if (Array.isArray(pdf.destinatariosIds) && pdf.destinatariosIds.length > 0) {
        return pdf.destinatariosIds.includes(contato.id);
      }
      return true;
    }
    // 2. PDF gerado pelo Coruja: verifica se o contato recebe TODOS ou APENAS SELECIONADOS
    if (contato.modoRecebimento === 'selecionados') {
      const permitidos = Array.isArray(contato.presetsPermitidos) ? contato.presetsPermitidos : [];
      return pdf.presetId && permitidos.includes(pdf.presetId);
    }
    return true;
  });
}

async function dispararEnvioLoteWhatsApp(arquivosPdf, resetarFlagCancelamento = false) {
  if (resetarFlagCancelamento) cancelamentoSolicitado = false;

  const cfg = carregarConfig();
  const destinatariosAtivos = (cfg.contatos || []).filter(c => c.ativo);
  const admins = (cfg.contatos || []).filter(c => c.isAdmin);

  if (!destinatariosAtivos.length) {
    throw new Error('Nenhum contato ativo cadastrado na aba WhatsApp.');
  }
  if (!arquivosPdf || !arquivosPdf.length) {
    throw new Error('Nenhum PDF informado para envio.');
  }

  // Monta o plano real de envio respeitando quais relatórios cada contato deve receber
  const planoEnvio = destinatariosAtivos
    .map(contato => ({ contato, pdfs: filtrarPdfsParaContato(contato, arquivosPdf) }))
    .filter(item => item.pdfs.length > 0);

  if (!planoEnvio.length) {
    throw new Error('Nenhum contato ativo está vinculado para receber os relatórios deste lote. Verifique a seleção de relatórios dos contatos.');
  }

  if (whatsappEngine.obterEstado().status !== 'conectado') {
    if (!whatsappEngine.possuiSessaoSalva()) {
      throw new Error('WhatsApp desconectado e sem sessão salva.');
    }
    await whatsappEngine.iniciarWhatsApp();
    for (let t = 0; t < 20; t++) {
      checarCancelamento();
      if (whatsappEngine.obterEstado().status === 'conectado') break;
      await whatsappEngine.aguardar(1000);
    }
    if (whatsappEngine.obterEstado().status !== 'conectado') {
      throw new Error('Não foi possível reconectar ao WhatsApp a tempo.');
    }
  }

  const usarMsgSolta = cfg.enviarMsgInicial !== false && String(cfg.mensagemPadrao || '').trim() !== '';
  const totalEnvios = planoEnvio.reduce((acc, p) => acc + p.pdfs.length, 0);
  let concluidos = 0;
  let entreguesComSucesso = 0;
  const falhas = [];
  const entreguesPorContato = [];
  let foiCancelado = false;

  for (const { contato, pdfs } of planoEnvio) {
    if (cancelamentoSolicitado) { foiCancelado = true; break; }

    if (usarMsgSolta) {
      try {
        enviarProgresso(Math.round((concluidos / totalEnvios) * 95), `Preparando saudação para ${contato.nome}...`);
        const textoInicial = formatarVariaveisMensagem(cfg.mensagemPadrao, {
          contato,
          qtd: pdfs.length
        });
        await whatsappEngine.enviarTexto(contato.numero, textoInicial);
        await whatsappEngine.aguardarHumanizado(1800, 3200);
      } catch (err) {
        falhas.push(`${contato.nome} (Mensagem inicial): ${err.message}`);
      }
    }

    let qtdEntregueContato = 0;
    for (let i = 0; i < pdfs.length; i++) {
      if (cancelamentoSolicitado) { foiCancelado = true; break; }
      const pdf = pdfs[i];
      concluidos++;
      const pct = Math.round((concluidos / totalEnvios) * 95);
      enviarProgresso(pct, `Enviando ${pdf.arquivoPdf} para ${contato.nome} (${concluidos}/${totalEnvios})...`);
      try {
        const legendaFormatada = formatarVariaveisMensagem(pdf.legenda || '', {
          contato,
          qtd: pdfs.length,
          nomeRelatorio: pdf.nome || pdf.arquivoPdf,
          nomeArquivo: pdf.arquivoPdf
        });
        await whatsappEngine.enviarPdf(contato.numero, pdf.caminhoPdf, legendaFormatada);
        entreguesComSucesso++;
        qtdEntregueContato++;
        // Pausa humanizada aleatória (3.8s a 7.2s) para proteção total anti-banimento
        if (concluidos < totalEnvios && !cancelamentoSolicitado) {
          await whatsappEngine.aguardarHumanizado(3800, 7200);
        }
      } catch (err) {
        falhas.push(`${contato.nome} (${pdf.arquivoPdf}): ${err.message}`);
      }
    }

    if (qtdEntregueContato > 0) {
      entreguesPorContato.push(`${contato.nome} (${qtdEntregueContato}/${pdfs.length})`);
    }
    if (foiCancelado) break;
  }

  if (!foiCancelado) {
    for (const adm of admins) {
      try {
        const resumo = falhas.length === 0
          ? `✅ *Coruja - Envio Concluído*\n${entreguesComSucesso} arquivo(s) distribuídos com sucesso (${entreguesPorContato.join(', ')}).`
          : `⚠️ *Coruja - Envio com Avisos*\nEntregues: ${entreguesComSucesso}/${totalEnvios}\nFalhas:\n- ${falhas.join('\n- ')}`;
        await whatsappEngine.enviarTexto(adm.numero, resumo);
      } catch {}
    }
  }

  enviarProgresso(100, foiCancelado ? 'Envio interrompido pelo usuário.' : 'Envios finalizados!');
  return {
    totalEnvios,
    entreguesComSucesso,
    entreguesPorContato,
    cancelado: foiCancelado,
    falhas
  };
}

ipcMain.handle('enviar-lote-whatsapp', async (event, { arquivosPdf }) => {
  return await dispararEnvioLoteWhatsApp(arquivosPdf, true);
});

// --- AGENDADOR AUTOMÁTICO & DESLIGAMENTO SEGURO ---
let rotinaEmExecucao = false;
let ultimaChaveDisparo = '';
let timerDesligamento = null;

function atualizarBloqueioSuspensao(ativo) {
  if (ativo && blockerId === null) {
    blockerId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!ativo && blockerId !== null) {
    if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
    blockerId = null;
  }
}

async function executarRotinaCompletaAutomatica(origem = 'agendador') {
  if (rotinaEmExecucao) throw new Error('Uma rotina já está em andamento.');
  rotinaEmExecucao = true;

  const cfg = carregarConfig();
  const ag = cfg.agendamento || {};
  const enviarWa = ag.enviarWhatsapp !== false;
  const desligar = origem === 'agendador' ? !!ag.desligarApos : !!ag.desligarNoTeste;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('rotina-auto-status', { fase: 'iniciada', origem });
  }

  try {
    const planilhasAtivas = (cfg.arquivos || []).filter(a => a.ativoGlobal !== false && (a.presets || []).some(p => p.selecionado));
    if (!planilhasAtivas.length) {
      throw new Error('Nenhuma planilha ativa possui relatórios selecionados para a rotina.');
    }

    const pastaLote = excelEngine.criarPastaLote();
    const todosGerados = [];
    const usarPrefixo = planilhasAtivas.length > 1;

    for (let i = 0; i < planilhasAtivas.length; i++) {
      const arq = planilhasAtivas[i];
      const selecionados = arq.presets.filter(p => p.selecionado);
      const fatiaIni = 5 + Math.round((i / planilhasAtivas.length) * (enviarWa ? 50 : 90));
      const fatiaFim = 5 + Math.round(((i + 1) / planilhasAtivas.length) * (enviarWa ? 50 : 90));
      const geradosArq = await processarPlanilhaNoLote(arq, selecionados, pastaLote, usarPrefixo, { ini: fatiaIni, fim: fatiaFim });
      todosGerados.push(...geradosArq);
    }

    let resultadoWa = { totalEnvios: 0, falhas: [] };
    if (enviarWa) {
      resultadoWa = await dispararEnvioLoteWhatsApp(todosGerados);
    }

    // Grava histórico da última execução
    const cfgPos = carregarConfig();
    cfgPos.ultimaExecucaoAuto = {
      dataHora: new Date().toLocaleString('pt-BR'),
      origem,
      qtdPdfs: todosGerados.length,
      falhas: resultadoWa.falhas
    };
    salvarConfig(cfgPos);

    const payloadFim = {
      ok: true,
      pastaLote,
      gerados: todosGerados,
      falhas: resultadoWa.falhas,
      ultimaExecucaoAuto: cfgPos.ultimaExecucaoAuto,
      iniciarContagemDesligamento: desligar && resultadoWa.falhas.length === 0
    };

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('rotina-auto-status', { fase: 'concluida', ...payloadFim });
    }

    if (payloadFim.iniciarContagemDesligamento) {
      iniciarContagemDesligamentoWindows(60);
    }

    return payloadFim;
  } catch (err) {
    // Tenta avisar o Admin no WhatsApp se a geração da planilha falhar
    const admins = (cfg.contatos || []).filter(c => c.isAdmin);
    for (const adm of admins) {
      try {
        await whatsappEngine.enviarTexto(adm.numero, `❌ *Coruja - Falha na Rotina Automática*\nErro: ${err.message}`);
      } catch {}
    }

    const cfgErro = carregarConfig();
    cfgErro.ultimaExecucaoAuto = {
      dataHora: new Date().toLocaleString('pt-BR'),
      origem,
      erro: err.message
    };
    salvarConfig(cfgErro);

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('rotina-auto-status', { fase: 'erro', erro: err.message, ultimaExecucaoAuto: cfgErro.ultimaExecucaoAuto });
    }
    throw err;
  } finally {
    rotinaEmExecucao = false;
  }
}

async function iniciarContagemDesligamentoWindows(segundos = 60) {
  clearInterval(timerDesligamento);

  // Segurança: não desliga se o usuário estiver com Excel, Word ou PowerPoint aberto
  const abertos = await verificarProgramasOfficeAbertos();
  if (abertos.length > 0) {
    const aviso = `Desligamento cancelado por segurança: há programas abertos (${abertos.join(', ')}) que podem conter trabalho não salvo.`;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
      mainWindow.flashFrame(true);
      mainWindow.webContents.send('desligamento-bloqueado-seguranca', { motivo: aviso });
    }
    const cfg = carregarConfig();
    for (const adm of (cfg.contatos || []).filter(c => c.isAdmin)) {
      try { await whatsappEngine.enviarTexto(adm.numero, `🛡️ *Coruja - Desligamento Adiado*\n${aviso}`); } catch {}
    }
    return;
  }

  let restante = segundos;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.setAlwaysOnTop(true);
    mainWindow.focus();
    mainWindow.flashFrame(true);
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(false);
    }, 3000);
    mainWindow.webContents.send('desligamento-contagem', { ativo: true, restante });
  }

  timerDesligamento = setInterval(() => {
    restante--;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desligamento-contagem', { ativo: restante > 0, restante });
    }
    if (restante <= 0) {
      clearInterval(timerDesligamento);
      timerDesligamento = null;
      exec('shutdown /s /t 5 /c "Coruja: Rotina concluida. Desligando o computador com seguranca."');
    }
  }, 1000);
}

ipcMain.handle('cancelar-desligamento', () => {
  clearInterval(timerDesligamento);
  timerDesligamento = null;
  exec('shutdown /a', () => {});
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('desligamento-contagem', { ativo: false, restante: 0 });
  }
  return { cancelado: true };
});

ipcMain.handle('salvar-agendamento', (event, agendamento) => {
  const cfg = carregarConfig();
  cfg.agendamento = agendamento;
  salvarConfig(cfg);
  atualizarBloqueioSuspensao(!!agendamento.ativo);
  return cfg;
});

ipcMain.handle('executar-rotina-completa-agora', async () => {
  return await executarRotinaCompletaAutomatica('manual');
});

function iniciarRelogioAgendador() {
  setInterval(() => {
    const cfg = carregarConfig();
    const ag = cfg.agendamento;
    if (!ag || !ag.ativo || rotinaEmExecucao) return;

    const agora = new Date();
    const diaSemana = agora.getDay(); // 0=Dom, 1=Seg ... 6=Sab
    const diasPermitidos = Array.isArray(ag.diasSemana) ? ag.diasSemana : [1, 2, 3, 4, 5];
    if (!diasPermitidos.includes(diaSemana)) return;

    const hh = String(agora.getHours()).padStart(2, '0');
    const mm = String(agora.getMinutes()).padStart(2, '0');
    const horaAtual = `${hh}:${mm}`;
    const chaveHoje = `${agora.toISOString().slice(0, 10)}_${horaAtual}`;

    if (horaAtual === ag.horario && ultimaChaveDisparo !== chaveHoje) {
      ultimaChaveDisparo = chaveHoje;
      executarRotinaCompletaAutomatica('agendador').catch(() => {});
    }
  }, 15000);
}

app.whenReady().then(() => {
  const cfg = carregarConfig();
  excelEngine.limparAntigosAutomatico(cfg.diasRetencao ?? 30);
  atualizarBloqueioSuspensao(!!cfg.agendamento?.ativo);
  criarIconeBandeja();
  criarJanelaPrincipal();
  iniciarRelogioAgendador();

  mainWindow.webContents.on('did-finish-load', () => {
    if (whatsappEngine.possuiSessaoSalva()) {
      whatsappEngine.iniciarWhatsApp((evento, dados) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('wa-status-atualizado', dados);
        }
      });
    }
  });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });