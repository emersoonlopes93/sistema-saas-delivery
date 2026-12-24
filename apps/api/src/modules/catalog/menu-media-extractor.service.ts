import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  MENU_IMPORT_MAX_MEDIA_BYTES,
  MENU_IMPORT_MAX_MEDIA_PDF_PAGES,
  MENU_IMPORT_MAX_ROWS,
  type MenuImportUncertainField,
} from '@saas/contracts';

export interface UploadedMediaFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size?: number;
}

export interface ExtractedMediaItem {
  category: string;
  name: string;
  variantName?: string | null;
  priceRaw: string;
  description?: string | null;
  uncertainFields: MenuImportUncertainField[];
}

export interface ExtractedMediaModifierGroup {
  name: string;
  required: boolean;
  minQuantity: number;
  maxQuantity: number;
  freeQuantity: number;
  maxPerOption: number;
  linkedProductNames: string[];
  options: Array<{ name: string; priceRaw: string }>;
}

export interface ExtractedMediaPizza {
  category: string;
  name: string;
  pricingPolicy?: 'highest' | 'proportional';
  sizes: Array<{
    name: string;
    slices?: number | null;
    divisions?: number[];
  }>;
  flavors: Array<{
    name: string;
    description?: string | null;
    pricesBySize: Record<string, string>;
  }>;
  uncertainFields?: string[];
}

export interface ExtractedMediaCombo {
  category: string;
  name: string;
  pricingMode?: 'fixed' | 'fixed_plus_surcharges' | 'sum_discount_fixed' | 'sum_discount_percent';
  basePriceRaw?: string;
  discountRaw?: string;
  groups: Array<{
    name: string;
    kind: 'fixed' | 'choice';
    minQuantity?: number;
    maxQuantity?: number;
    items: Array<{
      productName: string;
      variantName?: string | null;
      quantity?: number;
      surchargeRaw?: string;
    }>;
  }>;
  uncertainFields?: string[];
}

export interface ExtractedMediaResult {
  sourceType: 'photo_ocr' | 'pdf_ocr';
  fileName: string;
  fileHash: string;
  items: ExtractedMediaItem[];
  modifierGroups: ExtractedMediaModifierGroup[];
  pizzas: ExtractedMediaPizza[];
  combos: ExtractedMediaCombo[];
  warnings: string[];
}

export interface MenuMediaExtractorProvider {
  extract(input: {
    buffer: Buffer;
    mimeType: string;
    fileName: string;
    timeoutMs: number;
  }): Promise<{
    items: ExtractedMediaItem[];
    modifierGroups: ExtractedMediaModifierGroup[];
    pizzas?: ExtractedMediaPizza[];
    combos?: ExtractedMediaCombo[];
    warnings?: string[];
  }>;
}

const TENANT_HOURLY_LIMIT = 10;
const HOUR_MS = 60 * 60 * 1000;

@Injectable()
export class MenuMediaExtractorService {
  private readonly logger = new Logger(MenuMediaExtractorService.name);
  private readonly usageByTenant = new Map<string, number[]>();
  private customProvider?: MenuMediaExtractorProvider;

  setProviderForTesting(provider?: MenuMediaExtractorProvider): void {
    this.customProvider = provider;
  }

  getConfig() {
    const enabledFlag = process.env.MENU_IMPORT_AI_EXTRACTION_ENABLED === 'true';
    const apiKey = (process.env.MENU_IMPORT_AI_API_KEY || '').trim();
    const model = (process.env.MENU_IMPORT_AI_MODEL || 'gemini-3.5-flash-lite').trim();
    const timeoutMs = Math.max(
      5_000,
      Math.min(60_000, Number(process.env.MENU_IMPORT_AI_TIMEOUT_MS || 30_000) || 30_000),
    );
    const maxBytes = Math.max(
      1024 * 1024,
      Math.min(
        MENU_IMPORT_MAX_MEDIA_BYTES,
        Number(process.env.MENU_IMPORT_AI_MAX_BYTES || MENU_IMPORT_MAX_MEDIA_BYTES) ||
          MENU_IMPORT_MAX_MEDIA_BYTES,
      ),
    );
    const maxPages = Math.max(
      1,
      Math.min(
        MENU_IMPORT_MAX_MEDIA_PDF_PAGES,
        Number(process.env.MENU_IMPORT_AI_MAX_PAGES || MENU_IMPORT_MAX_MEDIA_PDF_PAGES) ||
          MENU_IMPORT_MAX_MEDIA_PDF_PAGES,
      ),
    );

    return {
      enabled: Boolean(this.customProvider || (enabledFlag && apiKey.length > 0)),
      apiKey,
      model,
      timeoutMs,
      maxBytes,
      maxPages,
    };
  }

