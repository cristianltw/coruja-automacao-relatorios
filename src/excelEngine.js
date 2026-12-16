const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { Worker } = require('worker_threads');

const { app } = require('electron');

const LEGADO_DIR = 'C:\\Coruja';
const DADOS_DIR = app ? path.join(app.getPath('userData'), 'dados') : LEGADO_DIR;
const WORKSPACE_DIR = path.join(DADOS_DIR, 'workspace');
const BACKUPS_DIR = path.join(DADOS_DIR, 'backups');
const PDFS_DIR = path.join(WORKSPACE_DIR, 'pdfs');

fs.mkdirSync(DADOS_DIR, { recursive: true });
fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
fs.mkdirSync(BACKUPS_DIR, { recursive: true });
fs.mkdirSync(PDFS_DIR, { recursive: true });

// Migração automática única de C:\Coruja para a pasta do usuário no Windows
(function migrarDadosLegadosUmaVez() {
  if (DADOS_DIR === LEGADO_DIR) return;
  const marcador = path.join(DADOS_DIR, '.migracao_usuario_ok');
  if (fs.existsSync(marcador)) return;
  try {
    const cfgAntigo = path.join(LEGADO_DIR, 'config.json');
    const cfgNovo = path.join(DADOS_DIR, 'config.json');
    if (fs.existsSync(cfgAntigo) && !fs.existsSync(cfgNovo)) {
      fs.copyFileSync(cfgAntigo, cfgNovo);
    }
    const authAntigo = path.join(LEGADO_DIR, 'whatsapp_auth');
    const authNovo = path.join(DADOS_DIR, 'whatsapp_auth');
    if (fs.existsSync(path.join(authAntigo, 'creds.json')) && !fs.existsSync(path.join(authNovo, 'creds.json'))) {
      fs.cpSync(authAntigo, authNovo, { recursive: true });
    }
    fs.writeFileSync(marcador, new Date().toISOString(), 'utf8');
  } catch (e) {
    console.warn('[Coruja] Aviso ao migrar pasta legada:', e.message);
  }
})();

let workerInstance = null;
let msgSeq = 0;
const pendentesWorker = new Map();

function obterWorker() {
  if (!workerInstance) {
    const workerPath = path.join(__dirname, 'excelWorker.js');
workerInstance = new Worker(workerPath);
    workerInstance.on('message', ({ id, ok, data, error }) => {
      const prom = pendentesWorker.get(id);
      if (!prom) return;
      pendentesWorker.delete(id);
      if (ok) prom.resolve(data);
      else prom.reject(new Error(error));
    });
    workerInstance.on('error', (err) => {
      for (const [, prom] of pendentesWorker) prom.reject(err);
      pendentesWorker.clear();
      workerInstance = null;
    });
  }
  return workerInstance;
}

function chamarWorker(acao, payload) {
  return new Promise((resolve, reject) => {
    const id = ++msgSeq;
    pendentesWorker.set(id, { resolve, reject });
    obterWorker().postMessage({ id, acao, payload });
  });
}

function liberarMemoriaWorker() {
  if (workerInstance) {
    try { workerInstance.terminate(); } catch {}
    workerInstance = null;
    pendentesWorker.clear();
  }
}

function normalizarNomeArquivo(nome) {
  return String(nome || 'Relatorio')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'Relatorio';
}

function verificarPlanilhaAberta(caminhoOriginal) {
  if (!fs.existsSync(caminhoOriginal)) return false;

  try {
    const fd = fs.openSync(caminhoOriginal, 'r+');
    fs.closeSync(fd);
    return false;
  } catch (err) {
    if (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES') {
      const dir = path.dirname(caminhoOriginal);
      const nome = path.basename(caminhoOriginal);
      const trava = path.join(dir, `~$${nome}`);
      if (fs.existsSync(trava)) return true;
      if (err.code === 'EBUSY') return true;
    }
    return false;
  }
}

const ultimoMtimeOriginal = new Map();

