# Configurações, entregas geográficas e endereçamento

## Organização

**Empresa:** razão/nome comercial, identidade visual compartilhada, usuários, plano e preferências globais. **Unidade:** endereço, telefone/WhatsApp, logo/capa opcional, horário, aberta/fechada, modalidades, pagamentos, entregas e preferências operacionais. Cada página declara no cabeçalho o escopo e a loja ativa; nenhuma configuração de loja vaza para outra unidade.

## Geografia proposta

MapLibre GL JS é a biblioteca de mapa recomendada: open source, funciona com provedores de tiles distintos e não impõe plataforma de mapas. Terra Draw é recomendado para edição GeoJSON no cliente por ser compatível com MapLibre e oferecer desenho/edição. PostGIS é necessário no banco quando a fase for autorizada: `geometry/geography`, `ST_Covers`, `ST_Intersects`, validação de polígono e índice GiST. H3 fica fora do MVP: é útil para agregação/otimização em grande escala, mas não substitui fronteiras precisas e adiciona conversão/complexidade.

| Regra | Representação | Resolução |
| --- | --- | --- |
| área permitida | Polygon/MultiPolygon GeoJSON | contém ponto confirmado |
| área bloqueada | Polygon/MultiPolygon GeoJSON | sempre vence uma permitida |
| raio | Point + metros geodésicos | nunca tratar como distância por ruas |
| faixa | origem + limites de distância por rota | exige provedor de roteamento |

Modelo futuro previsto: `delivery_areas(id, tenant_id, store_id, kind, geometry, radius_meters, priority, fee_cents, active, version)` e `delivery_area_exclusions`, mais log de alterações. O pedido mantém snapshot imutável de área/regra/taxa/versão. Todas as consultas carregam tenant e store; RLS e guards repetem esses predicados. A atual `delivery_zones` nominal migra por compatibilidade para área manual pendente de geometria, sem perder taxa nem histórico.

### Editor mobile

Modo simples cria raio por endereço+metros; modo polígono adiciona pontos por toque, desfaz, edita vértices com alças grandes e alterna claramente navegar/desenhar. Mostra prioridade, taxa, exclusões e teste de endereço antes de salvar. A mesma GeoJSON é persistida no desktop e celular.

## Endereçamento

Fluxo: CEP preenche sugestão → autocomplete consulta endereço → usuário confirma número/complemento e pin → backend geocodifica/normaliza → backend aplica cobertura/taxa → checkout revalida antes de criar pedido. CEP ou geocoding aproximado nunca confirma residência; sem coordenada confiável, pedir pin ou revisão manual.

Avaliação inicial: ViaCEP é gratuito para dados por CEP, mas não é geocoder/pin. Google Places oferece cobertura e autocomplete maduros, com cobrança e considerações de privacidade. Mapbox oferece geocoding e integração natural ao MapLibre, com limites/cobrança por uso. OpenStreetMap/Nominatim exige respeito estrito à política pública; produção requer provedor hospedado/contrato (por exemplo, Geoapify ou MapTiler) e cache conforme licença. A decisão deve ser baseada em amostra de endereços brasileiros, custo projetado, LGPD/DPA, limites, SLA e licença de tiles/dados.
