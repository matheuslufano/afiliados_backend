const PAGE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function text(value, max, required = false) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (required && !result) fail('Preencha os campos obrigatórios do conteúdo.');
  if (result.length > max) fail('Um dos textos excede o limite permitido.');
  return result;
}

function mediaUrl(value, required = false) {
  const result = text(value, 2000, required);
  if (!result) return '';
  if (result.startsWith('/') && !result.startsWith('//') && !/[\u0000-\u001f]/.test(result)) return result;
  try {
    const url = new URL(result);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail('Use uma URL segura para a mídia.');
    return url.href;
  } catch {
    fail('Informe uma URL ou caminho de mídia válido.');
  }
}

function videoUrl(value) {
  const result = mediaUrl(value);
  if (!result) return '';
  if (result.startsWith('/') && /\.(mp4|webm)(?:\?|$)/i.test(result)) return result;
  const url = new URL(result);
  if (url.protocol !== 'https:') fail('Os vídeos externos precisam usar HTTPS.');
  const host = url.hostname.toLowerCase();
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtube-nocookie.com', 'player.vimeo.com', 'vimeo.com', 'www.vimeo.com'].includes(host)) return result;
  if (['.mp4', '.webm'].some(extension => url.pathname.toLowerCase().endsWith(extension))) return result;
  fail('Use um link do YouTube, Vimeo ou um arquivo MP4/WebM.');
}

function stableId(value) {
  const result = text(value, 80, true);
  if (!PAGE_SLUG.test(result)) fail('Identificador de seção inválido.');
  return result;
}

function validateSiteContent(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail('Envie o conteúdo do site em formato válido.');
  if (!Array.isArray(body.heroSlides) || body.heroSlides.length < 1 || body.heroSlides.length > 20) fail('Mantenha de 1 a 20 slides no carrossel.');
  if (!Array.isArray(body.pages) || body.pages.length > 30) fail('A lista de páginas é inválida.');
  const slideIds = new Set();
  const heroSlides = body.heroSlides.map(slide => {
    const id = stableId(slide?.id);
    if (slideIds.has(id)) fail('Cada slide deve ter um identificador diferente.');
    slideIds.add(id);
    return {
      id,
      title: text(slide.title, 120, true),
      text: text(slide.text, 1000),
      image: mediaUrl(slide.image, true),
      mobileImage: mediaUrl(slide.mobileImage || slide.image, true),
      imageAlt: text(slide.imageAlt || slide.title, 300, true),
      videoUrl: videoUrl(slide.videoUrl),
      position: text(slide.position || 'center', 80),
      side: slide.side === 'right' ? 'right' : 'left',
    };
  });
  const pageSlugs = new Set();
  const pages = body.pages.map(page => {
    const slug = stableId(page?.slug);
    if (pageSlugs.has(slug)) fail('Cada página deve aparecer apenas uma vez.');
    pageSlugs.add(slug);
    if (!Array.isArray(page.sections) || page.sections.length > 40) fail('Cada página aceita até 40 seções.');
    const sectionIds = new Set();
    const sections = page.sections.map(section => {
      const id = stableId(section?.id);
      if (sectionIds.has(id)) fail('Cada seção deve ter um identificador diferente.');
      sectionIds.add(id);
      const type = ['text', 'image', 'video'].includes(section.type) ? section.type : '';
      if (!type) fail('Tipo de seção inválido.');
      const image = mediaUrl(section.image, type === 'image');
      const video = videoUrl(section.videoUrl);
      if (type === 'video' && !video) fail('Informe o vídeo desta seção.');
      const imageAlt = text(section.imageAlt, 300, type === 'image');
      return {
        id,
        type,
        title: text(section.title, 160, true),
        body: text(section.body, 10000),
        image,
        imageAlt,
        videoUrl: video,
        enabled: section.enabled !== false,
      };
    });
    return { slug, title: text(page.title, 120, true), sections };
  });
  const content = { maintenanceMode: body.maintenanceMode === true, heroSlides, pages };
  if (Buffer.byteLength(JSON.stringify(content), 'utf8') > 300_000) fail('O conteúdo total excede o tamanho permitido.');
  return content;
}

module.exports = { validateSiteContent };
