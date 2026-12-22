import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { canonicalDomainsEnabled, isCommercialHost, merchantAuthLink } from '@/lib/domain-routing';
import { publicCommercialCatalogSchema, type PublicCommercialPlan } from '@saas/contracts';
import { ArrowRight, BarChart3, Bike, Boxes, Check, ChevronRight, ClipboardList, Coffee, CookingPot, CreditCard, Heart, LayoutGrid, MapPin, MessageCircle, Pizza, Printer, ShoppingBag, Smartphone, Store, Users, Utensils } from 'lucide-react';
import { CommercialPlans } from '@/components/commercial/plans';
import './commercial.css';

const domainConfig = () => ({ enabled: process.env.PEDEHUB_CANONICAL_DOMAINS_ENABLED === 'true', environment: process.env.VERCEL_ENV });
const headline = 'Venda mais. Organize tudo. Entregue melhor.';
const description = 'Cardápio digital, gestão de pedidos, atendimento, entregas e controle do negócio em uma única plataforma para restaurantes.';

export async function generateMetadata(): Promise<Metadata> {
  const host = (await headers()).get('host');
  if (canonicalDomainsEnabled(domainConfig()) && isCommercialHost(host)) {
    return { title: 'PedeHub — Gestão de delivery e restaurantes', description, alternates: { canonical: 'https://pedehub.com/' }, openGraph: { title: 'PedeHub — ' + headline, description, locale: 'pt_BR', type: 'website', url: 'https://pedehub.com/' }, manifest: null };
  }
  return { title: 'PedeHub — Gestão de delivery e restaurantes', description };
}

async function loadPlans(): Promise<{ plans: PublicCommercialPlan[]; unavailable: boolean }> {
  try {
    const endpoint = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/$/, '');
    const result = await fetch(endpoint + '/public/commercial/plans', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000) });
    if (!result.ok) throw new Error('unavailable');
    const parsed = publicCommercialCatalogSchema.parse(await result.json());
    return { plans: parsed.plans, unavailable: false };
  } catch { return { plans: [], unavailable: true }; }
}

const features = [
  { icon: ShoppingBag, title: 'Cardápio que vende', text: 'Seu catálogo online, com sua identidade, fotos, combos, complementos e pedidos diretos.' },
  { icon: ClipboardList, title: 'Pedidos em tempo real', text: 'Organize a fila, acompanhe cada etapa e avise sua equipe quando um pedido chegar.' },
  { icon: CookingPot, title: 'Do balcão à cozinha', text: 'PDV, mesas, comandas e monitor de preparo em uma operação integrada.' },
  { icon: Bike, title: 'Entregas sob controle', text: 'Atribua corridas, acompanhe sua frota no radar e compartilhe o andamento com o cliente.' },
  { icon: BarChart3, title: 'Entenda seu negócio', text: 'Acompanhe vendas, fluxo de caixa, despesas e resultados da operação.' },
  { icon: Boxes, title: 'Estoque e precificação', text: 'Controle insumos, fornecedores, fichas técnicas, custos e margem de venda.' },
  { icon: Heart, title: 'Clientes que voltam', text: 'Cupons, cashback, fidelidade e histórico de clientes para estimular novas compras.' },
  { icon: Users, title: 'Equipe organizada', text: 'Gerencie acessos e permissões de funcionários e acompanhe suas lojas.' },
  { icon: MessageCircle, title: 'Atualizações pelo WhatsApp', text: 'Informe o andamento dos pedidos aos consumidores, com conexão da loja e autorização de contato.' },
  { icon: Printer, title: 'Impressão de pedidos', text: 'Opções de impressão térmica no computador e Bluetooth no gestor Android, conforme equipamentos compatíveis.' },
  { icon: Smartphone, title: 'Sua operação no celular', text: 'Gestor e entregador com experiências próprias para acompanhar a operação fora do computador.' },
  { icon: CreditCard, title: 'Pagamentos e canais', text: 'Organize recebimentos e configure integrações de pagamento e marketplace disponíveis para sua loja.' },
];
const segments = [
  { icon: Utensils, name: 'Restaurantes' }, { icon: Pizza, name: 'Pizzarias' },
  { icon: ShoppingBag, name: 'Hamburguerias' }, { icon: Coffee, name: 'Açaíterias e lanchonetes' },
  { icon: Store, name: 'Delivery e retirada' },
];
const faq = [
  ['Preciso instalar algo para começar?', 'Você pode criar sua conta e configurar sua loja pelo navegador. A impressão local e os recursos nativos dos aplicativos podem exigir instalação e permissões específicas.'],
  ['Como funciona a mensalidade?', 'Os planos exibidos são os publicados e vigentes. Dependendo da configuração, a cobrança pode ser fixa, por faixas de faturamento ou composta por mensalidade, adicionais e excedentes. Utilize o simulador para ter uma estimativa.'],
  ['Posso receber pedidos no meu próprio cardápio?', 'Sim. Configure sua loja, cadastre os produtos, horários e formas de atendimento e compartilhe o link do seu cardápio digital com seus clientes.'],
  ['Posso acompanhar meus entregadores?', 'O módulo de entregas permite atribuir pedidos e acompanhar localização quando o entregador usa o aplicativo com as permissões e a conexão necessárias.'],
  ['Todas as funcionalidades estão incluídas em todos os planos?', 'Não necessariamente. Confira os recursos e limites de cada plano. Integrações, equipamentos e funcionalidades sujeitas à ativação podem exigir configuração ou habilitação adicional.'],
  ['Posso gerenciar mais de uma loja?', 'A plataforma é preparada para múltiplas lojas e equipes. Consulte os limites e recursos do plano disponível.'],
];

