const crypto = require('node:crypto');

const prisma = require('../database/prisma');
const {
  ChatmixApiError,
  validateChatmixAttendance
} = require('../services/chatmixApi');
const {
  publishRealtimeEvent
} = require('../utils/realtimeEvents');

const CODE_PATTERN = '[a-f0-9]{8}';
const CHATMIX_EVENT_CORRELATION_WINDOW_MS = 15 * 60 * 1000;

function normalizeKey(key) {
  return String(key || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function safeCompare(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));

  if (left.length !== right.length) {
    return false;
  }

  return crypto.timingSafeEqual(left, right);
}

function extractBearerToken(value) {
  const match = String(value || '').match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function providedSecrets(req) {
  return [
    req.get('x-chatmix-secret'),
    req.get('x-chatmix-token'),
    req.get('x-webhook-secret'),
    req.query.secret,
    extractBearerToken(req.get('authorization'))
  ]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
}

function isAuthorized(req) {
  const expected = String(process.env.CHATMIX_WEBHOOK_SECRET || '').trim();

  if (!expected) {
    return true;
  }

  return providedSecrets(req).some((secret) => safeCompare(secret, expected));
}

function findValuesByKey(value, wantedKeys, results = [], depth = 0) {
  if (!value || depth > 8 || results.length >= 20) {
    return results;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => findValuesByKey(item, wantedKeys, results, depth + 1));
    return results;
  }

  if (typeof value !== 'object') {
    return results;
  }

  Object.entries(value).forEach(([key, item]) => {
    if (wantedKeys.has(normalizeKey(key))) {
      results.push(item);
    }

    findValuesByKey(item, wantedKeys, results, depth + 1);
  });

  return results;
}

function collectStrings(value, results = [], depth = 0) {
  if (results.length >= 200 || depth > 8 || value === null || value === undefined) {
    return results;
  }

  if (typeof value === 'string' || typeof value === 'number') {
    results.push(String(value));
    return results;
  }

  if (Array.isArray(value)) {
    value.forEach((item) => collectStrings(item, results, depth + 1));
    return results;
  }

  if (typeof value === 'object') {
    Object.values(value).forEach((item) => collectStrings(item, results, depth + 1));
  }

  return results;
}

function codeFromText(text, allowLooseMatch = false, allowBareMatch = true) {
  const value = String(text || '').trim();

  if (allowBareMatch && new RegExp(`^${CODE_PATTERN}$`, 'i').test(value)) {
    return value.toLowerCase();
  }

  const patterns = [
    new RegExp(`/r/(${CODE_PATTERN})(?:[/?#\\s]|$)`, 'i'),
    new RegExp(`/links/(${CODE_PATTERN})/whatsapp(?:[/?#\\s]|$)`, 'i'),
    new RegExp(
      `(?:ref|referencia|codigo|divulgacao|afiliado|shortcode|short code)\\D{0,30}(${CODE_PATTERN})`,
      'i'
    )
  ];

  for (const pattern of patterns) {
    const match = value.match(pattern);
    if (match) {
      return match[1].toLowerCase();
    }
  }

  if (allowLooseMatch) {
    const match = value.match(new RegExp(`(?:^|\\W)(${CODE_PATTERN})(?:\\W|$)`, 'i'));
    if (match) {
      return match[1].toLowerCase();
    }
  }

  return null;
}

function extractShortCode(body) {
  const directKeys = new Set([
    'shortcode',
    'ref',
    'referencia',
    'codigo',
    'codigoafiliado',
    'codigodeafiliado',
    'codigodoafiliado',
    'codigodivulgacao',
    'codigodedivulgacao',
    'affiliatecode',
    'linkcode'
  ]);

  const directValues = findValuesByKey(body, directKeys);

  for (const value of directValues) {
    const code = codeFromText(value, true);
    if (code) {
      return code;
    }
  }

  // A primeira mensagem pode trazer o código sozinho ou em qualquer posição.
  // A busca flexível fica restrita a texto para não confundir IDs técnicos.
  const messageValues = findValuesByKey(body, new Set([
    'message', 'mensagem', 'text', 'texto', 'content', 'conteudo'
  ]));

  for (const value of messageValues) {
    const code = codeFromText(value, true);
    if (code) {
      return code;
    }
  }

  for (const value of collectStrings(body)) {
    const code = codeFromText(value, false, false);
    if (code) {
      return code;
    }
  }

  return null;
}

function firstStringByKey(body, keys) {
  const values = findValuesByKey(body, new Set(keys.map(normalizeKey)));

  for (const value of values) {
    if (typeof value === 'string' || typeof value === 'number') {
      const text = String(value).trim();
      if (text) {
        return text.slice(0, 255);
      }
    }
  }

  return null;
}

