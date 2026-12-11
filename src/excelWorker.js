const { parentPort } = require('worker_threads');
const fs = require('fs');
const XLSX = require('xlsx');

let workbookCache = null;
let caminhoCache = '';
let mtimeCache = 0;

function garantirWorkbook(caminhoArquivo) {
  const st = fs.statSync(caminhoArquivo);
  if (!workbookCache || caminhoCache !== caminhoArquivo || st.mtimeMs !== mtimeCache) {
    workbookCache = XLSX.readFile(caminhoArquivo, {
      cellDates: true,
      cellStyles: true, // Necessário para ler !cols (largura e colunas ocultas) e !rows
      cellHTML: false
    });
    caminhoCache = caminhoArquivo;
    mtimeCache = st.mtimeMs;
  }
  return workbookCache;
}

function extrairMetaColunas(ws, maxCols) {
  const colsInfo = ws['!cols'] || [];
  const ocultas = [];
  const largurasPx = {};
  for (let c = 0; c < maxCols; c++) {
    const meta = colsInfo[c];
    if (meta) {
      if (meta.hidden || meta.wpx === 0 || meta.wch === 0) ocultas.push(c);
      if (meta.wpx) largurasPx[c] = Math.max(45, Math.min(360, Math.round(meta.wpx)));
      else if (meta.wch) largurasPx[c] = Math.max(45, Math.min(360, Math.round(meta.wch * 7.5)));
    }
  }
  return { ocultas, largurasPx };
}

function extrairLinhasOcultas(ws, rStart, rEnd) {
  const rowsInfo = ws['!rows'] || [];
  const ocultas = [];
  for (let r = rStart; r < rEnd; r++) {
    const meta = rowsInfo[r];
    if (meta && (meta.hidden || meta.hpx === 0 || meta.hpt === 0)) ocultas.push(r);
  }
  return ocultas;
}

parentPort.on('message', async (msg) => {
  const { id, acao, payload } = msg;
  try {
    if (acao === 'carregar') {
      const wb = garantirWorkbook(payload.caminhoCopia);
      const dimensoes = {};
      for (const nomeAba of wb.SheetNames) {
        const ws = wb.Sheets[nomeAba];
        const ref = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
        const totalCols = ref.e.c + 1;
        const metaCols = extrairMetaColunas(ws, Math.max(26, totalCols));
        dimensoes[nomeAba] = {
          totalLinhas: ref.e.r + 1,
          totalCols,
          qtdColsOcultas: metaCols.ocultas.length
        };
      }
      parentPort.postMessage({ id, ok: true, data: { sheetNames: wb.SheetNames, dimensoes } });
    }

    else if (acao === 'fatia') {
      if (!workbookCache) throw new Error('Nenhuma planilha carregada na memória.');
      const ws = workbookCache.Sheets[payload.nomeAba];
      if (!ws) throw new Error(`Aba "${payload.nomeAba}" não encontrada.`);

      const ref = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
      const totalLinhas = ref.e.r + 1;
      const totalCols = ref.e.c + 1;
      const cols = Math.max(payload.totalColsRender || 26, totalCols);
      const rStart = Math.max(0, Number(payload.linhaInicio) || 0);
      const qtdLinhas = payload.qtdLinhas || 40;

      const { ocultas: colsOcultas, largurasPx } = extrairMetaColunas(ws, cols);
      const linhasOcultas = extrairLinhasOcultas(ws, rStart, rStart + qtdLinhas);
      const matriz = [];

      for (let r = rStart; r < rStart + qtdLinhas; r++) {
        const linha = [];
        for (let c = 0; c < cols; c++) {
          const addr = XLSX.utils.encode_cell({ r, c });
          const cell = ws[addr];
          const val = cell ? (cell.w !== undefined ? String(cell.w) : String(cell.v ?? '')) : '';
          linha.push(val);
        }
        matriz.push(linha);
      }

      parentPort.postMessage({
        id,
        ok: true,
        data: { totalLinhas, totalCols, colsRender: cols, linhaInicio: rStart, colsOcultas, linhasOcultas, largurasPx, matriz }
      });
    }

    else if (acao === 'auditar') {
      const wb = garantirWorkbook(payload.caminhoArquivo);
      const ws = wb.Sheets[payload.nomeAba];
      if (!ws) throw new Error(`Aba "${payload.nomeAba}" não encontrada.`);

      const range = XLSX.utils.decode_range(payload.intervalo.toUpperCase().trim());
      const sheetRef = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : range;
      const linhaFinal = payload.expandirLinhas ? Math.max(range.e.r, sheetRef.e.r) : range.e.r;

      const colsInfo = ws['!cols'] || [];
      const rowsInfo = ws['!rows'] || [];
      const errosExcel = ['#REF!', '#N/A', '#VALUE!', '#VALOR!', '#DIV/0!', '#NAME?', '#NOME?', '#NUM!', '#NULL!'];
      const errosEncontrados = [];
      const linhas = [];

      // Considera apenas colunas visíveis para cálculo de orientação e fallback HTML
      const colsVisiveis = [];
      let larguraOriginalSomadaPx = 0;
      for (let c = range.s.c; c <= range.e.c; c++) {
        const meta = colsInfo[c];
        const isHidden = meta && (meta.hidden || meta.wpx === 0 || meta.wch === 0);
        if (!isHidden) {
          colsVisiveis.push(c);
          const px = meta?.wpx ? meta.wpx : (meta?.wch ? meta.wch * 7.5 : 80);
          larguraOriginalSomadaPx += px;
        }
      }

      for (let r = range.s.r; r <= linhaFinal; r++) {
        const metaRow = rowsInfo[r];
        if (metaRow && (metaRow.hidden || metaRow.hpx === 0 || metaRow.hpt === 0)) continue;

        const linhaAtual = [];
        for (const c of colsVisiveis) {
          const addr = XLSX.utils.encode_cell({ r, c });
          const cell = ws[addr];
          const val = cell ? (cell.w !== undefined ? String(cell.w) : String(cell.v ?? '')) : '';
          if (errosExcel.some(err => val.toUpperCase().includes(err))) {
            errosEncontrados.push(`${addr}: ${val}`);
          }
          linhaAtual.push(val);
        }
        if (!payload.expandirLinhas || linhaAtual.some(v => v.trim() !== '')) {
          linhas.push(linhaAtual);
        }
      }

      parentPort.postMessage({
        id,
        ok: true,
        data: {
          linhas,
          totalCols: colsVisiveis.length,
          larguraOriginalSomadaPx,
          linhaFinal: linhaFinal + 1,
          range,
          errosEncontrados
        }
      });
    }
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err.message });
  }
});