function Brand() {
  return <span className="flex items-center gap-2.5"><img src="/icons/icon-192.png" width="42" height="42" alt="" className="rounded-xl"/><span className="font-extrabold text-2xl tracking-tight">Pede<span className="text-orange-700">Hub</span></span></span>;
}

function ProductPreview() {
  return <div className="relative min-w-0">
    <div className="commercial-preview">
      <div className="flex items-center justify-between gap-2 border-b border-stone-200 bg-white px-4 py-3"><span className="flex items-center gap-2 text-sm"><img src="/icons/icon-192.png" alt="" width="26" height="26" className="rounded-md"/> <b>Minha loja</b></span><span className="rounded-full bg-teal-50 px-2 py-1 text-[11px] font-semibold text-teal-800">● Aberta</span></div>
      <div className="p-4 sm:p-5">
        <div className="flex items-center justify-between"><h2 className="text-lg font-bold">Central de pedidos</h2><LayoutGrid size={19} className="text-stone-500"/></div>
        <div className="mt-4 grid grid-cols-3 gap-2">{[['Novos','3'],['Em preparo','5'],['Em entrega','2']].map(([label,n])=><div key={label} className="rounded-xl border bg-white p-2.5 sm:p-3"><p className="text-[11px] text-stone-600">{label}</p><strong className="text-xl sm:text-2xl">{n}</strong></div>)}</div>
        <div className="mt-4 grid grid-cols-2 gap-3">
          {[{ title:'Novos pedidos', color:'bg-orange-100 text-orange-900',orders:[['#1042','Combo artesanal','R$ 48,00'],['#1043','Pizza grande','R$ 69,90']]},{title:'Em preparo',color:'bg-teal-100 text-teal-900',orders:[['#1040','Açaí 500 ml','R$ 24,90'],['#1041','Prato executivo','R$ 32,00']]}].map(col=><div className="rounded-xl bg-stone-100 p-2 sm:p-3" key={col.title}><p className="text-[11px] font-semibold mb-2">{col.title}</p>{col.orders.map(([number,name,value])=><div key={number} className="bg-white rounded-lg p-2.5 mb-2 shadow-sm"><p className="font-bold text-xs">{number}</p><p className="my-1 text-[11px] sm:text-xs text-stone-600">{name}</p><p className="text-xs font-semibold">{value}</p><span className={'inline-block mt-2 text-[10px] rounded px-1.5 py-1 '+col.color}>{col.title==='Novos pedidos'?'Recebido':'Preparando'}</span></div>)}</div>)}
        </div>
      </div>
      <div className="border-t border-stone-200 bg-white p-3 flex gap-4 justify-center text-stone-600 text-[11px]"><span className="text-orange-800 font-semibold">Pedidos</span><span>Cardápio</span><span>Entregas</span><span>Gestão</span></div>
    </div>
    <div className="commercial-float flex gap-3 items-center"><div className="rounded-xl bg-teal-100 p-2 text-teal-800"><Bike size={21}/></div><div><strong className="text-sm">A caminho do cliente</strong><p className="text-xs text-stone-600">Acompanhe a entrega</p></div></div>
    <p className="mt-4 text-xs text-stone-600 text-right">Demonstração ilustrativa da operação</p>
  </div>;
}

