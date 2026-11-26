# Conteúdo do site institucional

O editor do painel Afiliados Netbox mantém um rascunho JSON e uma cópia publicada em `InstitutionalSiteContent`. Salvar um rascunho não muda as páginas públicas; a ação de publicação copia a revisão atual para `publishedSnapshot`. Escritas usam controle otimista de revisão para recusar sobrescritas concorrentes.

O conteúdo também publica `maintenanceMode` como booleano. Quando ativo, o layout do site institucional exibe a página de melhorias nas rotas do grupo institucional; quando desativado ou ausente em snapshots antigos, mantém o conteúdo normal.

## Rotas

- `GET /site/content/institutional`: snapshot publicado, sem autenticação, com `Cache-Control: no-store`.
- `GET /admin/site/content/institutional`: rascunho e revisões; exige usuário autenticado.
- `PUT /admin/site/content/institutional`: valida e salva o rascunho; exige ADMIN ou MANAGER. Corpo: `{ revision, content }`.
- `POST /admin/site/content/institutional/publication`: publica a revisão informada; exige ADMIN ou MANAGER. Corpo: `{ revision }`.
- `POST /admin/blog/media`: envio de imagens JPG, PNG, WebP ou GIF até 8 MB, no formato binário já usado pelo Blog.

O documento armazena slides com texto, imagem desktop/mobile, texto alternativo, posição e vídeo opcional; páginas institucionais com seções de texto, imagem ou vídeo; e a ordem e visibilidade dessas seções. Vídeos aceitam YouTube, Vimeo e arquivos MP4/WebM em HTTPS (ou caminho local de arquivo de vídeo). Os embeds públicos são construídos no frontend, sem HTML/iframe fornecido pelo editor.

## Migração e mídia

Antes de iniciar uma versão que inclua este backend, executar `npm.cmd run db:migrate:deploy` e `npm.cmd run db:generate` em `afiliados-backend`. A migration `20261125120000_institutional_site_content` apenas adiciona uma tabela; ela não altera tabelas, registros ou arquivos de mídia existentes. A aplicação da migration ao banco compartilhado deve ser feita como parte de uma publicação autorizada.

Imagens são salvas pelo serviço existente em `BLOG_MEDIA_DIR`; em contêiner, essa pasta precisa estar montada em volume persistente. Remover uma imagem no editor apenas a desvincula do conteúdo, pois o endpoint de mídia não exclui arquivos que possam estar sendo usados por outro material.

O site institucional precisa usar `BLOG_API_URL` apontando para o backend. A rota Next `/api/site-content` encaminha apenas leituras públicas e sem cache. O carrossel e os blocos publicados são aplicados no site; os demais textos e módulos estáticos das páginas permanecem no código.