function isNewAttendanceEvent(eventName) {
  const normalized = normalizeKey(eventName);

  return new Set([
    'attendancestarted',
    'attendancecreated',
    'newattendance',
    'novoatendimento',
    'atendimentonovo',
    'conversationstarted',
    'conversationcreated',
    'ticketcreated'
  ]).has(normalized);
}

function optionalText(value) {
  const text = String(value || '').trim();
  return text ? text.slice(0, 255) : null;
}

function normalizePhone(value) {
  const phone = String(value || '').replace(/\D/g, '');
  return phone || null;
}

function hasIdentifiedContactNumber(value) {
  const phone = normalizePhone(value);

  // Numeros de contato brasileiros costumam ter 10 ou 11 digitos; o
  // prefixo internacional 55 pode elevar o total para 12 ou 13.
  return Boolean(phone && /^\d{10,15}$/.test(phone));
}

function normalizeDocument(value) {
  const document = String(value || '').replace(/\D/g, '');
  return document || null;
}

function chatmixChannelName(payload) {
  return optionalText(payload?.body?.channel_data?.name);
}

function chatmixAttendanceId(payload) {
  const id = payload?.body?.attendance_id;
  return id === undefined || id === null ? null : String(id).trim() || null;
}

function parseChannelMap() {
  const raw = String(process.env.CHATMIX_CHANNEL_LINK_MAP || '').trim();

  if (!raw) {
    return {};
  }

  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    console.warn('CHATMIX_CHANNEL_LINK_MAP invalido. Use JSON: {"Canal":"shortCode"}');
    return {};
  }
}

function shortCodeFromChatmixChannel(payload) {
  const channelName = chatmixChannelName(payload);
  const map = parseChannelMap();
  const mapped = channelName ? map[channelName] : null;

  return codeFromText(mapped, true) ||
    codeFromText(process.env.CHATMIX_DEFAULT_SHORT_CODE, true);
}

function requestPayload(req) {
  return {
    body: req.body || {},
    query: req.query || {}
  };
}

function requestWebhookUrl(req) {
  const forwardedHost = String(req.get('x-forwarded-host') || '')
    .split(',')[0]
    .trim();
  const host = forwardedHost || req.get('host');

  if (!host) {
    return null;
  }

  const protocol = req.protocol === 'https' ? 'https:' : 'http:';
  const requestPath = String(req.originalUrl || req.url || '/webhooks/chatmix')
    .split('?')[0];

  try {
    const url = new URL(requestPath, `${protocol}//${host}`);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
}

function sanitizeWebhookValue(value, key = '') {
  if (/(^|[-_])(token|secret|authorization|password|api[-_]?key)$/i.test(key)) {
    return '[hidden]';
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeWebhookValue(item));
  }

  if (value && typeof value === 'object') {
    return Object.entries(value).reduce((sanitized, [entryKey, entryValue]) => {
      sanitized[entryKey] = sanitizeWebhookValue(entryValue, entryKey);
      return sanitized;
    }, {});
  }

  return value;
}

function parsedChatmixMessage(payload) {
  const message = payload?.body?.Data?.Message;

  if (typeof message?.message === 'string') {
    try {
      return JSON.parse(message.message);
    } catch {
      return null;
    }
  }

  return message?.message && typeof message.message === 'object'
    ? message.message
    : null;
}

function chatmixMessageMetadata(payload) {
  const parsedMessage = parsedChatmixMessage(payload);

  return {
    eventType: optionalText(payload?.body?.Tipo) || 'unknown',
    messageType:
      optionalText(parsedMessage?.Info?.MediaType) ||
      optionalText(parsedMessage?.Info?.Type) ||
      null,
    selectedRowId:
      optionalText(parsedMessage?.SingleSelectReply?.SelectedRowId) || null
  };
}

function chatmixChannelVisitorData(payload) {
  const metadata = payload?.body?.Data?.Metadata || {};
  const contactInfo = metadata.ContactInfo || {};
  const contactIdentity = contactInfo.info || {};
  const message = parsedChatmixMessage(payload);
  const chatAddress =
    message?.Info?.Chat ||
    contactInfo.sender ||
    contactInfo.number ||
    contactIdentity.phone;
  const normalizedAddress = String(chatAddress || '')
    .split('@')[0]
    .split(':')[0];

  return {
    visitorName:
      optionalText(metadata.Nome) ||
      optionalText(contactIdentity.FullName) ||
      optionalText(contactIdentity.PushName),
    visitorPhone: normalizePhone(normalizedAddress)
  };
}

function sanitizedQuery(query) {
  return Object.entries(query || {}).reduce((acc, [key, value]) => {
    if (/secret|token|authorization/i.test(key)) {
      acc[key] = '[hidden]';
      return acc;
    }

    acc[key] = value;
    return acc;
  }, {});
}