async function copiarParaAreaIsolada(caminhoOriginal, criarBackup = true, forcarNovaCopia = false) {
  if (!fs.existsSync(caminhoOriginal)) {
    throw new Error(`Arquivo não encontrado: ${caminhoOriginal}`);
  }
  const stOrig = await fs.promises.stat(caminhoOriginal);
  const nome = path.basename(caminhoOriginal);
  const ext = path.extname(nome);
  const base = normalizarNomeArquivo(path.basename(nome, ext));
  const destinoTrabalho = path.join(WORKSPACE_DIR, `${base}_trabalho${ext}`);

  if (!forcarNovaCopia && fs.existsSync(destinoTrabalho) && ultimoMtimeOriginal.get(caminhoOriginal) === stOrig.mtimeMs) {
    return destinoTrabalho;
  }

  const carimbo = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  if (criarBackup) {
    const destinoBackup = path.join(BACKUPS_DIR, `${base}_backup_${carimbo}${ext}`);
    await fs.promises.copyFile(caminhoOriginal, destinoBackup);
  }

  await fs.promises.copyFile(caminhoOriginal, destinoTrabalho);
  ultimoMtimeOriginal.set(caminhoOriginal, stOrig.mtimeMs);
  return destinoTrabalho;
}

let processoPsAtivo = null;
let pidExcelOcultoAtivo = null;
let operacaoExcelAbortada = false;

function cancelarOperacaoExcelAtiva() {
  operacaoExcelAbortada = true;
  if (processoPsAtivo) {
    try { processoPsAtivo.kill('SIGTERM'); } catch {}
    processoPsAtivo = null;
  }
  if (pidExcelOcultoAtivo) {
    const pid = pidExcelOcultoAtivo;
    pidExcelOcultoAtivo = null;
    try { execFile('taskkill', ['/PID', String(pid), '/F'], () => {}); } catch {}
  }
}

function atualizarCopiaViaExcel(caminhoCopia, timeoutMs = 600000) {
  operacaoExcelAbortada = false;
  return new Promise((resolve, reject) => {
    const ts = Date.now();
    const ps1Path = path.join(WORKSPACE_DIR, `refresh_script_${ts}.ps1`);
    const psScript = `\uFEFF$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win32 -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);'
$excel = $null
$wb = $null
try {
  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $excelPid = 0
  [Win32.Native]::GetWindowThreadProcessId([IntPtr]$excel.Hwnd, [ref]$excelPid) | Out-Null
  if ($excelPid -gt 0) { Write-Output ('EXCEL_PID:' + $excelPid) }

  $wb = $excel.Workbooks.Open('${caminhoCopia.replace(/'/g, "''")}')
  foreach ($conn in $wb.Connections) {
    try {
      if ($conn.OLEDBConnection) { $conn.OLEDBConnection.BackgroundQuery = $false }
      if ($conn.ODBCConnection) { $conn.ODBCConnection.BackgroundQuery = $false }
    } catch {}
  }
  $wb.RefreshAll()
  $excel.CalculateUntilAsyncQueriesDone()
  $wb.Save()
  Write-Output 'OK_REFRESH_SAVE'
} catch {
  Write-Error $_.Exception.Message
  exit 1
} finally {
  if ($wb) { $wb.Close($false) }
  if ($excel) { $excel.Quit() }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`;
    fs.writeFileSync(ps1Path, psScript, 'utf8');
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Path]);
    processoPsAtivo = child;

    const timer = setTimeout(() => cancelarOperacaoExcelAtiva(), timeoutMs);
    let stdoutFull = '';
    let stderrFull = '';

    child.stdout.on('data', (chunk) => {
      const txt = chunk.toString();
      stdoutFull += txt;
      for (const line of txt.split(/\r?\n/)) {
        if (line.startsWith('EXCEL_PID:')) {
          pidExcelOcultoAtivo = Number(line.split(':')[1]) || null;
        }
      }
    });
    child.stderr.on('data', (chunk) => { stderrFull += chunk.toString(); });

    child.on('close', () => {
      clearTimeout(timer);
      processoPsAtivo = null;
      pidExcelOcultoAtivo = null;
      try { if (fs.existsSync(ps1Path)) fs.unlinkSync(ps1Path); } catch {}
      if (operacaoExcelAbortada) {
        return reject(new Error('OPERACAO_CANCELADA'));
      }
      if (!stdoutFull.includes('OK_REFRESH_SAVE')) {
        return reject(new Error(`Falha ao atualizar/salvar no Excel: ${stderrFull || 'Erro desconhecido'}`));
      }
      const stats = fs.statSync(caminhoCopia);
      if (!stats || stats.size === 0) {
        return reject(new Error('A cópia salva ficou vazia ou corrompida.'));
      }
      resolve({ ok: true, tamanho: stats.size, modificadoEm: stats.mtime });
    });
  });
}

