import { redirect } from 'next/navigation';

export default function PizzasRedirectPage() {
  redirect('/catalog/products?kind=pizza');
}
