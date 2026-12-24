import { redirect } from 'next/navigation';
import { PRODUCTS } from '@/lib/products';

/** The product's front door opens its first report (ETL RCA). */
export default function PlacementReportsHome() {
  redirect(PRODUCTS.reports.home);
}
