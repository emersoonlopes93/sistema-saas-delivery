const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');
const evidenceRoot = process.env.EVIDENCE_DIR || path.resolve(root, '..', 'Evidencias-03C1');
const evidenceDir = path.join(evidenceRoot, 'capturas');
const boardsDir = path.join(evidenceRoot, 'boards');

const screens = [
  { id: '01-dashboard', name: 'Dashboard (Visão Geral)', route: '/dashboard', desc: 'Resumo operacional, status do estabelecimento e atalhos rápidos' },
  { id: '02-products', name: 'Produtos (Cardápio)', route: '/catalog/products', desc: 'Listagem de produtos, paginação, busca e ações em modal' },
  { id: '03-categories', name: 'Categorias (Cardápio)', route: '/catalog/categories', desc: 'Gestão de categorias do catálogo e criação em modal' },
  { id: '04-modifiers', name: 'Complementos (Cardápio)', route: '/catalog/modifiers', desc: 'Gestão de grupos de adicionais e itens opcionais' },
  { id: '05-orders', name: 'Central de Pedidos (Operação)', route: '/orders', desc: 'Kanban operacional com polling ativo e controles de áudio' },
  { id: '06-settings', name: 'Configurações (Administração)', route: '/settings', desc: 'Hub administrativo e acesso às preferências da loja' },
  { id: '07-settings-orders', name: 'Atendimento e Entrega (Configurações)', route: '/settings/orders', desc: 'Configuração de canais, taxas e prazos da loja' },
];

function toDataUri(filePath) {
  const ext = path.extname(filePath).slice(1) || 'png';
  const data = fs.readFileSync(filePath);
  return `data:image/${ext};base64,${data.toString('base64')}`;
}

async function main() {
  if (!fs.existsSync(evidenceDir)) {
    console.error(`Diretório de evidências não encontrado: ${evidenceDir}`);
    process.exit(1);
  }

  if (!fs.existsSync(boardsDir)) {
    fs.mkdirSync(boardsDir, { recursive: true });
  }

  console.log(`Carregando capturas de: ${evidenceDir}`);
  console.log(`Salvando pranchas em: ${boardsDir}`);

  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  // Largura confortável para prancha lado a lado: Desktop 1280px + Mobile 390px + paddings
  await page.setViewportSize({ width: 1800, height: 1200 });

  const generatedBoards = [];
  for (const screen of screens) {
    console.log(`Gerando prancha para: ${screen.name}...`);

    const deskLightPath = path.join(evidenceDir, `${screen.id}-1280px-light.png`);
    const deskDarkPath = path.join(evidenceDir, `${screen.id}-1280px-dark.png`);
    const mobLightPath = path.join(evidenceDir, `${screen.id}-390px-light.png`);
    const mobDarkPath = path.join(evidenceDir, `${screen.id}-390px-dark.png`);

    const hasAll = [deskLightPath, deskDarkPath, mobLightPath, mobDarkPath].every(fs.existsSync);
    if (!hasAll) throw new Error(`Capturas obrigatórias ausentes para ${screen.id}`);

    const deskLightUri = toDataUri(deskLightPath);
    const deskDarkUri = toDataUri(deskDarkPath);
    const mobLightUri = toDataUri(mobLightPath);
    const mobDarkUri = toDataUri(mobDarkPath);

    const htmlContent = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Prancha de Comparação - ${screen.name}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #090d16;
      color: #f1f5f9;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      padding: 40px;
    }
    .board-header {
      background: #131b2e;
      border: 1px solid #1e293b;
      border-radius: 16px;
      padding: 24px 32px;
      margin-bottom: 32px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .title-area h1 {
      font-size: 26px;
      font-weight: 700;
      color: #38bdf8;
      letter-spacing: -0.02em;
      margin-bottom: 6px;
    }
    .title-area p {
      font-size: 14px;
      color: #94a3b8;
    }
    .badge-route {
      background: #0284c7;
      color: #ffffff;
      padding: 6px 14px;
      border-radius: 9999px;
      font-family: monospace;
      font-size: 13px;
      font-weight: 600;
    }
    .section-title {
      font-size: 18px;
      font-weight: 600;
      color: #e2e8f0;
      margin: 28px 0 16px 0;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .section-title::before {
      content: "";
      display: inline-block;
      width: 4px;
      height: 18px;
      background: #38bdf8;
      border-radius: 2px;
    }
    .comparison-row {
      display: grid;
      grid-template-columns: 1280px 390px;
      gap: 24px;
      margin-bottom: 36px;
      align-items: start;
    }
    .card {
      background: #111827;
      border: 1px solid #1f2937;
      border-radius: 14px;
      padding: 16px;
      overflow: hidden;
    }
    .card-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
      padding: 0 4px;
    }
    .card-label {
      font-size: 13px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #cbd5e1;
    }
    .tag {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      padding: 3px 8px;
      border-radius: 6px;
    }
    .tag-light { background: #e2e8f0; color: #0f172a; }
    .tag-dark { background: #1e293b; color: #f8fafc; border: 1px solid #475569; }
    .preview-container {
      background: #030712;
      border-radius: 8px;
      overflow: hidden;
      border: 1px solid #374151;
    }
    .preview-img {
      display: block;
      width: 100%;
      height: auto;
    }
  </style>
</head>
<body>
  <div class="board-header">
    <div class="title-area">
      <h1>Prancha Visual: ${screen.name}</h1>
      <p>${screen.desc} · Validação DEV de Layout Responsivo e Temas</p>
    </div>
    <div class="badge-route">${screen.route}</div>
  </div>

  <div class="section-title">Tema Claro (Light Mode)</div>
  <div class="comparison-row">
    <div class="card">
      <div class="card-header">
        <span class="card-label">Desktop Viewport (1280px)</span>
        <span class="tag tag-light">Light Mode</span>
      </div>
      <div class="preview-container">
        <img class="preview-img" src="${deskLightUri}" alt="Desktop Light">
      </div>
    </div>
    <div class="card">
      <div class="card-header">
        <span class="card-label">Mobile Viewport (390px)</span>
        <span class="tag tag-light">Light Mode</span>
      </div>
      <div class="preview-container">
        <img class="preview-img" src="${mobLightUri}" alt="Mobile Light">
      </div>
    </div>
  </div>

  <div class="section-title">Tema Escuro (Dark Mode)</div>
  <div class="comparison-row">
    <div class="card">
      <div class="card-header">
        <span class="card-label">Desktop Viewport (1280px)</span>
        <span class="tag tag-dark">Dark Mode</span>
      </div>
      <div class="preview-container">
        <img class="preview-img" src="${deskDarkUri}" alt="Desktop Dark">
      </div>
    </div>
    <div class="card">
      <div class="card-header">
        <span class="card-label">Mobile Viewport (390px)</span>
        <span class="tag tag-dark">Dark Mode</span>
      </div>
      <div class="preview-container">
        <img class="preview-img" src="${mobDarkUri}" alt="Mobile Dark">
      </div>
    </div>
  </div>
</body>
</html>`;

    await page.setContent(htmlContent, { waitUntil: 'load' });
    const boardPath = path.join(boardsDir, `board-${screen.id}.png`);
    await page.screenshot({ path: boardPath, fullPage: true });
    generatedBoards.push(boardPath);
    console.log(`Prancha gerada com sucesso: ${boardPath}`);
  }

  await browser.close();
  if (generatedBoards.length !== screens.length) throw new Error(`Foram geradas ${generatedBoards.length} pranchas; esperado: ${screens.length}`);
  console.log('Todas as pranchas foram geradas com sucesso!');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