function chatmixWebhookEventPayload(payload, result, logId = null) {
  const messageMetadata = chatmixMessageMetadata(payload);

  return {
    id: logId,
    receivedAt: new Date().toISOString(),
    attendanceId:
      chatmixAttendanceId(payload) ||
      optionalText(result?.linkedAttendanceId),
    channel: {
      name:
        optionalText(payload?.body?.channel_data?.name) ||
        optionalText(payload?.body?.APIType) ||
        optionalText(payload?.body?.Data?.Message?.APIType) ||
        'Chatmix',
      type:
        optionalText(payload?.body?.channel_data?.type) ||
        optionalText(payload?.body?.Tipo) ||
        null
    },
    raw: sanitizeWebhookValue(payload.body),
    query: sanitizedQuery(payload.query),
    result: {
      ...result,
      ...messageMetadata
    }
  };
}

function publishUpdatedChatmixWebhookLog(log) {
  publishRealtimeEvent('chatmix-webhook', formatWebhookLog(log));
}

async function updateChatmixWebhookCorrelation(log, result, fields = {}) {
  const updatedLog = await prisma.webhookLog.update({
    where: { id: log.id },
    data: {
      ...fields,
      result
    }
  });

  publishUpdatedChatmixWebhookLog(updatedLog);
  return updatedLog;
}

async function correlateChatmixWebhookLog(log) {
  const result = log.result && typeof log.result === 'object'
    ? log.result
    : {};
  const webhookRoute = result.webhookRoute;
  const visitorPhone = log.visitorPhone;

  if (!visitorPhone || result.status === 'validation_failed') {
    return log;
  }

  const since = new Date(
    new Date(log.receivedAt).getTime() -
      CHATMIX_EVENT_CORRELATION_WINDOW_MS
  );
  const recentLogs = await prisma.webhookLog.findMany({
    where: {
      provider: 'chatmix',
      visitorPhone,
      receivedAt: { gte: since },
      id: { not: log.id }
    },
    orderBy: { receivedAt: 'desc' },
    take: 100
  });
  const automationLogs = recentLogs.filter(
    (candidate) =>
      candidate.attendanceId &&
      candidate.result?.webhookRoute !== 'channel' &&
      candidate.result?.status !== 'validation_failed'
  );
  const attendanceById = new Map(
    automationLogs.map((candidate) => [
      candidate.attendanceId,
      candidate
    ])
  );
  const hasAmbiguousAutomation = automationLogs.some(
    (candidate) => candidate.result?.correlationStatus === 'ambiguous'
  );

  if (webhookRoute === 'channel') {
    if (attendanceById.size > 1 || hasAmbiguousAutomation) {
      return updateChatmixWebhookCorrelation(log, {
        ...result,
        correlationStatus: 'ambiguous',
        possibleAttendanceCount: Math.max(attendanceById.size, 2)
      });
    }

    const automationLog = attendanceById.values().next().value;

    if (!automationLog) {
      return updateChatmixWebhookCorrelation(log, {
        ...result,
        correlationStatus: 'pending'
      });
    }

    const automationResult = {
      ...(automationLog.result || {}),
      channelWebhookLogIds: [
        ...new Set([
          ...(Array.isArray(automationLog.result?.channelWebhookLogIds)
            ? automationLog.result.channelWebhookLogIds
            : []),
          log.id
        ])
      ]
    };
    const linkedLog = await updateChatmixWebhookCorrelation(
      automationLog,
      automationResult
    );

    return updateChatmixWebhookCorrelation(
      log,
      {
        ...result,
        correlationStatus: 'matched',
        linkedAttendanceId: automationLog.attendanceId,
        linkedAutomationLogId: automationLog.id,
        crmDealId: automationResult.crmDealId || null
      },
      {
        attendanceId: automationLog.attendanceId,
        conversionId: automationLog.conversionId,
        linkId: automationLog.linkId
      }
    );
  }

  const channelLogs = recentLogs.filter(
    (candidate) =>
      candidate.result?.webhookRoute === 'channel' &&
      candidate.result?.correlationStatus !== 'ambiguous' &&
      !candidate.attendanceId
  );
  const relatedAttendanceIds = new Set(attendanceById.keys());

  if (log.attendanceId) {
    relatedAttendanceIds.add(log.attendanceId);
  }

  if (relatedAttendanceIds.size > 1 || hasAmbiguousAutomation) {
    await Promise.all(
      channelLogs.map((channelLog) =>
        updateChatmixWebhookCorrelation(channelLog, {
          ...(channelLog.result || {}),
          correlationStatus: 'ambiguous',
          possibleAttendanceCount: Math.max(relatedAttendanceIds.size, 2)
        })
      )
    );

    return updateChatmixWebhookCorrelation(log, {
      ...result,
      correlationStatus: 'ambiguous',
      possibleAttendanceCount: Math.max(relatedAttendanceIds.size, 2)
    });
  }

  if (channelLogs.length === 0) {
    return updateChatmixWebhookCorrelation(log, {
      ...result,
      correlationStatus: 'waiting_for_channel'
    });
  }

  const correlatedChannelLogIds = [];

  for (const channelLog of channelLogs) {
    const channelResult = {
      ...(channelLog.result || {}),
      correlationStatus: 'matched',
      linkedAttendanceId: log.attendanceId,
      linkedAutomationLogId: log.id,
      crmDealId: result.crmDealId || null
    };

    await updateChatmixWebhookCorrelation(
      channelLog,
      channelResult,
      {
        attendanceId: log.attendanceId,
        conversionId: log.conversionId,
        linkId: log.linkId
      }
    );
    correlatedChannelLogIds.push(channelLog.id);
  }

  return updateChatmixWebhookCorrelation(log, {
    ...result,
    correlationStatus: 'matched',
    channelWebhookLogIds: correlatedChannelLogIds
  });
}