  isEnabled(): boolean {
    return this.getConfig().enabled;
  }

  getMediaNotice(): string {
    if (this.isEnabled()) {
      return 'Ao enviar uma foto ou PDF, o arquivo será processado por um serviço externo seguro apenas para identificar os itens do cardápio. O arquivo não é armazenado após a leitura e você revisará tudo antes de salvar.';
    }
    return 'A leitura automática por foto ou PDF ainda não está ativada neste ambiente. Você pode importar seu cardápio normalmente por planilha Excel (.xlsx) ou CSV.';
  }

  private detectValidMediaType(
    file: UploadedMediaFile,
    maxBytes: number,
    maxPages: number,
  ): { sourceType: 'photo_ocr' | 'pdf_ocr'; mimeType: string } {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Selecione uma foto (JPEG, PNG ou WebP) ou arquivo PDF válido.');
    }
    if (file.buffer.length > maxBytes) {
      const maxMb = Math.round(maxBytes / (1024 * 1024));
      throw new BadRequestException(
        `O arquivo ultrapassa o limite de ${maxMb} MB. Reduza o tamanho ou envie menos páginas por vez.`,
      );
    }

    const buf = file.buffer;
    const isPng =
      buf.length >= 8 &&
      buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const isJpeg =
      buf.length >= 3 && buf.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    const isWebp =
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP';
    const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';

    if (isPng) return { sourceType: 'photo_ocr', mimeType: 'image/png' };
    if (isJpeg) return { sourceType: 'photo_ocr', mimeType: 'image/jpeg' };
    if (isWebp) return { sourceType: 'photo_ocr', mimeType: 'image/webp' };
    if (isPdf) {
      // Estimativa segura de páginas sem executar JavaScript ou renderizadores externos
      const latin = buf.toString('latin1');
      const pageMatches = latin.match(/\/Type\s*\/Page\b/g);
      const estimatedPages = pageMatches ? pageMatches.length : 1;
      if (estimatedPages > maxPages) {
        throw new BadRequestException(
          `O PDF possui mais de ${maxPages} páginas. Divida o cardápio em arquivos menores para uma leitura mais precisa.`,
        );
      }
      return { sourceType: 'pdf_ocr', mimeType: 'application/pdf' };
    }

