// Central de Ajuda Contextual Detalhada — Coruja (LightWay)
// Cada seção é exibida na gaveta lateral conforme a página (e etapa) ativa.
// Caso deseje vincular vídeos (ex: NotebookLM, Drive ou YouTube), basta incluir
// um bloco <a href="URL" target="_blank">Assistir vídeo explicativo</a> dentro do html.

(function () {
  const ESTILO_AJUDA = `
    <style>
      .ajuda-intro {
        font-size: 12.5px;
        color: var(--text-muted);
        margin-bottom: 12px;
        line-height: 1.5;
      }
      .ajuda-topico {
        border: 1px solid var(--border);
        border-radius: 9px;
        background: var(--bg-surface);
        margin-bottom: 10px;
        overflow: hidden;
      }
      .ajuda-topico > summary {
        list-style: none;
        cursor: pointer;
        padding: 10px 13px;
        font-weight: 700;
        font-size: 13px;
        color: var(--text-main);
        background: var(--bg-subtle);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        user-select: none;
      }
      .ajuda-topico > summary::-webkit-details-marker {
        display: none;
      }
      .ajuda-topico > summary::after {
        content: "+";
        font-size: 15px;
        font-weight: 800;
        color: var(--primary);
        flex-shrink: 0;
      }
      .ajuda-topico[open] > summary::after {
        content: "−";
      }
      .ajuda-conteudo-topico {
        padding: 11px 13px;
        font-size: 12.5px;
        line-height: 1.55;
        color: var(--text-secondary);
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .ajuda-conteudo-topico p {
        margin: 0;
      }
      .ajuda-conteudo-topico ul {
        margin: 0;
        padding-left: 18px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .ajuda-exemplo {
        background: var(--bg-subtle);
        border-left: 3px solid var(--primary);
        border-radius: 0 7px 7px 0;
        padding: 8px 11px;
        font-size: 12px;
        color: var(--text-main);
      }
      .ajuda-exemplo strong {
        color: var(--primary);
      }
      .ajuda-atencao {
        background: var(--warning-bg);
        color: var(--warning-text);
        border-radius: 7px;
        padding: 8px 11px;
        font-size: 12px;
      }
      .ajuda-acoes-topo {
        display: flex;
        gap: 6px;
        margin-bottom: 10px;
      }
      .ajuda-conteudo-topico code {
        background: var(--bg-subtle);
        border: 1px solid var(--border);
        padding: 1px 5px;
        border-radius: 4px;
        font-size: 11.5px;
      }
    </style>
  `;

  function renderizarTopicos(topicos) {
    return topicos.map((t, idx) => `
      <details class="ajuda-topico" ${idx < 2 ? 'open' : ''}>
        <summary><span>${t.titulo}</span></summary>
        <div class="ajuda-conteudo-topico">${t.corpo}</div>
      </details>
    `).join('');
  }

  const GUIAS_DETALHADAS = {
    dashboard: {
      titulo: 'Guia Completo: Visão Geral (Início)',
      intro: 'Acompanhe o estado operacional do Coruja em tempo real, dispare rotinas com um clique e acesse os módulos principais.',
      topicos: [
        {
          titulo: '1. Cartões de Resumo no Topo',
          corpo: `
            <p>Os quatro cartões exibem o panorama atual da sua automação e funcionam como atalhos diretos para a respectiva tela:</p>
            <ul>
              <li><strong>Planilhas Ativas:</strong> quantas planilhas vinculadas estão habilitadas para entrar na Rotina Global.</li>
              <li><strong>Relatórios Ativos:</strong> total de relatórios marcados (ligados) dentro das planilhas ativas.</li>
              <li><strong>Contatos Ativos:</strong> número de destinatários ativos que receberão os PDFs no WhatsApp.</li>
              <li><strong>Agendador Diário:</strong> mostra se há horários ativos, quantos são e qual é o próximo horário previsto.</li>
            </ul>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> Se você tem 3 planilhas cadastradas, mas pausou 1 delas na Etapa 1, o cartão mostrará <strong>2</strong> planilhas ativas e contabilizará apenas os relatórios das 2 que estão rodando.</div>
          `
        },
        {
          titulo: '2. Executar Rotina Completa Agora',
          corpo: `
            <p>Executa de uma só vez o fluxo completo: gera os PDFs de todas as planilhas ativas que tiverem relatórios marcados e envia no WhatsApp (respeitando o roteamento de relatórios e de horários de cada contato).</p>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> Antes de sair para uma reunião às 15h, clique em <strong>Executar Rotina Completa Agora</strong> para gerar e enviar os relatórios da tarde sem esperar o horário agendado.</div>
          `
        },
        {
          titulo: '3. Funcionamento em Segundo Plano e Instância Única',
          corpo: `
            <p>Ao clicar no <strong>X</strong> da janela, o Coruja não perde o agendamento: ele recolhe para a bandeja do sistema (ao lado do relógio do Windows) e libera memória extra.</p>
            <p>Se você clicar novamente no ícone do Coruja enquanto ele já estiver aberto ou na bandeja, o sistema traz a janela ativa para a frente em vez de abrir uma segunda cópia duplicada.</p>
            <div class="ajuda-atencao"><strong>Dica:</strong> Para fechar o Coruja de vez (por exemplo, antes de atualizar ou desligar manualmente), clique com o botão direito no ícone da bandeja e escolha <strong>Encerrar Coruja Completamente</strong>.</div>
          `
        }
      ]
    },

    relatorios_etapa1: {
      titulo: 'Guia: Planilhas & Relatórios — Etapa 1 (Planilha & Opções)',
      intro: 'Vincule planilhas Excel, escolha qual arquivo está em foco e defina como o Coruja deve tratar a formatação e a atualização dos dados.',
      topicos: [
        {
          titulo: '1. Biblioteca de Planilhas e Cópia Isolada',
          corpo: `
            <p>Clique em <strong>+ Vincular Nova Planilha</strong> para adicionar arquivos <code>.xlsx</code>, <code>.xlsm</code> ou <code>.xls</code>. Para ativar um arquivo na tela, clique no cartão dele ou use os botões <strong>Mapear</strong> e <strong>Emitir</strong>.</p>
            <div class="ajuda-exemplo"><strong>Segurança total:</strong> O Coruja nunca altera nem salva por cima da sua planilha original. Ele sempre cria uma cópia de trabalho isolada e um backup na pasta do usuário.</div>
          `
        },
        {
          titulo: '2. Formato Original do Excel vs. Tabela Padrão',
          corpo: `
            <p>Quando <strong>Formato Original do Excel</strong> está ligado, o Coruja exporta o PDF usando o próprio motor do Excel na cópia isolada, preservando cores de fundo, bordas, fontes, alinhamentos e larguras de coluna.</p>
            <p>Se desligar essa opção, ele gera um PDF limpo em formato de tabela padrão ajustada à largura da página.</p>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> Em uma planilha de itens com células coloridas, bordas e colunas largas (como <code>TAB.ITENS</code>), mantenha <strong>Formato Original do Excel</strong> ativado para que o PDF saia com a aparência visual da planilha.</div>
          `
        },
        {
          titulo: '3. Incluir na Rotina Global e Atualizar Power Query / Fórmulas',
          corpo: `
            <ul>
              <li><strong>Incluir na Rotina Global:</strong> define se a planilha participa dos disparos agendados e do botão <em>Gerar TODAS as Planilhas Ativas</em>.</li>
              <li><strong>Atualizar Power Query / Fórmulas:</strong> abre a cópia isolada no Excel em segundo plano para atualizar conexões de dados, consultas e fórmulas antes de gerar o PDF.</li>
            </ul>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> Se a planilha puxa dados de uma consulta externa ou Power Query ao abrir, ative <strong>Atualizar Power Query / Fórmulas</strong> para garantir que o PDF saia com os números recalculados.</div>
          `
        }
      ]
    },

    relatorios_etapa2: {
      titulo: 'Guia: Planilhas & Relatórios — Etapa 2 (Prévia & Mapeamento)',
      intro: 'Selecione intervalos na grade, controle colunas e linhas em branco, configure âncoras e filtros e edite relatórios já salvos.',
      topicos: [
        {
          titulo: '1. Selecionar Intervalo e Incluir/Pular Colunas (Ctrl + Clique)',
          corpo: `
            <p>Clique e arraste na grade para definir o intervalo (ou digite diretamente no campo <strong>Intervalo</strong>, como <code>A1:F50</code>, e use <code>Shift + Clique</code> para estender).</p>
            <ul>
              <li><strong>Pular ou incluir colunas no meio do bloco:</strong> clique no cabeçalho da letra da coluna (ex: <code>C</code>) ou segure <code>Ctrl</code> e clique em uma célula da coluna desejada para ligar/desligar aquela coluna sem perder as linhas selecionadas.</li>
              <li><strong>Forçar exibição das colunas mapeadas:</strong> se você mapeou as colunas <code>A</code> até <code>D</code> e, no dia seguinte, alguém ocultar a coluna <code>C</code> na planilha original, essa opção força a exibição da coluna <code>C</code> na cópia temporária para o PDF não sair incompleto.</li>
            </ul>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> Você seleciona <code>A1:F100</code>, mas não quer a coluna <code>C</code> (ex: custo interno) no PDF. Segure <code>Ctrl</code> e clique na coluna <code>C</code> (ela ficará riscada/desmarcada) e salve o relatório.</div>
          `
        },
        {
          titulo: '2. Cabeçalho, Repetição nas Páginas e Tabelas com Linhas em Branco',
          corpo: `
            <ul>
              <li><strong>1ª linha é cabeçalho:</strong> informa que a primeira linha da seleção contém os títulos das colunas (importante para filtros e Âncora 2D).</li>
              <li><strong>Repetir cabeçalho nas págs.:</strong> repete a linha de cabeçalho no topo de cada página do PDF. <em>Desmarque</em> quando o relatório tiver duas tabelas diferentes ou blocos separados no mesmo PDF para o cabeçalho da 1ª tabela não aparecer sobre a 2ª.</li>
              <li><strong>Expandir até o fim:</strong> estende a leitura até a última linha preenchida das colunas selecionadas na aba, preservando linhas divisórias em branco entre blocos.</li>
            </ul>
            <div class="ajuda-exemplo"><strong>Exemplo prático (2 tabelas ou texto extra abaixo):</strong> Se sua tabela vai da linha 1 à 10, tem uma linha em branco na 11 e outra tabela ou observação da linha 12 em diante, ative o <strong>Modo Dinâmico</strong>, escolha <strong>Ir até a última linha preenchida da aba</strong> (ou <strong>Tolerar até X linhas em branco seguidas</strong>) e desmarque <strong>Repetir cabeçalho nas págs.</strong> se a parte de baixo tiver outra estrutura.</div>
          `
        },
        {
          titulo: '3. Modo Dinâmico (Âncora 2D)',
          corpo: `
            <p>Memoriza os títulos da primeira linha do intervalo selecionado. Se novas linhas forem inseridas acima da tabela ou colunas forem deslocadas na planilha, o Coruja reencontra o cabeçalho automaticamente.</p>
            <p>Escolha como o relatório deve encerrar: na <strong>1ª linha vazia</strong>, até o <strong>fim da aba</strong>, <strong>tolerando X linhas vazias</strong>, até uma <strong>palavra de fechamento</strong> (ex: <code>TOTAL</code>) ou com <strong>altura fixa</strong>.</p>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> Toda semana inserem linhas de aviso no topo da aba antes da tabela de pedidos. Com a Âncora 2D ativa no cabeçalho <code>CÓDIGO | DESCRIÇÃO | UNIDADE</code>, o relatório acompanha a tabela para baixo sem precisar remapeá-la.</div>
          `
        },
        {
          titulo: '4. Filtrar Linhas do Relatório',
          corpo: `
            <p>Permite gerar relatórios segmentados a partir da mesma tabela usando regras de texto (<em>É igual a</em>, <em>Contém</em>, <em>Vazio</em>/<em>Não vazio</em>) ou numéricas (<em>Negativos &lt; 0</em>, <em>Positivos &gt; 0</em>, <em>Igual a zero</em>, <em>Maior/Menor que</em>, <em>Entre dois valores</em>).</p>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> Na coluna <code>UNIDADE</code>, crie um relatório marcando apenas <code>KG</code> e <code>LT</code> para enviar à expedição, e outro relatório marcando <code>UN</code> para o almoxarifado.</div>
          `
        },
        {
          titulo: '5. Editar um Relatório Já Mapeado',
          corpo: `
            <p>Clique em <strong>Editar</strong> em qualquer relatório salvo (na Etapa 1 ou na Etapa 3). O Coruja abre a Etapa 2 na aba correspondente, restaura intervalo, colunas, âncora e filtros e muda o botão para <strong>Salvar Alterações</strong>.</p>
            <div class="ajuda-atencao"><strong>Vantagem:</strong> Editar mantém o mesmo ID do relatório, então você não precisa reconfigurar quais contatos do WhatsApp recebem aquele relatório.</div>
          `
        }
      ]
    },

    relatorios_etapa3: {
      titulo: 'Guia: Planilhas & Relatórios — Etapa 3 (Emissão & Envio)',
      intro: 'Gere PDFs avulsos, em lote ou da rotina global, anexe arquivos extras do computador e confira a fila antes do envio.',
      topicos: [
        {
          titulo: '1. Gerar Avulso, Lote da Planilha ou Rotina Global',
          corpo: `
            <ul>
              <li><strong>Gerar Avulso:</strong> gera apenas um relatório específico da lista, mesmo que ele esteja desmarcado no lote.</li>
              <li><strong>Gerar PDFs Desta Planilha:</strong> gera todos os relatórios com a chave ligada na planilha selecionada.</li>
              <li><strong>Gerar TODAS as Planilhas Ativas:</strong> roda a geração de todas as planilhas marcadas para a Rotina Global.</li>
            </ul>
          `
        },
        {
          titulo: '2. Anexar PDF do PC e Conferir a Fila',
          corpo: `
            <p>Use <strong>+ Anexar PDF do PC</strong> para incluir PDFs avulsos do computador na mesma fila de envio. Em cada item da fila você pode visualizar o PDF, escrever uma legenda individual ou escolher para quais contatos ativos aquele anexo manual será enviado.</p>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> Além dos 3 relatórios automáticos da manhã, você anexa um comprovante ou tabela extra do PC e envia tudo junto num único clique em <strong>Enviar Lote no WhatsApp</strong>.</div>
          `
        }
      ]
    },

    whatsapp: {
      titulo: 'Guia Completo: WhatsApp & Contatos',
      intro: 'Conecte o aparelho, personalize a mensagem inicial com variáveis e defina quais relatórios e horários cada contato recebe.',
      topicos: [
        {
          titulo: '1. Conectar e Manter a Sessão Estável',
          corpo: `
            <p>Clique em <strong>Conectar / Gerar QR Code</strong> e escaneie pelo WhatsApp do celular (<em>Aparelhos Conectados → Conectar Aparelho</em>). A sessão fica salva na pasta do seu usuário e reconecta automaticamente ao abrir o Coruja.</p>
            <div class="ajuda-atencao"><strong>Evite conflitos:</strong> Mantenha apenas uma instância do Coruja aberta no computador para não derrubar a sessão ativa.</div>
          `
        },
        {
          titulo: '2. Mensagem de Saudação e Variáveis',
          corpo: `
            <p>Se <strong>Ativar</strong> estiver ligado, o Coruja envia essa mensagem antes dos PDFs de cada contato. Você pode digitar livremente, escolher um modelo pronto ou clicar nos botões de variáveis:</p>
            <ul>
              <li><code>{nome}</code> e <code>{primeiro_nome}</code>: nome completo ou primeiro nome do contato.</li>
              <li><code>{data}</code> e <code>{hora}</code>: data e hora atuais no formato brasileiro.</li>
              <li><code>{saudacao}</code>: <em>Bom dia</em>, <em>Boa tarde</em> ou <em>Boa noite</em> conforme a hora.</li>
              <li><code>{qtd}</code>: quantidade de PDFs que serão enviados àquele contato no lote.</li>
            </ul>
            <div class="ajuda-exemplo"><strong>Exemplo:</strong> <code>{saudacao}, {primeiro_nome}! Seguem os {qtd} relatórios de hoje ({data}).</code> → <em>"Bom dia, Andressa! Seguem os 2 relatórios de hoje (16/12/2026)."</em></div>
          `
        },
        {
          titulo: '3. Roteamento por Relatórios e por Horários/Rotinas',
          corpo: `
            <p>Em cada contato cadastrado, você pode controlar dois filtros independentes quando ele estiver <strong>Ativo</strong>:</p>
            <ul>
              <li><strong>PDFs (Receber Todos / Escolher relatórios...):</strong> define quais relatórios específicos daquelas planilhas esse contato deve receber.</li>
              <li><strong>Rotinas (Todas as agendadas / Escolher horários...):</strong> define em quais programações agendadas o contato será acionado.</li>
              <li><strong>Admin:</strong> recebe avisos de conclusão, falhas ou bloqueio de desligamento automático.</li>
            </ul>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> O contato <em>Compras</em> recebe apenas o relatório <em>Pedidos Pendentes</em> na rotina das <em>08:00</em>, enquanto a <em>Gerência</em> recebe todos os relatórios tanto às <em>08:00</em> quanto às <em>17:30</em>.</div>
          `
        }
      ]
    },

    agendamento: {
      titulo: 'Guia Completo: Agendamento & Automação',
      intro: 'Programe múltiplos horários ao longo do dia com fila segura anti-atropelo e desligamento automático protegido.',
      topicos: [
        {
          titulo: '1. Múltiplas Programações e Fila Anti-Atropelo',
          corpo: `
            <p>Clique em <strong>+ Nova Programação</strong> para adicionar quantos horários quiser (por exemplo, abertura às <code>08:00</code> e fechamento às <code>17:30</code>), com nome próprio, dias da semana, envio pelo WhatsApp e opção de desligar o PC.</p>
            <p>Se uma rotina ainda estiver rodando quando outra atingir o horário (ou se você disparar um teste manual no meio), a nova entra automaticamente na <strong>fila anti-atropelo</strong> e roda assim que a anterior terminar.</p>
            <div class="ajuda-exemplo"><strong>Exemplo prático:</strong> A rotina das <em>17:30</em> tem atualização de Power Query e demora 3 minutos; mesmo que outra programação ou execução ocorra em seguida, elas não disputam o Excel nem o WhatsApp ao mesmo tempo.</div>
          `
        },
        {
          titulo: '2. Testar uma Programação Específica e Desligamento Seguro',
          corpo: `
            <p>Use <strong>Testar Esta</strong> no cartão da programação para simular o disparo respeitando os contatos vinculados àquela rotina específica.</p>
            <p>Quando <strong>Desligar PC após concluir</strong> estiver marcado, o Coruja só inicia a contagem regressiva de 60 segundos quando <strong>não houver mais rotinas na fila</strong> e quando <strong>não houver Excel, Word ou PowerPoint abertos</strong> na tela (evitando perda de trabalho não salvo).</p>
          `
        }
      ]
    },

    config: {
      titulo: 'Guia Completo: Sistema & Armazenamento',
      intro: 'Configure a inicialização automática no Windows, retenção de arquivos gerados e limpeza de espaço em disco.',
      topicos: [
        {
          titulo: '1. Inicializar ao Ligar o Computador',
          corpo: `
            <p>Ao ativar <strong>Iniciar ao ligar o computador</strong>, o Coruja cria uma tarefa de inicialização do usuário aguardando o atraso configurado (em minutos) para que o Windows e o Google Drive/rede carreguem antes. Se não houver interação na janela por 20 segundos após abrir no boot, ele se recolhe para a bandeja.</p>
          `
        },
        {
          titulo: '2. Retenção, Limpeza e Pasta do Usuário',
          corpo: `
            <p>Defina por quantos dias manter os lotes de PDFs e backups temporários (<code>0</code> para nunca excluir automaticamente) ou use os botões para limpar backups e PDFs imediatamente.</p>
            <p>As configurações, a sessão do WhatsApp e os arquivos de trabalho ficam salvos na pasta do seu usuário no Windows (<code>AppData\\Roaming\\coruja-lightway\\dados</code>), com migração automática dos dados antigos de <code>C:\\Coruja</code>.</p>
          `
        }
      ]
    }
  };

  window.obterGuiaAjudaContextual = function (paginaAtual, etapaRelAtual) {
    if (paginaAtual === 'relatorios') {
      if (etapaRelAtual === 2) return GUIAS_DETALHADAS.relatorios_etapa2;
      if (etapaRelAtual === 3) return GUIAS_DETALHADAS.relatorios_etapa3;
      return GUIAS_DETALHADAS.relatorios_etapa1;
    }
    return GUIAS_DETALHADAS[paginaAtual] || GUIAS_DETALHADAS.dashboard;
  };

  window.montarHtmlGuiaAjuda = function (guia) {
    return `
      ${ESTILO_AJUDA}
      <p class="ajuda-intro">${guia.intro || ''}</p>
      <div class="ajuda-acoes-topo">
        <button type="button" class="ghost sm" onclick="alternarTodosTopicosAjuda(true)">Expandir tudo</button>
        <button type="button" class="ghost sm" onclick="alternarTodosTopicosAjuda(false)">Recolher tudo</button>
      </div>
      ${renderizarTopicos(guia.topicos || [])}
    `;
  };

  window.alternarTodosTopicosAjuda = function (abrir) {
    document.querySelectorAll('#helpConteudo details.ajuda-topico').forEach(el => {
      el.open = !!abrir;
    });
  };
})();