async function persistChatmixWebhookEvent(req, payload, result) {
  const eventPayload = chatmixWebhookEventPayload(payload, {
    ...result,
    webhookRoute: result?.webhookRoute ||
      (req.path.endsWith('/canal') ? 'channel' : 'automation'),
    webhookUrl: requestWebhookUrl(req)
  });
  let log = null;

  try {
    log = await prisma.webhookLog.create({
      data: {
        provider: 'chatmix',
        attendanceId: eventPayload.attendanceId,
        channelName: eventPayload.channel.name,
        channelType: eventPayload.channel.type,
        eventStatus: optionalText(result?.status),
        shortCode: optionalText(result?.shortCode),
        conversionId: result?.conversionId || null,
        linkId: result?.linkId || null,
        visitorName: optionalText(result?.visitorName),
        visitorPhone: optionalText(result?.visitorPhone),
        visitorDocument: optionalText(result?.visitorDocument),
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'] || null,
        raw: eventPayload.raw,
        query: eventPayload.query,
        result: eventPayload.result
      }
    });
  } catch (error) {
    if (error?.code === 'P2021') {
      console.warn('Tabela WebhookLog ausente; webhook Chatmix nao foi arquivado.');
    } else {
      console.error('Erro ao salvar log do webhook Chatmix:', error);
    }
  }

  if (log) {
    try {
      log = await correlateChatmixWebhookLog(log);
    } catch (error) {
      console.warn('Erro ao correlacionar eventos Chatmix:', error);
    }
  }

  publishRealtimeEvent(
    'chatmix-webhook',
    log ? formatWebhookLog(log) : eventPayload
  );

  return log;
}

function formatWebhookLog(log) {
  return {
    id: log.id,
    receivedAt: log.receivedAt,
    attendanceId: log.attendanceId,
    channel: {
      name: log.channelName,
      type: log.channelType
    },
    raw: log.raw,
    query: log.query,
    result: log.result
  };
}

function visitorDataFromPayload(payload) {
  return {
    visitorName: optionalText(
      firstStringByKey(payload, [
        'visitorName',
        'name',
        'nome',
        'cliente',
        'customerName',
        'contactName'
      ])
    ),
    visitorPhone: normalizePhone(
      firstStringByKey(payload, [
        'visitorPhone',
        'phone',
        'telefone',
        'celular',
        'whatsapp',
        'number',
        'numero'
      ])
    ),
    visitorDocument: normalizeDocument(
      firstStringByKey(payload, [
        'visitorDocument',
        'document',
        'documento',
        'cpf',
        'cnpj',
        'cpfcnpj',
        'cpfCnpj'
      ])
    ),
    visitorCity: optionalText(
      firstStringByKey(payload, ['visitorCity', 'city', 'cidade'])
    ),
    source: optionalText(
      firstStringByKey(payload, ['source', 'origem', 'channel', 'canal'])
    )
  };
}