    throw new BadRequestException(
      'Formato não reconhecido. Envie uma imagem (JPEG, PNG ou WebP) ou um arquivo PDF válido.',
    );
  }

  private assertRateLimit(tenantId: string): void {
    const now = Date.now();
    const recent = (this.usageByTenant.get(tenantId) ?? []).filter((ts) => now - ts < HOUR_MS);
    if (recent.length >= TENANT_HOURLY_LIMIT) {
      throw new BadRequestException(
        'Você atingiu o limite temporário de leituras por foto/PDF nesta hora. Tente novamente mais tarde ou use planilha Excel/CSV.',
      );
    }
    recent.push(now);
    this.usageByTenant.set(tenantId, recent);
  }

  private async extractWithGemini(input: {
    buffer: Buffer;
    mimeType: string;
    timeoutMs: number;
    apiKey: string;
    model: string;
  }): Promise<{
    items: ExtractedMediaItem[];
    modifierGroups: ExtractedMediaModifierGroup[];
    pizzas: ExtractedMediaPizza[];
    combos: ExtractedMediaCombo[];
    warnings: string[];
  }> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      input.model,
    )}:generateContent?key=${encodeURIComponent(input.apiKey)}`;

    const prompt = [
      'Você está lendo um cardápio físico de restaurante ou pizzaria em português.',
      'Extraia APENAS os itens visíveis no arquivo. NUNCA invente preços, nomes, tamanhos, divisões, sabores ou complementos.',
      'REGRAS PARA PIZZARIAS:',
      '- Sempre que o cardápio listar SABORES de pizza (ex.: Mussarela, Calabresa, Portuguesa, Brigadeiro...), coloque-os em "pizzas" e NÃO os duplique como produtos simples em "items".',
      '- Isso vale tanto quando houver colunas de tamanhos (Média, Grande, Família) quanto quando o tamanho estiver apenas no título da seção (ex.: "PIZZAS SALGADA GRANDE" -> categoria "Pizzas Salgadas", pizza "Pizza Salgada", tamanho "Grande"; "PIZZAS DOCE GRANDE" -> categoria "Pizzas Doces", pizza "Pizza Doce", tamanho "Grande").',
      '- Se o tamanho não aparecer explícito na seção de pizzas, use "Padrão" como nome do tamanho e preencha "uncertainFields" com "sizes".',
      '- Para cada tamanho de pizza, use "divisions": [1, 2] (inteira e meio a meio) por padrão, ou as divisões explícitas se o cardápio informar (ex.: até 3 ou 4 sabores).',
      'REGRAS PARA COMBOS E DEMAIS ITENS:',
      '- Se o cardápio tiver COMBOS claros (ex.: Combo X-Burger + Refrigerante), coloque-os em "combos".',
      '- Demais pratos, lanches, bebidas, porções, açaís e sobremesas vão em "items".',
      '- Se algum campo estiver ilegível ou ausente, deixe vazio ("") e inclua o nome do campo em "uncertainFields".',
      'Retorne exclusivamente um objeto JSON no formato:',
      '{',
      '  "items": [{ "category": "string", "name": "string", "variantName": "string ou vazio", "priceRaw": "ex: 29,90 ou vazio", "description": "string ou vazio", "uncertainFields": [] }],',
      '  "modifierGroups": [{ "name": "string", "required": false, "minQuantity": 0, "maxQuantity": 3, "freeQuantity": 0, "maxPerOption": 1, "linkedProductNames": [], "options": [{ "name": "string", "priceRaw": "ex: 4,00" }] }],',
      '  "pizzas": [{ "category": "ex: Pizzas Salgadas", "name": "ex: Pizza Salgada", "pricingPolicy": "highest ou proportional", "sizes": [{ "name": "ex: Grande", "slices": 8, "divisions": [1, 2] }], "flavors": [{ "name": "ex: Calabresa", "description": "ingredientes ou vazio", "pricesBySize": { "Grande": "40,00" } }], "uncertainFields": [] }],',
      '  "combos": [{ "category": "Combos", "name": "string", "pricingMode": "fixed", "basePriceRaw": "ex: 34,90", "groups": [{ "name": "ex: Lanche", "kind": "fixed ou choice", "minQuantity": 1, "maxQuantity": 1, "items": [{ "productName": "string", "variantName": "", "quantity": 1, "surchargeRaw": "0,00" }] }], "uncertainFields": [] }],',
      '  "warnings": ["avisos curtos em português se houver trechos ilegíveis"]',
      '}',
    ].join('\n');

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(input.timeoutMs),
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: input.mimeType,
                  data: input.buffer.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!response.ok) {
      this.logger.warn(`Falha na leitura externa de cardápio (HTTP ${response.status}).`);
      throw new ServiceUnavailableException(
        'Não foi possível ler o cardápio agora. Tente novamente em instantes ou envie uma planilha Excel/CSV.',
      );
    }

    const body: any = await response.json();
    const rawText = body?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (typeof rawText !== 'string' || !rawText.trim()) {
      throw new BadRequestException(
        'Não conseguimos identificar produtos legíveis neste arquivo. Tente uma foto mais nítida ou um PDF com melhor qualidade.',
      );
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw new ServiceUnavailableException(
        'A leitura retornou um formato inesperado. Tente novamente ou use uma planilha Excel/CSV.',
      );
    }

    const allowedUncertain = new Set<MenuImportUncertainField>([
      'category',
      'name',
      'variantName',
      'price',
      'description',
    ]);

    const items: ExtractedMediaItem[] = Array.isArray(parsed?.items)
      ? parsed.items.slice(0, MENU_IMPORT_MAX_ROWS).map((it: any) => ({
          category: typeof it?.category === 'string' ? it.category.trim() : '',
          name: typeof it?.name === 'string' ? it.name.trim() : '',
          variantName:
            typeof it?.variantName === 'string' && it.variantName.trim()
              ? it.variantName.trim()
              : null,
          priceRaw: typeof it?.priceRaw === 'string' ? it.priceRaw.trim() : '',
          description:
            typeof it?.description === 'string' && it.description.trim()
              ? it.description.trim()
              : null,
          uncertainFields: Array.isArray(it?.uncertainFields)
            ? it.uncertainFields.filter((f: any) => allowedUncertain.has(f))
            : [],
        }))
      : [];

    const modifierGroups: ExtractedMediaModifierGroup[] = Array.isArray(parsed?.modifierGroups)
      ? parsed.modifierGroups.slice(0, 50).map((g: any) => ({
          name: typeof g?.name === 'string' ? g.name.trim() : '',
          required: Boolean(g?.required),
          minQuantity: Math.max(0, Math.min(100, Number(g?.minQuantity ?? 0) || 0)),
          maxQuantity: Math.max(1, Math.min(100, Number(g?.maxQuantity ?? 1) || 1)),
          freeQuantity: Math.max(0, Math.min(100, Number(g?.freeQuantity ?? 0) || 0)),
          maxPerOption: Math.max(1, Math.min(100, Number(g?.maxPerOption ?? 1) || 1)),
          linkedProductNames: Array.isArray(g?.linkedProductNames)
            ? g.linkedProductNames
                .filter((n: any) => typeof n === 'string' && n.trim().length > 0)
                .map((n: string) => n.trim())
            : [],
          options: Array.isArray(g?.options)
            ? g.options.slice(0, 100).map((o: any) => ({
                name: typeof o?.name === 'string' ? o.name.trim() : '',
                priceRaw: typeof o?.priceRaw === 'string' ? o.priceRaw.trim() : '0,00',
              }))
            : [],
        }))
      : [];

    const warnings: string[] = Array.isArray(parsed?.warnings)
      ? parsed.warnings
          .filter((w: any) => typeof w === 'string' && w.trim().length > 0)
          .slice(0, 10)
      : [];

    const pizzas: ExtractedMediaPizza[] = Array.isArray(parsed?.pizzas)
      ? parsed.pizzas.slice(0, 30).map((p: any) => ({
          category: typeof p?.category === 'string' && p.category.trim() ? p.category.trim() : 'Pizzas',
          name: typeof p?.name === 'string' && p.name.trim() ? p.name.trim() : 'Pizza',
          pricingPolicy: p?.pricingPolicy === 'proportional' ? 'proportional' : 'highest',
          sizes: Array.isArray(p?.sizes)
            ? p.sizes
                .filter((s: any) => typeof s?.name === 'string' && s.name.trim().length > 0)
                .slice(0, 10)
                .map((s: any) => ({
                  name: s.name.trim(),
                  slices: typeof s?.slices === 'number' && Number.isFinite(s.slices) ? Math.trunc(s.slices) : null,
                  divisions: Array.isArray(s?.divisions)
                    ? s.divisions.filter((d: any) => d === 1 || d === 2 || d === 3 || d === 4)
                    : [1, 2],
                }))
            : [],
          flavors: Array.isArray(p?.flavors)
            ? p.flavors
                .filter((f: any) => typeof f?.name === 'string' && f.name.trim().length > 0)
                .slice(0, 120)
                .map((f: any) => {
                  const pricesBySize: Record<string, string> = {};
                  if (f?.pricesBySize && typeof f.pricesBySize === 'object') {
                    for (const [k, v] of Object.entries(f.pricesBySize)) {
                      if (typeof k === 'string' && k.trim()) {
                        pricesBySize[k.trim()] = typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
                      }
                    }
                  }
                  return {
                    name: f.name.trim(),
                    description: typeof f?.description === 'string' && f.description.trim() ? f.description.trim() : null,
                    pricesBySize,
                  };
                })
            : [],
          uncertainFields: Array.isArray(p?.uncertainFields)
            ? p.uncertainFields.filter((u: any) => typeof u === 'string').slice(0, 20)
            : [],
        }))
      : [];

    const combos: ExtractedMediaCombo[] = Array.isArray(parsed?.combos)
      ? parsed.combos.slice(0, 40).map((c: any) => ({
          category: typeof c?.category === 'string' && c.category.trim() ? c.category.trim() : 'Combos',
          name: typeof c?.name === 'string' ? c.name.trim() : '',
          pricingMode:
            c?.pricingMode === 'fixed_plus_surcharges' ||
            c?.pricingMode === 'sum_discount_fixed' ||
            c?.pricingMode === 'sum_discount_percent'
              ? c.pricingMode
              : 'fixed',
          basePriceRaw: typeof c?.basePriceRaw === 'string' ? c.basePriceRaw.trim() : '',
          discountRaw: typeof c?.discountRaw === 'string' ? c.discountRaw.trim() : '',
          groups: Array.isArray(c?.groups)
            ? c.groups.slice(0, 10).map((g: any) => ({
                name: typeof g?.name === 'string' ? g.name.trim() : 'Itens do combo',
                kind: g?.kind === 'choice' ? 'choice' : 'fixed',
                minQuantity: typeof g?.minQuantity === 'number' ? g.minQuantity : 1,
                maxQuantity: typeof g?.maxQuantity === 'number' ? g.maxQuantity : 1,
                items: Array.isArray(g?.items)
                  ? g.items
                      .filter((it: any) => typeof it?.productName === 'string' && it.productName.trim().length > 0)
                      .slice(0, 40)
                      .map((it: any) => ({
                        productName: it.productName.trim(),
                        variantName: typeof it?.variantName === 'string' && it.variantName.trim() ? it.variantName.trim() : null,
                        quantity: typeof it?.quantity === 'number' ? it.quantity : 1,
                        surchargeRaw: typeof it?.surchargeRaw === 'string' ? it.surchargeRaw.trim() : '0,00',
                      }))
                  : [],
              }))
            : [],
          uncertainFields: Array.isArray(c?.uncertainFields)
            ? c.uncertainFields.filter((u: any) => typeof u === 'string').slice(0, 20)
            : [],
        }))
      : [];

    return { items, modifierGroups, pizzas, combos, warnings };
  }

  async extractFromMedia(
    tenantId: string,
    file: UploadedMediaFile | undefined,
    externalProcessingConsent: boolean,
  ): Promise<ExtractedMediaResult> {
    const cfg = this.getConfig();
    if (!cfg.enabled) {
      throw new ServiceUnavailableException(
        'A leitura automática por foto ou PDF ainda não está ativada neste ambiente. Use uma planilha Excel (.xlsx) ou CSV.',
      );
    }
    if (!externalProcessingConsent) {
      throw new BadRequestException(
        'Confirme que concorda com o envio do arquivo para leitura antes de continuar.',
      );
    }
    if (!file) {
      throw new BadRequestException('Selecione uma foto ou arquivo PDF para continuar.');
    }

    const { sourceType, mimeType } = this.detectValidMediaType(file, cfg.maxBytes, cfg.maxPages);
    this.assertRateLimit(tenantId);

    const safeFileName = (file.originalname || 'cardapio').trim().slice(0, 255) || 'cardapio';
    const fileHash = createHash('sha256').update(file.buffer).digest('hex');

    let extracted;
    try {
      if (this.customProvider) {
        extracted = await this.customProvider.extract({
          buffer: file.buffer,
          mimeType,
          fileName: safeFileName,
          timeoutMs: cfg.timeoutMs,
        });
      } else {
        extracted = await this.extractWithGemini({
          buffer: file.buffer,
          mimeType,
          timeoutMs: cfg.timeoutMs,
          apiKey: cfg.apiKey,
          model: cfg.model,
        });
      }
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof ServiceUnavailableException) {
        throw err;
      }
      this.logger.warn(`Erro ou tempo limite excedido na leitura de mídia (${tenantId}).`);
      throw new ServiceUnavailableException(
        'O tempo de leitura excedeu o limite ou o serviço ficou indisponível. Tente novamente ou use planilha Excel/CSV.',
      );
    }

    const pizzas = extracted.pizzas ?? [];
    const combos = extracted.combos ?? [];

    if (!extracted.items.length && !pizzas.length && !combos.length) {
      throw new BadRequestException(
        'Não foi possível identificar produtos, pizzas ou combos legíveis no arquivo enviado. Tente uma imagem mais nítida ou use nossa planilha modelo.',
      );
    }

    return {
      sourceType,
      fileName: safeFileName,
      fileHash,
      items: extracted.items,
      modifierGroups: extracted.modifierGroups ?? [],
      pizzas,
      combos,
      warnings: extracted.warnings ?? [],
    };
  }
}