function carregarWorkbookCache(caminhoCopia) {
  return chamarWorker('carregar', { caminhoCopia });
}

function lerFatiasLinhas(nomeAba, linhaInicio = 0, qtdLinhas = 45, totalColsRender = 26) {
  return chamarWorker('fatia', { nomeAba, linhaInicio, qtdLinhas, totalColsRender });
}

function obterValoresUnicosColuna(params) {
  return chamarWorker('valores_coluna', params);
}

function compactarFaixasLinhasExcel(numerosLinhas = []) {
  if (!Array.isArray(numerosLinhas) || !numerosLinhas.length) return [];
  const ord = [...new Set(numerosLinhas.map(Number).filter(n => n > 0))].sort((a, b) => a - b);
  const faixas = [];
  let ini = ord[0], fim = ord[0];
  for (let i = 1; i < ord.length; i++) {
    if (ord[i] === fim + 1) {
      fim = ord[i];
    } else {
      faixas.push(`${ini}:${fim}`);
      ini = fim = ord[i];
    }
  }
  faixas.push(`${ini}:${fim}`);
  // Agrupa em lotes de até ~220 caracteres (limite seguro do ws.Range("12:15,18:20") no Excel COM)
  const lotesRange = [];
  let atual = '';
  for (const fx of faixas) {
    if (!atual) atual = fx;
    else if (atual.length + 1 + fx.length <= 220) atual += ',' + fx;
    else { lotesRange.push(atual); atual = fx; }
  }
  if (atual) lotesRange.push(atual);
  return lotesRange;
}

function criarPastaLote() {
  const agora = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const carimbo = `${agora.getFullYear()}-${pad(agora.getMonth() + 1)}-${pad(agora.getDate())}_${pad(agora.getHours())}-${pad(agora.getMinutes())}-${pad(agora.getSeconds())}`;
  const pasta = path.join(PDFS_DIR, `Lote_${carimbo}`);
  fs.mkdirSync(pasta, { recursive: true });
  return pasta;
}

function extrairIntervaloEAuditar(caminhoArquivo, nomeAba, intervalo, expandirLinhas = false, opcoesExtras = {}) {
  return chamarWorker('auditar', {
    caminhoArquivo,
    nomeAba,
    intervalo,
    expandirLinhas,
    temCabecalho: opcoesExtras.temCabecalho !== false,
    forcarColunasMapeadas: opcoesExtras.forcarColunasMapeadas !== false,
    colunasAtivas: opcoesExtras.colunasAtivas || null,
    ancoraDinamica: opcoesExtras.ancoraDinamica || null,
    filtroLinhas: opcoesExtras.filtroLinhas || null
  });
}

