import { redirect } from 'next/navigation';

export default function CombosRedirectPage() {
  redirect('/catalog/products?kind=combo');
}
