const freeMedia = require('../services/blogFreeMedia');

const LANDSCAPE_QUERIES = ['cerrado landscape sunset', 'Brazil mountains landscape', 'golden fields sunset', 'mountain landscape dusk'];

class AffiliateCoverController {
  async search(req, res) {
    const requestedQuery = String(req.query.query || '').trim().slice(0, 80);
    const query = requestedQuery || LANDSCAPE_QUERIES[Math.floor(Math.random() * LANDSCAPE_QUERIES.length)];

    try {
      const result = await freeMedia.search(query, 'landscape', '0');
      const photos = result.results.map((image) => {
        const photographer = String(image.author || 'Autor nao informado').slice(0, 100);
        return {
          url: image.preview,
          photographer,
          sourceUrl: image.source,
          credit: `${photographer} · ${image.license} / Wikimedia Commons`,
        };
      });
      return res.json({ integrationAvailable: true, photos });
    } catch (error) {
      console.error('Falha ao consultar a galeria de capas de afiliados:', error?.message || error);
      return res.status(error.status || 503).json({
        error: error.status ? error.message : 'A busca de paisagens esta indisponivel. Tente novamente.',
      });
    }
  }
}

module.exports = new AffiliateCoverController();