function exportarPdfsNativosExcel(caminhoCopia, itensExportacao, onProgress = null) {
  operacaoExcelAbortada = false;
  return new Promise((resolve, reject) => {
    const ts = Date.now();
    const jsonPayloadPath = path.join(WORKSPACE_DIR, `job_pdf_${ts}.json`);
    const ps1Path = path.join(WORKSPACE_DIR, `job_script_${ts}.ps1`);

    const itensLimpos = itensExportacao.map(it => ({
      aba: String(it.aba || ''),
      intervaloFinal: it.intervaloFinal,
      linhaCabecalho: it.linhaCabecalho || 0,
      paisagem: !!it.paisagem,
      colunasOcultarTemp: Array.isArray(it.colunasOcultarTemp) ? it.colunasOcultarTemp : [],
      colunasExibirTemp: Array.isArray(it.colunasExibirTemp) ? it.colunasExibirTemp : [],
      faixasLinhasOcultar: compactarFaixasLinhasExcel(it.linhasOcultarTemp || []),
      faixasLinhasExibir: compactarFaixasLinhasExcel(it.linhasExibirTemp || []),
      arquivoPdf: it.arquivoPdf,
      caminhoPdf: it.caminhoPdf
    }));

    fs.writeFileSync(jsonPayloadPath, JSON.stringify({
      caminhoCopia,
      itens: itensLimpos
    }), 'utf8');

    const psScript = `\uFEFF$ErrorActionPreference = 'Stop'
Add-Type -Namespace Win32 -Name Native -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);'
$payload = Get-Content -Raw -Encoding UTF8 -LiteralPath '${jsonPayloadPath.replace(/'/g, "''")}' | ConvertFrom-Json
$excel = $null
$wb = $null
try {
  Write-Output 'PROGRESS:ABRINDO_EXCEL'
  $excel = New-Object -ComObject Excel.Application
  $excel.Visible = $false
  $excel.DisplayAlerts = $false
  $excelPid = 0
  [Win32.Native]::GetWindowThreadProcessId([IntPtr]$excel.Hwnd, [ref]$excelPid) | Out-Null
  if ($excelPid -gt 0) { Write-Output ('EXCEL_PID:' + $excelPid) }

  $wb = $excel.Workbooks.Open($payload.caminhoCopia)

  $idx = 0
  $tot = @($payload.itens).Count
  foreach ($item in @($payload.itens)) {
    $idx++
    Write-Output ('PROGRESS:ITEM:' + $idx + '/' + $tot + ':' + $item.arquivoPdf)

    # Localiza a aba comparando o nome literal (evita falha em nomes numéricos como "2026" ou com pontos como "TAB.ITENS")
    $ws = $null
    $nomeAlvo = [string]$item.aba
    foreach ($sh in $wb.Worksheets) {
      if ([string]$sh.Name -eq $nomeAlvo) { $ws = $sh; break }
    }
    if ($null -eq $ws) {
      foreach ($sh in $wb.Worksheets) {
        if (([string]$sh.Name).Trim().ToUpper() -eq $nomeAlvo.Trim().ToUpper()) { $ws = $sh; break }
      }
    }
    if ($null -eq $ws) { throw ("Aba nao encontrada no Excel: " + $nomeAlvo) }

    $excel.ScreenUpdating = $false
    $estadoAnteriorCols = @{}

    # 1. Reexibe temporariamente colunas mapeadas que tenham sido ocultadas na planilha original
    if ($null -ne $item.colunasExibirTemp) {
      foreach ($colLetra in @($item.colunasExibirTemp)) {
        $sCol = ([string]$colLetra).Trim()
        if ($sCol.Length -gt 0) {
          $rngCol = $ws.Columns.Item($sCol)
          if (-not $estadoAnteriorCols.ContainsKey($sCol)) {
            $estadoAnteriorCols[$sCol] = [bool]$rngCol.Hidden
          }
          $rngCol.Hidden = $false
          if ([double]$rngCol.ColumnWidth -le 0.2) {
            try { $rngCol.AutoFit() | Out-Null } catch {}
          }
        }
      }
    }

    # 2. Oculta temporariamente colunas desmarcadas via Ctrl+Clique no Coruja
    if ($null -ne $item.colunasOcultarTemp) {
      foreach ($colLetra in @($item.colunasOcultarTemp)) {
        $sCol = ([string]$colLetra).Trim()
        if ($sCol.Length -gt 0) {
          $rngCol = $ws.Columns.Item($sCol)
          if (-not $estadoAnteriorCols.ContainsKey($sCol)) {
            $estadoAnteriorCols[$sCol] = [bool]$rngCol.Hidden
          }
          $rngCol.Hidden = $true
        }
      }
    }

    # 3. Ajusta visibilidade das linhas conforme filtros dinâmicos
    if ($null -ne $item.faixasLinhasExibir) {
      foreach ($fx in @($item.faixasLinhasExibir)) {
        $sFx = ([string]$fx).Trim()
        if ($sFx.Length -gt 0) { $ws.Range($sFx).EntireRow.Hidden = $false }
      }
    }
    if ($null -ne $item.faixasLinhasOcultar) {
      foreach ($fx in @($item.faixasLinhasOcultar)) {
        $sFx = ([string]$fx).Trim()
        if ($sFx.Length -gt 0) { $ws.Range($sFx).EntireRow.Hidden = $true }
      }
    }

    try {
      try { $excel.PrintCommunication = $false } catch {}
      $ws.PageSetup.PrintArea = [string]$item.intervaloFinal
      $ws.PageSetup.PrintTitleColumns = ''
      if ([int]$item.linhaCabecalho -gt 0) {
        $lin = [int]$item.linhaCabecalho
        $ws.PageSetup.PrintTitleRows = '$' + $lin + ':$' + $lin
      } else {
        $ws.PageSetup.PrintTitleRows = ''
      }
      $ws.PageSetup.Zoom = $false
      $ws.PageSetup.FitToPagesWide = 1
      $ws.PageSetup.FitToPagesTall = $false
      $ws.PageSetup.Orientation = if ($item.paisagem) { 2 } else { 1 }
      try { $excel.PrintCommunication = $true } catch {}

      $ws.ExportAsFixedFormat(0, [string]$item.caminhoPdf)
    } finally {
      # Restaura linhas e colunas imediatamente para o próximo relatório do mesmo lote
      if ($null -ne $item.faixasLinhasOcultar) {
        foreach ($fx in @($item.faixasLinhasOcultar)) {
          $sFx = ([string]$fx).Trim()
          if ($sFx.Length -gt 0) { $ws.Range($sFx).EntireRow.Hidden = $false }
        }
      }
      if ($null -ne $item.faixasLinhasExibir) {
        foreach ($fx in @($item.faixasLinhasExibir)) {
          $sFx = ([string]$fx).Trim()
          if ($sFx.Length -gt 0) { $ws.Range($sFx).EntireRow.Hidden = $true }
        }
      }
      foreach ($chave in $estadoAnteriorCols.Keys) {
        $ws.Columns.Item($chave).Hidden = $estadoAnteriorCols[$chave]
      }
      $excel.ScreenUpdating = $true
    }
  }
  Write-Output 'OK_EXPORT_PDF_NATIVO'
} catch {
  Write-Error $_.Exception.Message
  exit 1
} finally {
  if ($wb) { try { $wb.Close($false) } catch {} }
  if ($excel) { try { $excel.Quit() } catch {} }
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`;
    fs.writeFileSync(ps1Path, psScript, 'utf8');

    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Path]);
    processoPsAtivo = child;
    let stdoutFull = '';
    let stderrFull = '';

    child.stdout.on('data', (chunk) => {
      const txt = chunk.toString();
      stdoutFull += txt;
      for (const line of txt.split(/\r?\n/)) {
        if (line.startsWith('EXCEL_PID:')) {
          pidExcelOcultoAtivo = Number(line.split(':')[1]) || null;
        } else if (onProgress && line.startsWith('PROGRESS:ABRINDO_EXCEL')) {
          onProgress({ subPct: 0.25, detalhe: 'Abrindo planilha na instância invisível do Excel...' });
        } else if (onProgress && line.startsWith('PROGRESS:ITEM:')) {
          const partes = line.split(':');
          const [atual, total] = (partes[2] || '1/1').split('/').map(Number);
          const nomePdf = partes[3] || '';
          onProgress({
            subPct: 0.3 + (0.68 * ((atual - 0.5) / Math.max(1, total))),
            detalhe: `Exportando ${nomePdf} (${atual} de ${total}) com largura e formatação originais...`
          });
        }
      }
    });

    child.stderr.on('data', (chunk) => { stderrFull += chunk.toString(); });

    child.on('close', (code) => {
      processoPsAtivo = null;
      pidExcelOcultoAtivo = null;
      try { if (fs.existsSync(jsonPayloadPath)) fs.unlinkSync(jsonPayloadPath); } catch {}
      try { if (fs.existsSync(ps1Path)) fs.unlinkSync(ps1Path); } catch {}
      if (operacaoExcelAbortada) {
        return reject(new Error('OPERACAO_CANCELADA'));
      }
      if (code !== 0 || !stdoutFull.includes('OK_EXPORT_PDF_NATIVO')) {
        return reject(new Error(`Falha na exportação nativa do Excel: ${(stderrFull || '').trim() || 'Erro desconhecido'}`));
      }
      resolve({ ok: true });
    });
  });
}

