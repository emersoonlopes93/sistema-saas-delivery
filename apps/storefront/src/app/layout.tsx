import type { Metadata } from 'next';
import './style.css';
export const metadata: Metadata = { title: 'Cardápio digital', description: 'Escolha seus produtos e monte seu carrinho.' };
export default function Layout({ children }: { children: React.ReactNode }) { return <html lang="pt-BR"><body>{children}</body></html>; }
