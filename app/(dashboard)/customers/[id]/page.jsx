import React, { Suspense } from 'react';
import CustomerDetailClient from './CustomerDetailClient';
import { Loader2 } from 'lucide-react';

export function generateStaticParams() {
  return [
    { id: '1' },
    { id: 'default' },
    { id: 'detail' },
    { id: 'preview' }
  ];
}

export default function CustomerDetailPage({ params }) {
  const rawId = params?.id;
  const resolvedId = ['view', 'default', 'detail', 'preview', '1', '[id]'].includes(rawId) ? '' : rawId;

  return (
    <Suspense
      fallback={
        <div className="flex flex-col items-center justify-center min-h-[60vh] p-8 gap-3">
          <Loader2 className="w-9 h-9 animate-spin text-emerald-600" />
          <p className="text-sm font-semibold text-slate-600">පාරිභෝගික ගිණුම් විස්තර පූරණය වෙමින් පවතී...</p>
        </div>
      }
    >
      <div className="w-full min-h-screen bg-slate-50">
        <CustomerDetailClient id={resolvedId} customerId={resolvedId} />
      </div>
    </Suspense>
  );
}