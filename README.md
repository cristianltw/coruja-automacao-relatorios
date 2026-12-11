# Coruja — Automação de Relatórios (LightWay)

Aplicativo desktop para Windows desenvolvido em Electron e Node.js para automatizar a extração de intervalos de planilhas Excel em PDF e o envio programado via WhatsApp.

## Principais Funcionalidades
- Extração Fiel de Excel: Exportação nativa mantendo formatação, bordas e larguras originais (com atualização opcional de Power Query/Fórmulas).
- WhatsApp Integrado: Conexão via QR Code com sessão persistente, mensagens inteligentes personalizáveis ({nome}, {data}, {saudacao}), roteamento de relatórios por contato e proteção anti-banimento.
- Anexos Manuais: Inclusão de PDFs prontos do computador com escolha individual de destinatários.
- Agendador e Segundo Plano: Execução diária automática na bandeja do Windows, inicialização atrasada com o sistema e desligamento seguro.

## Instalação (Usuários)
1. Acesse a aba Releases neste repositório.
2. Baixe o instalador Coruja - LightWay Setup.exe.
3. Execute o instalador (caso o Windows SmartScreen apareça, clique em Mais informações -> Executar assim mesmo).

## Rodar em Modo Desenvolvimento
Execute no terminal: npm install && npm start