export default async function HomePage() {
  const host = (await headers()).get('host');
  const login = merchantAuthLink('/login', host, domainConfig());
  const signup = merchantAuthLink('/signup', host, domainConfig());
  const catalog = await loadPlans();
  return <div className="commercial">
    <header className="sticky top-0 z-40 border-b border-stone-200 bg-white/95 backdrop-blur">
      <div className="commercial-container flex min-h-[72px] justify-between items-center gap-3">
        <a href="#inicio" aria-label="PedeHub, início"><Brand/></a>
        <nav className="hidden lg:flex items-center gap-7 text-sm font-semibold text-stone-700" aria-label="Navegação principal"><a href="#recursos">Recursos</a><a href="#como-funciona">Como funciona</a><a href="#planos">Planos</a><a href="#duvidas">Dúvidas</a></nav>
        <div className="flex items-center gap-3"><a href={login} className="font-semibold text-sm px-1">Entrar</a><a href={signup} className="commercial-primary header-cta">Criar conta</a></div>
      </div>
    </header>
    <main id="inicio">
      <section className="commercial-hero">
        <div className="commercial-container grid lg:grid-cols-2 gap-12 items-center py-14 sm:py-20 lg:py-24">
          <div>
            <p className="commercial-kicker">Gestão para restaurantes e delivery</p>
            <h1>{headline.split('Entregue')[0]}<span className="text-orange-700">Entregue melhor.</span></h1>
            <p className="mt-6 text-lg leading-relaxed text-stone-700 max-w-lg">{description}</p>
            <div className="mt-8 flex flex-col sm:flex-row gap-3"><a className="commercial-primary" href={signup}>Começar agora <ArrowRight size={20}/></a><a className="commercial-secondary" href="#planos">Ver planos <ChevronRight size={18}/></a></div>
            <div className="mt-8 flex flex-wrap gap-x-5 gap-y-3 text-sm font-medium text-stone-700">{['Cardápio próprio','Operação integrada','Acesso pelo celular'].map(t=><span className="flex items-center gap-1.5" key={t}><Check size={17} className="text-teal-700"/>{t}</span>)}</div>
          </div>
          <ProductPreview/>
        </div>
      </section>
      <section className="border-y border-stone-200 bg-white"><div className="commercial-container py-7 flex flex-wrap gap-x-8 gap-y-4 items-center justify-center">{segments.map(s=><span key={s.name} className="flex items-center gap-2 text-sm font-semibold text-stone-600"><s.icon size={20} className="text-orange-700"/>{s.name}</span>)}</div></section>
      <section id="recursos" className="commercial-section">
        <div className="commercial-center"><p className="commercial-kicker">Tudo para a sua operação</p><h2>Seu negócio inteiro, em sintonia.</h2><p>Da primeira venda ao fechamento do caixa, tenha os recursos que sua rotina precisa em um só lugar.</p></div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">{features.map(f=><article key={f.title} className="rounded-2xl border border-stone-200 bg-white p-6"><div className="inline-flex rounded-xl bg-orange-50 p-3 text-orange-800"><f.icon size={25}/></div><h3 className="mt-4 font-bold text-lg">{f.title}</h3><p className="mt-2 leading-relaxed text-sm text-stone-600">{f.text}</p></article>)}</div>
        <p className="mt-5 text-sm text-stone-600 text-center">Recursos sujeitos ao plano contratado, à disponibilidade das integrações e à configuração da loja.</p>
      </section>
      <section id="como-funciona" className="bg-[#173d35] text-white scroll-mt-20">
        <div className="commercial-container py-14 sm:py-20">
          <div className="max-w-xl"><h2 className="commercial-heading">Da sua loja ao cliente, sem complicar.</h2><p className="mt-4 text-teal-100">Configure seu negócio e reúna sua operação em uma única plataforma.</p></div>
          <div className="mt-8 grid md:grid-cols-3 gap-4">{[{icon:Store,title:'Configure sua loja',text:'Defina seu atendimento, horários, pagamentos e entregas.'},{icon:ShoppingBag,title:'Monte seu cardápio',text:'Cadastre produtos, fotos, opções e compartilhe o link.'},{icon:MapPin,title:'Receba e acompanhe',text:'Gerencie pedidos, acompanhe o preparo e organize a entrega.'}].map(s=><div key={s.title} className="rounded-2xl border border-white/20 bg-white/5 p-6"><s.icon className="mb-4 text-teal-200" size={28}/><h3 className="font-bold text-lg">{s.title}</h3><p className="mt-2 text-teal-50 text-sm leading-relaxed">{s.text}</p></div>)}</div>
        </div>
      </section>
      <CommercialPlans {...catalog} signup={signup}/>
      <section id="duvidas" className="commercial-section border-t border-stone-200">
        <div className="commercial-center"><h2>Perguntas frequentes</h2><p>Conheça os próximos passos para começar a operar.</p></div>
        <div className="mx-auto max-w-3xl divide-y divide-stone-200 rounded-2xl border border-stone-200 bg-white">{faq.map(([q,a])=><details key={q} className="px-5 py-5 sm:px-7"><summary className="font-semibold cursor-pointer">{q}</summary><p className="mt-3 leading-relaxed text-stone-600">{a}</p></details>)}</div>
      </section>
      <section className="commercial-container pb-14"><div className="rounded-3xl bg-[#f9e9d7] px-6 py-12 text-center sm:p-14"><h2 className="commercial-heading">Mais tempo para o que você faz de melhor.</h2><p className="mt-3 text-stone-700">Deixe o PedeHub ajudar a organizar sua operação.</p><a className="commercial-primary mt-6" href={signup}>Criar minha conta <ArrowRight size={18}/></a></div></section>
    </main>
    <footer className="border-t border-stone-200 bg-white"><div className="commercial-container py-8 flex flex-col sm:flex-row gap-5 justify-between items-start sm:items-center"><Brand/><div className="flex flex-wrap gap-5 text-sm text-stone-700"><a href="#recursos">Recursos</a><a href="#planos">Planos</a><a href="#duvidas">Dúvidas</a><a href={login}>Acessar gestor</a></div><p className="text-sm text-stone-500">© {new Date().getFullYear()} PedeHub</p></div></footer>
  </div>;
}
