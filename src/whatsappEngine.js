const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const pino = require('pino');

const { app } = require('electron');
const DADOS_DIR = app ? path.join(app.getPath('userData'), 'dados') : 'C:\\Coruja';
const AUTH_DIR = path.join(DADOS_DIR, 'whatsapp_auth');
const LOG_FILE = path.join(DADOS_DIR, 'whatsapp_debug.log');
const BAILEYS_LOG_FILE = path.join(DADOS_DIR, 'baileys_interno.log');
fs.mkdirSync(AUTH_DIR, { recursive: true });

let baileysMod = null;
let sock = null;
let statusAtual = 'desconectado';
let ultimoQrDataUrl = null;
let numeroConectado = null;
let callbackEvento = null;
let reconectando = false;
const cacheJids = new Map();

async function carregarBaileys() {
  if (!baileysMod) {
    baileysMod = await import('@whiskeysockets/baileys');
  }
  return baileysMod;
}

function gravarLog(titulo, obj) {
  const ts = new Date().toISOString();
  let detalhe = '';
  try {
    if (obj instanceof Error) {
      detalhe = JSON.stringify({
        message: obj.message,
        name: obj.name,
        data: obj.data,
        output: obj.output,
        stack: obj.stack
      }, null, 2);
    } else {
      detalhe = typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2);
    }
  } catch {
    detalhe = String(obj);
  }
  const linha = `\n[${ts}] === ${titulo} ===\n${detalhe}\n`;
  fs.appendFileSync(LOG_FILE, linha, 'utf8');
  console.log(linha);
}

function emitir(evento, dados) {
  if (callbackEvento) callbackEvento(evento, dados);
}

function obterEstado() {
  return {
    status: statusAtual,
    qrDataUrl: ultimoQrDataUrl,
    numeroConectado
  };
}

function possuiSessaoSalva() {
  return fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
}

function gerarCandidatosDigitos(numero) {
  let digitos = String(numero || '').replace(/\D/g, '');
  if (!digitos) throw new Error('Número de telefone inválido.');
  if (digitos.length === 10 || digitos.length === 11) {
    digitos = '55' + digitos;
  }

  const lista = [digitos];
  if (/^55\d{2}9\d{8}$/.test(digitos)) {
    lista.push(digitos.replace(/^(55\d{2})9(\d{8})$/, '$1$2'));
  } else if (/^55\d{2}\d{8}$/.test(digitos)) {
    lista.push(digitos.replace(/^(55\d{2})(\d{8})$/, '$19$2'));
  }
  return { chave: digitos, lista };
}

async function resolverListaJidsParaEnvio(numero) {
  const { jidNormalizedUser } = await carregarBaileys();
  const { chave, lista } = gerarCandidatosDigitos(numero);

  if (cacheJids.has(chave)) {
    return [cacheJids.get(chave)];
  }

  // 1. Verifica se é o próprio número conectado
  const meuJid = sock?.user?.id ? jidNormalizedUser(sock.user.id) : '';
  const meuLid = sock?.user?.lid ? jidNormalizedUser(sock.user.lid) : '';
  const meuNum = meuJid.split('@')[0];
  if (meuNum) {
    const meuSem9 = meuNum.replace(/^(55\d{2})9(\d{8})$/, '$1$2');
    const digSem9 = chave.replace(/^(55\d{2})9(\d{8})$/, '$1$2');
    if (chave === meuNum || digSem9 === meuSem9) {
      const alvosProprios = [meuJid];
      if (meuLid) alvosProprios.push(meuLid);
      return alvosProprios;
    }
  }

  // 2. Consulta onWhatsApp e captura tanto o JID padrão quanto o LID novo (se existir)
  try {
    const resultados = await sock.onWhatsApp(...lista);
    gravarLog(`RESULTADO onWhatsApp (${chave})`, resultados);
    if (Array.isArray(resultados)) {
      const achou = resultados.find(r => r && r.exists && (r.jid || r.lid));
      if (achou) {
        const candidatosValidos = [];
        if (achou.jid) candidatosValidos.push(jidNormalizedUser(achou.jid));
        if (achou.lid) candidatosValidos.push(jidNormalizedUser(achou.lid));
        if (candidatosValidos.length > 0) return candidatosValidos;
      }
    }
  } catch (errUsync) {
    gravarLog(`ERRO em onWhatsApp (${chave})`, errUsync);
  }

  return lista.map(d => jidNormalizedUser(`${d}@s.whatsapp.net`));
}