function gerarHtmlRelatorio(titulo, nomeAba, linhas, temCabecalho = true, repetirCabecalho = true) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const numCols = linhas[0]?.length || 1;

  const maxLens = Array(numCols).fill(4);
  for (const row of linhas) {
    for (let c = 0; c < numCols; c++) {
      const len = String(row[c] || '').trim().length;
      if (len > maxLens[c]) maxLens[c] = Math.min(len, 45);
    }
  }
  const somaPesos = maxLens.reduce((a, b) => a + b, 0) || 1;
  const colgroup = '<colgroup>' + maxLens.map(w => `<col style="width:${((w / somaPesos) * 100).toFixed(2)}%;">`).join('') + '</colgroup>';

  const fontSize = numCols > 12 ? 8 : (numCols > 8 ? 9 : 10.5);
  let theadHtml = '';
  let corpo = linhas;

  if (temCabecalho && linhas.length > 0) {
    const cab = linhas[0];
    corpo = linhas.slice(1);
    theadHtml = `<thead><tr>${cab.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead>`;
  }

  const tbodyHtml = `<tbody>${corpo.map(r => {
    const vazia = r.every(c => String(c || '').trim() === '');
    return vazia
      ? `<tr style="height:18px;"><td colspan="${numCols}" style="border-left:none; border-right:none; background:#fff;">&nbsp;</td></tr>`
      : `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`;
  }).join('')}</tbody>`;

  return `<!DOCTYPE html>
<html lang="pt-BR"><head><meta charset="UTF-8"><style>
  body { font-family: Segoe UI, Arial, sans-serif; margin: 16px; color: #1e293b; }
  h2 { margin: 0 0 4px 0; color: #0f172a; font-size: 16px; }
  .meta { font-size: 10px; color: #64748b; margin-bottom: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: ${fontSize}px; table-layout: auto; }
  thead { display: ${repetirCabecalho ? 'table-header-group' : 'table-row-group'}; }
  tr { page-break-inside: avoid; }
  th { background: #1e3a8a; color: #fff; text-align: left; padding: 6px 7px; border: 1px solid #cbd5e1; overflow-wrap: break-word; }
  td { padding: 5px 7px; border: 1px solid #cbd5e1; overflow-wrap: break-word; }
  tr:nth-child(even) td { background: #f8fafc; }
</style></head><body>
  <h2>${esc(titulo)}</h2>
  <div class="meta">Aba: ${esc(nomeAba)} • Gerado pelo Coruja em ${new Date().toLocaleString('pt-BR')}</div>
  <table>${colgroup}${theadHtml}${tbodyHtml}</table>
</body></html>`;
}

