const test = require('node:test');
const assert = require('node:assert/strict');
const { validateSiteContent } = require('../src/services/institutionalSiteContent');

const validContent = () => ({
  heroSlides: [{
    id: 'slide-principal',
    title: 'Internet Netbox',
    text: 'Conexão para sua casa.',
    image: '/carousel/desktop.jpg',
    mobileImage: '/carousel/mobile.jpg',
    imageAlt: 'Família conectada',
    position: 'center',
    side: 'left',
    videoUrl: 'https://youtu.be/abcdefghijk',
  }],
  pages: [{
    slug: 'sobre',
    title: 'Sobre a Netbox',
    sections: [{
      id: 'video-equipe',
      type: 'video',
      title: 'Nossa equipe',
      body: 'Conheça a equipe.',
      image: '',
      imageAlt: '',
      videoUrl: 'https://vimeo.com/12345678',
      enabled: true,
    }],
  }],
});

test('normalizes slides and text, image, and video page sections', () => {
  const content = validateSiteContent(validContent());
  assert.equal(content.maintenanceMode, false);
  assert.equal(content.heroSlides[0].title, 'Internet Netbox');
  assert.equal(content.heroSlides[0].videoUrl, 'https://youtu.be/abcdefghijk');
  assert.equal(content.pages[0].sections[0].videoUrl, 'https://vimeo.com/12345678');
});

test('preserves the published maintenance mode switch', () => {
  const draft = validContent();
  draft.maintenanceMode = true;
  assert.equal(validateSiteContent(draft).maintenanceMode, true);
  draft.maintenanceMode = false;
  assert.equal(validateSiteContent(draft).maintenanceMode, false);
});

test('accepts a local MP4 section and requires accessible image text', () => {
  const draft = validContent();
  draft.pages[0].sections = [{ id: 'foto-equipe', type: 'image', title: 'Equipe', image: '/uploads/equipe.webp', imageAlt: 'Equipe Netbox', enabled: true }];
  assert.equal(validateSiteContent(draft).pages[0].sections[0].image, '/uploads/equipe.webp');
  draft.pages[0].sections[0].imageAlt = '';
  assert.throws(() => validateSiteContent(draft), { status: 400 });
});

test('rejects unsafe media URLs and invalid video hosts', () => {
  const draft = validContent();
  draft.heroSlides[0].image = 'javascript:alert(1)';
  assert.throws(() => validateSiteContent(draft), { status: 400 });
  const invalidVideo = validContent();
  invalidVideo.pages[0].sections[0].videoUrl = 'https://example.com/video.avi';
  assert.throws(() => validateSiteContent(invalidVideo), { status: 400 });
});

test('requires at least one slide and rejects duplicate page slugs', () => {
  const noSlides = validContent();
  noSlides.heroSlides = [];
  assert.throws(() => validateSiteContent(noSlides), { status: 400 });
  const duplicatePages = validContent();
  duplicatePages.pages.push({ ...duplicatePages.pages[0] });
  assert.throws(() => validateSiteContent(duplicatePages), { status: 400 });
  const duplicateSlides = validContent();
  duplicateSlides.heroSlides.push({ ...duplicateSlides.heroSlides[0] });
  assert.throws(() => validateSiteContent(duplicateSlides), { status: 400 });
});
