# Webhooks Chatmix

O Chatmix deve enviar os dois fluxos para rotas diferentes do backend:

| Fluxo | Rota | Conteúdo esperado |
| --- | --- | --- |
| Automação de atendimento | `POST /webhooks/chatmix` | `attendance_id`, `client_data`, `channel_data` e os dados da automação, como `data.Afiliado` |
| Mensagens gerais do canal | `POST /webhooks/chatmix/canal` | Eventos de mensagem do canal, incluindo o envelope `Tipo` e `Data.Message` usado pelo Chatmix |

Em produção, configure estas URLs no Chatmix:

- Automação: `https://afiliadobackend.apphuka.cloud/webhooks/chatmix`
- Canal: `https://afiliadobackend.apphuka.cloud/webhooks/chatmix/canal`

## Acesso dos webhooks

As duas rotas de recebimento são públicas e não exigem cabeçalho de autenticação. O Chatmix pode enviar os payloads diretamente para as URLs acima. A consulta do histórico em `GET /webhooks/chatmix/logs` continua protegida pelo login do sistema.

## Payloads e correlação

A rota de automação requer `attendance_id`. Se ele estiver ausente, responde `400` com `CHATMIX_ATTENDANCE_ID_REQUIRED`; esse fluxo é o responsável pelo processamento do atendimento, pelos dados do afiliado e pelos vínculos com o CRM.

A rota `/webhooks/chatmix/canal` não requer `attendance_id`. Ela armazena os eventos gerais do canal, identifica o remetente e extrai metadados da mensagem, incluindo tipo de mensagem e identificador de resposta de lista quando fornecido pelo Chatmix.

Quando os dois fluxos contêm o mesmo telefone, o backend normaliza o número e tenta correlacionar registros recebidos em uma janela de 15 minutos. Se houver um único atendimento compatível, os logs do canal recebem o vínculo com esse atendimento e seus dados reconhecidos. Se houver mais de um atendimento possível, a correlação fica marcada como ambígua e não é associada automaticamente. Eventos do canal que chegam antes da automação ficam pendentes para correlação posterior.

Os dois destinos são registrados na tela **Configurações → Webhooks**, em guias separadas por URL de destino. Os logs históricos que foram recebidos antes de o backend armazenar a URL continuam agrupados pela URL legada configurada como fallback na interface.

Esta integração não exige migração de banco de dados: os dados de correlação e a URL são guardados no resultado JSON dos registros de webhook existentes.
