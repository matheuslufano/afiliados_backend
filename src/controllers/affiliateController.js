const prisma = require('../database/prisma');
const {
  resolveProfilePhotoUrl,
  storedProfilePhotoUrl,
  withProfilePhoto
} = require('../utils/profilePhotos');

const SOCIAL_PLATFORMS = new Set(['Instagram', 'Facebook', 'TikTok', 'YouTube', 'Outro']);
const IMAGE_DATA_URL = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const badAffiliateInput = (message) => Object.assign(new Error(message), { statusCode: 400 });

function normalizeAffiliateImage(value, field) {
  const image = String(value || '').trim();
  if (!image) return null;
  if (image.startsWith('/') && !image.startsWith('//') && !image.split('/').includes('..')) return image;
  const dataMatch = image.match(IMAGE_DATA_URL);
  if (dataMatch) {
    const bytes = Buffer.from(dataMatch[2], 'base64');
    if (bytes.length > 1800000) throw badAffiliateInput(`${field} excede o limite de 1,8 MB.`);
    const format = dataMatch[1];
    const validSignature = format === 'jpeg'
      ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : format === 'png'
        ? bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!validSignature) throw badAffiliateInput(`${field} não corresponde ao formato de imagem declarado.`);
    return image;
  }
  let url;
  try { url = new URL(image); } catch { throw badAffiliateInput(`${field} deve ser uma imagem enviada ou uma URL HTTP/HTTPS.`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw badAffiliateInput(`${field} deve usar HTTP ou HTTPS.`);
  return image;
}

function normalizeSocialNetworks(value) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 20) throw badAffiliateInput('Informe até 20 redes sociais.');
  return value.map((item) => {
    const platform = String(item?.platform || '').trim();
    const isKnownPlatform = SOCIAL_PLATFORMS.has(platform);
    const isCustomPlatform = /^[\p{L}\p{N} ._-]{1,40}$/u.test(platform) && platform !== 'Outro';
    if (!item || (!isKnownPlatform && !isCustomPlatform)) throw badAffiliateInput('Informe uma plataforma válida para a rede social.');
    if (platform === 'Outro') throw badAffiliateInput('Informe o nome da plataforma personalizada.');
    const username = String(item.username || '').trim().slice(0, 100);
    const profileUrl = String(item.profileUrl || '').trim();
    if (profileUrl) {
      let url;
      try { url = new URL(profileUrl); } catch { throw badAffiliateInput('O link do perfil deve ser uma URL HTTP ou HTTPS válida.'); }
      if (!['http:', 'https:'].includes(url.protocol)) throw badAffiliateInput('O link do perfil deve usar HTTP ou HTTPS.');
    }
    return { platform, username, profileUrl };
  });
}

function normalizeAffiliateCommercialFields(body, data) {
  if (body.coverUrl !== undefined) data.coverUrl = normalizeAffiliateImage(body.coverUrl, 'A capa');
  if (body.coverCredit !== undefined) data.coverCredit = String(body.coverCredit || '').trim().slice(0, 300) || null;
  if (body.coverSourceUrl !== undefined) {
    const source = String(body.coverSourceUrl || '').trim();
    if (source) {
      let url;
      try { url = new URL(source); } catch { throw badAffiliateInput('A origem da capa precisa usar HTTP ou HTTPS.'); }
      if (!['http:', 'https:'].includes(url.protocol)) throw badAffiliateInput('A origem da capa precisa usar HTTP ou HTTPS.');
    }
    data.coverSourceUrl = source || null;
  }
  if (body.contractNotes !== undefined) data.contractNotes = String(body.contractNotes || '').trim().slice(0, 5000) || null;
  if (body.contractValue !== undefined) {
    if (body.contractValue === null || body.contractValue === '') data.contractValue = null;
    else {
      const amount = Number(body.contractValue);
      if (!Number.isFinite(amount) || amount < 0 || amount > 9999999999.99) throw badAffiliateInput('O valor do contrato deve ser um valor positivo válido.');
      data.contractValue = amount.toFixed(2);
    }
  }
  if (body.rating !== undefined) {
    if (body.rating === null || body.rating === '') data.rating = null;
    else {
      const rating = Number(body.rating);
      if (!Number.isFinite(rating) || rating < 0 || rating > 5) throw badAffiliateInput('A nota do afiliado deve estar entre 0 e 5.');
      data.rating = rating;
    }
  }
  if (body.ratingMode !== undefined) {
    if (!['AUTO', 'MANUAL'].includes(body.ratingMode)) throw badAffiliateInput('O modo da nota deve ser automático ou manual.');
    data.ratingMode = body.ratingMode;
  }
  if (body.socialNetworks !== undefined) data.socialNetworks = normalizeSocialNetworks(body.socialNetworks);
}

