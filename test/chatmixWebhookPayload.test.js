const assert = require('node:assert/strict');
const test = require('node:test');

const {
  chatmixMessageMetadata,
  chatmixChannelVisitorData,
  correlateChatmixWebhookLog,
  requestWebhookUrl,
  sanitizeWebhookValue
} = require('../src/controllers/chatmixWebhookController');
const chatmixWebhookController = require('../src/controllers/chatmixWebhookController');
const prisma = require('../src/database/prisma');

async function withWebhookStore(mocks, callback, webhookSecret) {
  const previousSecret = process.env.CHATMIX_WEBHOOK_SECRET;
  const previousMethods = Object.fromEntries(
    Object.keys(mocks).map((method) => [method, prisma.webhookLog[method]])
  );

  Object.assign(prisma.webhookLog, mocks);
  delete process.env.CHATMIX_WEBHOOK_SECRET;
  if (webhookSecret) {
    process.env.CHATMIX_WEBHOOK_SECRET = webhookSecret;
  }

  try {
    await callback();
  } finally {
    Object.assign(prisma.webhookLog, previousMethods);
    if (previousSecret === undefined) {
      delete process.env.CHATMIX_WEBHOOK_SECRET;
    } else {
      process.env.CHATMIX_WEBHOOK_SECRET = previousSecret;
    }
  }
}

test('extrai tipo de mensagem e resposta de lista do evento WhatsAppMD', () => {
  const payload = {
    body: {
      Tipo: 'message',
      Data: {
        Message: {
          message: JSON.stringify({
            Info: { Type: 'media', MediaType: 'list_response' },
            SingleSelectReply: { SelectedRowId: 'affiliate-row-id' }
          })
        }
      }
    }
  };

  assert.deepEqual(chatmixMessageMetadata(payload), {
    eventType: 'message',
    messageType: 'list_response',
    selectedRowId: 'affiliate-row-id'
  });
});

test('identifica o telefone do canal sem o sufixo do dispositivo WhatsApp', () => {
  const payload = {
    body: {
      Tipo: 'message',
      Data: {
        Metadata: {
          Nome: 'Matheus',
          ContactInfo: {
            sender: '556392619889:54@s.whatsapp.net'
          }
        },
        Message: {
          message: JSON.stringify({
            Info: { Chat: '556392619889@s.whatsapp.net' }
          })
        }
      }
    }
  };

  assert.deepEqual(chatmixChannelVisitorData(payload), {
    visitorName: 'Matheus',
    visitorPhone: '556392619889'
  });
});

test('redige tokens e segredos em qualquer nível do payload arquivado', () => {
  const sanitized = sanitizeWebhookValue({
    Token: 'private-token',
    Data: {
      secret: 'private-secret',
      Message: { text: 'preserved message' }
    }
  });

  assert.deepEqual(sanitized, {
    Token: '[hidden]',
    Data: {
      secret: '[hidden]',
      Message: { text: 'preserved message' }
    }
  });
});

test('normaliza URL recebida respeitando o host e protocolo encaminhados', () => {
  const request = {
    protocol: 'https',
    originalUrl: '/webhooks/chatmix?secret=private-secret',
    get(name) {
      return name === 'x-forwarded-host'
        ? 'hooks.example.net, internal-proxy'
        : 'internal-proxy';
    }
  };

  assert.equal(
    requestWebhookUrl(request),
    'https://hooks.example.net/webhooks/chatmix'
  );
});

