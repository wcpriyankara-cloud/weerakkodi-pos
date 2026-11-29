import CustomerDetailClient from './CustomerDetailClient';

// ✅ Next.js Server Component Static Params for Static HTML Export (Electron Desktop Build)
export function generateStaticParams() {
  return [
    { id: '1' },
    { id: 'view' },
    { id: 'detail' },
    { id: 'preview' },
    { id: 'default' }
  ];
}

export default async function CustomerDetailPage({ params }) {
  // Next.js 14/15 Promise params compatibility
  const resolvedParams = params ? (typeof params.then === 'function' ? await params : params) : {};

  return (
    <CustomerDetailClient 
      customerId={resolvedParams?.id} 
      lang="si" 
    />
  );
}