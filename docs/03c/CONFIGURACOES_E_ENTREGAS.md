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
| faixa (MVP) | origem + limites de distância geodésica em metros | cálculo geográfico no backend; não representa percurso por ruas |

Modelo futuro previsto: `delivery_areas(id, tenant_id, store_id, kind, geometry, radius_meters, priority, fee_cents, active, version)` e `delivery_area_exclusions`, mais log de alterações. O pedido mantém snapshot imutável de área/regra/taxa/versão. Todas as consultas carregam tenant e store; RLS e guards repetem esses predicados. A atual `delivery_zones` nominal migra por compatibilidade para área manual pendente de geometria, sem perder taxa nem histórico.

### Editor mobile

Modo simples cria raio por endereço+metros; modo polígono adiciona pontos por toque, desfaz, edita vértices com alças grandes e alterna claramente navegar/desenhar. Mostra prioridade, taxa, exclusões e teste de endereço antes de salvar. A mesma GeoJSON é persistida no desktop e celular.

## Endereçamento

Fluxo: CEP preenche sugestão → autocomplete consulta endereço → usuário confirma número/complemento e pin → backend geocodifica/normaliza → backend aplica cobertura/taxa → checkout revalida antes de criar pedido. CEP ou geocoding aproximado nunca confirma residência; sem coordenada confiável, pedir pin ou revisão manual.

Avaliação inicial: ViaCEP é gratuito para dados por CEP, mas não é geocoder/pin. Google Places oferece cobertura e autocomplete maduros, com cobrança e considerações de privacidade. Mapbox oferece geocoding e integração natural ao MapLibre, com limites/cobrança por uso. OpenStreetMap/Nominatim exige respeito estrito à política pública; produção requer provedor hospedado/contrato (por exemplo, Geoapify ou MapTiler) e cache conforme licença. A decisão deve ser baseada em amostra de endereços brasileiros, custo projetado, LGPD/DPA, limites, SLA e licença de tiles/dados.

## Matriz empresa e unidade

| Campo/responsabilidade | Escopo/persistência | Permissão | Validação e multi-loja | Migration |
| --- | --- | --- | --- | --- |
| nome comercial, identidade base, timezone padrão | tenant; parcialmente existente, demais previstos | `tenant:update` | IANA timezone; propaga só por ação explícita | provável |
| logo/capa/cores | tenant com override store previsto | `tenant:update` / `store:update` | arquivo privado validado; override não afeta irmãs | provável |
| endereço, telefone, WhatsApp | store; endereço atual parcial | `store:settings_manage` | formato BR; loja ativa obrigatória | provável |
| horário, pausa, abrir/fechar | store previsto | `store:settings_manage` | intervalos sem sobreposição, timezone da loja/tenant | provável |
| modalidades/pagamentos | `store_order_settings` existente | `store:settings_manage` | ao desativar, checkout revalida; isolado por loja | não para campos atuais |
| zonas/taxas | `delivery_zones` atual; área futura | `store:settings_manage` | prioridade/cobertura por loja | futura autorizada |

Horários são intervalos por dia e exceções datadas; o backend avalia a hora no fuso IANA da unidade e grava a decisão no pedido. “Fechada” interrompe novos pedidos, nunca oculta histórico nem cancela pedidos existentes. Um operador só recebe `store_id` da loja vinculada pelo guard/RLS; qualquer ID de outra unidade retorna 403/zero rows, inclusive em upload, área e teste de endereço.

## Política de zonas determinística

Persistir GeoJSON em WGS84 (SRID 4326); para metros usar `geography`/transformação métrica no servidor. Polygon/MultiPolygon devem ser válidos, fechados, sem auto-interseção e com área mínima configurada. Círculo é centro+raio em metros, não polígono aproximado como verdade; faixa é origem+limites geodésicos. Distância percorrida por ruas e faixas baseadas em rotas são futuras e exigem provedor explícito de roteamento, contrato, orçamento e novos testes. As faixas do MVP usam exclusivamente distância geodésica.

Resolução: (1) normalizar/geocodificar ponto confirmado; (2) se estiver em qualquer exclusão ativa, negar; (3) selecionar áreas permitidas que cobrem o ponto; (4) maior `priority` vence; (5) empate usa menor taxa e, persistindo, menor `created_at`/UUID como desempate estável; (6) sem candidata, sem cobertura. A resposta informa área/regra/versão, nunca só o valor. Toda edição incrementa versão e entra em auditoria; pedido grava snapshot imutável de regra, geometria/versão, taxa e coordenada minimizada conforme LGPD.

### Compatibilidade gradual

Manter `delivery_zones` nominal como fonte ativa enquanto a geometria estiver desativada por loja. Criar rascunhos de áreas a partir de nomes/taxas, exigir revisão humana para endereço legado sem ponto confirmado, ativar por feature flag de unidade, comparar decisões em modo sombra e só então tornar geometria fonte de verdade. Rollback desativa a flag e retorna à zona nominal sem alterar snapshots já gravados.

### Jornada mobile de áreas

1. Escolher “raio” (endereço, metros, taxa) ou “desenhar área”. 2. Pesquisar e centralizar mapa. 3. Em desenho, tocar para pontos; desfazer/refazer e editar vértices com alças grandes; alternar para navegar antes de arrastar mapa. 4. Criar exclusão no mesmo fluxo, com cor/padrão distinto e confirmação. 5. Testar endereço, revisar regra vencedora e salvar. Falha de rede mantém rascunho local e oferece retry; erro de geometria aponta o ponto/segmento inválido. Nenhuma ação essencial depende de hover ou mouse.

## CEP/autocomplete, abuso e privacidade

Campos: CEP, logradouro, número obrigatório, complemento, bairro, cidade/UF, referência opcional e pin confirmado. CEP preenche sugestão, autocomplete é atrasado/debounced e exige mínimo de caracteres; resultado ambíguo pede número/pin. Indisponibilidade permite preenchimento manual, marca endereço para confirmação e não inventa coordenada. Backend limita por IP/sessão/loja, deduplica requisições, observa quota e usa cache somente pelo prazo/licença do fornecedor. Minimizar dados enviados, ter DPA/base LGPD, não registrar endereço completo em telemetria e revalidar cobertura/taxa no checkout imediatamente antes da criação.