test('rota de canal recebe mensagem sem autenticar o segredo configurado', async () => {
  const automationLog = {
    id: 41,
    receivedAt: new Date(),
    provider: 'chatmix',
    attendanceId: '59563253',
    channelName: '15 - TRÁFEGO PAGO NETBOX',
    channelType: 'whatsapp',
    eventStatus: 'received',
    conversionId: null,
    linkId: null,
    visitorName: 'MATHEUS SANTOS MOTA',
    visitorPhone: '556392619889',
    visitorDocument: null,
    ipAddress: null,
    userAgent: null,
    raw: {},
    query: {},
    result: {
      status: 'received',
      webhookRoute: 'automation',
      crmDealId: 77
    }
  };
  const records = new Map([[automationLog.id, automationLog]]);
  const message = JSON.stringify({
    Info: {
      Chat: '556392619889@s.whatsapp.net',
      Type: 'media',
      MediaType: 'list_response'
    },
    SingleSelectReply: { SelectedRowId: 'affiliate-row-id' }
  });
  const request = {
    protocol: 'http',
    originalUrl: '/webhooks/chatmix/canal',
    path: '/webhooks/chatmix/canal',
    body: {
      Tipo: 'message',
      APIType: 'WhatsAppMD',
      Token: 'private-token',
      Data: {
        Metadata: {
          Nome: 'MATHEUS SANTOS MOTA',
          ContactInfo: {
            sender: '556392619889:54@s.whatsapp.net'
          }
        },
        Message: { message }
      }
    },
    query: {},
    headers: { 'user-agent': 'webhook-test' },
    ip: '127.0.0.1',
    get(name) {
      if (name === 'x-forwarded-host') return '';
      if (name === 'host') return 'localhost:3001';
      return this.headers[name.toLowerCase()];
    }
  };
  let responseStatus;
  let responseBody;

  await withWebhookStore(
    {
      create: async ({ data }) => {
        const log = { id: 42, receivedAt: new Date(), ...data };
        records.set(log.id, log);
        return log;
      },
      findMany: async () => [automationLog],
      update: async ({ where, data }) => {
        const updated = { ...records.get(where.id), ...data };
        records.set(updated.id, updated);
        return updated;
      }
    },
    async () => {
      await chatmixWebhookController.receiveChannelEvent(request, {
        status(code) {
          responseStatus = code;
          return this;
        },
        json(body) {
          responseBody = body;
          return this;
        }
      });
    },
    'configured-production-secret'
  );

  assert.equal(responseStatus, 200);
  assert.equal(responseBody.eventType, 'message');
  assert.equal(responseBody.messageType, 'list_response');
  assert.equal(responseBody.attendanceId, '59563253');
  assert.equal(responseBody.crmDealId, 77);
  assert.equal(records.get(42).visitorPhone, '556392619889');
  assert.equal(records.get(42).attendanceId, '59563253');
  assert.equal(records.get(42).eventStatus, 'received');
  assert.equal(records.get(42).raw.Token, '[hidden]');
  assert.equal(records.get(42).result.correlationStatus, 'matched');
  assert.equal(
    records.get(42).result.webhookUrl,
    'http://localhost:3001/webhooks/chatmix/canal'
  );
});

test('rota de automações sem segredo ainda valida attendance_id', async () => {
  let responseStatus;
  let responseBody;
  let savedResult;

  await withWebhookStore(
    {
      create: async ({ data }) => {
        savedResult = data.result;
        return { id: 99 };
      }
    },
    async () => {
      await chatmixWebhookController.receive(
        {
          protocol: 'http',
          path: '/webhooks/chatmix',
          originalUrl: '/webhooks/chatmix',
          body: {},
          query: {},
          headers: {},
          ip: '127.0.0.1',
          get(name) {
            return name === 'host' ? 'localhost:3001' : '';
          }
        },
        {
          status(code) {
            responseStatus = code;
            return this;
          },
          json(body) {
            responseBody = body;
            return this;
          }
        }
      );
    },
    'configured-production-secret'
  );

  assert.equal(responseStatus, 400);
  assert.equal(responseBody.reason, 'CHATMIX_ATTENDANCE_ID_REQUIRED');
  assert.equal(savedResult.webhookRoute, 'automation');
});

test('automação associa mensagens pendentes do mesmo telefone', async () => {
  const now = new Date();
  const channelLog = {
    id: 55,
    receivedAt: now,
    provider: 'chatmix',
    attendanceId: null,
    visitorPhone: '556392619889',
    conversionId: null,
    linkId: null,
    channelName: 'WhatsAppMD',
    channelType: 'message',
    raw: {},
    query: {},
    eventStatus: 'received',
    result: {
      status: 'received',
      webhookRoute: 'channel',
      correlationStatus: 'pending'
    }
  };
  const initialAutomationLog = {
    id: 61,
    receivedAt: now,
    provider: 'chatmix',
    attendanceId: '59563253',
    visitorPhone: '556392619889',
    conversionId: 17,
    linkId: 28,
    channelName: '15 - TRÁFEGO PAGO NETBOX',
    channelType: 'whatsapp',
    raw: {},
    query: {},
    eventStatus: 'received',
    result: {
      status: 'received',
      webhookRoute: 'automation',
      crmDealId: 77
    }
  };
  let updatedChannelLog = channelLog;
  let updatedAutomationLog = initialAutomationLog;

  await withWebhookStore(
    {
      findMany: async () => [channelLog],
      update: async ({ where, data }) => {
        if (where.id === channelLog.id) {
          updatedChannelLog = { ...updatedChannelLog, ...data };
          return updatedChannelLog;
        }

        updatedAutomationLog = { ...updatedAutomationLog, ...data };
        return updatedAutomationLog;
      }
    },
    async () => {
      updatedAutomationLog =
        await correlateChatmixWebhookLog(initialAutomationLog);
    }
  );

  assert.equal(updatedChannelLog.attendanceId, '59563253');
  assert.equal(updatedChannelLog.conversionId, 17);
  assert.equal(updatedChannelLog.linkId, 28);
  assert.equal(
    updatedChannelLog.result.linkedAutomationLogId,
    initialAutomationLog.id
  );
  assert.deepEqual(updatedAutomationLog.result.channelWebhookLogIds, [55]);
  assert.equal(updatedAutomationLog.result.correlationStatus, 'matched');
});