function serializeAffiliate(affiliate, includeInternal = false) {
  const result = { ...affiliate, contractValue: affiliate.contractValue === null ? null : Number(affiliate.contractValue) };
  if (!includeInternal) {
    delete result.contractNotes;
    delete result.contractValue;
    delete result.rating;
    delete result.ratingMode;
  }
  return result;
}

function commercialFieldsRequested(body) {
  return ['contractNotes', 'contractValue', 'rating', 'ratingMode', 'socialNetworks']
    .some((field) => body[field] !== undefined);
}

function getErrorDetails(error) {
  const parts = [];

  if (error?.code) {
    parts.push(`Codigo: ${error.code}`);
  }

  if (error?.message) {
    parts.push(String(error.message).replace(/\s+/g, ' ').trim());
  }

  const message = parts.join(' - ') || 'Erro interno sem detalhes disponiveis';

  return message.slice(0, 700);
}

class AffiliateController {

  async create(req, res) {
    try {
      if (commercialFieldsRequested(req.body) && !['ADMIN', 'MANAGER'].includes(req.user?.role)) {
        return res.status(403).json({ error: 'PermissÃ£o de gestor obrigatÃ³ria para dados comerciais.' });
      }
      const {
        name,
        email,
        phone,
        city,
        photoUrl
      } = req.body;

      const trimmedName = String(name || '').trim();
      const trimmedEmail = String(email || '').trim();
      const trimmedPhone = String(phone || '').trim();
      const phoneDigits = trimmedPhone.replace(/\D/g, '');
      if (trimmedPhone && (phoneDigits.length < 10 || phoneDigits.length > 15)) throw badAffiliateInput('Informe um telefone com DDD e cÃ³digo do paÃ­s.');
      const trimmedCity = String(city || '').trim();
      const trimmedPhotoUrl = String(photoUrl || '').trim();

      const extraData = {};
      normalizeAffiliateCommercialFields(req.body, extraData);
      if (photoUrl !== undefined) extraData.photoUrl = normalizeAffiliateImage(photoUrl, 'A foto');

      if (!trimmedName || !trimmedEmail) {
        return res.status(400).json({
          error: 'Nome e email sao obrigatorios'
        });
      }

      const generatedPhotoUrl = trimmedPhotoUrl || await resolveProfilePhotoUrl('affiliate', trimmedEmail);
      const affiliate =
        await prisma.affiliate.create({
          data: {
            name: trimmedName,
            email: trimmedEmail,
            phone: trimmedPhone || null,
            city: trimmedCity || null,
            photoUrl: extraData.photoUrl || generatedPhotoUrl,
            ...extraData
          }
        });

      return res.status(201).json(
        serializeAffiliate(withProfilePhoto(affiliate, 'affiliate'), ['ADMIN', 'MANAGER'].includes(req.user?.role))
      );
    } catch (error) {
      if (error?.statusCode === 400) return res.status(400).json({ error: error.message });
      if (error?.code === 'P2002') {
        return res.status(409).json({
          error: 'E-mail ja cadastrado'
        });
      }

      console.error(error);

      return res.status(500).json({
        error: 'Erro ao criar afiliado',
        details: getErrorDetails(error)
      });
    }
  }

  async list(req, res) {
    try {
      const affiliates =
        await prisma.affiliate.findMany({
          orderBy: {
            createdAt: 'desc'
          }
        });

      const includeInternal = ['ADMIN', 'MANAGER'].includes(req.user?.role);
      const serializedAffiliates = affiliates.map((affiliate) =>
        serializeAffiliate(
          {
            ...affiliate,
            photoUrl: storedProfilePhotoUrl(
              affiliate.photoUrl,
              'affiliate',
              affiliate.id || affiliate.email || affiliate.name
            )
          },
          includeInternal
        )
      );

      return res.json(serializedAffiliates);

    } catch (error) {
      console.error(error);

      return res.status(500).json({
        error: 'Erro ao listar afiliados',
        details: getErrorDetails(error)
      });
    }
  }

