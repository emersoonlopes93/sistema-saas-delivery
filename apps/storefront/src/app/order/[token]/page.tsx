import type { Metadata } from 'next';
import Tracking from './tracking';
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: 'no-referrer' };
export default async function Page({params}:{params:Promise<{token:string}>}){const {token}=await params;return <Tracking token={token}/>}
