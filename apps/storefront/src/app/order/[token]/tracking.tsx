'use client';

import { useCallback, useEffect, useState } from 'react';

const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';
const money = (cents: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
const publicStatus: Record<string, (fulfillment: string) => string> = {
  pending: () => 'Pedido recebido', accepted: () => 'Pedido confirmado', preparing: () => 'Em preparo',
  ready: fulfillment => fulfillment === 'pickup' ? 'Pronto para retirada' : 'Pronto',
  dispatched: () => 'Saiu para entrega', delivered: () => 'Pedido concluído', canceled: () => 'Pedido cancelado',
};

export default function Tracking({ token }: { token: string }) {
  const [data, setData] = useState<any>(null), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  const load = useCallback(async () => { setLoading(true); setError(''); try { const response = await fetch(`${base}/public/orders/${encodeURIComponent(token)}`, { cache: 'no-store', referrerPolicy: 'no-referrer' }); if (!response.ok) throw Error(); setData(await response.json()); } catch { setError('Não foi possível localizar este pedido. Confira o link e tente novamente.'); } finally { setLoading(false); } }, [token]);
  useEffect(() => { void load(); }, [load]);
  return <main className="site"><header className="top"><div className="brand"><span className="mark">✦</span><strong>{data?.storeName || 'Acompanhamento'}</strong></div></header><section className="wrap"><div className="state">{loading ? <p>Atualizando pedido...</p> : error ? <><p role="alert">{error}</p><button className="primary" onClick={() => void load()}>Tentar novamente</button></> : <><p>ACOMPANHAMENTO DO PEDIDO</p><h1>Pedido #{data.orderNumber}</h1><p>Status operacional: <b>{publicStatus[data.operationalStatus]?.(data.fulfillmentType) || data.operationalStatus}</b></p><p>Status financeiro: <b>{data.paymentStatus}</b></p><p>{data.fulfillmentType === 'delivery' ? 'Entrega' : 'Retirada'} · {data.paymentMethod}</p>{data.items.map((item: any, index: number) => <p key={index}>{item.quantity}× {item.product_name} · {item.variant_name} — {money(item.total_cents)}</p>)}<h2>Total {money(data.totalCents)}</h2><button className="primary" onClick={() => void load()}>Atualizar status</button></>}</div></section></main>;
}