function listarArquivosArmazenados() {
  const lotes = [];
  let totalBytesPdfs = 0;

  if (fs.existsSync(PDFS_DIR)) {
    const entradas = fs.readdirSync(PDFS_DIR, { withFileTypes: true });
    for (const ent of entradas) {
      const fullPath = path.join(PDFS_DIR, ent.name);
      if (ent.isDirectory()) {
        const arqs = fs.readdirSync(fullPath)
          .filter(f => f.toLowerCase().endsWith('.pdf'))
          .map(f => {
            const p = path.join(fullPath, f);
            const st = fs.statSync(p);
            totalBytesPdfs += st.size;
            return { nome: f, caminho: p, tamanho: st.size, dataMs: st.mtimeMs };
          });
        const stDir = fs.statSync(fullPath);
        const bytesLote = arqs.reduce((a, b) => a + b.tamanho, 0);
        lotes.push({
          nomeLote: ent.name,
          caminhoLote: fullPath,
          dataMs: stDir.mtimeMs,
          totalBytes: bytesLote,
          arquivos: arqs
        });
      } else if (ent.name.toLowerCase().endsWith('.pdf')) {
        const st = fs.statSync(fullPath);
        totalBytesPdfs += st.size;
        lotes.push({
          nomeLote: '(Avulso na raiz)',
          caminhoLote: fullPath,
          avulso: true,
          dataMs: st.mtimeMs,
          totalBytes: st.size,
          arquivos: [{ nome: ent.name, caminho: fullPath, tamanho: st.size, dataMs: st.mtimeMs }]
        });
      }
    }
  }

  let totalBytesBackups = 0;
  let qtdBackups = 0;
  if (fs.existsSync(BACKUPS_DIR)) {
    for (const f of fs.readdirSync(BACKUPS_DIR)) {
      const st = fs.statSync(path.join(BACKUPS_DIR, f));
      if (st.isFile()) { totalBytesBackups += st.size; qtdBackups++; }
    }
  }

  lotes.sort((a, b) => b.dataMs - a.dataMs);
  return { lotes, totalBytesPdfs, totalBytesBackups, qtdBackups, backupsDir: BACKUPS_DIR };
}

