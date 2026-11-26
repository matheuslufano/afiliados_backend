const prisma = require('../database/prisma');
const { validateSiteContent } = require('../services/institutionalSiteContent');

function respondError(res, error, fallback) {
  const status = error.status || (['P2002', 'P2034'].includes(error.code) ? 409 : 500);
  const message = error.status
    ? error.message
    : status === 409
      ? 'O conteúdo foi alterado em outra sessão. Recarregue antes de salvar.'
      : fallback;
  return res.status(status).json({ error: message });
}

exports.readPublic = async (_req, res) => {
  try {
    const entry = await prisma.institutionalSiteContent.findUnique({ where: { scope: 'institutional' } });
    res.set('Cache-Control', 'no-store').json({ content: entry?.publishedSnapshot || null, publishedRevision: entry?.publishedRevision ?? null });
  } catch {
    res.status(503).json({ error: 'Não foi possível carregar o conteúdo institucional.' });
  }
};

exports.readDraft = async (req, res) => {
  try {
    const entry = await prisma.institutionalSiteContent.findUnique({ where: { scope: 'institutional' } });
    res.set('Cache-Control', 'no-store').json({
      content: entry?.draft ?? null,
      revision: entry?.revision ?? 0,
      publishedRevision: entry?.publishedRevision ?? null,
      updatedAt: entry?.updatedAt ?? null,
      canManage: ['ADMIN', 'MANAGER'].includes(req.user?.role),
    });
  } catch {
    res.status(503).json({ error: 'Não foi possível carregar o rascunho institucional.' });
  }
};

exports.saveDraft = async (req, res) => {
  try {
    const revision = req.body?.revision;
    if (!Number.isSafeInteger(revision) || revision < 0) throw Object.assign(new Error('Recarregue o conteúdo antes de salvar.'), { status: 400 });
    const content = validateSiteContent(req.body?.content);
    await prisma.institutionalSiteContent.createMany({ data: [{ scope: 'institutional' }], skipDuplicates: true });
    const result = await prisma.institutionalSiteContent.updateMany({
      where: { scope: 'institutional', revision },
      data: { draft: content, revision: { increment: 1 } },
    });
    if (result.count !== 1) throw Object.assign(new Error('O conteúdo foi alterado em outra sessão. Recarregue antes de salvar.'), { status: 409 });
    const entry = await prisma.institutionalSiteContent.findUnique({ where: { scope: 'institutional' } });
    res.set('Cache-Control', 'no-store').json({ content: entry.draft, revision: entry.revision, publishedRevision: entry.publishedRevision, updatedAt: entry.updatedAt });
  } catch (error) {
    respondError(res, error, 'Não foi possível salvar o rascunho institucional.');
  }
};

exports.publish = async (req, res) => {
  try {
    const revision = req.body?.revision;
    if (!Number.isSafeInteger(revision) || revision < 0) throw Object.assign(new Error('Recarregue o conteúdo antes de publicar.'), { status: 400 });
    const entry = await prisma.institutionalSiteContent.findUnique({ where: { scope: 'institutional' } });
    if (!entry || entry.revision !== revision) throw Object.assign(new Error('O rascunho mudou. Recarregue antes de publicar.'), { status: 409 });
    const content = validateSiteContent(entry.draft);
    const result = await prisma.institutionalSiteContent.updateMany({
      where: { scope: 'institutional', revision },
      data: { publishedSnapshot: content, publishedRevision: revision },
    });
    if (result.count !== 1) throw Object.assign(new Error('O rascunho mudou. Recarregue antes de publicar.'), { status: 409 });
    const published = await prisma.institutionalSiteContent.findUnique({ where: { scope: 'institutional' } });
    res.set('Cache-Control', 'no-store').json({ publishedRevision: published.publishedRevision, updatedAt: published.updatedAt });
  } catch (error) {
    respondError(res, error, 'Não foi possível publicar o conteúdo institucional.');
  }
};
