import { redirect } from 'next/navigation';

export default function LegacyAdminSmartDeliveryRedirect() {
  redirect('/admin/delivery');
}