async function enviarComFallbackJid(numero, montarMensagemFn) {
  if (!sock || statusAtual !== 'conectado') {
    throw new Error('WhatsApp não está conectado.');
  }

  const { chave } = gerarCandidatosDigitos(numero);
  const jids = await resolverListaJidsParaEnvio(numero);
  gravarLog(`JIDs candidatos para ${numero}`, { userConectado: sock?.user, jids });
  let ultimoErro = null;

  for (const jid of jids) {
    try {
      const payload = montarMensagemFn();
      const tipo = payload.document ? `PDF (${payload.fileName}, ${payload.document.length} bytes)` : 'TEXTO';
      try {
        await sock.presenceSubscribe(jid);
        await sock.sendPresenceUpdate('composing', jid);
        await aguardarHumanizado(1100, 2100);
        await sock.sendPresenceUpdate('paused', jid);
      } catch {}
      gravarLog(`TENTANDO sendMessage -> ${jid}`, { tipo });
      const resp = await sock.sendMessage(jid, payload);
      gravarLog(`SUCESSO sendMessage -> ${jid}`, resp?.key || 'ok');
      cacheJids.set(chave, jid);
      return;
    } catch (err) {
      gravarLog(`FALHA sendMessage -> ${jid}`, err);
      ultimoErro = err;
    }
  }

  throw ultimoErro || new Error('Falha ao enviar mensagem.');
}

async function iniciarWhatsApp(onEvento) {
  if (onEvento) callbackEvento = onEvento;
  if (statusAtual === 'conectado' || statusAtual === 'conectando') {
    return obterEstado();
  }

  statusAtual = 'conectando';
  ultimoQrDataUrl = null;
  emitir('status', obterEstado());

  const B = await carregarBaileys();
  const makeWASocket = B.default || B.makeWASocket;
  const {
    useMultiFileAuthState,
    makeCacheableSignalKeyStore,
    DisconnectReason,
    Browsers,
    fetchLatestBaileysVersion
  } = B;

  const logger = pino(
    { level: 'warn' },
    pino.destination({ dest: BAILEYS_LOG_FILE, sync: true })
  );

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  let version;
  try {
    const vInfo = await fetchLatestBaileysVersion();
    version = vInfo.version;
    gravarLog('Versão WA Web obtida', version.join('.'));
  } catch {}

  const socketConfig = {
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger)
    },
    logger,
    printQRInTerminal: false,
    browser: Browsers.ubuntu('Chrome'),
    syncFullHistory: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
    getMessage: async () => undefined
  };

  if (version) socketConfig.version = version;

  sock = makeWASocket(socketConfig);
  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      statusAtual = 'aguardando_qr';
      ultimoQrDataUrl = await QRCode.toDataURL(qr, { width: 260, margin: 2 });
      emitir('status', obterEstado());
    }

    if (connection === 'open') {
      statusAtual = 'conectado';
      ultimoQrDataUrl = null;
      numeroConectado = sock.user?.id ? sock.user.id.split(':')[0].split('@')[0] : 'Conectado';
      reconectando = false;
      cacheJids.clear();
      setTimeout(() => emitir('status', obterEstado()), 800);
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const foiLogout = statusCode === DisconnectReason.loggedOut;

      statusAtual = 'desconectado';
      ultimoQrDataUrl = null;
      numeroConectado = null;
      sock = null;
      emitir('status', obterEstado());

      if (foiLogout) {
        fs.rmSync(AUTH_DIR, { recursive: true, force: true });
        fs.mkdirSync(AUTH_DIR, { recursive: true });
      } else if (!reconectando) {
        reconectando = true;
        setTimeout(() => {
          reconectando = false;
          iniciarWhatsApp();
        }, 3500);
      }
    }
  });

  return obterEstado();
}

async function desconectarWhatsApp() {
  try {
    if (sock) await sock.logout();
  } catch {}
  sock = null;
  statusAtual = 'desconectado';
  ultimoQrDataUrl = null;
  numeroConectado = null;
  cacheJids.clear();
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  emitir('status', obterEstado());
  return obterEstado();
}

async function enviarTexto(numero, texto) {
  await enviarComFallbackJid(numero, () => ({
    text: String(texto)
  }));
}

async function enviarPdf(numero, caminhoPdf, legenda = '') {
  if (!fs.existsSync(caminhoPdf)) {
    throw new Error(`Arquivo PDF não encontrado: ${caminhoPdf}`);
  }
  const buffer = await fs.promises.readFile(caminhoPdf);
  const nomeArquivo = path.basename(caminhoPdf);
  const textoLegenda = legenda && String(legenda).trim() !== '' ? String(legenda).trim() : undefined;

  await enviarComFallbackJid(numero, () => {
    const doc = {
      document: buffer,
      mimetype: 'application/pdf',
      fileName: nomeArquivo
    };
    if (textoLegenda) doc.caption = textoLegenda;
    return doc;
  });
}

function aguardar(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function aguardarHumanizado(minMs = 3500, maxMs = 7200) {
  const sorteado = Math.floor(minMs + Math.random() * (maxMs - minMs));
  return aguardar(sorteado);
}

module.exports = {
  obterEstado,
  possuiSessaoSalva,
  iniciarWhatsApp,
  desconectarWhatsApp,
  enviarTexto,
  enviarPdf,
  aguardar,
  aguardarHumanizado
};