function excluirItemArmazenado(caminhoAlvo) {
  const resolvido = path.resolve(caminhoAlvo);
  const raizPdfs = path.resolve(PDFS_DIR);
  const raizBackups = path.resolve(BACKUPS_DIR);
  if (!resolvido.startsWith(raizPdfs) && !resolvido.startsWith(raizBackups)) {
    throw new Error('Operação bloqueada: caminho fora da área segura do Coruja.');
  }
  if (resolvido === raizPdfs || resolvido === raizBackups) {
    for (const item of fs.readdirSync(resolvido)) {
      fs.rmSync(path.join(resolvido, item), { recursive: true, force: true });
    }
    return { ok: true };
  }
  if (fs.existsSync(resolvido)) {
    fs.rmSync(resolvido, { recursive: true, force: true });
  }
  return { ok: true };
}

function limparAntigosAutomatico(diasRetencao) {
  const dias = Number(diasRetencao);
  if (!dias || dias <= 0) return { removidos: 0 };
  const limiteMs = Date.now() - (dias * 24 * 60 * 60 * 1000);
  let removidos = 0;

  for (const dirBase of [PDFS_DIR, BACKUPS_DIR]) {
    if (!fs.existsSync(dirBase)) continue;
    for (const nome of fs.readdirSync(dirBase)) {
      const alvo = path.join(dirBase, nome);
      const st = fs.statSync(alvo);
      if (st.mtimeMs < limiteMs) {
        fs.rmSync(alvo, { recursive: true, force: true });
        removidos++;
      }
    }
  }
  return { removidos };
}

module.exports = {
  DADOS_DIR,
  PDFS_DIR,
  BACKUPS_DIR,
  cancelarOperacaoExcelAtiva,
  liberarMemoriaWorker,
  normalizarNomeArquivo,
  verificarPlanilhaAberta,
  copiarParaAreaIsolada,
  atualizarCopiaViaExcel,
  carregarWorkbookCache,
  lerFatiasLinhas,
  obterValoresUnicosColuna,
  criarPastaLote,
  extrairIntervaloEAuditar,
  exportarPdfsNativosExcel,
  gerarHtmlRelatorio,
  listarArquivosArmazenados,
  excluirItemArmazenado,
  limparAntigosAutomatico
};