function chatmixVisitorData(payload) {
  const body = payload.body || {};
  const data = body.data || {};
  const clientData = body.client_data || {};
  const channelData = body.channel_data || {};

  const genericData = visitorDataFromPayload(payload);

  return {
    visitorName: optionalText(
      data['Nome Cliente'] ||
        data.nomeCliente ||
        data.nome_cliente ||
        data.NOME ||
        data.Nome ||
        data.nome ||
        data.cliente
    ) || optionalText(clientData.name) || genericData.visitorName,
    visitorPhone: normalizePhone(clientData.user) ||
      normalizePhone(clientData.validate?.user) ||
      genericData.visitorPhone,
    visitorDocument: normalizeDocument(
      data.CPF ||
        data.cpf ||
        data.CNPJ ||
        data.cnpj ||
        data.documento ||
        data.document
    ) || genericData.visitorDocument,
    visitorCity: optionalText(data.CIDADE || data.cidade || data.city) ||
      genericData.visitorCity,
    source: optionalText(channelData.name) ||
      optionalText(channelData.type) ||
      genericData.source ||
      'chatmix',
    affiliateName: optionalText(
      data['Afiliado:'] ||
        data.Afiliado ||
        data.afiliado
    )
  };
}

const CRM_FUNNEL_NAME = 'Funil Vendas Chatmix';

async function ensureChatmixCrmPlacement(transaction) {
  const funnel = await transaction.crmFunnel.upsert({
    where: { name: CRM_FUNNEL_NAME },
    update: { isActive: true },
    create: {
      name: CRM_FUNNEL_NAME,
      description: 'Funil principal para atendimentos recebidos do Chatmix.'
    }
  });
  const status = await transaction.crmDealStatus.upsert({
    where: { key: 'new' },
    update: {},
    create: {
      key: 'new',
      name: 'Nova',
      color: '#2563eb',
      isFinal: false
    }
  });
  const source = await transaction.crmLeadSource.upsert({
    where: { name: 'Novo atendimento' },
    update: { type: 'chatmix-attendance' },
    create: { name: 'Novo atendimento', type: 'chatmix-attendance' }
  });
  let stage = await transaction.crmStage.findFirst({
    where: {
      funnelId: funnel.id,
      name: 'Novo contato'
    }
  });

  if (!stage) {
    stage = await transaction.crmStage.findFirst({
      where: { funnelId: funnel.id },
      orderBy: [{ position: 'asc' }, { id: 'asc' }]
    });
  }

  if (!stage) {
    stage = await transaction.crmStage.create({
      data: {
        funnelId: funnel.id,
        name: 'Novo contato',
        position: 1,
        color: '#64748b',
        slaHours: 24
      }
    });
  }

  return { funnel, stage, status, source };
}

async function createOrUpdateCrmDealFromAttendance(
  attendanceId,
  visitorData,
  link = null,
  createIfMissing = false
) {
  if (!attendanceId) {
    return null;
  }

  return prisma.$transaction(async (transaction) => {
    await transaction.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${`chatmix:${attendanceId}`}))
    `;

    const existing = await transaction.crmDeal.findFirst({
      where: { chatmixId: attendanceId }
    });
    const now = new Date();

    if (existing) {
      const shouldReplaceGeneratedName =
        existing.customerName === `Atendimento Chatmix #${attendanceId}`;
      const deal = await transaction.crmDeal.update({
        where: { id: existing.id },
        data: {
          ...(visitorData.visitorName && shouldReplaceGeneratedName
            ? { customerName: visitorData.visitorName }
            : {}),
          ...(visitorData.visitorPhone
            ? { phone: visitorData.visitorPhone }
            : {}),
          ...(visitorData.visitorCity
            ? { city: visitorData.visitorCity }
            : {}),
          ...(visitorData.affiliateName
            ? { owner: visitorData.affiliateName }
            : {}),
          ...(link?.id ? { linkId: link.id } : {}),
          ...(link?.affiliateId ? { affiliateId: link.affiliateId } : {}),
          ...(link?.shortCode ? { trackingCode: link.shortCode } : {}),
          ...(link?.campaign?.name || link?.name
            ? { campaignName: link.campaign?.name || link.name }
            : {}),
          lastInteractionAt: now
        }
      });

      return { deal, created: false };
    }

    if (!createIfMissing) {
      return { deal: null, created: false, ignored: true };
    }

    if (!hasIdentifiedContactNumber(visitorData.visitorPhone)) {
      return {
        deal: null,
        created: false,
        ignored: true,
        reason: 'contact number not identified'
      };
    }

    const placement = await ensureChatmixCrmPlacement(transaction);
    const deal = await transaction.crmDeal.create({
      data: {
        customerName:
          visitorData.visitorName ||
          `Atendimento Chatmix #${attendanceId}`,
        phone: visitorData.visitorPhone,
        city: visitorData.visitorCity,
        owner: visitorData.affiliateName,
        priorityLevel: 'medium',
        notes: `Atendimento ${attendanceId} criado automaticamente pelo webhook do Chatmix.`,
        chatmixId: attendanceId,
        lastInteractionAt: now,
        nextFollowUpAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
        funnelId: placement.funnel.id,
        stageId: placement.stage.id,
        statusId: placement.status.id,
        sourceId: placement.source.id,
        linkId: link?.id || null,
        affiliateId: link?.affiliateId || null,
        trackingCode: link?.shortCode || null,
        campaignName: link?.campaign?.name || link?.name || null
      }
    });

    await transaction.crmDealHistory.create({
      data: {
        dealId: deal.id,
        eventType: 'chatmix_attendance_created',
        message: `Novo atendimento Chatmix recebido (${attendanceId})`,
        metadata: { attendanceId }
      }
    });

    return { deal, created: true };
  });
}

