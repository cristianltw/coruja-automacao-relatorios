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

    else if (acao === 'valores_coluna') {
      if (!workbookCache) throw new Error('Nenhuma planilha carregada na memória.');
      const ws = workbookCache.Sheets[payload.nomeAba];
      if (!ws) throw new Error(`Aba "${payload.nomeAba}" não encontrada.`);

      const ref = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
      const colIdx = Number(payload.colIdx) || 0;
      const rIni = Math.max(0, Number(payload.linhaDadosIni) || 0);
      const rFim = payload.expandirAteFim
        ? ref.e.r
        : Math.min(ref.e.r, Number(payload.linhaFim) || ref.e.r);

      const mapa = new Map();
      let vazios = 0;
      for (let r = rIni; r <= rFim; r++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c: colIdx })];
        const raw = cell ? (cell.w !== undefined ? String(cell.w) : String(cell.v ?? '')).trim() : '';
        if (!raw) {
          vazios++;
          continue;
        }
        const chave = raw.toUpperCase();
        if (!mapa.has(chave)) mapa.set(chave, { valor: raw, qtd: 1 });
        else mapa.get(chave).qtd++;
      }

      const valores = [...mapa.values()]
        .sort((a, b) => a.valor.localeCompare(b.valor, 'pt-BR', { numeric: true }))
        .slice(0, 120);

      parentPort.postMessage({ id, ok: true, data: { valores, vazios } });
    }

    else if (acao === 'auditar') {
      const wb = garantirWorkbook(payload.caminhoArquivo);
      const ws = wb.Sheets[payload.nomeAba];
      if (!ws) throw new Error(`Aba "${payload.nomeAba}" não encontrada.`);

      const rangeOrig = XLSX.utils.decode_range(payload.intervalo.toUpperCase().trim());
      const range = { s: { ...rangeOrig.s }, e: { ...rangeOrig.e } };
      const sheetRef = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : range;
      const maxRowPlanilha = Math.max(sheetRef.e.r, range.e.r);
      const maxColPlanilha = Math.max(sheetRef.e.c, range.e.c);

      const lerTextoCelula = (r, c) => {
        if (r < 0 || c < 0) return '';
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        return cell ? (cell.w !== undefined ? String(cell.w) : String(cell.v ?? '')).trim() : '';
      };

      // Lê número real da célula (direto do Excel ou convertendo formato BR: "R$ -1.250,50", "-20", "(15)")
      const lerNumeroCelula = (r, c) => {
        if (r < 0 || c < 0) return NaN;
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (!cell) return NaN;
        if (typeof cell.v === 'number' && !Number.isNaN(cell.v)) return cell.v;
        return parseNumeroFlex(cell.w !== undefined ? cell.w : cell.v);
      };

      function parseNumeroFlex(val) {
        if (typeof val === 'number') return val;
        let s = String(val ?? '').trim();
        if (!s) return NaN;
        let negativoContabil = false;
        if (/^\(.*\)$/.test(s)) { negativoContabil = true; s = s.slice(1, -1); }
        s = s.replace(/[R$\s%a-zA-Z]/g, '');
        if (!s) return NaN;
        const ultimaVirgula = s.lastIndexOf(',');
        const ultimoPonto = s.lastIndexOf('.');
        if (ultimaVirgula > ultimoPonto) {
          s = s.replace(/\./g, '').replace(',', '.');
        } else if (ultimoPonto > ultimaVirgula && ultimaVirgula !== -1) {
          s = s.replace(/,/g, '');
        }
        const n = Number(s);
        return Number.isNaN(n) ? NaN : (negativoContabil ? -Math.abs(n) : n);
      }

      const normalizarTxt = (s) => String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toUpperCase();

      // 1. Busca Âncora 2D PRIMEIRO (acompanha linhas inseridas acima E colunas inseridas à esquerda/direita!)
      let deltaCol = 0;
      let linhaAncoraEncontrada = -1;
      const anc = payload.ancoraDinamica;

      if (anc && anc.ativo && Array.isArray(anc.paresCabecalho) && anc.paresCabecalho.length > 0) {
        const paresAlvo = anc.paresCabecalho
          .filter(p => p && String(p.texto || '').trim() !== '')
          .map(p => ({
            colIdxOrig: typeof p.colIdx === 'number' ? p.colIdx : XLSX.utils.decode_col(String(p.col || 'A')),
            txtNorm: normalizarTxt(p.texto)
          }));

        if (paresAlvo.length > 0) {
          const minColOrig = Math.min(...paresAlvo.map(p => p.colIdxOrig));
          const maxColOrig = Math.max(...paresAlvo.map(p => p.colIdxOrig));
          const minDelta = -minColOrig;
          const maxDelta = Math.max(0, maxColPlanilha - maxColOrig);

          // Testa deslocamento 0 primeiro (posição original), depois +1, -1, +2, -2...
          const ordemDeltas = [0];
          for (let d = 1; d <= Math.max(Math.abs(minDelta), maxDelta); d++) {
            if (d <= maxDelta) ordemDeltas.push(d);
            if (-d >= minDelta) ordemDeltas.push(-d);
          }

          const ocorrenciaAlvo = Math.max(1, Number(anc.ocorrencia) || 1);
          const minimoAcertos = paresAlvo.length <= 2 ? paresAlvo.length : Math.ceil(paresAlvo.length * 0.75);
          let candidatas = [];

          for (let r = 0; r <= maxRowPlanilha; r++) {
            for (const dCol of ordemDeltas) {
              let acertos = 0;
              for (const par of paresAlvo) {
                if (normalizarTxt(lerTextoCelula(r, par.colIdxOrig + dCol)) === par.txtNorm) {
                  acertos++;
                }
              }
              if (acertos >= minimoAcertos) {
                candidatas.push({ r, dCol, acertos });
                break; // Achou o melhor deslocamento nesta linha
              }
            }
          }

          if (candidatas.length >= ocorrenciaAlvo) {
            const escolhida = candidatas[ocorrenciaAlvo - 1];
            linhaAncoraEncontrada = escolhida.r;
            deltaCol = escolhida.dCol;
          } else {
            const resumoCab = anc.paresCabecalho.slice(0, 3).map(p => `${p.col}="${p.texto}"`).join(', ');
            throw new Error(`Âncora dinâmica não encontrada na aba "${payload.nomeAba}". Verifique se o cabeçalho (${resumoCab}) foi renomeado.`);
          }
        }
      }

      // Aplica deslocamento horizontal (deltaCol) no range e nas colunas salteadas
      range.s.c = Math.max(0, rangeOrig.s.c + deltaCol);
      range.e.c = Math.max(range.s.c, rangeOrig.e.c + deltaCol);

      let setColsPermitidas = null;
      if (Array.isArray(payload.colunasAtivas) && payload.colunasAtivas.length > 0) {
        setColsPermitidas = new Set(
          payload.colunasAtivas.map(letra => Math.max(0, XLSX.utils.decode_col(String(letra).toUpperCase().trim()) + deltaCol))
        );
        const indices = [...setColsPermitidas].sort((a, b) => a - b);
        range.s.c = indices[0];
        range.e.c = indices[indices.length - 1];
      }

      const colsInfo = ws['!cols'] || [];
      const rowsInfo = ws['!rows'] || [];
      const forcarColunasMapeadas = payload.forcarColunasMapeadas !== false;

      const colunasOcultarTemp = [];
      const colunasExibirTemp = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const permitida = !setColsPermitidas || setColsPermitidas.has(c);
        if (!permitida) {
          colunasOcultarTemp.push(XLSX.utils.encode_col(c));
        } else if (forcarColunasMapeadas) {
          const meta = colsInfo[c];
          const isHidden = meta && (meta.hidden || meta.wpx === 0 || meta.wch === 0);
          if (isHidden) {
            colunasExibirTemp.push(XLSX.utils.encode_col(c));
          }
        }
      }

      const colsVerificacao = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        if (!setColsPermitidas || setColsPermitidas.has(c)) colsVerificacao.push(c);
      }

      // 2. Define linha inicial e linha final (suportando múltiplos blocos com linhas em branco no meio)
      let linhaFinal = range.e.r;
      if (linhaAncoraEncontrada !== -1) {
        range.s.r = linhaAncoraEncontrada;

        if (anc.modoFim === 'fixa') {
          const altura = Math.max(1, Number(anc.qtdLinhasFixas) || (rangeOrig.e.r - rangeOrig.s.r + 1));
          linhaFinal = Math.min(maxRowPlanilha, linhaAncoraEncontrada + altura - 1);
        } else if (anc.modoFim === 'palavra') {
          const termoFim = normalizarTxt(anc.palavraFim || 'TOTAL');
          let achouFim = -1;
          for (let r = linhaAncoraEncontrada + 1; r <= maxRowPlanilha; r++) {
            const temPalavra = colsVerificacao.some(c => normalizarTxt(lerTextoCelula(r, c)).includes(termoFim));
            if (temPalavra) { achouFim = r; break; }
          }
          linhaFinal = achouFim !== -1 ? achouFim : maxRowPlanilha;
        } else if (anc.modoFim === 'ultima_aba') {
          // Vai até a última linha realmente preenchida nas colunas selecionadas (mantendo blocos separados por linhas em branco)
          let ultimaPreenchida = linhaAncoraEncontrada;
          for (let r = maxRowPlanilha; r > linhaAncoraEncontrada; r--) {
            if (colsVerificacao.some(c => lerTextoCelula(r, c) !== '')) {
              ultimaPreenchida = r;
              break;
            }
          }
          linhaFinal = ultimaPreenchida;
        } else if (anc.modoFim === 'tolerar_vazias') {
          const maxVazias = Math.max(1, Number(anc.toleranciaLinhasVazias) || 2);
          let ultimaPreenchida = linhaAncoraEncontrada;
          let vaziasSeguidas = 0;
          for (let r = linhaAncoraEncontrada + 1; r <= maxRowPlanilha; r++) {
            const preenchida = colsVerificacao.some(c => lerTextoCelula(r, c) !== '');
            if (preenchida) {
              ultimaPreenchida = r;
              vaziasSeguidas = 0;
            } else {
              vaziasSeguidas++;
              if (vaziasSeguidas > maxVazias) break;
            }
          }
          linhaFinal = ultimaPreenchida;
        } else {
          // Modo 'vazia': para na 1ª linha totalmente em branco nas colunas verificadas
          let ultimaPreenchida = linhaAncoraEncontrada;
          for (let r = linhaAncoraEncontrada + 1; r <= maxRowPlanilha; r++) {
            const preenchida = colsVerificacao.some(c => lerTextoCelula(r, c) !== '');
            if (!preenchida) break;
            ultimaPreenchida = r;
          }
          linhaFinal = ultimaPreenchida;
        }
        range.e.r = linhaFinal;
      } else if (payload.expandirLinhas) {
        // Sem âncora, "Expandir até o fim" vai até a última linha preenchida das colunas selecionadas (incluindo blocos após linhas vazias)
        let ultimaPreenchida = range.s.r;
        for (let r = maxRowPlanilha; r >= range.s.r; r--) {
          if (colsVerificacao.some(c => lerTextoCelula(r, c) !== '')) {
            ultimaPreenchida = r;
            break;
          }
        }
        linhaFinal = Math.max(range.e.r, ultimaPreenchida);
        range.e.r = linhaFinal;
      }

      // 3. Filtro Dinâmico de Linhas (Texto + Operadores Matemáticos Inteligentes + Acompanhamento de Coluna)
      const flt = payload.filtroLinhas;
      const filtroAtivo = !!(flt && flt.ativo && Array.isArray(flt.regras) && flt.regras.length > 0);
      const ignorarFiltroSalvo = !!(filtroAtivo && flt.ignorarOcultasOriginais !== false);
      const manterLinhaTotal = !!(filtroAtivo && flt.manterLinhaTotal);
      const temCabecalho = payload.temCabecalho !== false;

      // Resolve a coluna real de cada regra de filtro (acompanha deltaCol ou procura pelo nome do cabeçalho!)
      const resolverColunaRegra = (regra) => {
        const baseIdx = typeof regra.colIdx === 'number'
          ? regra.colIdx
          : XLSX.utils.decode_col(String(regra.col || 'A').toUpperCase().trim());
        const candidatoShift = Math.max(0, baseIdx + deltaCol);

        if (temCabecalho && regra.nomeCabecalhoCol) {
          const alvoCab = normalizarTxt(regra.nomeCabecalhoCol);
          if (normalizarTxt(lerTextoCelula(range.s.r, candidatoShift)) === alvoCab) {
            return candidatoShift;
          }
          for (let c = 0; c <= maxColPlanilha; c++) {
            if (normalizarTxt(lerTextoCelula(range.s.r, c)) === alvoCab) return c;
          }
        }
        return candidatoShift;
      };

      const avaliarRegra = (r, cIdx, regra) => {
        const op = regra.operador || 'em';

        if (op.startsWith('num_')) {
          const num = lerNumeroCelula(r, cIdx);
          if (Number.isNaN(num)) return false;
          const ref1 = parseNumeroFlex((regra.valores || [])[0]);
          const ref2 = parseNumeroFlex((regra.valores || [])[1]);

          if (op === 'num_negativo') return num < 0;
          if (op === 'num_positivo') return num > 0;
          if (op === 'num_zero') return num === 0;
          if (op === 'num_nao_zero') return num !== 0;
          if (Number.isNaN(ref1)) return true;
          if (op === 'num_menor') return num < ref1;
          if (op === 'num_menor_igual') return num <= ref1;
          if (op === 'num_maior') return num > ref1;
          if (op === 'num_maior_igual') return num >= ref1;
          if (op === 'num_entre') {
            if (Number.isNaN(ref2)) return num >= ref1;
            const min = Math.min(ref1, ref2), max = Math.max(ref1, ref2);
            return num >= min && num <= max;
          }
          return true;
        }

        const valNorm = normalizarTxt(lerTextoCelula(r, cIdx));
        if (op === 'nao_vazio') return valNorm !== '';
        if (op === 'vazio') return valNorm === '';

        const alvos = (Array.isArray(regra.valores) ? regra.valores : [])
          .map(normalizarTxt)
          .filter(Boolean);
        if (!alvos.length) return true;

        if (op === 'em') return alvos.includes(valNorm);
        if (op === 'nao_em') return !alvos.includes(valNorm);
        if (op === 'contem') return alvos.some(a => valNorm.includes(a));
        if (op === 'nao_contem') return !alvos.some(a => valNorm.includes(a));
        return true;
      };

      const regrasResolvidas = filtroAtivo
        ? flt.regras.map(reg => ({ ...reg, colIdxEfetivo: resolverColunaRegra(reg) }))
        : [];

      const errosExcel = ['#REF!', '#N/A', '#VALUE!', '#VALOR!', '#DIV/0!', '#NAME?', '#NOME?', '#NUM!', '#NULL!'];
      const errosEncontrados = [];
      const linhas = [];
      const linhasOcultarTemp = [];
      const linhasExibirTemp = [];

      const colsVisiveis = [];
      let larguraOriginalSomadaPx = 0;
      for (let c = range.s.c; c <= range.e.c; c++) {
        if (setColsPermitidas && !setColsPermitidas.has(c)) continue;
        const meta = colsInfo[c];
        const isHidden = meta && (meta.hidden || meta.wpx === 0 || meta.wch === 0);
        if (!isHidden || forcarColunasMapeadas) {
          colsVisiveis.push(c);
          const px = (meta?.wpx && meta.wpx > 0) ? meta.wpx : ((meta?.wch && meta.wch > 0) ? meta.wch * 7.5 : 85);
          larguraOriginalSomadaPx += px;
        }
      }

      // Preserva linhas divisórias em branco entre tabelas quando não há filtro ativo
      let qtdLinhasDadosAprovadas = 0;
      let somaCaracteresLargura = 0;

      for (let r = range.s.r; r <= linhaFinal; r++) {
        const ehLinhaCabecalho = temCabecalho && r === range.s.r;
        const metaRow = rowsInfo[r];
        const ocultaOriginal = !!(metaRow && (metaRow.hidden || metaRow.hpx === 0 || metaRow.hpt === 0));

        if (ocultaOriginal && !ignorarFiltroSalvo && !ehLinhaCabecalho) {
          continue;
        }

        let passouFiltro = true;
        if (filtroAtivo && !ehLinhaCabecalho) {
          let ehRodapeTotal = false;
          if (manterLinhaTotal && r === linhaFinal) {
            for (let c = range.s.c; c <= range.e.c; c++) {
              const t = normalizarTxt(lerTextoCelula(r, c));
              if (t === 'TOTAL' || t.startsWith('TOTAL ') || t === 'SUBTOTAL') {
                ehRodapeTotal = true;
                break;
              }
            }
          }

          if (!ehRodapeTotal) {
            passouFiltro = regrasResolvidas.every(reg => avaliarRegra(r, reg.colIdxEfetivo, reg));
          }
        }

        if (!passouFiltro) {
          linhasOcultarTemp.push(r + 1);
          continue;
        }

        if (ocultaOriginal && ignorarFiltroSalvo) {
          linhasExibirTemp.push(r + 1);
        }

        const linhaAtual = [];
        let somaLinhaChars = 0;
        for (const c of colsVisiveis) {
          const addr = XLSX.utils.encode_cell({ r, c });
          const val = lerTextoCelula(r, c);
          if (errosExcel.some(err => val.toUpperCase().includes(err))) {
            errosEncontrados.push(`${addr}: ${val}`);
          }
          somaLinhaChars += Math.min(35, val.length);
          linhaAtual.push(val);
        }
        if (somaLinhaChars > somaCaracteresLargura) somaCaracteresLargura = somaLinhaChars;

        const temConteudo = linhaAtual.some(v => v !== '');
        if (!filtroAtivo || ehLinhaCabecalho || temConteudo) {
          linhas.push(linhaAtual);
          if (!ehLinhaCabecalho && temConteudo) {
            qtdLinhasDadosAprovadas++;
          }
        } else {
          linhasOcultarTemp.push(r + 1);
        }
      }

      parentPort.postMessage({
        id,
        ok: true,
        data: {
          linhas,
          qtdLinhasDadosAprovadas,
          filtroAtivo,
          acaoSeVazio: filtroAtivo ? (flt.acaoSeVazio || 'pular') : 'gerar',
          totalCols: colsVisiveis.length,
          larguraOriginalSomadaPx,
          somaCaracteresLargura,
          linhaFinal: linhaFinal + 1,
          range,
          colunasOcultarTemp,
          colunasExibirTemp,
          linhasOcultarTemp,
          linhasExibirTemp,
          errosEncontrados
        }
      });
    }
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err.message });
  }
});