  async update(req, res) {
    try {
      if (commercialFieldsRequested(req.body) && !['ADMIN', 'MANAGER'].includes(req.user?.role)) {
        return res.status(403).json({ error: 'PermissÃ£o de gestor obrigatÃ³ria para dados comerciais.' });
      }
      const { id } = req.params;

      const {
        name,
        email,
        phone,
        city,
        photoUrl,
        active
      } = req.body;

      const data = {};

      if (name !== undefined) {
        data.name = String(name).trim();
      }

      if (email !== undefined) {
        data.email = String(email).trim();
      }

      if (phone !== undefined) {
        const normalizedPhone = String(phone).trim();
        const phoneDigits = normalizedPhone.replace(/\D/g, '');
        if (normalizedPhone && (phoneDigits.length < 10 || phoneDigits.length > 15)) throw badAffiliateInput('Informe um telefone com DDD e código do país.');
        data.phone = normalizedPhone || null;
      }

      if (city !== undefined) {
        data.city = String(city).trim() || null;
      }

      if (photoUrl !== undefined) {
        data.photoUrl = photoUrl ? normalizeAffiliateImage(photoUrl, 'A foto') : await resolveProfilePhotoUrl('affiliate', id);
      }

      normalizeAffiliateCommercialFields(req.body, data);

      if (active !== undefined) {
        data.active = active;
      }

      const affiliate = await prisma.$transaction(async (transaction) => {
        const updatedAffiliate = await transaction.affiliate.update({
          where: { id: Number(id) },
          data
        });

        const userData = {};
        if (data.name !== undefined) userData.name = data.name;
        if (data.email !== undefined) userData.email = data.email;
        if (data.city !== undefined) userData.city = data.city;
        if (data.photoUrl !== undefined) userData.photoUrl = data.photoUrl;

        if (updatedAffiliate.userId && Object.keys(userData).length > 0) {
          await transaction.user.update({
            where: { id: updatedAffiliate.userId },
            data: userData
          });
        }

        return updatedAffiliate;
      });

      return res.json(serializeAffiliate(withProfilePhoto(affiliate, 'affiliate'), ['ADMIN', 'MANAGER'].includes(req.user?.role)));

    } catch (error) {
      if (error?.statusCode === 400) {
        return res.status(400).json({ error: error.message });
      }
      if (error?.code === 'P2002') {
        return res.status(409).json({
          error: 'E-mail ja cadastrado'
        });
      }

      console.error(error);

      return res.status(500).json({
        error: 'Erro ao atualizar afiliado',
        details: getErrorDetails(error)
      });
    }
  }

  async delete(req, res) {
    try {
      const { id } = req.params;
      const affiliateId = Number(id);

      if (!Number.isInteger(affiliateId) || affiliateId <= 0) {
        return res.status(400).json({ error: 'Afiliado inválido' });
      }

      const affiliate = await prisma.affiliate.findUnique({
        where: { id: affiliateId },
        include: {
          _count: {
            select: {
              links: true,
              whatsappLinks: true,
              crmDeals: true,
              affiliateCommissions: true
            }
          }
        }
      });

      if (!affiliate) {
        return res.status(404).json({ error: 'Afiliado não encontrado' });
      }

      const deleted = await prisma.$transaction(async (tx) => {
        // O WhatsAppLink usa restrição de exclusão. Ele precisa ser removido
        // antes do perfil; links e negócios permanecem como histórico, sem o
        // vínculo com o afiliado excluído.
        const whatsappLinks = await tx.whatsAppLink.deleteMany({
          where: { affiliateId }
        });
        const commissions = await tx.affiliateCommission.deleteMany({
          where: { affiliateId }
        });
        const crmDeals = await tx.crmDeal.updateMany({
          where: { affiliateId },
          data: { affiliateId: null }
        });
        const links = await tx.link.updateMany({
          where: { affiliateId },
          data: { affiliateId: null }
        });

        await tx.affiliate.delete({ where: { id: affiliateId } });

        return {
          affiliate: 1,
          whatsappLinks: whatsappLinks.count,
          commissions: commissions.count,
          detachedCrmDeals: crmDeals.count,
          detachedLinks: links.count
        };
      });

      return res.json({
        message: `Afiliado ${affiliate.name} removido definitivamente.`,
        reason: 'Os registros históricos foram preservados sem vínculo com o perfil excluído.',
        archived: false,
        deleted
      });

    } catch (error) {
      if (error?.code === 'P2025') {
        return res.status(404).json({
          error: 'Afiliado nÃ£o encontrado',
          reason: 'O afiliado jÃ¡ foi removido ou nÃ£o estÃ¡ mais disponÃ­vel.'
        });
      }

      if (error?.code === 'P2003') {
        return res.status(409).json({
          error: 'Não foi possível remover o afiliado porque ainda existem dados vinculados.',
          reason: 'Nenhum dado foi alterado. Atualize a página e tente novamente.'
        });
      }
      console.error(error);

      return res.status(500).json({
        error: 'Erro ao apagar afiliado.',
        reason: 'A operação foi desfeita por segurança e o afiliado não foi removido.',
        details: getErrorDetails(error)
      });
    }
  }
}

module.exports =
  new AffiliateController();