function recentConversionWhere(visitorData, linkId) {
  const or = [];

  if (visitorData.visitorPhone) {
    or.push({
      visitorPhone: visitorData.visitorPhone
    });
  }

  if (visitorData.visitorDocument) {
    or.push({
      visitorDocument: visitorData.visitorDocument
    });
  }

  if (!or.length) {
    return null;
  }

  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);

  return {
    ...(linkId && { linkId }),
    convertedAt: {
      gte: since
    },
    OR: or
  };
}

async function conversionFromAttendance(attendanceId, linkId, visitorData) {
  if (!attendanceId) {
    return null;
  }

  const directConversion = await prisma.conversion.findUnique({
    where: { attendanceId }
  });

  if (directConversion) {
    return directConversion;
  }

  const recentWhere = recentConversionWhere(visitorData, linkId);
  if (recentWhere) {
    const recentConversion = await prisma.conversion.findFirst({
      where: {
        ...recentWhere,
        attendanceId: null
      },
      orderBy: { convertedAt: 'desc' }
    });

    if (recentConversion) {
      return recentConversion;
    }
  }

  try {
    const log = await prisma.webhookLog.findFirst({
      where: {
        provider: 'chatmix',
        attendanceId,
        conversionId: {
          not: null
        },
        ...(linkId && { linkId })
      },
      orderBy: {
        receivedAt: 'desc'
      }
    });

    if (!log?.conversionId) {
      return null;
    }

    const conversion = await prisma.conversion.findUnique({
      where: {
        id: log.conversionId
      }
    });

    if (
      conversion?.visitorDocument &&
      visitorData?.visitorDocument &&
      conversion.visitorDocument !== visitorData.visitorDocument
    ) {
      return null;
    }

    return conversion;
  } catch (error) {
    if (error?.code !== 'P2021') {
      throw error;
    }

    console.warn(
      'Tabela WebhookLog ausente; pulando deduplicacao por attendance_id.'
    );
    return null;
  }

  // Alguns registros antigos foram criados antes de o Chatmix preencher
  // attendanceId. Reaproveite a conversão recente do mesmo contato/link para
  // que o atendimento e a conversão apontem para o mesmo cartão.
  const legacyRecentWhere = recentConversionWhere(visitorData, linkId);
  if (legacyRecentWhere) {
    return prisma.conversion.findFirst({
      where: {
        ...legacyRecentWhere,
        attendanceId: null
      },
      orderBy: { convertedAt: 'desc' }
    });
  }

  return null;
}

async function reconcileAttendanceDeal(conversion, attendanceId, crmAttendance, link) {
  if (!conversion?.id || !crmAttendance?.deal?.id) {
    return;
  }

  const canonicalDealId = crmAttendance.deal.id;
  const duplicates = await prisma.crmDeal.findMany({
    where: {
      archivedAt: null,
      id: { not: canonicalDealId },
      OR: [
        { conversionId: conversion.id },
        { chatmixId: attendanceId }
      ]
    },
    select: { id: true }
  });

  await prisma.$transaction(async (transaction) => {
    if (duplicates.length > 0) {
      await transaction.crmDeal.updateMany({
        where: { id: { in: duplicates.map((deal) => deal.id) } },
        data: {
          // Libera a relação 1:1 antes de vincular o cartão canônico.
          conversionId: null,
          archivedAt: new Date(),
          notes: 'Cartão duplicado arquivado automaticamente na reconciliação Chatmix.'
        }
      });
    }

    await transaction.crmDeal.update({
      where: { id: canonicalDealId },
      data: {
        conversionId: conversion.id,
        linkId: link.id,
        affiliateId: link.affiliateId || null,
        trackingCode: link.shortCode,
        campaignName: link.campaign?.name || link.name || null,
        ...(conversion.visitorName ? { customerName: conversion.visitorName } : {}),
        ...(conversion.visitorPhone ? { phone: conversion.visitorPhone } : {}),
        ...(conversion.visitorCity ? { city: conversion.visitorCity } : {}),
        ...(link.affiliate?.name ? { owner: link.affiliate.name } : {}),
        archivedAt: null
      }
    });
  });
}

