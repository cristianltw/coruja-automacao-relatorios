const { app, BrowserWindow, Tray, Menu, nativeImage, powerSaveBlocker, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { exec, execFile } = require('child_process');
const { autoUpdater } = require('electron-updater');
const excelEngine = require('./excelEngine');
const whatsappEngine = require('./whatsappEngine');

const CONFIG_PATH = path.join(excelEngine.DADOS_DIR, 'config.json');
let mainWindow = null;
let trayIcon = null;
let saindoDefinitivamente = false;
let blockerId = null;
let cancelamentoSolicitado = false;
let timerAutoRecolher = null;
let splashWindow = null;

// --- TRAVA DE INSTÂNCIA ÚNICA (EVITA DUPLICIDADE NA BANDEJA E CONFLITO NO WHATSAPP) ---
const obteveTravaUnica = app.requestSingleInstanceLock();

if (!obteveTravaUnica) {
  saindoDefinitivamente = true;
  app.exit(0);
} else {
  app.on('second-instance', () => {
    clearTimeout(timerAutoRecolher);
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.focus();
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
  });
}

function criarImagemIconeBandeja() {
  const icoPath = path.join(__dirname, '..', 'assets', 'icon.ico');
  if (fs.existsSync(icoPath)) {
    return nativeImage.createFromPath(icoPath);
  }
  const pngPath = path.join(__dirname, '..', 'assets', 'logo.png');
  if (fs.existsSync(pngPath)) {
    return nativeImage.createFromPath(pngPath);
  }
  return nativeImage.createEmpty();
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
  const splashWin = splashWindow = new BrowserWindow({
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
    }, 3100);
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

ipcMain.handle('salvar-preset', (event, { arquivoId, preset, presetId }) => {
  const cfg = carregarConfig();
  const arq = cfg.arquivos.find(a => a.id === arquivoId);
  if (!arq) throw new Error('Arquivo não encontrado na configuração.');

  if (presetId) {
    const idx = arq.presets.findIndex(p => p.id === presetId);
    if (idx >= 0) {
      arq.presets[idx] = {
        ...arq.presets[idx],
        ...preset,
        id: presetId
      };
      salvarConfig(cfg);
      return cfg;
    }
  }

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
        forcarColunasMapeadas: preset.forcarColunasMapeadas !== false,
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
    const repetirCab = preset.temCabecalho !== false && preset.repetirCabecalhoPaginas !== false;

    preparados.push({
      preset,
      aba: preset.aba,
      intervaloFinal,
      linhaCabecalho: repetirCab ? linIni : 0,
      repetirCabecalho: repetirCab,
      paisagem,
      colunasOcultarTemp: audit.colunasOcultarTemp || [],
      colunasExibirTemp: audit.colunasExibirTemp || [],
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
      console.warn('[Coruja] Fallback HTML acionado:', errCom.message);
      for (const item of preparados) {
        checarCancelamento();
        const html = excelEngine.gerarHtmlRelatorio(
          item.preset.nome,
          item.aba,
          item.linhas,
          item.preset.temCabecalho !== false,
          item.repetirCabecalho
        );
        const printWin = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
        await printWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
        const pdfBuffer = await printWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4', landscape: item.paisagem });
        printWin.close();
        fs.writeFileSync(item.caminhoPdf, pdfBuffer);
      }
      const resumoErro = String(errCom.message || '').replace(/\s+/g, ' ').slice(0, 75);
      modoGeracao = `Tabela Padrão (Fallback: ${resumoErro})`;
    }
  } else {
    for (let i = 0; i < preparados.length; i++) {
      checarCancelamento();
      const item = preparados[i];
      enviarProgresso(faixaPct.ini + span * (0.4 + 0.55 * (i / preparados.length)), `Renderizando PDF ${item.arquivoPdf}...`);
      const html = excelEngine.gerarHtmlRelatorio(
        item.preset.nome,
        item.aba,
        item.linhas,
        item.preset.temCabecalho !== false,
        item.repetirCabecalho
      );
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
    pdfsDir: excelEngine.PDFS_DIR,
    dadosDir: excelEngine.DADOS_DIR,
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

async function dispararEnvioLoteWhatsApp(arquivosPdf, resetarFlagCancelamento = false, agendamentoId = null) {
  if (resetarFlagCancelamento) cancelamentoSolicitado = false;

  const cfg = carregarConfig();
  const destinatariosAtivos = (cfg.contatos || []).filter(c => {
    if (!c.ativo) return false;
    if (agendamentoId && c.modoAgendamentos === 'selecionados') {
      const permitidos = Array.isArray(c.agendamentosPermitidos) ? c.agendamentosPermitidos : [];
      return permitidos.includes(agendamentoId);
    }
    return true;
  });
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

async function executarRotinaCompletaAutomatica(origem = 'agendador', agendamento = null) {
  if (rotinaEmExecucao) throw new Error('Uma rotina já está em andamento.');
  rotinaEmExecucao = true;

  const cfg = carregarConfig();
  const ag = agendamento || obterAgendamentosConfig(cfg)[0] || cfg.agendamento || {};
  const nomeRotina = ag.nome ? `${origem} • ${ag.nome}` : origem;
  const enviarWa = ag.enviarWhatsapp !== false;
  const desligar = origem === 'agendador' ? !!ag.desligarApos : !!ag.desligarNoTeste;

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('rotina-auto-status', { fase: 'iniciada', origem: nomeRotina });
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
      resultadoWa = await dispararEnvioLoteWhatsApp(todosGerados, false, ag.id || null);
    }

    // Grava histórico da última execução
    const cfgPos = carregarConfig();
    cfgPos.ultimaExecucaoAuto = {
      dataHora: new Date().toLocaleString('pt-BR'),
      origem: nomeRotina,
      qtdPdfs: todosGerados.length,
      falhas: resultadoWa.falhas
    };
    salvarConfig(cfgPos);

    // Só aciona desligamento se não houver outra rotina aguardando na fila
    const temMaisNaFila = filaRotinas.length > 0;
    const payloadFim = {
      ok: true,
      pastaLote,
      gerados: todosGerados,
      falhas: resultadoWa.falhas,
      ultimaExecucaoAuto: cfgPos.ultimaExecucaoAuto,
      iniciarContagemDesligamento: desligar && resultadoWa.falhas.length === 0 && !temMaisNaFila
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

ipcMain.handle('salvar-agendamento', (event, dados) => {
  const cfg = carregarConfig();
  const lista = Array.isArray(dados) ? dados : [dados];
  cfg.agendamentos = lista;
  cfg.agendamento = lista[0] || { ativo: false, horario: '17:30', diasSemana: [1, 2, 3, 4, 5], enviarWhatsapp: true, desligarApos: false };
  salvarConfig(cfg);
  atualizarBloqueioSuspensao(lista.some(a => a && a.ativo));
  return cfg;
});

ipcMain.handle('executar-rotina-completa-agora', async (event, agendamentoId = null) => {
  const cfg = carregarConfig();
  const agAlvo = agendamentoId
    ? obterAgendamentosConfig(cfg).find(a => a.id === agendamentoId) || null
    : null;
  return await executarRotinaCompletaAutomatica('manual', agAlvo);
});

const filaRotinas = [];
const chavesDisparadas = new Set();
let processandoFila = false;

function obterAgendamentosConfig(cfg) {
  if (Array.isArray(cfg.agendamentos)) return cfg.agendamentos;
  if (cfg.agendamento) {
    return [{
      id: 'ag_padrao',
      nome: 'Rotina Principal',
      ...cfg.agendamento
    }];
  }
  return [];
}

function enfileirarRotinaAutomatica(origem, agendamento = null) {
  const jaNaFila = agendamento?.id && filaRotinas.some(item => item.agendamento?.id === agendamento.id);
  if (jaNaFila) return;

  filaRotinas.push({ origem, agendamento });
  if (!processandoFila) {
    processarFilaRotinas().catch(() => {});
  }
}

async function processarFilaRotinas() {
  if (processandoFila) return;
  processandoFila = true;
  try {
    while (filaRotinas.length > 0) {
      const item = filaRotinas.shift();
      while (rotinaEmExecucao) {
        await new Promise(r => setTimeout(r, 1000));
      }
      await executarRotinaCompletaAutomatica(item.origem, item.agendamento);
    }
  } finally {
    processandoFila = false;
  }
}

function iniciarRelogioAgendador() {
  setInterval(() => {
    const cfg = carregarConfig();
    const listaAg = obterAgendamentosConfig(cfg);
    if (!listaAg.length) return;

    const agora = new Date();
    const diaSemana = agora.getDay(); // 0=Dom, 1=Seg ... 6=Sab
    const hh = String(agora.getHours()).padStart(2, '0');
    const mm = String(agora.getMinutes()).padStart(2, '0');
    const horaAtual = `${hh}:${mm}`;
    const dataHoje = agora.toISOString().slice(0, 10);

    // Limpa chaves de dias anteriores para não crescer na memória
    for (const ch of chavesDisparadas) {
      if (!ch.includes(dataHoje)) chavesDisparadas.delete(ch);
    }

    for (const ag of listaAg) {
      if (!ag || !ag.ativo) continue;
      const diasPermitidos = Array.isArray(ag.diasSemana) ? ag.diasSemana : [1, 2, 3, 4, 5];
      if (!diasPermitidos.includes(diaSemana)) continue;

      const chave = `${ag.id}_${dataHoje}_${horaAtual}`;
      if (horaAtual === ag.horario && !chavesDisparadas.has(chave)) {
        chavesDisparadas.add(chave);
        enfileirarRotinaAutomatica('agendador', ag);
      }
    }
  }, 15000);
}

if (obteveTravaUnica) app.whenReady().then(() => {
  const cfg = carregarConfig();
  excelEngine.limparAntigosAutomatico(cfg.diasRetencao ?? 30);
  atualizarBloqueioSuspensao(obterAgendamentosConfig(cfg).some(a => a.ativo));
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

    // Checa atualizações silenciosamente após 8s (apenas na versão instalada)
    if (app.isPackaged) {
      setTimeout(() => {
        ultimaVerificacaoManual = false;
        autoUpdater.checkForUpdates().catch(() => {});
      }, 8000);
    }
  });
});

// --- AUTO-UPDATER (GITHUB RELEASES COM PERMISSÃO DO USUÁRIO) ---
let ultimaVerificacaoManual = false;
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = true;

function enviarStatusAtualizacao(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('atualizacao-status', payload);
  }
}

autoUpdater.on('checking-for-update', () => {
  enviarStatusAtualizacao({ fase: 'verificando', manual: ultimaVerificacaoManual });
});

autoUpdater.on('update-available', (info) => {
  enviarStatusAtualizacao({
    fase: 'disponivel',
    versao: info.version,
    manual: ultimaVerificacaoManual
  });
});

autoUpdater.on('update-not-available', (info) => {
  enviarStatusAtualizacao({
    fase: 'atualizado',
    versao: info?.version || app.getVersion(),
    manual: ultimaVerificacaoManual
  });
});

autoUpdater.on('download-progress', (prog) => {
  enviarStatusAtualizacao({
    fase: 'baixando',
    pct: Math.round(prog.percent || 0)
  });
});

autoUpdater.on('update-downloaded', (info) => {
  enviarStatusAtualizacao({
    fase: 'pronta',
    versao: info.version
  });
});

autoUpdater.on('error', (err) => {
  enviarStatusAtualizacao({
    fase: 'erro',
    erro: err?.message || 'Erro ao consultar atualizações.',
    manual: ultimaVerificacaoManual
  });
});

ipcMain.handle('obter-versao-app', () => ({
  versao: app.getVersion(),
  empacotado: app.isPackaged
}));

ipcMain.handle('verificar-atualizacao', async () => {
  if (!app.isPackaged) {
    return { ok: false, modoDev: true, versao: app.getVersion() };
  }
  ultimaVerificacaoManual = true;
  await autoUpdater.checkForUpdates();
  return { ok: true };
});

ipcMain.handle('baixar-atualizacao', async () => {
  await autoUpdater.downloadUpdate();
  return { ok: true };
});

ipcMain.handle('instalar-atualizacao', () => {
  saindoDefinitivamente = true;
  autoUpdater.quitAndInstall(false, true);
  return { ok: true };
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });