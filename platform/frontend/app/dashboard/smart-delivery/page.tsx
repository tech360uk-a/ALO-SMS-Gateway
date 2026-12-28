import { redirect } from 'next/navigation';

export default function LegacySmartDeliveryRedirect() {
  redirect('/dashboard/delivery');
}