class ChatmixWebhookController {
  async listLogs(req, res) {
    try {
      const limit = Math.min(
        Math.max(Number(req.query.limit) || 50, 1),
        200
      );

      const logs = await prisma.webhookLog.findMany({
        where: {
          provider: 'chatmix'
        },
        orderBy: {
          receivedAt: 'desc'
        },
        take: limit
      });

      return res.json(logs.map(formatWebhookLog));
    } catch (error) {
      console.error(error);

      return res.status(500).json({
        error: 'Erro ao listar webhooks Chatmix'
      });
    }
  }

  async receive(req, res) {
    try {
      if (!isAuthorized(req)) {
        return res.status(401).json({
          error: 'Webhook nao autorizado'
        });
      }

      const payload = requestPayload(req);
      const attendanceId = chatmixAttendanceId(payload);

      if (!attendanceId) {
        const result = {
          status: 'validation_failed',
          reason: 'CHATMIX_ATTENDANCE_ID_REQUIRED',
          attendanceId: null
        };

        await persistChatmixWebhookEvent(req, payload, result);

        return res.status(400).json({
          ...result,
          error: 'Esta rota recebe eventos de automação com attendance_id.'
        });
      }

      let apiAttendance;

      try {
        apiAttendance = await validateChatmixAttendance(attendanceId);
      } catch (error) {
        const validationError =
          error instanceof ChatmixApiError
            ? error
            : new ChatmixApiError('Falha ao validar atendimento no Chatmix');

        await persistChatmixWebhookEvent(req, payload, {
          status: 'validation_failed',
          reason: validationError.code,
          attendanceId
        });

        return res.status(validationError.httpStatus).json({
          status: 'validation_failed',
          error: validationError.message,
          code: validationError.code,
          attendanceId
        });
      }

      const webhookVisitorData = chatmixVisitorData(payload);
      const apiVisitorData = visitorDataFromPayload(apiAttendance.data);
      const visitorData = {
        visitorName:
          webhookVisitorData.visitorName || apiVisitorData.visitorName,
        visitorPhone:
          webhookVisitorData.visitorPhone || apiVisitorData.visitorPhone,
        visitorDocument:
          webhookVisitorData.visitorDocument || apiVisitorData.visitorDocument,
        visitorCity:
          webhookVisitorData.visitorCity || apiVisitorData.visitorCity,
        source: webhookVisitorData.source || apiVisitorData.source || 'chatmix',
        affiliateName: webhookVisitorData.affiliateName
      };
      const lookupPayload = {
        ...payload,
        apiAttendance: apiAttendance.data
      };
      const shortCode =
        extractShortCode(lookupPayload) || shortCodeFromChatmixChannel(payload);
      let link = null;

      const eventName = firstStringByKey(payload, [
        'event',
        'eventName',
        'type',
        'status',
        'action',
        'acao'
      ]);

      if (shortCode) {
        link = await prisma.link.findUnique({
          where: {
            shortCode
          },
          include: {
            affiliate: true,
            campaign: true
          }
        });

      }

      const crmAttendance = await createOrUpdateCrmDealFromAttendance(
        attendanceId,
        visitorData,
        link,
        isNewAttendanceEvent(eventName)
      );
      const product = firstStringByKey(payload, [
        'product',
        'produto',
        'campaign',
        'campanha',
        'template',
        'templateName',
        'flow',
        'fluxo'
      ]);
      const destination = firstStringByKey(payload, [
        'phone',
        'telefone',
        'whatsapp',
        'number',
        'numero',
        'destinatario',
        'from',
        'to'
      ]);

      let existingConversion = await conversionFromAttendance(
        attendanceId,
        link?.id,
        visitorData
      );

      if (!link && existingConversion) {
        link = await prisma.link.findUnique({
          where: {
            id: existingConversion.linkId
          },
          include: {
            affiliate: true,
            campaign: true
          }
        });
      }

      if (!link) {
        const status = crmAttendance?.ignored
          ? 'ignored'
          : crmAttendance?.created
            ? 'received'
            : 'updated';
        await persistChatmixWebhookEvent(req, payload, {
          status,
          reason: crmAttendance?.reason || 'link not resolved',
          crmDealId: crmAttendance?.deal?.id || null,
          shortCode,
          affiliateId: link?.affiliateId || null,
          affiliateName: link?.affiliate?.name || null,
          campaignId: link?.campaignId || null,
          campaignName: link?.campaign?.name || null,
          visitorPhone: visitorData.visitorPhone,
          visitorDocument: visitorData.visitorDocument,
          apiValidated: true
        });

        return res.status(crmAttendance?.created ? 201 : 200).json({
          status,
          reason: 'link not resolved',
          attendanceId,
          apiValidated: true,
          crmDealId: crmAttendance?.deal?.id || null,
          shortCode,
          visitorPhone: visitorData.visitorPhone,
          visitorDocument: visitorData.visitorDocument
        });
      }

      const conversionData = {
        type: eventName ? `chatmix:${eventName}` : 'chatmix_webhook',
        product: product || 'Chatmix webhook',
        destination,
        visitorName: visitorData.visitorName,
        visitorPhone: visitorData.visitorPhone,
        visitorDocument: visitorData.visitorDocument,
        visitorCity: visitorData.visitorCity,
        source: visitorData.source || 'chatmix',
        ipAddress: req.ip,
        userAgent: req.headers['user-agent']
      };

      const conversion = existingConversion
        ? await prisma.conversion.update({
            where: {
              id: existingConversion.id
            },
            data: {
              ...conversionData,
              attendanceId,
              linkId: link.id
            }
          })
        : await prisma.conversion.upsert({
            where: { attendanceId },
            update: conversionData,
            create: {
              ...conversionData,
              attendanceId,
              linkId: link.id
            }
          });

      await reconcileAttendanceDeal(
        conversion,
        attendanceId,
        crmAttendance,
        link
      );

      await persistChatmixWebhookEvent(req, payload, {
        status: existingConversion ? 'updated' : 'received',
        conversionId: conversion.id,
        crmDealId: crmAttendance?.deal?.id || null,
        linkId: link.id,
        shortCode: link.shortCode,
        affiliateId: link.affiliateId || null,
        affiliateName: link.affiliate?.name || null,
        campaignId: link.campaignId || null,
        campaignName: link.campaign?.name || null,
        visitorName: conversion.visitorName,
        visitorPhone: conversion.visitorPhone,
        visitorDocument: conversion.visitorDocument,
        apiValidated: true
      });

      publishRealtimeEvent('link-converted', {
        linkId: link.id,
        shortCode: link.shortCode,
        attendanceId,
        conversionId: conversion.id,
        crmDealId: crmAttendance?.deal?.id || null,
        affiliateId: link.affiliateId || null,
        affiliateName: link.affiliate?.name || null,
        product: conversion.product,
        convertedAt: conversion.convertedAt
      });

      return res.status(existingConversion ? 200 : 201).json({
        status: existingConversion ? 'updated' : 'received',
        attendanceId,
        apiValidated: true,
        conversionId: conversion.id,
        linkId: link.id,
        shortCode: link.shortCode,
        affiliateId: link.affiliateId || null,
        affiliateName: link.affiliate?.name || null,
        visitorName: conversion.visitorName,
        visitorPhone: conversion.visitorPhone,
        visitorDocument: conversion.visitorDocument
      });
    } catch (error) {
      console.error(error);

      return res.status(500).json({
        error: 'Erro ao processar webhook Chatmix'
      });
    }
  }

  async receiveChannelEvent(req, res) {
    try {
      if (!isAuthorized(req)) {
        return res.status(401).json({
          error: 'Webhook nao autorizado'
        });
      }

      const payload = requestPayload(req);
      const messageMetadata = chatmixMessageMetadata(payload);
      const visitorData = chatmixChannelVisitorData(payload);
      const result = {
        status: 'received',
        webhookRoute: 'channel',
        eventType: messageMetadata.eventType,
        messageType: messageMetadata.messageType,
        selectedRowId: messageMetadata.selectedRowId,
        visitorName: visitorData.visitorName,
        visitorPhone: visitorData.visitorPhone
      };
      const log = await persistChatmixWebhookEvent(req, payload, result);

      if (!log) {
        return res.status(503).json({
          status: 'storage_failed',
          error: 'O evento do canal nao foi salvo; o Chatmix deve tentar novamente.'
        });
      }

      return res.status(200).json({
        status: 'received',
        eventType: messageMetadata.eventType,
        messageType: messageMetadata.messageType,
        logId: log.id,
        correlationStatus: log.result?.correlationStatus || 'pending',
        attendanceId: log.attendanceId || null,
        crmDealId: log.result?.crmDealId || null
      });
    } catch (error) {
      console.error('Erro ao receber evento do canal Chatmix:', error);

      return res.status(500).json({
        error: 'Erro ao receber evento do canal Chatmix'
      });
    }
  }
}

module.exports = new ChatmixWebhookController();
module.exports.codeFromText = codeFromText;
module.exports.extractShortCode = extractShortCode;
module.exports.hasIdentifiedContactNumber = hasIdentifiedContactNumber;
module.exports.chatmixMessageMetadata = chatmixMessageMetadata;
module.exports.chatmixChannelVisitorData = chatmixChannelVisitorData;
module.exports.correlateChatmixWebhookLog = correlateChatmixWebhookLog;
module.exports.requestWebhookUrl = requestWebhookUrl;
module.exports.sanitizeWebhookValue = sanitizeWebhookValue;
